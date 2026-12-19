import { existsSync } from 'node:fs';
import { type Config, type Job, now } from '../config.ts';
import { command, git, redact } from '../safety/runtime.ts';
import { Store, safeId } from '../storage/store.ts';
import { request, limitedText } from './http.ts';
const enc = encodeURIComponent;
function headers(cfg: Config) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: 'Bearer ' + cfg.token,
    'X-GitHub-Api-Version': '2022-11-28',
  };
}
function endpoint(cfg: Config, path: string) {
  if (!/^[a-zA-Z0-9-]+\/[a-zA-Z0-9._-]+$/.test(cfg.repo))
    throw Error('Set TARGET_REPO to the permitted owner/repository');
  return 'https://api.github.com/repos/' + cfg.repo + path;
}
async function api(cfg: Config, path: string, data?: unknown) {
  return (
    await request(endpoint(cfg, path), {
      headers: headers(cfg),
      ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}),
    })
  ).json();
}
function branchAllowed(name: string) {
  return name === 'main' || /^nightguard-seed\/[a-z0-9-]{1,60}$/.test(name);
}
export async function pollGitHub(cfg: Config, store: Store) {
  const info = await api(cfg, '');
  if (info.private !== false || info.full_name.toLowerCase() !== cfg.repo.toLowerCase())
    throw Error('Only the configured public repository is eligible');
  for (let page = 1; ; page++) {
    const data = await api(
      cfg,
      '/actions/workflows/sample-ci.yml/runs?status=failure&event=push&per_page=100&page=' + page,
    );
    for (const r of data.workflow_runs) {
      if (
        r.head_repository?.full_name !== info.full_name ||
        r.event !== 'push' ||
        r.conclusion !== 'failure' ||
        !branchAllowed(r.head_branch) ||
        !/^[a-f0-9]{40}$/.test(r.head_sha)
      ) {
        store.skipped(
          String(r.id),
          'Run ' + r.id + ' outside the eligible branch or workflow scope',
        );
        continue;
      }
      const id = safeId(cfg.repo, String(r.id), r.head_sha);
      store.discover({
        id,
        repo: cfg.repo,
        runId: String(r.id),
        baseSha: r.head_sha,
        branch: r.head_branch,
        mode: 'live',
        url: 'https://github.com/' + cfg.repo + '/actions/runs/' + r.id,
        title: String(r.display_title || 'Sample contract failure').slice(0, 140),
        stage: 'DISCOVERED',
        attempt: 0,
        created: now(),
        updated: now(),
        recoveries: 0,
      });
    }
    if (data.workflow_runs.length < 100 || page >= 10) break;
  }
}
export async function pinFailure(cfg: Config, j: Job, store: Store) {
  const data = await api(cfg, '/actions/runs/' + j.runId + '/jobs?filter=latest&per_page=100');
  const failed = data.jobs.find(
    (x: { name: string; conclusion: string }) =>
      x.name === 'sample-contracts' && x.conclusion === 'failure',
  );
  if (!failed || failed.head_sha !== j.baseSha)
    throw Error('Matching failed contract job is missing');
  const raw = await request(
    endpoint(cfg, '/actions/jobs/' + failed.id + '/logs'),
    { headers: headers(cfg), redirect: 'manual' },
    [302],
  );
  let body = raw;
  if (raw.status === 302) {
    const dest = new URL(raw.headers.get('location') || '');
    if (dest.protocol !== 'https:') throw Error('Invalid log download location');
    body = await request(dest.href);
  }
  const log = redact(await limitedText(body, 2 * 1024 * 1024));
  store.artifact(j.id, 'ci.log', log.slice(-90000));
  if (!existsSync(cfg.git)) await command('git', ['init', '--bare', cfg.git]);
  await git(cfg.git, 'fetch', '--no-tags', 'https://github.com/' + cfg.repo + '.git', j.baseSha);
}
interface Pull {
  number: number;
  html_url: string;
  draft: boolean;
  state: string;
  head: { sha: string; ref: string; repo: { full_name: string } };
  base: { sha: string; ref: string; repo: { full_name: string } };
}
function validPull(p: Pull, cfg: Config, j: Job, head: string) {
  if (
    !p.draft ||
    p.state !== 'open' ||
    p.head.sha !== j.candidate ||
    p.head.ref !== head ||
    p.base.ref !== j.branch ||
    p.base.sha !== j.baseSha ||
    p.base.repo.full_name !== cfg.repo ||
    p.head.repo.full_name !== cfg.repo
  )
    throw Error('Existing pull request differs from the verified draft or its base moved');
  return p.html_url;
}
export async function publish(cfg: Config, j: Job, store: Store, body: string) {
  const key = j.id + '/draft',
    head = 'nightguard/repair-' + j.id;
  store.effect(key, 'pending', head);
  if (cfg.mode === 'fixture') {
    const name = 'local-draft.json';
    if (!store.has(j.id, name))
      store.json(j.id, name, {
        kind: 'fixture draft',
        head,
        base: j.branch,
        sha: j.candidate,
        body,
      });
    const ref = 'local:' + j.id;
    return ref;
  }
  const base = async () => {
    const b = await api(cfg, '/git/ref/heads/' + j.branch.split('/').map(enc).join('/'));
    if (b.object.sha !== j.baseSha) throw Error('Base branch moved since the failed run');
  };
  const find = async (): Promise<Pull | undefined> => {
    const list = await api(
      cfg,
      '/pulls?state=all&head=' + enc(cfg.repo.split('/')[0] + ':' + head),
    );
    if (list.length > 1) throw Error('Ambiguous pull-request history');
    return list[0];
  };
  await base();
  const previous = await find();
  if (previous) return validPull(previous, cfg, j, head);
  const remote = await request(
    endpoint(cfg, '/git/ref/heads/' + head),
    { headers: headers(cfg) },
    [404],
  );
  if (remote.status === 404) {
    const auth = Buffer.from('x-access-token:' + cfg.token).toString('base64');
    await command(
      'git',
      [
        '--git-dir',
        cfg.git,
        '-c',
        'core.hooksPath=/dev/null',
        'push',
        '--force-with-lease=refs/heads/' + head + ':',
        'https://github.com/' + cfg.repo + '.git',
        j.candidate + ':refs/heads/' + head,
      ],
      {
        env: {
          GIT_CONFIG_COUNT: '1',
          GIT_CONFIG_KEY_0: 'http.https://github.com/.extraHeader',
          GIT_CONFIG_VALUE_0: 'Authorization: Basic ' + auth,
        },
      },
    );
  } else if ((await remote.json()).object.sha !== j.candidate)
    throw Error('Repair branch already points to a different commit');
  await base();
  try {
    const p = await api(cfg, '/pulls', {
      title: '[NightGuard] ' + j.title.slice(0, 120),
      head,
      base: j.branch,
      body,
      draft: true,
    });
    return validPull(p, cfg, j, head);
  } catch (e) {
    const existing = await find();
    if (existing) return validPull(existing, cfg, j, head);
    throw e;
  }
}
