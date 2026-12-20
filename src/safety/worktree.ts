import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  mkdtempSync,
  cpSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { CASES, ROOT, type Case, type Config, type Job } from '../config.ts';
import { command, git } from './runtime.ts';
import { inspectModule } from './source-policy.ts';
export const pathFor = (c: Case) => 'sample-app/src/' + c + '.ts';
export const work = (cfg: Config, j: Job) => join(cfg.state, 'work', j.id);
export async function atCommit(cfg: Config, sha: string, path: string) {
  const info = await git(cfg.git, 'ls-tree', sha, '--', path);
  if (!info.startsWith('100644 blob ') || !info.endsWith('\t' + path))
    throw Error('Missing or unsupported file: ' + path);
  return (await command('git', ['--git-dir', cfg.git, 'show', sha + ':' + path])).stdout;
}
export async function prepare(cfg: Config, j: Job) {
  const dir = work(cfg, j);
  if (!existsSync(join(dir, '.git'))) {
    mkdirSync(join(cfg.state, 'work'), { recursive: true });
    await git(cfg.git, 'worktree', 'add', '--detach', '--no-checkout', dir, j.baseSha);
  }
  const names = await git(cfg.git, 'ls-tree', '-r', '--name-only', j.baseSha, '--', 'sample-app');
  const expected = new Set(CASES.flatMap((c) => [pathFor(c), 'sample-app/test/' + c + '.test.ts']));
  const actual = names.split('\n');
  if (actual.length !== expected.size || actual.some((path) => !expected.has(path)))
    throw Error('Target sample layout differs from the supported contract');
  for (const c of CASES) {
    const p = 'sample-app/test/' + c + '.test.ts';
    if ((await atCommit(cfg, j.baseSha, p)) !== readFileSync(join(ROOT, p), 'utf8'))
      throw Error('Pinned test manifest differs from the trusted suite');
  }
  await git(dir, 'read-tree', j.baseSha);
  mkdirSync(join(dir, 'sample-app/src'), { recursive: true });
  for (const c of CASES)
    writeFileSync(join(dir, pathFor(c)), await atCommit(cfg, j.baseSha, pathFor(c)));
  return dir;
}
export async function runTests(
  cfg: Config,
  j: Job,
  sha: string,
  scope: Case | 'suite',
  deadline: number,
) {
  const root = mkdtempSync(join(cfg.state, 'test-'));
  try {
    chmodSync(root, 0o755);
    mkdirSync(join(root, 'src'));
    cpSync(join(ROOT, 'sample-app/test'), join(root, 'test'), { recursive: true });
    for (const c of CASES) {
      const content = await atCommit(cfg, sha, pathFor(c));
      inspectModule(c, content);
      writeFileSync(join(root, 'src', c + '.ts'), content, { mode: 0o644 });
    }
    const flags =
      scope === 'suite'
        ? [
            '--experimental-test-coverage',
            '--test-reporter-destination=stdout',
            '--test-reporter=lcov',
            '--test-reporter-destination=stderr',
          ]
        : [];
    const args = [
      '--test',
      '--test-reporter=tap',
      ...flags,
      ...(scope === 'suite' ? CASES : [scope]).map((c) => 'test/' + c + '.test.ts'),
    ];
    const timeout = Math.min(60000, deadline - Date.now());
    if (timeout <= 0) throw Error('Job deadline exhausted');
    if (cfg.mode === 'fixture')
      return await command(process.execPath, args, { cwd: root, timeout, ok: false });
    const name = 'nightguard-' + j.id + '-' + scope;
    const dockerEnv = { HOME: process.env.HOME, DOCKER_HOST: process.env.DOCKER_HOST };
    const files = CASES.flatMap((c) => ['src/' + c + '.ts', 'test/' + c + '.test.ts']).map(
      (path) => [path, readFileSync(join(root, path), 'utf8')],
    );
    // Stream a fixed manifest into a small tmpfs. No host directory is visible in the container.
    const bootstrap = [
      "const fs=require('node:fs'),{spawnSync}=require('node:child_process');",
      "fs.mkdirSync('src'); fs.mkdirSync('test');",
      "for(const [path,body] of JSON.parse(fs.readFileSync(0,'utf8'))) fs.writeFileSync(path,body);",
      "const test=spawnSync(process.execPath,process.argv.slice(1),{stdio:['ignore','inherit','inherit']});",
      'process.exit(test.status??1);',
    ].join('\n');
    await command('docker', ['rm', '-f', name], { env: dockerEnv, ok: false, timeout: 10000 });
    try {
      return await command(
        'docker',
        [
          'run',
          '-i',
          '--pull=never',
          '--rm',
          '--name',
          name,
          '--network=none',
          '--read-only',
          '--cap-drop=ALL',
          '--security-opt=no-new-privileges',
          '--pids-limit=64',
          '--memory=256m',
          '--cpus=1',
          '--user=65534:65534',
          '--tmpfs',
          '/tmp:rw,noexec,nosuid,size=16m',
          '--tmpfs',
          '/app:rw,noexec,nosuid,size=4m,uid=65534,gid=65534',
          '--workdir=/app',
          cfg.dockerImage,
          'node',
          '-e',
          bootstrap,
          '--',
          ...args,
        ],
        { timeout, ok: false, env: dockerEnv, input: JSON.stringify(files) },
      );
    } finally {
      await command('docker', ['rm', '-f', name], { env: dockerEnv, ok: false });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
export interface Proposal {
  path: string;
  content: string;
  rationale: string;
}
export function checkProposal(j: Job, p: Proposal, original: string, limit: number) {
  if (!j.target || p.path !== pathFor(j.target))
    throw Error('Protected path: ' + p.path + '. Only the diagnosed source module is editable.');
  if (!p.content.trim() || Buffer.byteLength(p.content) > 12000 || p.content.includes('\0'))
    throw Error('Invalid source size or encoding');
  inspectModule(j.target, p.content);
  if (p.content === original) throw Error('Candidate has no code changes');
  if (p.content.split('\n').length > original.split('\n').length + limit)
    throw Error('Candidate exceeds the patch budget');
}
export async function makeCandidate(cfg: Config, j: Job, p: Proposal) {
  const dir = await prepare(cfg, j);
  const original = await atCommit(cfg, j.baseSha, p.path);
  checkProposal(j, p, original, cfg.lines);
  writeFileSync(join(dir, p.path), p.content);
  await git(dir, 'add', '--', p.path);
  const stats = await git(dir, 'diff', '--cached', '--numstat', j.baseSha);
  const [adds, dels, file] = stats.split('\t');
  if (
    file !== p.path ||
    !/^\d+$/.test(adds) ||
    !/^\d+$/.test(dels) ||
    Number(adds) + Number(dels) > cfg.lines
  )
    throw Error('Invalid diff or patch line budget exceeded');
  const tree = await git(dir, 'write-tree');
  const date = j.started || j.created;
  const out = await command(
    'git',
    [
      '-C',
      dir,
      '-c',
      'user.name=NightGuard',
      '-c',
      'user.email=nightguard@localhost',
      '-c',
      'commit.gpgSign=false',
      'commit-tree',
      tree,
      '-p',
      j.baseSha,
      '-m',
      'Repair ' + j.title,
    ],
    { env: { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } },
  );
  const sha = out.stdout.trim();
  await git(dir, 'update-ref', 'refs/nightguard/' + j.id, sha);
  return { sha, patch: await git(dir, 'diff', '--no-ext-diff', j.baseSha, sha) };
}
export async function policyAtCommit(cfg: Config, j: Job) {
  const sha = j.candidate;
  if (!sha || (await git(cfg.git, 'rev-parse', sha + '^')) !== j.baseSha)
    throw Error('Candidate parent mismatch');
  const stats = await git(
    cfg.git,
    'diff-tree',
    '--no-commit-id',
    '--numstat',
    '-r',
    j.baseSha,
    sha,
  );
  const [a, d, path] = stats.split('\t');
  if (
    !j.target ||
    path !== pathFor(j.target) ||
    !/^\d+$/.test(a) ||
    !/^\d+$/.test(d) ||
    Number(a) + Number(d) > cfg.lines
  )
    throw Error('Candidate violates the source-only diff policy');
  await atCommit(cfg, sha, path);
}
