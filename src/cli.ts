import { config, integer, type Config } from './config.ts';
import { command, redact } from './safety/runtime.ts';
import { shift } from './workflow/scheduler.ts';
import { Store } from './storage/store.ts';
import { report, morningMarkdown } from './reporting/report.ts';
import { serve } from './server.ts';
async function doctor(cfg: Config) {
  const tools = [
    ['Tirion', cfg.tirion, ['--version']],
    ['Docker daemon', 'docker', ['info', '--format', '{{.ServerVersion}}']],
    ['Sandbox image', 'docker', ['image', 'inspect', '--format', '{{.Id}}', cfg.dockerImage]],
    ['SonarScanner', cfg.scanner, ['--version']],
  ] as const;
  let ready = true;
  for (const [label, bin, args] of tools) {
    try {
      const r = await command(bin, [...args], {
        env: {
          HOME: process.env.HOME,
          DOCKER_HOST: process.env.DOCKER_HOST,
          JAVA_HOME: process.env.JAVA_HOME,
        },
        timeout: 10000,
      });
      console.log('READY   ' + label + ' · ' + r.stdout.trim().split('\n').at(-1));
    } catch {
      ready = false;
      console.log('MISSING ' + label);
    }
  }
  for (const key of [
    'TARGET_REPO',
    'GITHUB_TOKEN',
    'SONAR_ORGANIZATION',
    'SONAR_PROJECT_KEY',
    'SONAR_TOKEN',
  ]) {
    const ok = !!process.env[key];
    console.log((ok ? 'SET     ' : 'MISSING ') + key);
    ready &&= ok;
  }
  console.log('Provider sign-in and remote grants require a live run.');
  return ready;
}
const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === 'demo') await shift(config('fixture'), 0, args.includes('--one'));
  else if (cmd === 'shift') {
    const cfg = config('live');
    if (!(await doctor(cfg))) throw Error('Live setup is incomplete. See README.md.');
    await shift(cfg, args.includes('--once') ? 0 : integer('SHIFT_HOURS', 6, 1, 48));
  } else if (cmd === 'doctor') {
    if (!(await doctor(config('live')))) process.exitCode = 1;
  } else if (cmd === 'dashboard') await serve(config(args.includes('--live') ? 'live' : 'fixture'));
  else if (cmd === 'report') {
    const s = new Store(config(args.includes('--live') ? 'live' : 'fixture'));
    console.log(morningMarkdown(report(s)));
    s.close();
  } else throw Error('Choose demo, shift, doctor, dashboard or report.');
} catch (e) {
  console.error(redact((e as Error).message));
  process.exitCode = 1;
}
