import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CASES, type Config, type Job } from '../config.ts';
import { atCommit, pathFor } from '../safety/worktree.ts';
import { command, git } from '../safety/runtime.ts';
import { request } from './http.ts';
import { Store } from '../storage/store.ts';
export interface Gate {
  provider: string;
  sha: string;
  status: string;
  task?: string;
  analysis?: string;
  url?: string;
  conditions?: unknown;
  project?: string;
}
const host = 'https://sonarcloud.io';
export async function scan(cfg: Config, j: Job, store: Store, deadline: number): Promise<Gate> {
  const sha = j.candidate!;
  if (cfg.mode === 'fixture')
    return { provider: 'Fixture gate', sha, status: j.scenario === 'gate' ? 'UNAVAILABLE' : 'OK' };
  const key = cfg.candidateKey,
    branch = 'nightguard-' + j.id;
  const branchMode = key === cfg.sonarKey;
  const sonar = async (path: string, params: Record<string, string>) => {
    const url = new URL(path, host);
    url.search = new URLSearchParams(params).toString();
    return (
      await request(url.href, { headers: { Authorization: 'Bearer ' + cfg.sonarToken } })
    ).json();
  };
  if (!branchMode) {
    const [main, side] = await Promise.all(
      [cfg.sonarKey, key].map((project) =>
        sonar('/api/qualitygates/get_by_project', { project, organization: cfg.org }),
      ),
    );
    if (!main.qualityGate?.id || String(main.qualityGate.id) !== String(side.qualityGate?.id))
      throw Error('Candidate and main project must use the same quality gate');
  }
  const receipt = 'sonar-task-' + sha + '.json';
  let task: string;
  if (store.has(j.id, receipt)) {
    task = JSON.parse(store.read(j.id, receipt)).task;
  } else {
    const dir = mkdtempSync(join(cfg.state, 'scan-'));
    await git(cfg.git, 'worktree', 'add', '--detach', '--no-checkout', dir, sha);
    await git(dir, 'read-tree', sha);
    const roots = ['src', 'scripts', 'web', 'sample-app/src', 'tests', 'sample-app/test'];
    const files = (await git(cfg.git, 'ls-tree', '-r', '--name-only', sha, '--', ...roots)).split(
      '\n',
    );
    if (files.length > 500) throw Error('Candidate exceeds the supported analysis scope');
    for (const file of files) {
      if (!/^[a-zA-Z0-9_./-]+$/.test(file) || file.split('/').some((x) => x.startsWith('.')))
        throw Error('Unsupported analysis path');
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), await atCommit(cfg, sha, file));
    }
    const active = roots.filter((root) => files.some((path) => path.startsWith(root + '/')));
    const sources = active.filter((root) => !['tests', 'sample-app/test'].includes(root)).join(',');
    const tests = active.filter((root) => ['tests', 'sample-app/test'].includes(root)).join(',');
    writeFileSync(join(dir, 'lcov.info'), store.read(j.id, 'coverage-' + sha + '.lcov'));
    const args = [
      '-Dsonar.host.url=' + host,
      '-Dsonar.organization=' + cfg.org,
      '-Dsonar.projectKey=' + key,
      '-Dsonar.sources=' + sources,
      '-Dsonar.tests=' + tests,
      '-Dsonar.javascript.lcov.reportPaths=lcov.info',
      '-Dsonar.scm.revision=' + sha,
      '-Dsonar.buildString=' + sha,
      ...(branchMode ? ['-Dsonar.branch.name=' + branch] : []),
    ];
    await command(cfg.scanner, args, {
      cwd: dir,
      timeout: Math.max(1, Math.min(300000, deadline - Date.now())),
      env: {
        HOME: process.env.HOME,
        SONAR_TOKEN: cfg.sonarToken,
        JAVA_HOME: process.env.JAVA_HOME,
      },
    });
    const meta = readFileSync(join(dir, '.scannerwork/report-task.txt'), 'utf8');
    task = /^ceTaskId=([\w-]+)$/m.exec(meta)?.[1] || '';
    if (!task) throw Error('Scanner did not return a task ID');
    store.json(j.id, receipt, { task, sha, project: key });
  }
  while (Date.now() < deadline) {
    const { task: t } = await sonar('/api/ce/task', { id: task });
    if (t.id !== task || t.componentKey !== key) throw Error('Scan task project mismatch');
    if (t.status === 'SUCCESS' && t.analysisId) {
      const params: Record<string, string> = { project: key, ps: '100' };
      if (branchMode) params.branch = branch;
      const history = await sonar('/api/project_analyses/search', params);
      const exact = history.analyses.find(
        (a: { key: string; revision: string }) => a.key === t.analysisId && a.revision === sha,
      );
      if (!exact) throw Error('Sonar analysis revision does not match the candidate');
      const gate = await sonar('/api/qualitygates/project_status', { analysisId: t.analysisId });
      return {
        provider: 'SonarQube Cloud',
        sha,
        status: gate.projectStatus?.status || 'UNKNOWN',
        task,
        analysis: t.analysisId,
        project: key,
        conditions: gate.projectStatus?.conditions,
        url:
          host +
          '/dashboard?id=' +
          encodeURIComponent(key) +
          (branchMode ? '&branch=' + encodeURIComponent(branch) : ''),
      };
    }
    if (!['PENDING', 'IN_PROGRESS'].includes(t.status))
      throw Error('Scan task ended with ' + t.status);
    await delay(Math.min(2500, Math.max(1, deadline - Date.now())));
  }
  throw Error('Candidate quality gate timed out');
}
