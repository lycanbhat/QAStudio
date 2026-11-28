import { createServer, type Server } from 'node:http';
import { mkdtemp, rm, stat } from 'node:fs/promises';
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
  tempDir = await mkdtemp(join(tmpdir(), 'qas-phase7-'));
  httpServer = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/api/echo') {
      const auth = req.headers.authorization ?? '';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, user: { name: 'Ada', role: 'admin' }, auth }));
      return;
    }
    if (url.pathname === '/bad-a11y') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
        <html lang="en">
          <head><title>Bad A11y</title></head>
          <body>
            <h1>Missing labels</h1>
            <img src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=">
            <input id="unlabeled" type="text">
          </body>
        </html>`);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html>
      <html lang="en">
        <head><title>Accessible Page</title></head>
        <body>
          <main id="app">
            <h1>Dashboard</h1>
            <button type="button" style="padding: 12px 24px; background: #0f172a; color: #fff;">Save</button>
          </main>
          <script>fetch('/api/echo');</script>
        </body>
      </html>`);
  });
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', () => r()));
  const addr = httpServer.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;

  srv = await startServer({ token: 'p7-token' });
  rpc = await TestClient.connect(srv.port, 'p7-token');
  await rpc.hello();
});

afterAll(async () => {
  rpc.close();
  await srv.close();
  httpServer.close();
  await rm(tempDir, { recursive: true, force: true });
});

describe('Phase 7 specialized testing (API, a11y, perf, visual capture, responsive)', () => {
  it('runs api.request and callApi steps with status, body, and JSONPath assertions', async () => {
    const api = await rpc.call('api.request', {
      url: '/api/echo',
      baseUrl,
      request: { method: 'GET', auth: { type: 'bearer', token: 'secret-123' } },
      timeoutMs: 5000,
    });
    expect(api.status).toBe(200);
    expect(JSON.parse(api.body)).toMatchObject({ ok: true, auth: 'Bearer secret-123' });

    const { browserId } = await rpc.call('browser.launch', {
      browser: 'chromium',
      headless: true,
    });
    const { sessionId } = await rpc.call('session.create', {
      browserId,
      viewport: { width: 800, height: 600 },
    });

    const ctx = {
      baseUrl,
      defaultTimeoutMs: 5000,
      highlightMs: 0,
      screenshot: 'never' as const,
      artifactDir: tempDir,
    };

    const okStep = await rpc.call('step.execute', {
      sessionId,
      stepIndex: 0,
      step: {
        id: 'api-ok',
        action: 'callApi',
        value: '/api/echo',
        options: { api: { method: 'POST', body: '{}' } },
        assert: { type: 'apiJsonPath', attribute: '$.user.name', value: 'Ada' },
      },
      context: ctx,
    });
    expect(okStep.status).toBe('passed');

    const failStep = await rpc.call('step.execute', {
      sessionId,
      stepIndex: 1,
      step: {
        id: 'api-fail',
        action: 'callApi',
        value: '/api/echo',
        options: { api: { method: 'GET' } },
        assert: { type: 'apiStatus', value: '201' },
      },
      context: ctx,
    });
    expect(failStep.status).toBe('failed');
    expect(failStep.error?.kind).toBe('assertion');

    await rpc.call('session.close', { sessionId });
    await rpc.call('browser.close', { browserId });
  });

  it('scans accessibility with axe-core, measures Web Vitals, captures viewports and visual screenshots', async () => {
    const { browserId } = await rpc.call('browser.launch', {
      browser: 'chromium',
      headless: true,
    });
    const { sessionId } = await rpc.call('session.create', {
      browserId,
      viewport: { width: 1024, height: 768 },
    });

    await rpc.call('page.navigate', { sessionId, url: `${baseUrl}/` });
    const cleanA11y = await rpc.call('a11y.scan', { sessionId });
    expect(cleanA11y.violations.length).toBe(0);

    const ctx = {
      baseUrl,
      defaultTimeoutMs: 5000,
      highlightMs: 0,
      screenshot: 'never' as const,
      artifactDir: tempDir,
    };

    const vis = await rpc.call('step.execute', {
      sessionId,
      stepIndex: 0,
      step: {
        id: 'snap',
        action: 'assert',
        assert: { type: 'screenshotMatch', baseline: 'dash' },
      },
      context: ctx,
    });
    expect(vis.status).toBe('passed');
    expect(vis.visualActualPath).toBeTruthy();
    expect((await stat(vis.visualActualPath as string)).isFile()).toBe(true);

    const perf = await rpc.call('perf.measure', { sessionId });
    expect(perf.url).toContain(baseUrl);
    expect(perf.ttfbMs).not.toBeNull();
    expect(perf.resourceCount).toBeGreaterThanOrEqual(0);

    const perfOk = await rpc.call('step.execute', {
      sessionId,
      stepIndex: 1,
      step: {
        id: 'perf-ok',
        action: 'perfCheck',
        options: { perfBudget: { ttfbMs: 5000, cls: 0.5 } },
      },
      context: ctx,
    });
    expect(perfOk.status).toBe('passed');

    const shots = await rpc.call('responsive.capture', {
      sessionId,
      viewports: [
        { name: 'Mobile', width: 375, height: 667 },
        { name: 'Desktop', width: 1280, height: 800 },
      ],
    });
    expect(shots.shots.map((s) => s.name)).toEqual(['Mobile', 'Desktop']);
    expect(shots.shots[0]?.dataUrl.startsWith('data:image/png;base64,')).toBe(true);

    await rpc.call('page.navigate', { sessionId, url: `${baseUrl}/bad-a11y` });
    const badA11y = await rpc.call('a11y.scan', { sessionId });
    expect(badA11y.violations.some((v) => v.id === 'image-alt' || v.id === 'label')).toBe(true);

    const a11yFail = await rpc.call('step.execute', {
      sessionId,
      stepIndex: 2,
      step: {
        id: 'a11y-fail',
        action: 'a11yScan',
        options: { a11yImpact: 'serious' },
      },
      context: ctx,
    });
    expect(a11yFail.status).toBe('failed');
    expect(a11yFail.error?.kind).toBe('assertion');

    const lh = await rpc.call('perf.lighthouse', { url: `${baseUrl}/` });
    expect(typeof lh.available).toBe('boolean');

    await rpc.call('session.close', { sessionId });
    await rpc.call('browser.close', { browserId });
  }, 30_000);
});
