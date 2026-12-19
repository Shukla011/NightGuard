import { verifyPublication } from '../safety/publication.ts';
import { CASES, type Job, type Config, type Case, titles, now } from '../config.ts';
import { type Store } from '../storage/store.ts';
import { pinFailure, publish } from '../integrations/github.ts';
import { propose } from '../integrations/tirion.ts';
import { scan, type Gate } from '../integrations/sonar.ts';
import {
  checkProposal,
  atCommit,
  pathFor,
  prepare,
  makeCandidate,
  policyAtCommit,
  runTests,
  type Proposal,
} from '../safety/worktree.ts';
import { redact, type Output } from '../safety/runtime.ts';
import { inspection, certificateMarkdown } from '../reporting/report.ts';
export const expire = (j: Job, cfg: Config) => Date.parse(j.started!) + cfg.timeout;
export function budget(j: Job, cfg: Config) {
  if (Date.now() >= expire(j, cfg)) throw Error('Job deadline exhausted');
}
export function stop(
  s: Store,
  j: Job,
  outcome: 'blocked' | 'escalated' | 'failed',
  reason: string,
) {
  j.outcome = outcome;
  j.reason = redact(reason);
  s.stage(j, outcome.toUpperCase(), j.reason);
}
export function crashAt(point: string, mode: string) {
  if (
    process.env.NIGHTGUARD_DRILL === point &&
    (mode === 'fixture' || process.argv.includes('--once'))
  ) {
    process.stdout.write('CRASH DRILL ' + point + '\n');
    process.kill(process.pid, 'SIGKILL');
  }
}
function result(o: Output) {
  return o.stdout + '\n' + o.stderr;
}
function passed(o: Output, count: number) {
  return (
    o.code === 0 &&
    new RegExp('^# pass ' + count + '$', 'm').test(o.stdout) &&
    /^# fail 0$/m.test(o.stdout) &&
    /^# skipped 0$/m.test(o.stdout)
  );
}
export async function sentinel(s: Store, j: Job) {
  if (j.mode === 'live') await pinFailure(s.cfg, j, s);
  s.stage(j, 'CLAIMED', 'Pinned the failed run and its repository revision');
}
export async function detective(s: Store, j: Job) {
  const cfg = s.cfg;
  await prepare(cfg, j);
  s.stage(j, 'REPRODUCING', 'Running the trusted sample contract suite on the pinned baseline');
  const o = await runTests(cfg, j, j.baseSha, 'suite', expire(j, cfg));
  s.artifact(j.id, 'baseline.log', result(o));
  const suspects = CASES.filter(
    (c) =>
      o.stdout.includes('not ok') &&
      new RegExp('not ok [0-9]+ - ' + c + ' regression:').test(o.stdout),
  );
  if (
    o.code !== 1 ||
    suspects.length !== 1 ||
    !/^# fail 1$/m.test(o.stdout) ||
    !/^# pass 5$/m.test(o.stdout)
  )
    return stop(
      s,
      j,
      'escalated',
      'Expected one reproducible contract failure. Inspect the baseline log.',
    );
  j.target = suspects[0];
  if (j.mode === 'live') {
    const ci = s.read(j.id, 'ci.log');
    if (!ci.includes(j.target + ' regression:'))
      return stop(s, j, 'escalated', 'Local reproduction does not match the failed CI log');
    j.title = titles[j.target];
  }
  const focused = await runTests(cfg, j, j.baseSha, j.target, expire(j, cfg));
  s.artifact(j.id, 'regression-before.log', result(focused));
  if (
    focused.code !== 1 ||
    !/^# fail 1$/m.test(focused.stdout) ||
    !focused.stdout.includes(j.target + ' regression:')
  )
    return stop(s, j, 'escalated', 'The focused regression did not reproduce');
  s.json(j.id, 'diagnosis.json', {
    sha: j.baseSha,
    target: j.target,
    regression: 'sample-app/test/' + j.target + '.test.ts',
    baseline: 'failed',
    observedAt: now(),
    hypothesis: titles[j.target] + ' violates the preserved regression contract',
  });
  s.stage(j, 'DIAGNOSED', 'Reproduced one failure in ' + j.target + '.test.ts');
}
export async function engineer(s: Store, j: Job, n: number) {
  if (j.outcome || j.stage === 'VERIFIED') return;
  crashAt('before-repair', j.mode);
  const name = 'proposal-' + n + '.json';
  if (s.has(j.id, name)) return;
  if (j.attempt >= n) {
    s.event(j.id, 'PATCH_REJECTED', 'Interrupted proposal consumed its reserved attempt');
    return;
  }
  j.attempt = n;
  delete j.candidate;
  s.stage(
    j,
    'PATCHING',
    j.mode === 'live'
      ? 'Requesting a bounded repair from Tirion'
      : 'Applying controlled rehearsal proposal ' + n,
  );
  try {
    const p = await propose(s.cfg, j, s, expire(j, s.cfg));
    s.json(j.id, name, p);
    if (s.read(j.id, name) !== JSON.stringify(p, null, 2) + '\n')
      throw Error('Proposal contains redacted material');
  } catch (e) {
    j.reason = redact((e as Error).message);
    s.stage(j, 'PATCH_REJECTED', j.reason);
  }
}
export async function guardian(s: Store, j: Job, n: number) {
  if (j.outcome || j.stage === 'VERIFIED') return;
  const cfg = s.cfg;
  const name = 'proposal-' + n + '.json';
  if (!s.has(j.id, name) || j.stage === 'PATCH_REJECTED') {
    if (n >= cfg.attempts) stop(s, j, 'escalated', j.reason || 'Repair attempts exhausted');
    return;
  }
  try {
    const p: Proposal = JSON.parse(s.read(j.id, name));
    checkProposal(j, p, await atCommit(cfg, j.baseSha, pathFor(j.target!)), cfg.lines);
    const candidate = await makeCandidate(cfg, j, p);
    j.candidate = candidate.sha;
    s.artifact(j.id, 'attempt-' + n + '.diff', candidate.patch);
    s.stage(j, 'VERIFYING', 'Checking allowed files and running the regression and full suite');
    await policyAtCommit(cfg, j);
    const regression = await runTests(cfg, j, candidate.sha, j.target!, expire(j, cfg));
    s.artifact(j.id, 'regression-' + n + '.log', result(regression));
    if (!passed(regression, 2)) throw Error('Candidate failed the preserved regression');
    const suite = await runTests(cfg, j, candidate.sha, 'suite', expire(j, cfg));
    s.artifact(j.id, 'suite-' + n + '.log', result(suite));
    if (!passed(suite, 6)) throw Error('Candidate failed the complete sample suite');
    const coverage = suite.stderr
      .split('end_of_record')
      .filter((record) => /^SF:src\/[a-z]+\.ts$/m.test(record))
      .map(
        (record) =>
          record
            .slice(record.indexOf('TN:'))
            .trim()
            .replace(/^SF:src\//m, 'SF:sample-app/src/') + '\nend_of_record',
      )
      .join('\n');
    if (!coverage) throw Error('Full suite did not produce candidate coverage');
    s.artifact(j.id, 'coverage-' + candidate.sha + '.lcov', coverage + '\n');
    s.json(j.id, 'checks.json', {
      sha: candidate.sha,
      policy: cfg.policy,
      path: p.path,
      regression: 'passed',
      suite: 'passed',
      testCount: 6,
      attempt: n,
      at: now(),
    });
  } catch (e) {
    j.reason = redact((e as Error).message);
    s.stage(j, 'PATCH_REJECTED', j.reason);
    if (n >= cfg.attempts) stop(s, j, 'escalated', j.reason);
    return;
  }
  let gate: Gate;
  try {
    gate = await scan(cfg, j, s, expire(j, cfg));
  } catch (e) {
    return stop(s, j, 'blocked', 'Candidate scan unavailable: ' + (e as Error).message);
  }
  s.json(j.id, 'gate.json', gate);
  if (gate.status !== 'OK' || gate.sha !== j.candidate)
    return stop(s, j, 'blocked', 'Candidate quality gate: ' + gate.status);
  delete j.reason;
  s.stage(
    j,
    'VERIFIED',
    j.mode === 'live'
      ? 'Candidate passed the SonarQube gate'
      : 'Candidate passed the controlled fixture gate',
  );
}
export async function reporter(s: Store, j: Job) {
  if (!j.outcome) {
    if (!['VERIFIED', 'PR_PENDING', 'PR_CREATED'].includes(j.stage))
      return stop(s, j, 'escalated', 'No verified candidate at handover');
    budget(j, s.cfg);
    await policyAtCommit(s.cfg, j);
    for (const name of [
      'baseline.log',
      'regression-before.log',
      'regression-' + j.attempt + '.log',
      'suite-' + j.attempt + '.log',
      'attempt-' + j.attempt + '.diff',
      'coverage-' + j.candidate + '.lcov',
    ])
      s.read(j.id, name);
    const record = inspection(s, j);
    verifyPublication({ ...record, target: j.target, expectedProject: s.cfg.candidateKey });
    s.stage(j, 'PR_PENDING', 'Reconciling the deterministic repair branch and draft');
    j.pr = await publish(s.cfg, j, s, certificateMarkdown(record));
    crashAt('after-draft', j.mode);
    s.effect(j.id + '/draft', 'confirmed', j.pr);
    s.stage(
      j,
      'PR_CREATED',
      j.mode === 'live' ? 'Draft PR recorded for human review' : 'Local draft receipt recorded',
    );
    j.outcome = 'verified';
  }
  s.json(j.id, 'certificate.json', inspection(s, j));
  s.artifact(j.id, 'certificate.md', certificateMarkdown(inspection(s, j)));
  s.stage(j, 'REPORTED', 'Handover recorded · ' + j.outcome);
}
