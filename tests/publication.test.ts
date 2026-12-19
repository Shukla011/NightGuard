import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyPublication } from '../src/safety/publication.ts';
const baseSha = '1'.repeat(40),
  candidateSha = '2'.repeat(40),
  policyVersion = 'sample-service/v1';
const record = {
  mode: 'live',
  target: 'lookup',
  attempt: 1,
  baseSha,
  candidateSha,
  policyVersion,
  expectedProject: 'nightguard',
  baseline: {
    sha: baseSha,
    target: 'lookup',
    baseline: 'failed',
    regression: 'sample-app/test/lookup.test.ts',
  },
  checks: {
    sha: candidateSha,
    policy: policyVersion,
    path: 'sample-app/src/lookup.ts',
    regression: 'passed',
    suite: 'passed',
    testCount: 6,
    attempt: 1,
  },
  gate: {
    sha: candidateSha,
    status: 'OK',
    provider: 'SonarQube Cloud',
    project: 'nightguard',
    task: 'ce-1',
    analysis: 'analysis-1',
    url: 'https://sonarcloud.io/dashboard?id=nightguard',
  },
};
test('independent publication decision binds project, commit, attempt and fixture provenance', () => {
  verifyPublication(record);
  for (const invalid of [
    null,
    [],
    { ...record, attempt: 2 },
    { ...record, candidateSha: baseSha },
    { ...record, baseline: { ...record.baseline, target: 'pages' } },
    { ...record, gate: { ...record.gate, provider: 'Fixture gate' } },
    { ...record, gate: { ...record.gate, analysis: '' } },
    { ...record, gate: { ...record.gate, url: 'https://sonarcloud.io/dashboard?id=other' } },
    { ...record, checks: { ...record.checks, testCount: 5 } },
  ])
    assert.throws(() => verifyPublication(invalid));
});
