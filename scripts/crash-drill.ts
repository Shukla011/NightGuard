import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ROOT, config, now } from '../src/config.ts';
import { Store } from '../src/storage/store.ts';
import { atomic } from '../src/safety/runtime.ts';
async function worker(folder: string, point?: string) {
  const env = {
    ...process.env,
    STATE_DIR: join(folder, 'state'),
    RUNS_DIR: join(folder, 'artifacts'),
    NIGHTGUARD_DRILL: point || '',
  };
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    const child = spawn(process.execPath, [join(ROOT, 'src/cli.ts'), 'demo', '--one'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), 90000);
    child.on('error', reject);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      atomic(join(folder, point ? 'interruption.log' : 'resume.log'), out);
      if (code !== 0 && !(point && signal === 'SIGKILL' && out.includes('CRASH DRILL ' + point)))
        reject(Error(out));
      else resolve({ code, signal });
    });
  });
}
export async function drill(parent: string, point: 'before-repair' | 'after-draft') {
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, point + '-')),
    start = now();
  const first = await worker(dir, point);
  assert.equal(first.signal, 'SIGKILL');
  const cfg = {
    ...config('fixture'),
    state: join(dir, 'state/fixture'),
    runs: join(dir, 'artifacts/fixture'),
  };
  cfg.git = join(cfg.state, 'repository.git');
  const initial = new Store(cfg),
    job = initial.list().find((j) => j.started)!;
  const snapshot = initial.checkpoint(job.id);
  assert.ok(snapshot?.completedNodeIds.includes('detective'));
  assert.equal(job.outcome, undefined);
  const draftsBefore = initial.has(job.id, 'local-draft.json') ? 1 : 0;
  assert.equal(draftsBefore, point === 'after-draft' ? 1 : 0);
  const beforeHash = initial.artifacts(job.id).find((a) => a.name === 'baseline.log')?.digest;
  initial.close();
  const resumed = await worker(dir);
  assert.equal(resumed.code, 0);
  const s = new Store(cfg),
    final = s.get(job.id),
    events = s.events(job.id);
  assert.equal(final.outcome, 'verified');
  assert.equal(final.recoveries, 1);
  assert.equal(events.filter((e) => e.stage === 'REPRODUCING').length, 1);
  assert.equal(s.artifacts(job.id).find((a) => a.name === 'baseline.log')?.digest, beforeHash);
  const drafts = s.artifacts(job.id).filter((a) => a.name === 'local-draft.json');
  assert.equal(drafts.length, 1);
  assert.equal(
    s.db.prepare('SELECT status FROM effects WHERE key=?').get(job.id + '/draft')?.status,
    'confirmed',
  );
  const summary = {
    mode: 'fixture',
    point,
    job: job.id,
    baselineSha: job.baseSha,
    started: start,
    ended: now(),
    checkpoint: snapshot.id,
    completedNodes: snapshot.completedNodeIds,
    baselineExecutions: 1,
    recoveries: final.recoveries,
    draftsBefore,
    draftsAfter: drafts.length,
    outcome: final.outcome,
  };
  atomic(join(dir, 'drill.json'), JSON.stringify(summary, null, 2));
  s.close();
  return { dir, summary };
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  for (const point of ['before-repair', 'after-draft'] as const) {
    const r = await drill(join(ROOT, 'runs/drills'), point);
    console.log(point + ' passed · ' + r.dir);
  }
}
