import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config, ROOT } from '../src/config.ts';
import { Store } from '../src/storage/store.ts';
import { prepareFixtures } from '../src/agents/fixtures.ts';
import { runJob } from '../src/workflow/graph.ts';
import { redact } from '../src/safety/runtime.ts';
import { inspectModule } from '../src/safety/source-policy.ts';
import { drill } from '../scripts/crash-drill.ts';
test('four cases retain distinct evidence; duplicate polls and repeat execution are idempotent', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nightguard-suite-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = {
      ...config('fixture'),
      state: dir,
      runs: join(dir, 'runs'),
      git: join(dir, 'repo.git'),
    },
    s = new Store(cfg);
  t.after(() => s.close());
  const inputs = await prepareFixtures(cfg);
  for (const j of inputs) {
    assert.ok(s.discover(j));
    assert.equal(s.discover(j), false);
    await runJob(s, j.id);
  }
  assert.deepEqual(
    inputs.map((j) => s.get(j.id).outcome),
    ['verified', 'verified', 'blocked', 'escalated'],
  );
  for (const [i, j] of inputs.entries()) {
    const cert = JSON.parse(s.read(j.id, 'certificate.json'));
    assert.equal(cert.baseline.sha, j.baseSha);
    assert.equal(cert.mode, 'fixture');
    assert.equal(s.has(j.id, 'local-draft.json'), i < 2);
    if (i < 3) {
      assert.equal(cert.checks.suite, 'passed');
      assert.equal(cert.gate.sha, cert.candidateSha);
    }
    if (i === 3) {
      assert.equal(cert.attempt, 2);
      assert.match(cert.reason, /Protected path/);
    }
  }
  const count = s.events().length;
  await runJob(s, inputs[0].id);
  assert.equal(s.events().length, count);
  writeFileSync(join(cfg.runs, inputs[0].id, 'baseline.log'), 'tampered');
  assert.throws(() => s.read(inputs[0].id, 'baseline.log'), /integrity/);
});
test('two processes cannot claim the worker lock', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-lock-'));
  const s = new Store({ ...config('fixture'), state: dir });
  const unlock = s.lock();
  assert.throws(() => s.lock(), /Another worker/);
  unlock();
  s.lock()();
  s.close();
  rmSync(dir, { recursive: true });
});
test('evidence records accept only the supported job IDs and artifact names', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-artifacts-'));
  const s = new Store({ ...config('fixture'), state: dir, runs: join(dir, 'runs') });
  t.after(() => {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const id = 'ng-aabbcc112233';
  s.artifact(id, 'test-output_1.log', 'six passing tests');
  assert.equal(s.read(id, 'test-output_1.log'), 'six passing tests');
  assert.throws(() => s.artifact('unknown job', 'test.log', ''), /job ID/);
  for (const name of ['', '.hidden', 'two words', 'a'.repeat(129)]) {
    assert.throws(() => s.artifact(id, name, ''), /artifact filename/);
  }
});
test('log redaction preserves context around credential fields', () => {
  assert.equal(
    redact('user=sample access_token="demo token"; mode=live api-key=sample&next=ok'),
    'user=sample access_token="[REDACTED]"; mode=live api-key=[REDACTED]&next=ok',
  );
  assert.equal(
    redact('remote=https://sample:example@host.invalid/path next=https://host.invalid/path'),
    'remote=https://[REDACTED]@host.invalid/path next=https://host.invalid/path',
  );
  assert.equal(redact('Authorization: Basic sample-01=='), 'Authorization: Basic [REDACTED]');
  assert.equal(redact("secret='example value'"), "secret='[REDACTED]'");
  assert.equal(redact('token=\nstatus=complete'), 'token=\nstatus=complete');
});
test('runtime masks credential values and bearer tokens', () => {
  process.env.NIGHTGUARD_TEST_SECRET = 'fake-value-for-tests';
  try {
    assert.equal(
      redact('Authorization: Bearer sample-value\nkey=fake-value-for-tests'),
      'Authorization: Bearer [REDACTED]\nkey=[REDACTED]',
    );
  } finally {
    delete process.env.NIGHTGUARD_TEST_SECRET;
  }
});
test('pure module policy accepts sample implementations and rejects ambient globals', () => {
  inspectModule('lookup', readFileSync(join(ROOT, 'sample-app/src/lookup.ts'), 'utf8'));
  assert.throws(
    () =>
      inspectModule(
        'pages',
        'export function pageCount(total:number,size:number){return Date.now();}',
      ),
    /rejected/,
  );
});
test('both pull-the-plug drills resume the previous Omega checkpoint', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-drill-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const p of ['before-repair', 'after-draft'] as const) {
    const { summary } = await drill(dir, p);
    assert.equal(summary.recoveries, 1);
  }
});
