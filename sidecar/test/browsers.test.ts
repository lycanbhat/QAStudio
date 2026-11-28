/** Firefox / WebKit preview mode, device emulation and setVariable. */
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserName, Step, StepContext } from '@qastudio/protocol';
import { startDemoServer } from '@qastudio/demo-app';
import { startServer, type SidecarServer } from '../src/server.ts';
import { TestClient } from './client.ts';

let sidecar: SidecarServer;
let demo: { server: Server; url: string };
let c: TestClient;

beforeAll(async () => {
  sidecar = await startServer({ token: 't' });
  demo = await startDemoServer();
  c = await TestClient.connect(sidecar.port, 't');
  await c.hello();
});
afterAll(async () => {
  c.close();
  await sidecar.close();
  demo.server.close();
});

const ctx: StepContext = {
  defaultTimeoutMs: 5000,
  highlightMs: 0,
  screenshot: 'never',
  baseUrl: '',
};
const step = (sessionId: string, s: Omit<Step, 'id'>) =>
  c.call('step.execute', {
    sessionId,
    stepIndex: 0,
    step: { id: 'x', ...s } as Step,
    context: { ...ctx, baseUrl: demo.url },
  });

describe.each<BrowserName>(['firefox', 'webkit'])('%s preview mode', (browser) => {
  it('streams preview frames, forwards input and runs steps', { timeout: 60_000 }, async () => {
    const { browserId } = await c.call('browser.launch', { browser });
    const { sessionId } = await c.call('session.create', {
      browserId,
      viewport: { width: 900, height: 700 },
    });
    const { streamId, mode } = await c.call('screencast.start', { sessionId, quality: 60 });
    expect(mode).toBe('preview');
    await c.call('page.navigate', { sessionId, url: demo.url });
    const frame = await c.waitFor(
      () => c.frames.find((f) => f.header.streamId === streamId),
      10_000,
      `${browser} frame`,
    );
    expect(frame.header).toMatchObject({ mode: 'preview', deviceWidth: 900, deviceHeight: 700 });

    // Input through Playwright's mouse (no CDP).
    const page = sidecar.manager.session(sessionId).page;
    const box = await page.getByTestId('increment').boundingBox();
    if (!box) throw new Error('no box');
    for (const type of ['down', 'up'] as const) {
      c.notify('input.mouse', {
        sessionId,
        type,
        x: box.x + 5,
        y: box.y + 5,
        button: 'left',
        buttons: type === 'down' ? 1 : 0,
        clickCount: 1,
      });
    }
    await c.call('system.ping', {});
    await sidecar.manager.session(sessionId).input.idle();
    await expect.poll(() => page.getByTestId('count').textContent()).toBe('1');

    // Steps and the recorder work the same.
    await c.call('recorder.start', { sessionId });
    expect((await step(sessionId, { action: 'navigate', value: '/login.html' })).status).toBe(
      'passed',
    );
    expect(
      (
        await step(sessionId, {
          action: 'fill',
          target: { by: 'label', text: 'Email' },
          value: 'ada@example.com',
        })
      ).status,
    ).toBe('passed');
    const r = await step(sessionId, {
      action: 'assert',
      target: { by: 'role', role: 'button', name: 'Sign in' },
      assert: { type: 'disabled' },
    });
    expect(r.error?.message ?? 'ok').toBe('ok');
    await c.call('recorder.stop', { sessionId });
    await c.call('screencast.stop', { streamId });
    await c.call('browser.close', { browserId });
  });
});

