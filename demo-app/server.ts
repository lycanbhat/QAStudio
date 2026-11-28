/** Tiny static server for the demo site. `node server.ts [port]` (default 4400). */
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('./public/', import.meta.url));
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

export function startDemoServer(port = 0): Promise<{ server: Server; url: string }> {
  // /flaky/<key>: the first visit per key shows "Flaky fail", later visits "Flaky ok"
  // (for testing retries).
  const flaky = new Map<string, number>();
  const server = createServer((req, res) => {
    void (async () => {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
      if (path.startsWith('/flaky/')) {
        const n = (flaky.get(path) ?? 0) + 1;
        flaky.set(path, n);
        const title = n === 1 ? 'Flaky fail' : 'Flaky ok';
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><title>${title}</title><h1>${title} (visit ${n})</h1>`);
        return;
      }
      const rel = normalize(path === '/' ? '/index.html' : path).replace(/^(\.\.[/\\])+/, '');
      try {
        const body = await readFile(join(ROOT, rel));
        res.writeHead(200, { 'content-type': TYPES[extname(rel)] ?? 'application/octet-stream' });
        res.end(body);
      } catch {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('not found');
      }
    })();
  });
  return new Promise((resolve, reject) => {
    // e.g. EADDRINUSE: reject instead of crashing the process with an unhandled 'error'.
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      const addr = server.address();
      const p = typeof addr === 'object' && addr ? addr.port : port;
      resolve({ server, url: `http://127.0.0.1:${p}` });
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { url } = await startDemoServer(Number(process.argv[2] ?? 4400));
  console.log(`demo app at ${url}`);
  // Started by QA Studio: the app holds our stdin open, so when it exits in any way
  // (quit, force-quit, crash) the pipe closes and we go too instead of lingering on :4400.
  if (process.env.QASTUDIO_WATCH_STDIN === '1') {
    process.stdin.on('end', () => process.exit(0));
    process.stdin.on('close', () => process.exit(0));
    process.stdin.resume();
  }
}
