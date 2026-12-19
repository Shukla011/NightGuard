import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CASES, ROOT, type Case } from '../src/config.ts';
import { brokenSource } from '../src/agents/fixtures.ts';
import { git } from '../src/safety/runtime.ts';
const kind = process.argv[2] as Case;
if (!CASES.includes(kind)) throw Error('Choose a fixture: npm run seed -- lookup|pages|label');
const branch = 'nightguard-seed/' + kind;
await git(ROOT, 'rev-parse', '--verify', 'refs/heads/main');
const dir = join(ROOT, '.nightguard', 'seeding');
mkdirSync(dir, { recursive: true });
const wt = mkdtempSync(join(dir, kind + '-'));
await git(ROOT, 'worktree', 'add', '-b', branch, wt, 'refs/heads/main');
try {
  const path = 'sample-app/src/' + kind + '.ts';
  writeFileSync(join(wt, path), brokenSource(kind));
  await git(wt, 'add', '--', path);
  await git(wt, 'commit', '-m', 'Seed controlled CI regression: ' + kind);
} finally {
  await git(ROOT, 'worktree', 'remove', wt);
}
console.log(
  'Created local fixture branch ' +
    branch +
    '. To run its GitHub Actions job: git push origin ' +
    branch,
);
