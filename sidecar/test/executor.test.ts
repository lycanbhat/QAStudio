/** Step executor end-to-end against the demo app in real Chromium. */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Step, StepContext, StepResult } from '@qastudio/protocol';
import { startDemoServer } from '@qastudio/demo-app';
import { startServer, type SidecarServer } from '../src/server.ts';
import { TestClient } from './client.ts';

const TOKEN = 't';
let sidecar: SidecarServer;
let demo: { server: Server; url: string };
let c: TestClient;
let sessionId: string;
let artifactDir: string;
let n = 0;

beforeAll(async () => {
  sidecar = await startServer({ token: TOKEN });
  demo = await startDemoServer();
  artifactDir = mkdtempSync(join(tmpdir(), 'qas-art-'));
  c = await TestClient.connect(sidecar.port, TOKEN);
  await c.hello();
  const { browserId } = await c.call('browser.launch', { browser: 'chromium' });
  ({ sessionId } = await c.call('session.create', {
    browserId,
    viewport: { width: 1000, height: 800 },
  }));
});
afterAll(async () => {
  c.close();
  await sidecar.close();
  demo.server.close();
  rmSync(artifactDir, { recursive: true, force: true });
});

const ctx = (over: Partial<StepContext> = {}): StepContext => ({
  baseUrl: demo.url,
  defaultTimeoutMs: 3000,
  highlightMs: 0,
  screenshot: 'onFailure',
  artifactDir,
  ...over,
});

async function run(
  step: Omit<Step, 'id'> & { id?: string },
  over: Partial<StepContext> = {},
): Promise<StepResult> {
  const full = { id: `s${++n}`, ...step } as Step;
  return c.call('step.execute', { sessionId, stepIndex: n, step: full, context: ctx(over) });
}

async function ok(step: Omit<Step, 'id'>): Promise<StepResult> {
  const r = await run(step);
  expect(r.error?.message ?? 'no error', `${step.action} should pass`).toBe('no error');
  expect(r.status).toBe('passed');
  return r;
}

describe('login flow', () => {
  it('signs in with the demo account', async () => {
    await ok({ action: 'navigate', value: '/login.html' });
    await ok({
      action: 'assert',
      target: { by: 'role', role: 'button', name: 'Sign in' },
      assert: { type: 'disabled' },
    });
    const fill = await ok({
      action: 'fill',
      target: { by: 'label', text: 'Email' },
      value: 'ada@example.com',
    });
    expect(fill.box?.width).toBeGreaterThan(0);
    await ok({ action: 'fill', target: { by: 'label', text: 'Password' }, value: 'lovelace' });
    await ok({ action: 'click', target: { by: 'role', role: 'button', name: 'Sign in' } });
    await ok({ action: 'waitForUrl', value: 'dashboard' });
    await ok({ action: 'assert', assert: { type: 'urlEquals', value: '/dashboard.html' } });
    await ok({
      action: 'assert',
      assert: {
        type: 'textEquals',
        target: { by: 'role', role: 'heading', name: 'Welcome, Ada' },
        value: 'Welcome, Ada',
      },
    });
    await ok({ action: 'assert', assert: { type: 'titleContains', value: 'Dashboard' } });
    // Highlight events carry the element box for the overlay.
    const hl = c.notes.filter((x) => x.method === 'step.highlight');
    expect(hl.length).toBeGreaterThanOrEqual(3);
    expect(hl[0]!.params).toMatchObject({ sessionId, action: 'assert' });
  });

  it('reports a failed assertion with expected/actual and a screenshot', async () => {
    const r = await run({
      action: 'assert',
      assert: {
        type: 'textEquals',
        target: { by: 'role', role: 'heading' },
        value: 'Welcome, Bob',
        timeoutMs: 300,
      },
    });
    expect(r.status).toBe('failed');
    expect(r.error).toMatchObject({
      kind: 'assertion',
      expected: 'text equals "Welcome, Bob"',
      actual: '"Welcome, Ada"',
    });
    expect(r.screenshotPath && existsSync(r.screenshotPath)).toBe(true);
  });

  it('shows an error for wrong credentials', async () => {
    await ok({ action: 'navigate', value: '/login.html' });
    await ok({ action: 'fill', target: { by: 'label', text: 'Email' }, value: 'ada@example.com' });
    await ok({ action: 'fill', target: { by: 'label', text: 'Password' }, value: 'nope' });
    await ok({ action: 'press', target: { by: 'label', text: 'Password' }, value: 'Enter' });
    await ok({
      action: 'assert',
      target: { by: 'role', role: 'alert' },
      assert: { type: 'textContains', value: 'invalid', ignoreCase: true },
    });
  });
});

