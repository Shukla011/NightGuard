type Evidence = Record<string, unknown>;

const SHA_PATTERN = /^[0-9a-f]{40}$/;
const POLICY_VERSION = 'sample-service/v1';

function requireObject(value: unknown, field: string): Evidence {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${field} must be a non-null object`);
  }
  return value as Evidence;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${field} must be a string`);
  }
  return value;
}

function requireNonemptyString(value: unknown, field: string): string {
  const text = requireString(value, field);
  if (text.trim().length === 0) {
    throw new Error(`${field} must be nonempty`);
  }
  return text;
}

function requireSha(value: unknown, field: string): string {
  const sha = requireString(value, field);
  if (sha.length !== 40 || !SHA_PATTERN.test(sha)) {
    throw new Error(`${field} must be a lowercase 40-character hexadecimal SHA`);
  }
  return sha;
}

function requireEqual(
  actual: unknown,
  expected: string | number,
  field: string,
): void {
  if (actual !== expected) {
    throw new Error(`${field} must equal ${JSON.stringify(expected)}`);
  }
}

function verifyDashboardUrl(value: unknown, expectedProject: string): void {
  const raw = requireNonemptyString(value, 'gate.url');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('gate.url must be a valid absolute URL');
  }

  if (
    url.origin !== 'https://sonarcloud.io' ||
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/dashboard'
  ) {
    throw new Error('gate.url must point to the SonarQube Cloud dashboard at https://sonarcloud.io/dashboard');
  }

  const ids = url.searchParams.getAll('id');
  if (ids.length !== 1 || ids[0] !== expectedProject) {
    throw new Error('gate.url must contain exactly one id matching expectedProject');
  }
}

function verifyGate(
  gate: Evidence,
  mode: 'live' | 'fixture',
  candidateSha: string,
  expectedProject: string,
): void {
  requireEqual(gate.sha, candidateSha, 'gate.sha');
  requireEqual(gate.status, 'OK', 'gate.status');

  if (mode === 'fixture') {
    requireEqual(gate.provider, 'Fixture gate', 'gate.provider');
    for (const field of ['task', 'analysis', 'project', 'url'] as const) {
      if (field in gate) {
        requireString(gate[field], `gate.${field}`);
      }
    }
    return;
  }

  requireEqual(gate.provider, 'SonarQube Cloud', 'gate.provider');
  requireNonemptyString(gate.task, 'gate.task');
  requireNonemptyString(gate.analysis, 'gate.analysis');
  requireNonemptyString(expectedProject, 'expectedProject');
  requireEqual(gate.project, expectedProject, 'gate.project');
  verifyDashboardUrl(gate.url, expectedProject);
}

export function verifyPublication(input: unknown): void {
  const evidence = requireObject(input, 'input');
  const { mode, target, attempt } = evidence;

  if (mode !== 'live' && mode !== 'fixture') {
    throw new Error('mode must be live or fixture');
  }
  if (target !== 'lookup' && target !== 'pages' && target !== 'label') {
    throw new Error('target must be lookup, pages or label');
  }
  if (
    typeof attempt !== 'number' ||
    !Number.isInteger(attempt) ||
    attempt < 1 ||
    attempt > 3
  ) {
    throw new Error('attempt must be an integer from 1 through 3');
  }

  const baseSha = requireSha(evidence.baseSha, 'baseSha');
  const candidateSha = requireSha(evidence.candidateSha, 'candidateSha');
  if (baseSha === candidateSha) {
    throw new Error('candidateSha must differ from baseSha');
  }

  requireEqual(evidence.policyVersion, POLICY_VERSION, 'policyVersion');
  const expectedProject = requireString(evidence.expectedProject, 'expectedProject');
  const baseline = requireObject(evidence.baseline, 'baseline');
  const checks = requireObject(evidence.checks, 'checks');
  const gate = requireObject(evidence.gate, 'gate');

  requireEqual(baseline.sha, baseSha, 'baseline.sha');
  requireEqual(baseline.target, target, 'baseline.target');
  requireEqual(baseline.baseline, 'failed', 'baseline.baseline');
  requireEqual(
    baseline.regression,
    `sample-app/test/${target}.test.ts`,
    'baseline.regression',
  );

  requireEqual(checks.sha, candidateSha, 'checks.sha');
  requireEqual(checks.policy, POLICY_VERSION, 'checks.policy');
  requireEqual(checks.path, `sample-app/src/${target}.ts`, 'checks.path');
  requireEqual(checks.attempt, attempt, 'checks.attempt');
  requireEqual(checks.regression, 'passed', 'checks.regression');
  requireEqual(checks.suite, 'passed', 'checks.suite');
  requireEqual(checks.testCount, 6, 'checks.testCount');

  verifyGate(gate, mode, candidateSha, expectedProject);
}
