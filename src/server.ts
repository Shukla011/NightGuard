import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, integer, type Config } from './config.ts';
import { Store } from './storage/store.ts';
import { report, morningMarkdown } from './reporting/report.ts';
export async function serve(cfg: Config) {
  const s = new Store(cfg),
    port = integer('PORT', 4173, 1, 65535);
  const server = createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://localhost'),
      p = u.pathname;
    const send = (code: number, type: string, data: string) => {
      res.writeHead(code, {
        'Content-Type': type + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
      });
      res.end(data);
    };
    const json = (o: unknown) => send(200, 'application/json', JSON.stringify(o));
    try {
      if (req.method !== 'GET') return send(405, 'text/plain', 'Read-only API');
      if (p === '/api/state')
        return json({
          mode: cfg.mode,
          repo: cfg.repo,
          jobs: s.list(),
          events: s.events(),
          report: report(s),
        });
      if (p === '/api/jobs') {
        const st = u.searchParams.get('status');
        return json(s.list().filter((j) => !st || j.stage === st || j.outcome === st));
      }
      if (p === '/api/reports/latest') return json(report(s));
      if (p === '/api/reports/latest.md')
        return send(200, 'text/markdown', morningMarkdown(report(s)));
      if (p === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write('retry: 3000\n\n');
        let cursor = Number(req.headers['last-event-id'] || u.searchParams.get('after') || 0);
        const push = () => {
          const rows = s.db
            .prepare('SELECT * FROM events WHERE seq>? ORDER BY seq LIMIT 200')
            .all(cursor);
          for (const e of rows) {
            res.write('id: ' + e.seq + '\ndata: ' + JSON.stringify(e) + '\n\n');
            cursor = Number(e.seq);
          }
          if (!rows.length) res.write(': heartbeat\n\n');
        };
        push();
        const timer = setInterval(push, 2500);
        res.on('close', () => clearInterval(timer));
        return;
      }
      const match =
        /^\/api\/jobs\/(ng-[a-f0-9]{12})(?:\/(certificate|artifacts\/([\w.-]+)))?$/.exec(p);
      if (match) {
        const [, id, part, name] = match,
          j = s.get(id);
        if (part === 'certificate')
          return send(200, 'application/json', s.read(id, 'certificate.json'));
        if (name) return send(200, 'text/plain', s.read(id, name));
        return json({ ...j, events: s.events(id), artifacts: s.artifacts(id) });
      }
      const files: Record<string, [string, string]> = {
        '/': ['index.html', 'text/html'],
        '/app.js': ['app.js', 'application/javascript'],
        '/style.css': ['style.css', 'text/css'],
        '/mark.svg': ['mark.svg', 'image/svg+xml'],
      };
      if (files[p]) {
        const [file, mime] = files[p];
        return send(200, mime, readFileSync(join(ROOT, 'web', file), 'utf8'));
      }
      send(404, 'text/plain', 'Not found');
    } catch {
      send(404, 'text/plain', 'Evidence unavailable');
    }
  });
  server.on('close', () => s.close());
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  console.log('NightGuard · http://127.0.0.1:' + port + ' · ' + cfg.mode);
}