describe('emulation', () => {
  let browserId: string;
  beforeAll(async () => {
    ({ browserId } = await c.call('browser.launch', { browser: 'chromium' }));
  });

  it('lists devices', async () => {
    const { devices } = await c.call('system.devices', {});
    const iphone = devices.find((d) => d.name === 'iPhone 13');
    expect(iphone).toMatchObject({ width: 390, isMobile: true, browser: 'webkit' });
    expect(devices.length).toBeGreaterThan(50);
  });

  it('applies a device preset and overrides', async () => {
    const { sessionId } = await c.call('session.create', {
      browserId,
      viewport: { width: 1280, height: 720 },
      emulation: {
        device: 'iPhone 13',
        locale: 'de-DE',
        timezoneId: 'Asia/Kolkata',
        colorScheme: 'dark',
        geolocation: { latitude: 18.52, longitude: 73.85 },
      },
    });
    const page = sidecar.manager.session(sessionId).page;
    await page.goto(demo.url);
    const info = await page.evaluate(async () => ({
      ua: navigator.userAgent,
      width: screen.width, // device width (layout viewport can grow to fit wide content)
      lang: navigator.language,
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      dark: matchMedia('(prefers-color-scheme: dark)').matches,
      touch: 'ontouchstart' in window,
      pos: await new Promise<number[] | string>((res) => {
        setTimeout(() => res('timeout'), 3000);
        navigator.geolocation.getCurrentPosition(
          (p) => res([p.coords.latitude, p.coords.longitude]),
          (e) => res(`error ${e.code} ${e.message}`),
        );
      }),
    }));
    expect(info.ua).toContain('iPhone');
    expect(info).toMatchObject({
      width: 390,
      lang: 'de-DE',
      dark: true,
      touch: true,
      pos: [18.52, 73.85],
    });
    expect(['Asia/Kolkata', 'Asia/Calcutta']).toContain(info.tz); // ICU may report the legacy name
    await expect(
      c.call('session.create', {
        browserId,
        viewport: { width: 1, height: 1 },
        emulation: { device: 'Nokia 3310' },
      }),
    ).rejects.toThrow('Unknown device');
  });

  it('throttles and goes offline', async () => {
    // Browsers exempt loopback from offline mode, so check what the page sees.
    const offline = await c.call('session.create', {
      browserId,
      viewport: { width: 800, height: 600 },
      emulation: { throttling: 'offline' },
    });
    expect(
      await sidecar.manager.session(offline.sessionId).page.evaluate(() => navigator.onLine),
    ).toBe(false);
    const slow = await c.call('session.create', {
      browserId,
      viewport: { width: 800, height: 600 },
      emulation: { throttling: 'slow3g' },
    });
    const t0 = Date.now();
    await c.call('page.navigate', { sessionId: slow.sessionId, url: demo.url });
    expect(Date.now() - t0).toBeGreaterThan(400); // at least one round trip of 400 ms latency
  });

  it('setVariable returns values to store', async () => {
    const { sessionId } = await c.call('session.create', {
      browserId,
      viewport: { width: 800, height: 600 },
    });
    await step(sessionId, { action: 'navigate', value: '/table.html' });
    const fromEl = await step(sessionId, {
      action: 'setVariable',
      target: { by: 'testId', testId: 'row-count' },
      options: { variable: 'rows' },
    });
    expect(fromEl).toMatchObject({ status: 'passed', output: 'Showing 10 of 10' });
    await step(sessionId, {
      action: 'fill',
      target: { by: 'placeholder', text: 'Filter by name or role' },
      value: 'ada',
    });
    expect(
      (
        await step(sessionId, {
          action: 'setVariable',
          target: { by: 'placeholder', text: 'Filter by name or role' },
          options: { variable: 'q' },
        })
      ).output,
    ).toBe('ada');
    expect(
      (
        await step(sessionId, {
          action: 'setVariable',
          value: 'literal',
          options: { variable: 'v' },
        })
      ).output,
    ).toBe('literal');
    expect((await step(sessionId, { action: 'setVariable', value: 'x' })).error?.kind).toBe(
      'invalidStep',
    );
    expect((await step(sessionId, { action: 'runTest', value: 'TC-1' })).error?.kind).toBe(
      'invalidStep',
    );
  });
});
