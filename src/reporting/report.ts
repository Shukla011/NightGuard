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
function recordedModelUsage(s: Store, start: string, end: string) {
  const rows = s.db
    .prepare(
      "SELECT job, name FROM artifacts WHERE name GLOB 'tirion-[1-3].json' AND at BETWEEN ? AND ?",
    )
    .all(start, end);
  if (!rows.length) return null;
  let inputTokens = 0,
    outputTokens = 0,
    estimatedMicros = 0,
    pricedSessions = 0;
  for (const { job, name } of rows) {
    const session = JSON.parse(s.read(String(job), String(name))).usage?.session;
    if (
      ![session?.input_tokens, session?.output_tokens].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      )
    )
      return null;
    inputTokens += session.input_tokens;
    outputTokens += session.output_tokens;
    if (Number.isSafeInteger(session.estimated_usd_micros) && session.estimated_usd_micros >= 0) {
      pricedSessions++;
      estimatedMicros += session.estimated_usd_micros;
    }
  }
  return {
    sessions: rows.length,
    inputTokens,
    outputTokens,
    estimatedUsd: pricedSessions === rows.length ? estimatedMicros / 1_000_000 : null,
  };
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
    modelUsage: shift
      ? recordedModelUsage(s, shift.start, shift.end || new Date().toISOString())
      : null,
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
    ...(r.modelUsage
      ? [
          'Tirion recorded ' +
            r.modelUsage.sessions +
            ' model session(s), ' +
            r.modelUsage.inputTokens +
            ' input tokens and ' +
            r.modelUsage.outputTokens +
            ' output tokens.',
          ...(r.modelUsage.estimatedUsd === null
            ? []
            : [
                'Tirion estimated an equivalent usage cost of US$' +
                  r.modelUsage.estimatedUsd.toFixed(4) +
                  '.',
              ]),
        ]
      : []),
    'Actual billed cost is unavailable.',
    '',
  ].join('\n');
}
