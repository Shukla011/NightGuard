import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { config, now, type Job } from '../src/config.ts';
import { Store } from '../src/storage/store.ts';
import { scan } from '../src/integrations/sonar.ts';
import { report, morningMarkdown } from '../src/reporting/report.ts';
import { pollGitHub, publish } from '../src/integrations/github.ts';
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const sha = 'a'.repeat(40),
  candidate = 'b'.repeat(40),
  repo = 'nightguard/sandbox';
function setup(t: import('node:test').TestContext) {
  const state = mkdtempSync(join(tmpdir(), 'ng-adapter-'));
  const cfg = {
    ...config('live'),
    state,
    runs: join(state, 'runs'),
    repo,
    sonarKey: 'main-project',
    candidateKey: 'main-project',
    org: 'demo',
  };
  const s = new Store(cfg);
  const j: Job = {
    id: 'ng-123456789abc',
    repo,
    runId: '99',
    baseSha: sha,
    candidate,
    branch: 'main',
    mode: 'live',
    title: 'Missing account lookup',
    url: '',
    stage: 'VERIFIED',
    attempt: 1,
    created: now(),
    updated: now(),
    recoveries: 0,
  };
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
    s.close();
    rmSync(state, { recursive: true, force: true });
  });
  return { cfg, s, j };
}
test('handover attributes measured model sessions to their shift', (t) => {
  const { s, j } = setup(t);
  const time = now();
  s.shift({ id: 'test-shift', start: time, last: time, polls: 1, errors: 0, elapsedMs: 0 });
  const receipt = {
    usage: { session: { input_tokens: 40, output_tokens: 12, estimated_usd_micros: 4500 } },
  };
  s.json(j.id, 'tirion-1.json', receipt);
  s.json(j.id, 'tirion-2.json', receipt);
  s.db
    .prepare('UPDATE artifacts SET at=? WHERE name=?')
    .run('2000-01-01T00:00:00.000Z', 'tirion-1.json');
  const r = report(s);
  assert.deepEqual(r.modelUsage, {
    sessions: 1,
    inputTokens: 40,
    outputTokens: 12,
    estimatedUsd: 0.0045,
  });
  assert.match(morningMarkdown(r), /40 input tokens and 12 output tokens/);
  s.json(j.id, 'tirion-2.json', { usage: { session: { input_tokens: 40, output_tokens: 12 } } });
  assert.equal(report(s).modelUsage?.estimatedUsd, null);
  s.json(j.id, 'tirion-2.json', { usage: null });
  assert.equal(report(s).modelUsage, null);
});
test('candidate gate must match the CE task, project, analysis and exact revision', async (t) => {
  const { cfg, s, j } = setup(t);
  s.json(j.id, 'sonar-task-' + candidate + '.json', { task: 'task1' });
  let revision = candidate,
    status = 'ERROR',
    component = cfg.sonarKey;
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    if (u.pathname === '/api/ce/task')
      return response({
        task: { id: 'task1', componentKey: component, status: 'SUCCESS', analysisId: 'analysis1' },
      });
    if (u.pathname === '/api/project_analyses/search')
      return response({ analyses: [{ key: 'analysis1', revision }] });
    assert.equal(u.searchParams.get('analysisId'), 'analysis1');
    return response({ projectStatus: { status } });
  };
  const get = () => scan(cfg, j, s, Date.now() + 10000);
  assert.equal((await get()).status, 'ERROR');
  status = 'OK';
  assert.equal((await get()).analysis, 'analysis1');
  revision = sha;
  await assert.rejects(get, /revision/);
  component = 'other-project';
  await assert.rejects(get, /mismatch/);
});
test('lost GitHub create acknowledgement reconciles the existing draft only once', async (t) => {
  const { cfg, s, j } = setup(t);
  const head = 'nightguard/repair-' + j.id;
  let posts = 0;
  let baseSha = sha;
  const pull = {
    number: 1,
    html_url: 'https://github.com/' + repo + '/pull/1',
    draft: true,
    state: 'open',
    head: { sha: candidate, ref: head, repo: { full_name: repo } },
    base: { sha, ref: 'main', repo: { full_name: repo } },
  };
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith('heads/main')) return response({ object: { sha: baseSha } });
    if (u.pathname.endsWith('/pulls') && init?.method === 'POST') {
      posts++;
      throw Error('response lost');
    }
    if (u.pathname.endsWith('/pulls')) return response(posts ? [pull] : []);
    return response({ object: { sha: candidate } });
  };
  assert.equal(await publish(cfg, j, s, 'Evidence'), pull.html_url);
  assert.equal(await publish(cfg, j, s, 'Evidence'), pull.html_url);
  assert.equal(posts, 1);
  baseSha = 'c'.repeat(40);
  await assert.rejects(() => publish(cfg, j, s, 'Evidence'), /Base branch moved/);
});
test('Sentinel deduplicates eligible and skipped GitHub observations', async (t) => {
  const { cfg, s } = setup(t);
  const run = {
    id: 11,
    head_repository: { full_name: repo },
    head_branch: 'main',
    head_sha: sha,
    event: 'push',
    conclusion: 'failure',
  };
  globalThis.fetch = async (url) =>
    String(url).includes('/actions/')
      ? response({ workflow_runs: [run, { ...run, id: 12, head_branch: 'unapproved' }] })
      : response({ full_name: repo, private: false });
  await pollGitHub(cfg, s);
  await pollGitHub(cfg, s);
  assert.equal(s.list().length, 1);
  assert.equal(s.events().filter((e) => e.stage === 'SKIPPED').length, 1);
});
