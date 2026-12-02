/** Element picker, recorder and spec import/export against the demo app. */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { Locator, Step, StepContext, TestCase } from '@qastudio/protocol';
import { toCss, toSpec, toXPath } from '@qastudio/codegen';
import { startDemoServer } from '@qastudio/demo-app';
import { startServer, type SidecarServer } from '../src/server.ts';
import { importSpec } from '../src/spec/import.ts';
import { toPlaywright } from '../src/executor/locator.ts';
import { TestClient } from './client.ts';

let sidecar: SidecarServer;
let demo: { server: Server; url: string };
let c: TestClient;
let browserId: string;
let sessionId: string;

beforeAll(async () => {
  sidecar = await startServer({ token: 't' });
  demo = await startDemoServer();
  c = await TestClient.connect(sidecar.port, 't');
  await c.hello();
  ({ browserId } = await c.call('browser.launch', { browser: 'chromium' }));
  ({ sessionId } = await c.call('session.create', {
    browserId,
    viewport: { width: 1000, height: 800 },
  }));
});
afterAll(async () => {
  c.close();
  await sidecar.close();
  demo.server.close();
});

const page = () => sidecar.manager.session(sessionId).page;
async function centerOf(l: Locator, frame?: string[]) {
  const { boxes } = await c.call('locator.count', {
    sessionId,
    locator: l,
    ...(frame ? { frame } : {}),
  });
  const b = boxes[0];
  if (!b) throw new Error(`no box for ${JSON.stringify(l)}`);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
const go = (path: string) => c.call('page.navigate', { sessionId, url: `${demo.url}${path}` });

describe('element picker', () => {
  it('suggests role/label locators first and validates them', async () => {
    await go('/login.html');
    const email = await centerOf({ by: 'css', selector: '#email' });
    const r = await c.call('locator.suggest', { sessionId, ...email });
    expect(r.element).toMatchObject({ tag: 'input', role: 'textbox', name: 'Email' });
    expect(r.suggestions[0]?.locator).toEqual({ by: 'role', role: 'textbox', name: 'Email' });
    expect(r.suggestions.every((s) => s.validated && s.count === 1)).toBe(true);
    expect(r.suggestions.map((s) => s.locator.by)).toEqual(
      expect.arrayContaining(['label', 'css', 'xpath']),
    );

    const btn = await centerOf({ by: 'css', selector: '#submit' });
    expect(
      (await c.call('locator.suggest', { sessionId, ...btn })).suggestions[0]?.locator,
    ).toEqual({
      by: 'role',
      role: 'button',
      name: 'Sign in',
    });
  });

  it('prefers test ids and disambiguates repeated elements', async () => {
    await go('/modal.html');
    const second = await centerOf({ by: 'css', selector: 'ul.items li:nth-child(2) button' });
    const r = await c.call('locator.suggest', { sessionId, ...second });
    const top = r.suggestions[0]?.locator;
    // "Delete" matches three buttons: the winner must still point at the second one.
    const { count } = await c.call('locator.count', { sessionId, locator: top as Locator });
    expect(count).toBe(1);
    const text = await sidecar.manager
      .session(sessionId)
      .page.evaluate(
        (sel) => document.querySelector(sel)?.getAttribute('data-item'),
        'ul.items li:nth-child(2) button',
      );
    expect(text).toBe('Beta');
    expect(
      r.suggestions.some(
        (s) => s.locator.by === 'css' && s.locator.selector.includes('data-item') === false,
      ),
    ).toBe(true);

    await go('/table.html');
    const rows = await centerOf({ by: 'testId', testId: 'row-count' });
    expect(
      (await c.call('locator.suggest', { sessionId, ...rows })).suggestions[0]?.locator,
    ).toEqual({ by: 'testId', testId: 'row-count' });
  });

  it('inspects on hover and counts with boxes', async () => {
    await go('/table.html');
    const h = await centerOf({ by: 'role', role: 'columnheader', name: 'Age' });
    const r = await c.call('locator.inspect', { sessionId, ...h });
    expect(r.element).toMatchObject({ tag: 'th', role: 'columnheader', name: 'Age' });
    expect(r.best).toEqual({ by: 'role', role: 'columnheader', name: 'Age' });
    const all = await c.call('locator.count', {
      sessionId,
      locator: { by: 'css', selector: 'tbody tr' },
    });
    expect(all.count).toBe(10);
    expect(all.boxes.length).toBeGreaterThan(5);
    expect((await c.call('locator.suggest', { sessionId, x: 5000, y: 5000 })).suggestions).toEqual(
      [],
    );
  });
});

describe('CSS / XPath equivalents', () => {
  const cases: [string, Locator][] = [
    ['/login.html', { by: 'role', role: 'textbox', name: 'Email' }],
    ['/login.html', { by: 'label', text: 'Password' }],
    ['/login.html', { by: 'role', role: 'button', name: 'Sign in' }],
    ['/login.html', { by: 'css', selector: '#submit' }],
    ['/form.html', { by: 'label', text: 'Full name' }],
    ['/form.html', { by: 'role', role: 'combobox', name: 'Country' }],
    ['/form.html', { by: 'label', text: 'I accept the terms' }],
    ['/form.html', { by: 'role', role: 'button', name: 'Send' }],
    ['/table.html', { by: 'role', role: 'columnheader', name: 'Age' }],
    ['/table.html', { by: 'placeholder', text: 'Filter by name or role' }],
    ['/modal.html', { by: 'role', role: 'button', name: 'Delete', nth: 1 }],
    ['/', { by: 'testId', testId: 'right-target' }],
    ['/', { by: 'text', text: 'Right-click me', exact: true }],
  ];

  it.each(cases)('%s %j', async (path, l) => {
    await go(path);
    const p = page();
    const want = await toPlaywright(p, l).elementHandle({ timeout: 2000 });
    const same = async (selector: string) => {
      const loc = p.locator(selector);
      expect(await loc.count(), selector).toBe(1);
      const got = await loc.elementHandle();
      expect(await got?.evaluate((a, b) => a === b, want), selector).toBe(true);
    };
    const xp = toXPath(l);
    expect(xp).not.toBeNull();
    await same(`xpath=${xp}`);
    const css = toCss(l);
    if (css) await same(`css=${css}`);
    // From the live page: always unique.
    const live = await c.call('locator.selectors', { sessionId, locator: l });
    expect(live.count).toBeGreaterThan(0);
    await same(`css=${live.css}`);
    await same(`xpath=${live.xpath}`);
  });
});

describe('recorder', () => {
  const recorded = () =>
    c.notes
      .filter((n) => n.method === 'recorder.step')
      .map((n) => n.params as { step: Step; replaceCount: number });
  /** Apply replaceCount like the UI does. */
  const steps = () => {
    const out: Step[] = [];
    for (const r of recorded()) {
      out.splice(out.length - r.replaceCount, r.replaceCount);
      out.push(r.step);
    }
    return out;
  };
  const click = async (l: Locator, clickCount = 1, frame?: string[]) => {
    const p = await centerOf(l, frame);
    for (let i = 1; i <= clickCount; i++) {
      for (const type of ['down', 'up'] as const) {
        c.notify('input.mouse', {
          sessionId,
          type,
          ...p,
          button: 'left',
          buttons: type === 'down' ? 1 : 0,
          clickCount: i,
        });
      }
    }
    await flush();
  };
  const type = async (text: string) => {
    for (const ch of text) {
      c.notify('input.key', { sessionId, type: 'down', key: ch });
      c.notify('input.key', { sessionId, type: 'up', key: ch });
    }
    await flush();
  };
  const settle = () => new Promise((r) => setTimeout(r, 300));
  /** Notifications are fire-and-forget: a round trip guarantees they were queued. */
  const flush = async () => {
    await c.call('system.ping', {});
    await sidecar.manager.session(sessionId).input.idle();
  };

  it('records a login as replayable steps', async () => {
    c.notes.length = 0;
    await c.call('recorder.start', { sessionId });
    await go('/login.html');
    await click({ by: 'css', selector: '#email' });
    await type('ada@example.com');
    await click({ by: 'css', selector: '#password' });
    await type('lovelace');
    c.notify('input.key', { sessionId, type: 'down', key: 'Enter' });
    c.notify('input.key', { sessionId, type: 'up', key: 'Enter' });
    await flush();
    await page().waitForURL(/dashboard/);
    await settle();
    await c.call('recorder.stop', { sessionId });

    const s = steps();
    expect(s.map((x) => x.action)).toEqual(['navigate', 'fill', 'fill', 'press']);
    expect(s[1]).toMatchObject({
      target: { by: 'role', role: 'textbox', name: 'Email' },
      value: 'ada@example.com',
    });
    expect(s[1]?.fallbacks?.[0]?.by).toBe('label');
    expect(s[2]).toMatchObject({ target: { by: 'label', text: 'Password' }, value: 'lovelace' });
    expect(s[3]).toMatchObject({ value: 'Enter', target: { by: 'label', text: 'Password' } });
    // Expected results filled in by rules; the key press led to a new page.
    expect(s.map((x) => x.expected)).toEqual([
      'The /login.html page opens',
      '"Email" contains "ada@example.com"',
      '"Password" is filled in (hidden)',
      'The /dashboard.html page opens',
    ]);
    expect(recorded().filter((r) => r.replaceCount === 1).length).toBeGreaterThan(10); // typing coalesced

    // Recording stopped: further actions are ignored.
    const before = recorded().length;
    await click({ by: 'role', role: 'button', name: 'Log out' });
    await settle();
    expect(recorded().length).toBe(before);

    // Replay in a fresh session.
    const fresh = await c.call('session.create', {
      browserId,
      viewport: { width: 1000, height: 800 },
    });
    const ctx: StepContext = { defaultTimeoutMs: 3000, highlightMs: 0, screenshot: 'never' };
    for (const [i, step] of [
      ...s,
      {
        id: 'check',
        action: 'assert',
        assert: { type: 'urlContains', value: 'dashboard' },
      } as Step,
    ].entries()) {
      const r = await c.call('step.execute', {
        sessionId: fresh.sessionId,
        stepIndex: i,
        step,
        context: ctx,
      });
      expect(r.error?.message ?? 'ok', step.action).toBe('ok');
    }
    await c.call('session.close', { sessionId: fresh.sessionId });
  });

  it('records selects, checkboxes, double and right clicks', async () => {
    c.notes.length = 0;
    await go('/form.html');
    await c.call('recorder.start', { sessionId });
    await page().getByLabel('Country').selectOption('India'); // trusted via CDP-backed API
    await click({ by: 'css', selector: '#newsletter' });
    await click({ by: 'css', selector: '#plan-pro' });
    await settle();
    await c.call('page.navigate', { sessionId, url: `${demo.url}/table.html` });
    await click({ by: 'role', role: 'columnheader', name: 'Age' }, 2);
    await go('/');
    const target = await centerOf({ by: 'css', selector: '#right-target' });
    for (const type of ['down', 'up'] as const) {
      c.notify('input.mouse', {
        sessionId,
        type,
        ...target,
        button: 'right',
        buttons: type === 'down' ? 2 : 0,
        clickCount: 1,
      });
    }
    await flush();
    await settle();
    await c.call('recorder.stop', { sessionId });

    const s = steps();
    expect(s.map((x) => x.action)).toEqual([
      'selectOption',
      'check',
      'check',
      'navigate',
      'dblclick',
      'navigate',
      'rightClick',
    ]);
    expect(s[0]).toMatchObject({
      value: 'India',
      target: { by: 'role', role: 'combobox', name: 'Country' },
    });
    expect(s[1]?.target).toEqual({ by: 'role', role: 'checkbox', name: 'Subscribe to newsletter' });
    expect(s[4]?.target).toEqual({ by: 'role', role: 'columnheader', name: 'Age' });
    expect(s[6]?.target).toEqual({ by: 'testId', testId: 'right-target' }); // test ids rank first
    expect(s[6]?.fallbacks?.[0]).toEqual({ by: 'role', role: 'button', name: 'Right-click me' });
  });

  it('records inside iframes and shadow DOM, and replays them', async () => {
    await go('/frames.html');
    await page().frameLocator('#payment').getByLabel('Card number').waitFor();
    c.notes.length = 0;
    await c.call('recorder.start', { sessionId, expectedResults: false });
    await click({ by: 'label', text: 'Card number' }, 1, ['#payment']);
    await type('4111 1111 1111 1111');
    await click({ by: 'role', role: 'button', name: 'Pay now' }, 1, ['#payment']);
    await click({ by: 'role', role: 'button', name: '4 stars' });
    await settle();
    await c.call('recorder.stop', { sessionId });

    const s = steps();
    expect(s.map((x) => x.action)).toEqual(['fill', 'click', 'click']);
    expect(s[0]).toMatchObject({
      frame: ['#payment'],
      target: { by: 'role', role: 'textbox', name: 'Card number' },
      value: '4111 1111 1111 1111',
    });
    expect(s[1]).toMatchObject({
      frame: ['#payment'],
      target: { by: 'role', role: 'button', name: 'Pay now' },
    });
    // The shadow DOM button, not its host element.
    expect(s[2]?.frame).toBeUndefined();
    expect(s[2]?.target).toEqual({ by: 'role', role: 'button', name: '4 stars' });
    expect(s[2]?.fallbacks?.some((f) => f.by === 'xpath')).toBe(false);
    expect(s.every((x) => x.expected === undefined)).toBe(true); // turned off

    // Replay in a fresh session, then check results inside the frame and the shadow root.
    const fresh = await c.call('session.create', {
      browserId,
      viewport: { width: 1000, height: 800 },
    });
    const ctx: StepContext = { defaultTimeoutMs: 3000, highlightMs: 0, screenshot: 'never' };
    const replay: Step[] = [
      { id: 'open', action: 'navigate', value: `${demo.url}/frames.html` },
      ...s,
      {
        id: 'paid',
        action: 'assert',
        frame: ['#payment'],
        target: { by: 'role', role: 'status' },
        assert: { type: 'textEquals', value: 'Payment accepted' },
      },
      {
        id: 'rated',
        action: 'assert',
        target: { by: 'testId', testId: 'rating-result' },
        assert: { type: 'textEquals', value: 'You rated 4 out of 5' },
      },
    ];
    for (const [i, step] of replay.entries()) {
      const r = await c.call('step.execute', {
        sessionId: fresh.sessionId,
        stepIndex: i,
        step,
        context: ctx,
      });
      expect(r.error?.message ?? 'ok', step.id).toBe('ok');
    }
    await c.call('session.close', { sessionId: fresh.sessionId });
  });
});

describe('spec import', () => {
  function walk(d: string): string[] {
    return readdirSync(d).flatMap((f) => {
      const p = join(d, f);
      return statSync(p).isDirectory() ? walk(p) : p.endsWith('.test.yaml') ? [p] : [];
    });
  }
  const strip = (s: Step): Partial<Step> => {
    // Fields that are not expressed in generated code.
    const {
      id: _id,
      description: _d,
      expected: _e,
      fallbacks: _f,
      screenshot: _s,
      enabled: _en,
      ...rest
    } = s;
    return rest;
  };

  it('round-trips every automated demo test through export and import', () => {
    const dir = new URL('../../examples/demo-project/tests', import.meta.url).pathname;
    const git = spawnSync('git', ['-C', dir, 'ls-files', '-z', '.'], { encoding: 'utf8' });
    const known =
      git.status === 0
        ? new Set(
            git.stdout
              .split('\0')
              .filter(Boolean)
              .map((f) => join(dir, f)),
          )
        : null;
    const tests = walk(dir)
      .filter((f) => !known || known.has(f))
      .map((f) => parse(readFileSync(f, 'utf8')) as TestCase)
      .filter((t) => t.type !== 'manual' && t.type !== 'hybrid') // manual steps export as comments
      .filter((t) => !t.data && !t.variables); // rows / {{vars}} export as loops and template literals
    const { tests: back, warnings } = importSpec(toSpec(tests, { baseUrl: 'http://x' }));
    expect(warnings).toEqual([
      'Line 3: test.use(...) is not imported (set baseUrl in qastudio.yaml)',
    ]);
    expect(back.map((t) => t.title)).toEqual(tests.map((t) => t.title));
    back.forEach((t, i) =>
      expect(t.steps.map(strip), tests[i]?.title).toEqual(tests[i]?.steps.map(strip)),
    );
  });

  it('imports common hand-written code and keeps the rest as raw code', () => {
    const src = `
      import { test, expect } from '@playwright/test';
      test.describe('Checkout', () => {
        test.beforeEach(async ({ page }) => { await page.goto('/'); });
        test('pays', async ({ page }) => {
          await page.goto('https://shop.test/cart', { waitUntil: 'domcontentloaded' });
          await page.getByRole('button', { name: /pay/i }).click();
          await page.locator('#card').first().fill('4242');
          await page.getByTestId('agree').check({ force: true });
          await expect(page.getByText('Thanks')).toBeVisible({ timeout: 9000 });
          await expect(page).toHaveTitle(/Receipt/);
          await expect(page.locator('.item')).toHaveCount(2);
          await page.keyboard.press('Escape');
          const total = await page.locator('#total').textContent();
          expect(total).toBe('$10');
        });
      });`;
    const { tests, warnings } = importSpec(src);
    expect(tests).toHaveLength(1);
    expect(tests[0]?.title).toBe('Checkout › pays');
    const actions = tests[0]?.steps.map((s) => s.action);
    expect(actions).toEqual([
      'navigate',
      'playwright',
      'fill',
      'check',
      'assert',
      'assert',
      'assert',
      'press',
      'playwright',
      'playwright',
    ]);
    expect(tests[0]?.steps[0]).toMatchObject({
      value: 'https://shop.test/cart',
      options: { loadState: 'domcontentloaded' },
    });
    expect(tests[0]?.steps[2]).toMatchObject({
      target: { by: 'css', selector: '#card', nth: 0 },
      value: '4242',
    });
    expect(tests[0]?.steps[3]).toMatchObject({ options: { force: true } });
    expect(tests[0]?.steps[4]?.assert).toEqual({ type: 'visible', timeoutMs: 9000 });
    expect(tests[0]?.steps[5]?.assert).toEqual({ type: 'titleContains', value: 'Receipt' });
    expect(warnings.some((w) => w.includes('beforeEach'))).toBe(true);
    expect(warnings.filter((w) => w.includes('raw Playwright code'))).toHaveLength(3);
  });

  it('runs a raw playwright step', async () => {
    await go('/');
    const r = await c.call('step.execute', {
      sessionId,
      stepIndex: 0,
      step: {
        id: 'p',
        action: 'playwright',
        value:
          "await page.getByTestId('increment').click();\nawait page.getByTestId('increment').click();",
      },
      context: { defaultTimeoutMs: 2000, highlightMs: 0, screenshot: 'never' },
    });
    expect(r.status).toBe('passed');
    expect(await page().getByTestId('count').textContent()).toBe('2');
    const bad = await c.call('step.execute', {
      sessionId,
      stepIndex: 1,
      step: { id: 'q', action: 'playwright', value: 'await page.nope();' },
      context: { defaultTimeoutMs: 2000, highlightMs: 0, screenshot: 'never' },
    });
    expect(bad.error?.kind).toBe('script');
  });

  it('saves page screenshots', async () => {
    await go('/');
    const path = join(new URL('.', import.meta.url).pathname, `.tmp-shot-${process.pid}.png`);
    const r = await c.call('page.screenshot', { sessionId, path });
    expect(r).toMatchObject({ path, width: 1000, height: 800 });
    expect(readFileSync(path).subarray(1, 4).toString()).toBe('PNG');
    const { rmSync } = await import('node:fs');
    rmSync(path);
  });

  it('exports over the protocol', async () => {
    const tc = {
      schemaVersion: 1,
      id: 'T',
      title: 'One',
      steps: [{ id: 'a', action: 'navigate', value: '/' }],
    } as TestCase;
    const { code } = await c.call('spec.export', { tests: [tc], baseUrl: demo.url });
    expect(code).toContain(`await page.goto('/');`);
    expect((await c.call('spec.import', { source: code })).tests[0]?.steps[0]).toEqual({
      id: 's1',
      action: 'navigate',
      value: '/',
    });
  });
});
