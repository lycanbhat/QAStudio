/**
 * End-to-end: real sidecar server + real Chromium + demo app, driven over the
 * same protocol the Rust core uses.
 */
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, PROTOCOL_VERSION } from '@qastudio/protocol';
import { startDemoServer } from '@qastudio/demo-app';
import { startServer, type SidecarServer } from '../src/server.ts';
import { TestClient } from './client.ts';

const TOKEN = 'test-token';
let sidecar: SidecarServer;
let demo: { server: Server; url: string };

beforeAll(async () => {
  sidecar = await startServer({ token: TOKEN });
  demo = await startDemoServer();
});
afterAll(async () => {
  await sidecar.close();
  demo.server.close();
});

describe('connection', () => {
  it('rejects a wrong token', async () => {
    await expect(TestClient.connect(sidecar.port, 'nope')).rejects.toThrow('HTTP 401');
    await expect(TestClient.connect(sidecar.port, null)).rejects.toThrow('HTTP 401');
  });

  it('requires hello first and rejects a major version mismatch', async () => {
    const c = await TestClient.connect(sidecar.port, TOKEN);
    await expect(c.call('system.ping', {})).rejects.toMatchObject({
      code: ErrorCode.InvalidRequest,
    });
    await expect(
      c.call('system.hello', { protocolVersion: '2.0', client: { name: 't', version: '0' } }),
    ).rejects.toMatchObject({ code: ErrorCode.ProtocolMismatch });
    const hello = await c.hello();
    expect(hello.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(hello.capabilities.browsers).toContain('chromium');
    expect((await c.call('system.ping', {})).sessions).toBe(0);
    c.close();
    await new Promise((r) => setTimeout(r, 100));
  });
});

describe('live preview', () => {
  let c: TestClient;
  let sessionId: string;

  beforeAll(async () => {
    c = await TestClient.connect(sidecar.port, TOKEN);
    await c.hello();
    const { browserId } = await c.call('browser.launch', { browser: 'chromium', headless: true });
    ({ sessionId } = await c.call('session.create', {
      browserId,
      viewport: { width: 1000, height: 700 },
    }));
  });
  afterAll(() => c.close());

  const page = () => sidecar.manager.session(sessionId).page;
  const center = async (testId: string) => {
    const box = await page().getByTestId(testId).boundingBox();
    if (!box) throw new Error(`no box for ${testId}`);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const click = (x: number, y: number, button: 'left' | 'right' = 'left') => {
    for (const type of ['down', 'up'] as const) {
      c.notify('input.mouse', {
        sessionId,
        type,
        x,
        y,
        button,
        buttons: type === 'down' ? (button === 'left' ? 1 : 2) : 0,
        clickCount: 1,
      });
    }
  };
  const idle = () => sidecar.manager.session(sessionId).input.idle();

  it('navigates and emits navigation events', async () => {
    const res = await c.call('page.navigate', { sessionId, url: demo.url });
    expect(res.status).toBe(200);
    const nav = await c.waitFor(
      () =>
        c.notes.find((n) => n.method === 'page.navigated' && n.params.title === 'QA Demo — Home'),
      10_000,
      'page.navigated with title',
    );
    // about:blank is history entry 0, so canGoBack is already true here.
    expect(nav.params).toMatchObject({ sessionId, url: `${demo.url}/`, canGoForward: false });
    expect(c.notes.some((n) => n.method === 'page.loadState' && n.params.state === 'load')).toBe(
      true,
    );
  });

  it('streams JPEG frames with viewport metadata', async () => {
    const { streamId, mode } = await c.call('screencast.start', {
      sessionId,
      quality: 60,
      maxWidth: 1000,
      maxHeight: 700,
    });
    expect(mode).toBe('cdp');
    const f = await c.waitFor(
      () => c.frames.find((x) => x.header.streamId === streamId),
      10_000,
      'first frame',
    );
    expect([...f.image.subarray(0, 2)]).toEqual([0xff, 0xd8]); // JPEG SOI
    expect(f.header).toMatchObject({
      sessionId,
      mode: 'cdp',
      deviceWidth: 1000,
      deviceHeight: 700,
    });
    // Restart keeps the stream id.
    const again = await c.call('screencast.start', { sessionId, maxWidth: 500, maxHeight: 350 });
    expect(again.streamId).toBe(streamId);
  });

  it('forwards mouse clicks', async () => {
    const before = c.frames.length;
    const p = await center('increment');
    click(p.x, p.y);
    click(p.x, p.y);
    await idle();
    await expect.poll(() => page().getByTestId('count').textContent()).toBe('2');
    // The page changed, so new frames must arrive.
    await c.waitFor(() => c.frames.length > before, 5000, 'frame after click');
  });

  it('forwards right-click and mouse moves', async () => {
    const p = await center('right-target');
    click(p.x, p.y, 'right');
    c.notify('input.mouse', { sessionId, type: 'move', x: 10, y: 20 });
    c.notify('input.mouse', { sessionId, type: 'move', x: 30, y: 40 });
    await idle();
    await expect
      .poll(() => page().getByTestId('context-result').textContent())
      .toBe('context menu opened');
    await expect.poll(() => page().getByTestId('pointer').textContent()).toBe('30,40');
  });

  it('forwards keyboard, modifiers and inserted text', async () => {
    const p = await center('name');
    click(p.x, p.y);
    const key = (type: 'down' | 'up', k: string) =>
      c.notify('input.key', { sessionId, type, key: k });
    key('down', 'Shift');
    key('down', 'H');
    key('up', 'H');
    key('up', 'Shift');
    key('down', 'x');
    key('up', 'x');
    key('down', 'Backspace');
    key('up', 'Backspace');
    key('down', 'i');
    key('up', 'i');
    c.notify('input.insertText', { sessionId, text: ' ünïcödé' });
    key('down', 'é');
    key('up', 'é');
    await idle();
    await expect.poll(() => page().getByTestId('echo').textContent()).toBe('Hi ünïcödéé');
    // Meta+A selects all on macOS, Ctrl+A elsewhere; then typing replaces the selection.
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    key('down', mod);
    key('down', 'a');
    key('up', 'a');
    key('up', mod);
    key('down', 'z');
    key('up', 'z');
    await idle();
    await expect.poll(() => page().getByTestId('echo').textContent()).toBe('z');
  });

  it('forwards wheel scrolling', async () => {
    c.notify('input.mouse', { sessionId, type: 'wheel', x: 300, y: 300, deltaX: 0, deltaY: 600 });
    await idle();
    await expect.poll(() => page().evaluate(() => window.scrollY)).toBeGreaterThan(100);
    const scrolled = await c.waitFor(
      () => c.frames.findLast((f) => f.header.scrollOffsetY > 100),
      5000,
      'scrolled frame',
    );
    expect(scrolled.header.scrollOffsetY).toBeGreaterThan(100);
  });

  it('supports history navigation and reports canGoBack', async () => {
    await page().evaluate(() => window.scrollTo(0, 0));
    const p = await center('nav-second');
    click(p.x, p.y);
    await c.waitFor(
      () =>
        c.notes.find(
          (n) =>
            n.method === 'page.navigated' &&
            n.params.title === 'QA Demo — Second' &&
            n.params.canGoBack === true,
        ),
      10_000,
      'second page',
    );
    const back = await c.call('page.goBack', { sessionId });
    expect(back.url).toBe(`${demo.url}/`);
    const fwd = await c.call('page.goForward', { sessionId });
    expect(fwd.url).toBe(`${demo.url}/second.html`);
    expect((await c.call('page.reload', { sessionId })).url).toBe(`${demo.url}/second.html`);
  });

  it('reports typed errors', async () => {
    await expect(
      c.call('page.navigate', { sessionId: 'nope', url: demo.url }),
    ).rejects.toMatchObject({ code: ErrorCode.SessionNotFound });
    await expect(
      c.call('page.navigate', { sessionId, url: 'http://127.0.0.1:1/' }),
    ).rejects.toMatchObject({ code: ErrorCode.NavigationFailed });
    await expect(
      c.call('browser.launch', { browser: 'netscape' as 'firefox' }),
    ).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    await expect(c.call('screencast.stop', { streamId: 'nope' })).rejects.toMatchObject({
      code: ErrorCode.StreamNotFound,
    });
  });

  it('changes viewport and closes cleanly', async () => {
    await c.call('page.setViewport', { sessionId, viewport: { width: 640, height: 480 } });
    await c.waitFor(
      () => c.frames.findLast((f) => f.header.deviceWidth === 640),
      5000,
      'resized frame',
    );
    await c.call('session.close', { sessionId });
    expect((await c.call('system.ping', {})).sessions).toBe(0);
  });
});
