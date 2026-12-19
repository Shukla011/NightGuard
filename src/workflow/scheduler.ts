import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { now, type Config } from '../config.ts';
import { Store, type Shift } from '../storage/store.ts';
import { prepareFixtures } from '../agents/fixtures.ts';
import { atomic, redact } from '../safety/runtime.ts';
import { pollGitHub } from '../integrations/github.ts';
import { report, morningMarkdown } from '../reporting/report.ts';
import { runJob } from './graph.ts';
export async function shift(cfg: Config, hours: number, one = false) {
  const store = new Store(cfg),
    unlock = store.lock();
  const start = performance.now();
  let stopping = false;
  const halt = () => {
    stopping = true;
  };
  process.once('SIGTERM', halt);
  process.once('SIGINT', halt);
  const latest = store.shifts()[0];
  if (latest && !latest.end) {
    latest.interrupted = true;
    latest.end = latest.last;
    store.shift(latest);
  }
  if (
    cfg.mode === 'fixture' &&
    !one &&
    store.list().length === 4 &&
    store.list().every((j) => j.stage === 'REPORTED')
  ) {
    console.log('Existing rehearsal evidence: ' + cfg.runs);
    unlock();
    store.close();
    return;
  }
  const time = now();
  const session: Shift = {
    id: time + '-' + randomUUID().slice(0, 8),
    start: time,
    last: time,
    polls: 0,
    errors: 0,
    elapsedMs: 0,
  };
  let lastSample = Date.now(),
    lastLogged = lastSample;
  const heartbeat = () => {
    const current = Date.now();
    session.maxHeartbeatGapMs = Math.max(session.maxHeartbeatGapMs || 0, current - lastSample);
    lastSample = current;
    if (current - lastLogged >= 60000) {
      store.event(
        'shift',
        'HEARTBEAT',
        'Worker active; polls ' + session.polls + ', poll errors ' + session.errors,
      );
      lastLogged = current;
    }
    session.last = now();
    session.elapsedMs = Math.round(performance.now() - start);
    store.shift(session);
  };
  heartbeat();
  const timer = setInterval(heartbeat, 5000);
  try {
    do {
      session.polls++;
      store.event('shift', 'POLL', 'Checking ' + cfg.repo + ' for failed sample CI runs');
      heartbeat();
      try {
        if (cfg.mode === 'fixture') {
          for (const j of await prepareFixtures(cfg)) store.discover(j);
        } else await pollGitHub(cfg, store);
      } catch (e) {
        session.errors++;
        store.event('shift', 'POLL_FAILED', redact((e as Error).message));
        if (!hours) throw e;
      }
      const pending = store
        .list()
        .reverse()
        .filter((j) => j.stage !== 'REPORTED');
      for (const job of one ? pending.slice(0, 1) : pending) {
        if (stopping) break;
        await runJob(store, job.id);
        console.log(job.id, store.get(job.id).outcome);
      }
      heartbeat();
      if (!hours || stopping) break;
      const until = Math.min(start + hours * 3600000, performance.now() + cfg.poll);
      while (!stopping && performance.now() < until)
        await delay(Math.min(1000, until - performance.now()));
    } while (!stopping && performance.now() - start < hours * 3600000);
  } finally {
    clearInterval(timer);
    process.off('SIGTERM', halt);
    process.off('SIGINT', halt);
    heartbeat();
    session.end = session.last;
    session.interrupted = stopping;
    store.shift(session);
    const r = report(store),
      folder = join(cfg.runs, 'shifts', session.id.replaceAll(':', '-'));
    atomic(join(folder, 'morning-report.md'), morningMarkdown(r));
    atomic(join(folder, 'summary.json'), JSON.stringify(r, null, 2));
    const events = store.db
      .prepare('SELECT * FROM events WHERE at>=? AND at<=? ORDER BY seq')
      .all(session.start, session.end);
    atomic(join(folder, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    console.log('Shift evidence: ' + folder);
    unlock();
    store.close();
  }
}
