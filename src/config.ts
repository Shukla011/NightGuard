import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const CASES = ['lookup', 'pages', 'label'] as const;
export type Case = (typeof CASES)[number];
export type Mode = 'fixture' | 'live';
export const titles: Record<Case, string> = {
  lookup: 'Missing account lookup',
  pages: 'Pagination boundary',
  label: 'Account label contract',
};
export function integer(name: string, fallback: number, min: number, max: number) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw Error(`Invalid ${name}: expected ${min}–${max}`);
  return value;
}
export function config(mode: Mode) {
  const state = resolve(process.env.STATE_DIR || join(ROOT, '.nightguard'), mode);
  const runs = resolve(process.env.RUNS_DIR || join(ROOT, 'runs'), mode);
  const localTirion = join(ROOT, '.tools/bin/tirion');
  return {
    mode,
    state,
    runs,
    repo: mode === 'fixture' ? 'nightguard/sample-service' : process.env.TARGET_REPO || '',
    attempts: integer('MAX_ATTEMPTS', 2, 1, 3),
    timeout: integer('JOB_TIMEOUT_MS', 1200000, 1000, 3600000),
    poll: integer('POLL_INTERVAL_MS', 300000, 1000, 900000),
    lines: integer('MAX_DIFF_LINES', 150, 1, 300),
    scanner: process.env.SONAR_SCANNER_BIN || join(ROOT, 'node_modules/.bin/sonar-scanner-npm'),
    tirion: process.env.TIRION_BIN || (existsSync(localTirion) ? localTirion : 'tirion'),
    policy: 'sample-service/v1',
    sonarKey: process.env.SONAR_PROJECT_KEY || '',
    org: process.env.SONAR_ORGANIZATION || '',
    candidateKey: process.env.SONAR_CANDIDATE_PROJECT_KEY || process.env.SONAR_PROJECT_KEY || '',
    token: process.env.GITHUB_TOKEN || '',
    sonarToken: process.env.SONAR_TOKEN || '',
    git: join(state, 'repository.git'),
    dockerImage: process.env.TEST_IMAGE || 'node:24.12.0-bookworm-slim',
  };
}
export type Config = ReturnType<typeof config>;
export interface Job {
  id: string;
  repo: string;
  runId: string;
  baseSha: string;
  branch: string;
  mode: Mode;
  title: string;
  url: string;
  scenario?: 'repair' | 'unsafe' | 'gate';
  target?: Case;
  stage: string;
  attempt: number;
  created: string;
  updated: string;
  started?: string;
  reason?: string;
  outcome?: 'verified' | 'blocked' | 'escalated' | 'failed';
  candidate?: string;
  pr?: string;
  recoveries: number;
}
export const now = () => new Date().toISOString();
