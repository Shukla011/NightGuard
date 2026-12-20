import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { TextDecoder } from 'node:util';

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const CLOCK_TOLERANCE_MS = 2_000;
const LOCAL_HEARTBEAT_LIMIT_MS = 120_000;
const MAX_SUMMARY_BYTES = 1024 * 1024;
const MAX_EVENTS_BYTES = 32 * 1024 * 1024;
const MAX_EVENT_LINE_BYTES = 256 * 1024;
const VERIFIED_MESSAGE = 'Handover recorded · verified';

class EvidenceError extends Error {}

function requireEvidence(condition: boolean, message: string): asserts condition {
  if (!condition) throw new EvidenceError(message);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function object(value: unknown, field: string): Record<string, unknown> {
  requireEvidence(isObject(value), `${field} must be an object`);
  return value;
}

function string(value: unknown, field: string): string {
  requireEvidence(typeof value === 'string', `${field} must be a string`);
  return value;
}

function integer(value: unknown, field: string): number {
  requireEvidence(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0,
    `${field} must be a nonnegative safe integer`,
  );
  return value;
}

function timestamp(value: unknown, field: string): number {
  const text = string(value, field);
  const ms = Date.parse(text);
  requireEvidence(
    Number.isFinite(ms) && new Date(ms).toISOString() === text,
    `${field} must be a canonical UTC ISO timestamp`,
  );
  return ms;
}

function parseJson(text: string, location: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    throw new EvidenceError(`Invalid JSON in ${location}`);
  }
}

