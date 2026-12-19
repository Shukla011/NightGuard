import { type Store } from '../storage/store.ts';
import { type Job } from '../config.ts';
export function inspection(s: Store, j: Job) {
  const read = (n: string) => (s.has(j.id, n) ? JSON.parse(s.read(j.id, n)) : null);
  return {
    jobId: j.id,
    mode: j.mode,
    repo: j.repo,
    title: j.title,
    runId: j.runId,
    runUrl: j.url,
    baseSha: j.baseSha,
    candidateSha: j.candidate ?? null,
    baseline: read('diagnosis.json'),
    checks: read('checks.json'),
    gate: read('gate.json'),
    attempt: j.attempt,
    policyVersion: s.cfg.policy,
    reason: j.reason || null,
    patch: read('proposal-' + j.attempt + '.json')?.rationale ?? null,
    outcome: j.outcome || j.stage,
    review: j.pr || 'Awaiting human review',
    created: j.created,
    artifacts: s
      .artifacts(j.id)
      .filter((a) => !String(a.name).startsWith('certificate'))
      .map((a) => ({ name: a.name, sha256: a.digest })),
  };
}
export function certificateMarkdown(c: ReturnType<typeof inspection>) {
  const details = [
    ['Environment', c.mode],
    ['Run', c.runUrl || 'Local fixture ' + c.runId],
    ['Baseline', c.baseSha],
    ['Candidate', c.candidateSha || 'Unavailable'],
    ['Regression before', c.baseline?.baseline || 'Unavailable'],
    ['Regression after', c.checks?.regression || 'Unavailable'],
    ['Full suite', c.checks?.suite || 'Unavailable'],
    ['Policy', c.checks?.policy || 'No passing verdict'],
    ['Quality gate', c.gate ? c.gate.provider + ' / ' + c.gate.status : 'Unavailable'],
    ['Analysis', c.gate?.analysis || '—'],
    ['Scanner link', c.gate?.url || '—'],
    ['Disposition', c.outcome],
    ['Review', c.review],
  ];
  return [
    '# Proof of fix · ' + c.jobId,
    '',
    '| Evidence | Result |',
    '| --- | --- |',
    ...details.map(([k, v]) => '| ' + k + ' | ' + v + ' |'),
    '',
    c.reason || c.patch || 'Review the evidence before merging.',
    '',
    '## Artifact digests',
    '',
    ...c.artifacts.map((a) => '- ' + a.name + ' · ' + a.sha256),
    '',
  ].join('\n');
}
export function report(s: Store) {
  const shift = s.shifts()[0];
  const all = s.list();
  const jobs = shift
    ? all.filter((j) => j.updated >= shift.start && (!shift.end || j.updated <= shift.end))
    : all;
  const events = shift
    ? s.db
        .prepare('SELECT * FROM events WHERE at>=? AND at<=? ORDER BY seq')
        .all(shift.start, shift.end || new Date().toISOString())
    : s.events();
  return {
    mode: s.cfg.mode,
    shift: shift ?? null,
    counts: {
      discovered: events.filter((e) => e.stage === 'DISCOVERED').length,
      skipped: events.filter((e) => e.stage === 'SKIPPED').length,
      processed: jobs.filter((j) => j.outcome).length,
      verified: jobs.filter((j) => j.outcome === 'verified').length,
      blocked: jobs.filter((j) => j.outcome === 'blocked').length,
      escalated: jobs.filter((j) => j.outcome === 'escalated').length,
      failed: jobs.filter((j) => j.outcome === 'failed').length,
      rejected: events.filter((e) => e.stage === 'PATCH_REJECTED').length,
      recoveries: events.filter((e) => e.stage === 'RESUMED').length,
    },
    drafts: jobs.filter((j) => j.pr).map((j) => ({ job: j.id, ref: j.pr })),
    actions: jobs.map((j) => ({
      job: j.id,
      title: j.title,
      action:
        j.reason || (j.pr ? 'Review the draft and its certificate' : 'Inspect the pending work'),
    })),
    modelCost: null,
    durationMs: shift?.elapsedMs || 0,
    jobs: jobs.map((j) => j.id),
  };
}
export function morningMarkdown(r: ReturnType<typeof report>) {
  return [
    '# NightGuard morning handover',
    '',
    r.mode === 'fixture' ? 'Controlled local rehearsal' : 'Live GitHub shift',
    '',
    'Shift opened ' + (r.shift?.start || '—') + ' · last observation ' + (r.shift?.last || '—'),
    '',
    'Longest heartbeat gap ' + Math.round((r.shift?.maxHeartbeatGapMs || 0) / 1000) + ' seconds.',
    '',
    'Observed runtime ' +
      Math.floor(r.durationMs / 1000) +
      ' seconds · polls ' +
      (r.shift?.polls || 0) +
      ' · poll errors ' +
      (r.shift?.errors || 0),
    '',
    ...Object.entries(r.counts).map(([k, v]) => '- ' + k + ': ' + v),
    '',
    '## Maintainer actions',
    '',
    ...r.actions.map((a) => '- ' + a.job + ' · ' + a.title + ' — ' + a.action),
    '',
    '## Drafts',
    '',
    ...r.drafts.map((d) => '- ' + d.job + ' · ' + d.ref),
    '',
    'Model cost: unreported.',
    '',
  ].join('\n');
}
