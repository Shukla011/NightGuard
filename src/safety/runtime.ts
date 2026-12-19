import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
export const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
export function redact(value: string) {
  let text = value
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
      '[REDACTED]',
    );
  for (const [name, secret] of Object.entries(process.env)) {
    if (secret && secret.length >= 6 && /token|secret|password|api.?key|credential/i.test(name))
      text = text.replaceAll(secret, '[REDACTED]');
  }
  return text
    .replace(/\b(?:gh[pousr]_|github_pat_|sk-|squ_|sqa_|sqp_)[\w-]{8,}/g, '[REDACTED]')
    .replace(
      /((?:authorization\s*:\s*(?:bearer|basic)|(?:[\w-]*(?:token|password|secret|api[_-]?key))\s*[:=])\s*)[^\s,;]+/gi,
      '$1[REDACTED]',
    )
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/g, '$1[REDACTED]@');
}
export function atomic(path: string, body: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, body, { mode: 0o600, flush: true });
  renameSync(temp, path);
}
export interface Output {
  code: number;
  stdout: string;
  stderr: string;
}
export async function command(
  bin: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    input?: string;
    timeout?: number;
    ok?: boolean;
  } = {},
): Promise<Output> {
  const common = {
    PATH: process.env.PATH,
    LANG: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  };
  return await new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd: options.cwd,
      env: { ...common, ...options.env },
      stdio: 'pipe',
      detached: process.platform !== 'win32',
    });
    let stdout = '',
      stderr = '',
      size = 0,
      problem = '';
    function stop(why: string) {
      problem = why;
      if (child.pid) {
        try {
          process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGKILL');
        } catch {
          /* already exited */
        }
      }
    }
    const timer = setTimeout(() => stop(bin + ' timed out'), options.timeout ?? 45000);
    for (const [stream, add] of [
      [
        child.stdout,
        (s: string) => {
          stdout += s;
        },
      ],
      [
        child.stderr,
        (s: string) => {
          stderr += s;
        },
      ],
    ] as const) {
      stream.setEncoding('utf8');
      stream.on('data', (s: string) => {
        size += Buffer.byteLength(s);
        if (size > 1500000) stop(bin + ' output limit exceeded');
        else add(s);
      });
    }
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (problem) reject(Error(problem));
      else if (code !== 0 && options.ok !== false)
        reject(Error(redact(bin + ' failed: ' + (stderr || stdout).slice(-1300))));
      else resolve({ code: code ?? -1, stdout, stderr });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(options.input);
  });
}
export const git = async (cwd: string, ...args: string[]) =>
  (
    await command('git', [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'commit.gpgSign=false',
      '-c',
      'user.name=NightGuard',
      '-c',
      'user.email=nightguard@localhost',
      '-C',
      cwd,
      ...args,
    ])
  ).stdout.trimEnd();