// Open before checking the file type and size. Memory use stays within the configured limit.
function readText(folder: string, name: string, limit: number): string {
  let fd: number | undefined;
  try {
    fd = openSync(
      join(folder, name),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    const stat = fstatSync(fd);
    requireEvidence(stat.isFile(), `${name} must be a regular file`);
    requireEvidence(stat.size <= limit, `${name} exceeds the ${limit}-byte limit`);

    requireEvidence(stat.size > 0, `${name} is empty`);
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      requireEvidence(count > 0, `${name} changed while being read`);
      offset += count;
    }
    requireEvidence(fstatSync(fd).size === bytes.length, `${name} changed while being read`);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new EvidenceError(`${name} is not valid UTF-8`);
    }
  } catch (error: unknown) {
    if (error instanceof EvidenceError) throw error;
    throw new EvidenceError(`Cannot read ${name}`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function readSummary(folder: string) {
  const data = object(
    parseJson(readText(folder, 'summary.json', MAX_SUMMARY_BYTES), 'summary.json'),
    'summary.json',
  );
  requireEvidence(data.mode === 'live', 'summary.mode must be live');
  const shift = object(data.shift, 'summary.shift');
  const counts = object(data.counts, 'summary.counts');
  const id = string(shift.id, 'shift.id');
  requireEvidence(id.trim().length > 0, 'shift.id must not be empty');
  requireEvidence(shift.end !== undefined && shift.end !== null, 'Incomplete shift: missing end');

  const start = timestamp(shift.start, 'shift.start');
  const last = timestamp(shift.last, 'shift.last');
  const end = timestamp(shift.end, 'shift.end');
  requireEvidence(start <= last && last <= end, 'Expected shift.start <= shift.last <= shift.end');
  requireEvidence(
    Number.isSafeInteger(end - start),
    'Wall elapsed time exceeds safe integer range',
  );
  requireEvidence(typeof shift.interrupted === 'boolean', 'shift.interrupted must be a boolean');

  return {
    id,
    start,
    last,
    end,
    elapsedMs: integer(shift.elapsedMs, 'shift.elapsedMs'),
    polls: integer(shift.polls, 'shift.polls'),
    errors: integer(shift.errors, 'shift.errors'),
    interrupted: shift.interrupted,
    maxHeartbeatGapMs: integer(shift.maxHeartbeatGapMs, 'shift.maxHeartbeatGapMs'),
    verified: integer(counts.verified, 'counts.verified'),
  };
}

// Begin at the shift boundary and close at the other boundary so that
// silence before the first event or after the last cannot disappear.
class Spacing {
  count = 0;
  maximumMs = 0;
  previous: number;

  constructor(start: number) {
    this.previous = start;
  }

  observe(at: number): void {
    this.maximumMs = Math.max(this.maximumMs, at - this.previous);
    this.previous = at;
    this.count++;
  }

  through(end: number): number {
    return Math.max(this.maximumMs, end - this.previous);
  }
}

function readEvents(folder: string, start: number, end: number) {
  const text = readText(folder, 'events.jsonl', MAX_EVENTS_BYTES);
  const polls = new Spacing(start);
  const heartbeats = new Spacing(start);
  const verifiedJobs = new Set<string>();
  let failures = 0;
  let previousSeq: number | undefined;
  let previousAt = start;
  let lineNumber = 0;
  let offset = 0;

  while (offset < text.length) {
    const newline = text.indexOf('\n', offset);
    const stop = newline === -1 ? text.length : newline;
    const line = text.slice(offset, stop);
    offset = stop + 1;
    lineNumber++;
    const location = `events.jsonl:${lineNumber}`;
    requireEvidence(Buffer.byteLength(line) <= MAX_EVENT_LINE_BYTES, `${location}: line too long`);
    requireEvidence(line.trim().length > 0, `${location}: empty event`);

    const event = object(parseJson(line, location), location);
    const seq = integer(event.seq, `${location}.seq`);
    requireEvidence(seq > 0, `${location}: seq must be positive`);
    if (previousSeq !== undefined) {
      requireEvidence(seq > previousSeq, `${location}: seq must increase`);
      requireEvidence(seq === previousSeq + 1, `${location}: missing event sequence`);
    }
    const at = timestamp(event.at, `${location}.at`);
    requireEvidence(at >= start && at <= end, `${location}: timestamp outside shift`);
    requireEvidence(at >= previousAt, `${location}: timestamps out of order`);
    const job = string(event.job, `${location}.job`);
    const stage = string(event.stage, `${location}.stage`);
    const message = string(event.message, `${location}.message`);
    previousSeq = seq;
    previousAt = at;

    if (job === 'shift') {
      if (stage === 'POLL') polls.observe(at);
      if (stage === 'HEARTBEAT') heartbeats.observe(at);
      if (stage === 'POLL_FAILED') failures++;
    }
    if (job !== 'shift' && stage === 'REPORTED' && message === VERIFIED_MESSAGE) {
      requireEvidence(job.trim().length > 0, `${location}: missing verified job ID`);
      verifiedJobs.add(job);
    }
  }

  requireEvidence(lineNumber > 0, 'events.jsonl contains no events');
  return {
    polls: polls.count,
    pollFailures: failures,
    heartbeats: heartbeats.count,
    maxHeartbeatGapMs: heartbeats.through(end),
    maxPollStartSpacingMs: polls.through(end),
    verified: verifiedJobs.size,
  };
}

function verify(folder: string) {
  const shift = readSummary(folder);
  const observed = readEvents(folder, shift.start, shift.end);
  const wallElapsedMs = shift.end - shift.start;
  const clockDifferenceMs = Math.abs(wallElapsedMs - shift.elapsedMs);
  const durationMet = wallElapsedMs >= SIX_HOURS_MS && shift.elapsedMs >= SIX_HOURS_MS;
  const clocksAgree = clockDifferenceMs <= CLOCK_TOLERANCE_MS;
  const heartbeatCoverage = observed.heartbeats > 0;
  const localContinuity =
    heartbeatCoverage && observed.maxHeartbeatGapMs <= LOCAL_HEARTBEAT_LIMIT_MS;
  const issues: string[] = [];

  if (shift.interrupted) issues.push('Shift was interrupted');
  if (!durationMet) issues.push('Both clocks must reach six hours');
  if (!clocksAgree) issues.push('Wall and recorded elapsed times differ by more than 2 seconds');
  if (observed.polls !== shift.polls) issues.push('Poll count does not match shift.polls');
  if (observed.pollFailures !== shift.errors)
    issues.push('Poll failure count does not match shift.errors');
  if (observed.verified !== shift.verified)
    issues.push('Verified job count does not match counts.verified');

  // POLL records a poll start. A failed attempt is not a successful poll,
  // but a reconciled failure does not invalidate other successful attempts.
  const successfulPolls = observed.polls - observed.pollFailures;
  if (successfulPolls < 0) issues.push('More poll failures than poll starts');
  if (successfulPolls <= 0) issues.push('No successful poll evidenced');
  if (!heartbeatCoverage) {
    issues.push('No shift heartbeats observed');
  } else if (!localContinuity) {
    issues.push('Logged heartbeat gap exceeds the local two-minute limit');
  }

  // The internal five-second sampler and the minute-scale event log are
  // different measurements. Their maxima are not expected to be equal.
  // Poll spacing is descriptive: job processing can extend the interval.
  return {
    shiftId: shift.id,
    startUtc: new Date(shift.start).toISOString(),
    endUtc: new Date(shift.end).toISOString(),
    wallElapsedMs,
    recordedElapsedMs: shift.elapsedMs,
    clockDifferenceMs,
    clocksAgree,
    sixHourDurationMet: durationMet,
    polls: observed.polls,
    pollFailures: observed.pollFailures,
    successfulPolls: successfulPolls >= 0 ? successfulPolls : null,
    maxPollStartSpacingMs: observed.maxPollStartSpacingMs,
    heartbeats: observed.heartbeats,
    maxHeartbeatGapMs: observed.maxHeartbeatGapMs,
    recordedInternalMaxHeartbeatGapMs: shift.maxHeartbeatGapMs,
    localContinuity: {
      limitMs: LOCAL_HEARTBEAT_LIMIT_MS,
      passed: localContinuity,
    },
    verifiedRepairs: observed.verified,
    localSixHourObservationPassed: issues.length === 0,
    issues,
    limitation: 'Measures supplied evidence only; cannot authenticate authorship.',
  };
}

function main(): void {
  try {
    const folder = process.argv[2];
    if (process.argv.length !== 3 || folder === undefined || folder.trim() === '') {
      throw new EvidenceError('Usage: node scripts/verify-shift.ts PATH_TO_SHIFT_FOLDER');
    }
    const result = verify(folder);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.localSixHourObservationPassed) process.exitCode = 1;
  } catch (error: unknown) {
    const message =
      error instanceof EvidenceError ? error.message : 'Unable to read shift evidence';
    process.stdout.write(
      `${JSON.stringify({ localSixHourObservationPassed: false, error: message })}\n`,
    );
    process.exitCode = 1;
  }
}

main();