describe('locator problems', () => {
  it('classifies missing and ambiguous targets', async () => {
    await ok({ action: 'navigate', value: '/modal.html' });
    const missing = await run({
      action: 'click',
      target: { by: 'role', role: 'button', name: 'Nope' },
      timeoutMs: 300,
    });
    expect(missing.error).toMatchObject({
      kind: 'notFound',
      message: 'No element matches button "Nope"',
    });
    expect(missing.matchedCount).toBe(0);
    const ambiguous = await run({
      action: 'click',
      target: { by: 'role', role: 'button', name: 'Delete' },
      timeoutMs: 300,
    });
    expect(ambiguous.error?.kind).toBe('ambiguous');
  });

  it('heals with a fallback locator', async () => {
    const r = await ok({
      action: 'click',
      target: { by: 'css', selector: '#gone' },
      fallbacks: [
        { by: 'testId', testId: 'also-gone' },
        { by: 'role', role: 'button', name: 'Load data' },
      ],
    });
    expect(r.healedWith).toBe(1);
    await ok({
      action: 'assert',
      target: { by: 'testId', testId: 'loaded' },
      assert: { type: 'textEquals', value: 'Loaded 42 records' },
    });
  });
});

describe('forms, tables, modals', () => {
  it('fills and submits a form', async () => {
    await ok({ action: 'navigate', value: '/form.html' });
    await ok({ action: 'click', target: { by: 'role', role: 'button', name: 'Send' } });
    await ok({
      action: 'assert',
      target: { by: 'role', role: 'alert' },
      assert: { type: 'textContains', value: 'accepting the terms' },
    });
    await ok({ action: 'fill', target: { by: 'label', text: 'Full name' }, value: 'Grace Hopper' });
    await ok({
      action: 'type',
      target: { by: 'label', text: 'Email' },
      value: 'grace@example.com',
    });
    await ok({ action: 'selectOption', target: { by: 'label', text: 'Country' }, value: 'India' });
    await ok({ action: 'check', target: { by: 'label', text: 'Pro' } });
    await ok({ action: 'check', target: { by: 'label', text: 'Subscribe to newsletter' } });
    await ok({ action: 'uncheck', target: { by: 'label', text: 'Subscribe to newsletter' } });
    await ok({
      action: 'assert',
      target: { by: 'label', text: 'Subscribe to newsletter' },
      assert: { type: 'unchecked' },
    });
    await ok({ action: 'check', target: { by: 'label', text: 'I accept the terms' } });
    await ok({ action: 'click', target: { by: 'role', role: 'button', name: 'Send' } });
    await ok({
      action: 'assert',
      target: { by: 'testId', testId: 'summary-country' },
      assert: { type: 'textEquals', value: 'India' },
    });
    await ok({
      action: 'assert',
      target: { by: 'testId', testId: 'summary-plan' },
      assert: { type: 'textEquals', value: 'pro' },
    });
    await ok({
      action: 'assert',
      target: { by: 'label', text: 'Full name' },
      assert: { type: 'valueEquals', value: 'Grace Hopper' },
    });
  });

  it('filters and sorts a table', async () => {
    await ok({ action: 'navigate', value: '/table.html' });
    await ok({
      action: 'fill',
      target: { by: 'placeholder', text: 'Filter by name or role' },
      value: 'engineer',
    });
    await ok({
      action: 'assert',
      target: { by: 'testId', testId: 'row-count' },
      assert: { type: 'textEquals', value: 'Showing 3 of 10' },
    });
    await ok({
      action: 'assert',
      target: { by: 'css', selector: 'tbody tr' },
      assert: { type: 'count', count: 3 },
    });
    await ok({ action: 'click', target: { by: 'role', role: 'columnheader', name: 'Age' } });
    await ok({ action: 'dblclick', target: { by: 'role', role: 'columnheader', name: 'Age' } });
    await ok({
      action: 'assert',
      target: { by: 'role', role: 'columnheader', name: 'Age' },
      assert: { type: 'attributeEquals', attribute: 'aria-sort', value: 'ascending' },
    });
    await ok({
      action: 'assert',
      target: { by: 'css', selector: 'tbody tr', nth: 0 },
      assert: { type: 'textMatches', value: '/^Ada Lovelace/' },
    });
  });

  it('confirms a modal and waits for slow content', async () => {
    await ok({ action: 'navigate', value: '/modal.html' });
    await ok({ action: 'click', target: { by: 'role', role: 'button', name: 'Delete', nth: 1 } });
    await ok({
      action: 'assert',
      target: { by: 'role', role: 'dialog' },
      assert: { type: 'visible' },
    });
    await ok({ action: 'click', target: { by: 'css', selector: '#ok' } });
    await ok({
      action: 'assert',
      target: { by: 'role', role: 'status' },
      assert: { type: 'textContains', value: 'Beta deleted' },
    });
    await ok({
      action: 'assert',
      target: { by: 'role', role: 'dialog' },
      assert: { type: 'hidden' },
    });
    await ok({
      action: 'assert',
      target: { by: 'role', role: 'button', name: 'Delete' },
      assert: { type: 'count', count: 2 },
    });
    await ok({ action: 'click', target: { by: 'role', role: 'button', name: 'Load data' } });
    await ok({ action: 'waitFor', target: { by: 'testId', testId: 'loaded' } });
    await ok({
      action: 'assert',
      target: { by: 'role', role: 'progressbar' },
      assert: { type: 'visible', not: true },
    });
  });
});

