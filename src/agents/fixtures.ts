import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, type Case, type Config, type Job, now, titles } from '../config.ts';
import { git, command } from '../safety/runtime.ts';
import { safeId } from '../storage/store.ts';
export const seeds: Record<Case, [string, string]> = {
  lookup: ['account?.name ?? null', 'account!.name'],
  pages: ['Math.ceil', 'Math.floor'],
  label: ['name.trim().toLowerCase()', 'name.trim()'],
};
export function brokenSource(kind: Case) {
  const good = readFileSync(join(ROOT, 'sample-app/src', kind + '.ts'), 'utf8');
  if (!good.includes(seeds[kind][0])) throw Error('Fixture no longer matches the sample contract');
  return good.replace(...seeds[kind]);
}
export async function prepareFixtures(cfg: Config): Promise<Job[]> {
  if (!existsSync(cfg.git)) await command('git', ['init', '--bare', cfg.git]);
  const rows: Job[] = [];
  const cases = [
    ['lookup', 'repair'],
    ['pages', 'repair'],
    ['label', 'gate'],
    ['lookup', 'unsafe'],
  ] as const;
  for (const [i, [target, scenario]] of cases.entries()) {
    const branch = 'nightguard-seed/' + target + '-' + scenario;
    let baseSha = (
      await command(
        'git',
        ['--git-dir', cfg.git, 'rev-parse', '--verify', '--quiet', 'refs/heads/' + branch],
        { ok: false },
      )
    ).stdout.trim();
    if (!baseSha) {
      const dir = mkdtempSync(join(cfg.state, 'seed-'));
      await git(dir, 'init', '-b', 'fixture');
      cpSync(join(ROOT, 'sample-app'), join(dir, 'sample-app'), { recursive: true });
      writeFileSync(join(dir, 'sample-app/src', target + '.ts'), brokenSource(target));
      await git(dir, 'add', 'sample-app');
      await git(dir, 'commit', '-m', 'Controlled failing contract: ' + target);
      await git(dir, 'push', cfg.git, 'HEAD:refs/heads/' + branch);
      baseSha = await git(dir, 'rev-parse', 'HEAD');
    }
    const runId = String(4101 + i),
      id = safeId(cfg.repo, runId, baseSha);
    rows.push({
      id,
      repo: cfg.repo,
      runId,
      baseSha,
      branch,
      mode: 'fixture',
      title: scenario === 'unsafe' ? 'Protected assertion change' : titles[target],
      url: '',
      scenario,
      stage: 'DISCOVERED',
      attempt: 0,
      created: now(),
      updated: now(),
      recoveries: 0,
    });
  }
  return rows;
}
