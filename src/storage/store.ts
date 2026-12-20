import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { type Job, type Config, now } from '../config.ts';
import { atomic, hash, redact } from '../safety/runtime.ts';
function artifactPath(root: string, id: string, name: string): string {
  if (typeof id !== 'string' || !/^ng-[a-f0-9]{12}$/.test(id)) {
    throw new Error('Invalid job ID: expected ng- followed by 12 lowercase hex characters');
  }
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name)) {
    throw new Error('Invalid artifact filename');
  }
  const job = resolve(root, id);
  const file = resolve(job, name);
  if (dirname(file) !== job) {
    throw new Error('Artifact path escapes the job directory');
  }
  return file;
}

export class Store {
  cfg: Config;
  db: DatabaseSync;
  constructor(cfg: Config) {
    this.cfg = cfg;
    mkdirSync(cfg.state, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(cfg.state, 'shift.sqlite'));
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT);
      CREATE TABLE IF NOT EXISTS skipped(key TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, job TEXT, stage TEXT, message TEXT, at TEXT);
      CREATE TABLE IF NOT EXISTS checkpoints(job TEXT PRIMARY KEY, data TEXT);
      CREATE TABLE IF NOT EXISTS effects(key TEXT PRIMARY KEY, status TEXT, ref TEXT);
      CREATE TABLE IF NOT EXISTS artifacts(job TEXT, name TEXT, digest TEXT, at TEXT, PRIMARY KEY(job,name));
      CREATE TABLE IF NOT EXISTS shifts(id TEXT PRIMARY KEY, data TEXT);`);
    if (cfg.repo) {
      this.db.prepare("INSERT OR IGNORE INTO metadata VALUES ('repository',?)").run(cfg.repo);
      if (
        this.db.prepare("SELECT value FROM metadata WHERE key='repository'").get()?.value !==
        cfg.repo
      ) {
        this.db.close();
        throw Error('This state directory belongs to another repository');
      }
    }
  }
  skipped(key: string, why: string) {
    if (this.db.prepare('INSERT OR IGNORE INTO skipped VALUES (?)').run(key).changes)
      this.event('shift', 'SKIPPED', why);
  }
  lock() {
    const lock = new DatabaseSync(join(this.cfg.state, 'worker.lock.sqlite'));
    try {
      lock.exec('BEGIN EXCLUSIVE');
    } catch {
      lock.close();
      throw Error('Another worker owns this shift');
    }
    return () => lock.close();
  }
  discover(job: Job) {
    const added = this.db
      .prepare('INSERT OR IGNORE INTO jobs VALUES (?,?)')
      .run(job.id, JSON.stringify(job)).changes;
    if (added) this.event(job.id, 'DISCOVERED', 'Failed run queued at ' + job.baseSha.slice(0, 8));
    return !!added;
  }
  get(id: string): Job {
    const record = this.db.prepare('SELECT data FROM jobs WHERE id=?').get(id);
    if (!record) throw Error('Unknown job');
    return JSON.parse(String(record.data));
  }
  list(): Job[] {
    return this.db
      .prepare('SELECT data FROM jobs ORDER BY rowid DESC')
      .all()
      .map((r) => JSON.parse(String(r.data)));
  }
  save(job: Job) {
    job.updated = now();
    this.db.prepare('UPDATE jobs SET data=? WHERE id=?').run(JSON.stringify(job), job.id);
  }
  event(id: string, stage: string, message: string) {
    this.db
      .prepare('INSERT INTO events(job,stage,message,at) VALUES (?,?,?,?)')
      .run(id, stage, redact(message).slice(0, 2048), now());
  }
  stage(job: Job, stage: string, message: string) {
    job.stage = stage;
    this.save(job);
    this.event(job.id, stage, message);
  }
  events(id?: string) {
    return id
      ? this.db.prepare('SELECT * FROM events WHERE job=? ORDER BY seq').all(id)
      : this.db.prepare('SELECT * FROM events ORDER BY seq DESC LIMIT 100').all();
  }
  saveCheckpoint(id: string, data: unknown) {
    this.db
      .prepare('INSERT OR REPLACE INTO checkpoints VALUES (?,?)')
      .run(id, JSON.stringify(data));
  }
  checkpoint(id: string) {
    const r = this.db.prepare('SELECT data FROM checkpoints WHERE job=?').get(id);
    return r ? JSON.parse(String(r.data)) : undefined;
  }
  effect(key: string, status: string, ref: string) {
    this.db.prepare('INSERT OR REPLACE INTO effects VALUES (?,?,?)').run(key, status, ref);
  }
  artifact(id: string, name: string, body: string) {
    const clean = redact(body),
      path = artifactPath(this.cfg.runs, id, name);
    atomic(path, clean);
    this.db
      .prepare('INSERT OR REPLACE INTO artifacts VALUES (?,?,?,?)')
      .run(id, name, hash(clean), now());
    return name;
  }
  json(id: string, name: string, body: unknown) {
    return this.artifact(id, name, JSON.stringify(body, null, 2) + '\n');
  }
  artifacts(id: string) {
    return this.db
      .prepare('SELECT name,digest,at FROM artifacts WHERE job=? ORDER BY at,name')
      .all(id);
  }
  read(id: string, name: string) {
    const r = this.db.prepare('SELECT digest FROM artifacts WHERE job=? AND name=?').get(id, name);
    if (!r) throw Error('Unknown artifact');
    const body = readFileSync(artifactPath(this.cfg.runs, id, name), 'utf8');
    if (hash(body) !== r.digest) throw Error('Artifact integrity check failed');
    return body;
  }
  has(id: string, name: string) {
    return !!this.db.prepare('SELECT 1 FROM artifacts WHERE job=? AND name=?').get(id, name);
  }
  shift(s: Shift) {
    this.db
      .prepare('INSERT OR REPLACE INTO shifts(id,data) VALUES (?,?)')
      .run(s.id, JSON.stringify(s));
  }
  shifts(): Shift[] {
    return this.db
      .prepare('SELECT data FROM shifts ORDER BY id DESC')
      .all()
      .map((r) => JSON.parse(String(r.data)));
  }
  close() {
    this.db.close();
  }
}
export interface Shift {
  id: string;
  start: string;
  last: string;
  end?: string;
  polls: number;
  errors: number;
  interrupted?: boolean;
  maxHeartbeatGapMs?: number;
  elapsedMs: number;
}
export function safeId(repo: string, runId: string, sha: string) {
  return 'ng-' + hash([repo, runId, sha].join('|')).slice(0, 12);
}