describe('other actions and validation', () => {
  it('handles hover, scroll, wait, history, evaluate and keyboard', async () => {
    await ok({ action: 'navigate', value: '/' });
    await ok({
      action: 'hover',
      target: { by: 'role', role: 'button', name: 'Click me', exact: true },
    });
    await ok({
      action: 'rightClick',
      target: { by: 'role', role: 'button', name: 'Right-click me' },
    });
    await ok({
      action: 'assert',
      target: { by: 'testId', testId: 'context-result' },
      assert: { type: 'textEquals', value: 'context menu opened' },
    });
    await ok({ action: 'scroll', value: '0,500' });
    expect(
      Number((await ok({ action: 'evaluate', value: 'window.scrollY' })).output),
    ).toBeGreaterThan(100);
    await ok({ action: 'scroll', target: { by: 'testId', testId: 'increment' } });
    await ok({ action: 'click', target: { by: 'label', text: 'Your name' } });
    await ok({ action: 'press', value: 'Shift+A' });
    await ok({
      action: 'assert',
      target: { by: 'testId', testId: 'echo' },
      assert: { type: 'textEquals', value: 'A' },
    });
    await ok({
      action: 'assert',
      target: { by: 'label', text: 'Your name' },
      assert: { type: 'focused' },
    });
    await ok({ action: 'wait', value: '50' });
    await ok({ action: 'navigate', value: '/second.html' });
    await ok({ action: 'goBack' });
    await ok({ action: 'assert', assert: { type: 'urlMatches', value: '/\\/$/' } });
    await ok({ action: 'goForward' });
    await ok({ action: 'reload' });
    await ok({ action: 'waitForLoadState', options: { loadState: 'domcontentloaded' } });
    await ok({ action: 'assert', assert: { type: 'titleEquals', value: 'QA Demo — Second' } });
  });

  it('skips disabled and manual steps', async () => {
    expect(await run({ action: 'click', enabled: false })).toMatchObject({
      status: 'skipped',
      skipReason: 'disabled',
    });
    expect(await run({ action: 'manual', description: 'Check the logo' })).toMatchObject({
      status: 'skipped',
      skipReason: 'manual step',
    });
  });

  it('rejects invalid steps and reports script and navigation errors', async () => {
    expect((await run({ action: 'click' })).error).toMatchObject({ kind: 'invalidStep' });
    expect(
      (await run({ action: 'fill', target: { by: 'css', selector: 'input' } })).error,
    ).toMatchObject({ kind: 'invalidStep' });
    expect((await run({ action: 'wait', value: 'soon' })).error).toMatchObject({
      kind: 'invalidStep',
    });
    expect((await run({ action: 'assert' })).error).toMatchObject({ kind: 'invalidStep' });
    expect(
      (await run({ action: 'evaluate', value: 'throw new Error("boom")' })).error,
    ).toMatchObject({ kind: 'script' });
    const nav = await run({ action: 'navigate', value: 'http://127.0.0.1:1/' });
    expect(nav.error?.kind).toBe('navigation');
  });

  it('can always screenshot', async () => {
    const r = await run({ action: 'navigate', value: '/' }, { screenshot: 'always' });
    expect(r.screenshotPath && existsSync(r.screenshotPath)).toBe(true);
  });
});
