import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type SidecarServer } from '../src/server.ts';
import { TestClient } from './client.ts';

let srv: SidecarServer;
let rpc: TestClient;
let httpServer: Server;
let baseUrl: string;
let tempDir: string;

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'qas-evidence-'));
  httpServer = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/api/data') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ source: 'real-server' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html>
      <title>Evidence Page</title>
      <div id="out">pending</div>
      <button id="boom" onclick="setTimeout(() => { throw new Error('boom-from-click'); }, 0)">Boom</button>
      <script>
        console.log('hello-console', 42);
        console.warn('warn-console');
        fetch('/api/data').then(r => r.json()).then(d => {
          document.getElementById('out').textContent = d.source;
        });
      </script>`);
  });
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', () => r()));
  const addr = httpServer.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;

  srv = await startServer({ token: 'ev-token' });
  rpc = await TestClient.connect(srv.port, 'ev-token');
  await rpc.hello();
});

afterAll(async () => {
  rpc.close();
  await srv.close();
  httpServer.close();
  await rm(tempDir, { recursive: true, force: true });
});

describe('Phase 6 evidence, mocks, trace, video & auth', () => {
  it('captures console, pageerror, network, route mocks, trace, video and DOM snapshot', async () => {
    const { browserId } = await rpc.call('browser.launch', {
      browser: 'chromium',
      headless: true,
    });
    const videoDir = join(tempDir, 'videos');
    const { sessionId } = await rpc.call('session.create', {
      browserId,
      viewport: { width: 800, height: 600 },
      recordVideoDir: videoDir,
      mocks: [
        {
          url: '**/api/data',
          method: 'GET',
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ source: 'mocked-server' }),
        },
      ],
    });

    await rpc.call('session.traceStart', { sessionId, screenshots: true, snapshots: true });
    await rpc.call('page.navigate', { sessionId, url: baseUrl, waitUntil: 'load' });

    // Wait for mocked fetch to update DOM and trigger uncaught pageerror.
    await rpc.call('step.execute', {
      sessionId,
      stepIndex: 0,
      step: {
        id: 'check-mock',
        action: 'assert',
        target: { by: 'css', selector: '#out' },
        assert: { type: 'textEquals', value: 'mocked-server' },
      },
      context: { defaultTimeoutMs: 3000, highlightMs: 0, screenshot: 'never' },
    });
    await rpc.call('step.execute', {
      sessionId,
      stepIndex: 1,
      step: { id: 'trigger-err', action: 'click', target: { by: 'css', selector: '#boom' } },
      context: { defaultTimeoutMs: 3000, highlightMs: 0, screenshot: 'never' },
    });

    // Failing step captures DOM snapshot.
    const artDir = join(tempDir, 'artifacts');
    const failed = await rpc.call('step.execute', {
      sessionId,
      stepIndex: 2,
      step: {
        id: 'fail-dom',
        action: 'assert',
        target: { by: 'css', selector: '#out' },
        assert: { type: 'textEquals', value: 'nope' },
      },
      context: {
        defaultTimeoutMs: 300,
        highlightMs: 0,
        screenshot: 'never',
        domSnapshotOnFailure: true,
        artifactDir: artDir,
      },
    });
    expect(failed.status).toBe('failed');
    expect(failed.domSnapshotPath).toBeTruthy();
    const domHtml = await readFile(failed.domSnapshotPath ?? '', 'utf8');
    expect(domHtml).toContain('mocked-server');

    // Collect evidence (plus verify live notifications were emitted).
    const ev = await rpc.call('session.collectEvidence', { sessionId });
    expect(ev.console.some((c) => c.level === 'log' && c.text.includes('hello-console'))).toBe(
      true,
    );
    expect(ev.console.some((c) => c.level === 'warn' && c.text.includes('warn-console'))).toBe(
      true,
    );
    expect(ev.errors.some((e) => e.message.includes('boom-from-click'))).toBe(true);
    expect(rpc.notes.some((n) => n.method === 'page.console')).toBe(true);
    expect(rpc.notes.some((n) => n.method === 'network.event')).toBe(true);

    const apiReq = ev.network.find((n) => n.url.endsWith('/api/data'));
    expect(apiReq?.status).toBe(200);
    expect(apiReq?.mocked).toBe(true);
    expect(apiReq?.responseBody).toContain('mocked-server');

    // Stop trace and verify zip exists.
    const tracePath = join(artDir, 'trace.zip');
    await rpc.call('session.traceStop', { sessionId, path: tracePath });
    expect((await stat(tracePath)).size).toBeGreaterThan(100);

    // Save auth state and close session to finalize video.
    const authPath = join(tempDir, 'auth.json');
    await rpc.call('step.execute', {
      sessionId,
      stepIndex: 3,
      step: { id: 'set-ls', action: 'evaluate', value: "localStorage.setItem('k', 'v123')" },
      context: { defaultTimeoutMs: 2000, highlightMs: 0, screenshot: 'never' },
    });
    await rpc.call('session.storageState', { sessionId, path: authPath });
    const { videoPath } = await rpc.call('session.close', { sessionId });
    expect(videoPath).toBeTruthy();
    expect((await stat(videoPath ?? '')).size).toBeGreaterThan(100);

    // New session loads storageState.
    const { sessionId: s2 } = await rpc.call('session.create', {
      browserId,
      viewport: { width: 800, height: 600 },
      storageStatePath: authPath,
    });
    await rpc.call('page.navigate', { sessionId: s2, url: baseUrl, waitUntil: 'load' });
    const lsRes = await rpc.call('step.execute', {
      sessionId: s2,
      stepIndex: 0,
      step: { id: 'read-ls', action: 'evaluate', value: "localStorage.getItem('k')" },
      context: { defaultTimeoutMs: 2000, highlightMs: 0, screenshot: 'never' },
    });
    expect(lsRes.output).toBe(JSON.stringify('v123'));
    await rpc.call('session.close', { sessionId: s2 });
    await rpc.call('browser.close', { browserId });
  });
});
