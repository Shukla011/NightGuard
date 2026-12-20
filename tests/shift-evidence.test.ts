import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from '../src/config.ts';

test('the offline evidence reader reconciles duration, heartbeats, polls and job outcomes', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'nightguard-verifier-test-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const utc = (minute: number) => new Date(Date.UTC(2000, 0, 1, 0, minute)).toISOString();
  let seq = 21;
  const event = (minute: number, job: string, stage: string, message = '') => ({
    seq: seq++,
    at: utc(minute),
    job,
    stage,
    message,
  });
  const events = [];
  for (let minute = 0; minute < 360; minute++) {
    if (minute % 5 === 0) events.push(event(minute, 'shift', 'POLL'));
    if (minute === 5) events.push(event(minute, 'shift', 'POLL_FAILED'));
    if (minute === 10)
      events.push(event(minute, 'ng-123456789abc', 'REPORTED', 'Handover recorded · verified'));
    events.push(event(minute, 'shift', 'HEARTBEAT'));
  }
  const shift = {
    id: 'unit-test',
    start: utc(0),
    last: utc(360),
    end: utc(360),
    elapsedMs: 21_600_000,
    polls: 72,
    errors: 1,
    interrupted: false,
    maxHeartbeatGapMs: 5000,
  };
  const write = (value: unknown) =>
    writeFileSync(
      join(folder, 'summary.json'),
      JSON.stringify({ mode: 'live', shift: value, counts: { verified: 1 } }),
    );
  writeFileSync(
    join(folder, 'events.jsonl'),
    events.map((e) => JSON.stringify(e)).join('\n') + '\n',
  );
  const run = () => {
    const processResult = spawnSync(
      process.execPath,
      [join(ROOT, 'scripts/verify-shift.ts'), folder],
      { encoding: 'utf8' },
    );
    return { status: processResult.status, result: JSON.parse(processResult.stdout) };
  };
  write(shift);
  const { status, result } = run();
  assert.equal(status, 0);
  assert.equal(result.successfulPolls, 71);
  assert.equal(result.verifiedRepairs, 1);
  assert.equal(result.maxPollStartSpacingMs, 300_000);
  assert.equal(result.maxHeartbeatGapMs, 60_000);
  for (const changes of [
    { elapsedMs: 20_000 },
    { errors: 0 },
    { polls: 75 },
    { interrupted: true },
    { end: null },
  ]) {
    write({ ...shift, ...changes });
    assert.equal(run().status, 1);
  }
  write(shift);
  writeFileSync(
    join(folder, 'events.jsonl'),
    events
      .filter((e) => e.seq !== 32)
      .map((e) => JSON.stringify(e))
      .join('\n'),
  );
  assert.match(run().result.error, /missing event sequence/);
});
