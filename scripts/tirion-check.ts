import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, config, now } from '../src/config.ts';
import { Store } from '../src/storage/store.ts';
import { prepareFixtures } from '../src/agents/fixtures.ts';
import { detective } from '../src/agents/roles.ts';
import { propose } from '../src/integrations/tirion.ts';
import { makeCandidate, policyAtCommit, runTests } from '../src/safety/worktree.ts';
import { atomic } from '../src/safety/runtime.ts';
// Preflight with a controlled baseline and the real provider and container.
// This command has no cloud-scan or publication stage.
const root = join(ROOT, 'runs', 'provider-checks');
mkdirSync(root, { recursive: true });
const dir = mkdtempSync(join(root, 'tirion-'));
const cfg = {
  ...config('fixture'),
  state: join(dir, 'state'),
  runs: join(dir, 'records'),
  git: join(dir, 'state/repo.git'),
};
const store = new Store(cfg);
try {
  const [j] = await prepareFixtures(cfg);
  store.discover(j);
  const liveTools = { ...cfg, mode: 'live' as const };
  const checks = new Store(liveTools);
  try {
    j.started = now();
    j.attempt = 1;
    const deadline = Date.now() + 180000;
    store.artifact(
      j.id,
      'ci.log',
      'Controlled local reproduction of the missing-account fixture; GitHub discovery is outside this preflight.',
    );
    await detective(checks, j);
    assert.equal(j.target, 'lookup');
    const patch = await propose(liveTools, j, store, deadline);
    const candidate = await makeCandidate(liveTools, j, patch);
    j.candidate = candidate.sha;
    await policyAtCommit(liveTools, j);
    store.artifact(j.id, 'tirion.diff', candidate.patch);
    const after = await runTests(liveTools, j, candidate.sha, 'suite', deadline);
    store.artifact(j.id, 'suite-after.log', after.stdout + '\n' + after.stderr);
    assert.equal(after.code, 0);
    assert.match(after.stdout, /^# pass 6$/m);
    const receipt = {
      kind: 'controlled provider integration check',
      started: j.started,
      finished: now(),
      patchProvider: 'Tirion',
      sandbox: 'Docker (network disabled)',
      baseSha: j.baseSha,
      candidateSha: candidate.sha,
      baseline: '5 passed, 1 failed',
      after: '6 passed',
      patch: candidate.patch,
      qualityGate: 'not run',
      pullRequest: null,
    };
    atomic(join(dir, 'receipt.json'), JSON.stringify(receipt, null, 2));
    console.log('Tirion repair passed all six Docker tests. Receipt: ' + join(dir, 'receipt.json'));
  } finally {
    checks.close();
  }
} finally {
  store.close();
}
