import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { Locator, Step, TestCase } from '@qastudio/protocol';
import {
  cssToXPath,
  locatorCode,
  stepCode,
  stepLabel,
  toCss,
  toSpec,
  toXPath,
  xpathLiteral,
} from '../src/index.ts';

const here = new URL('.', import.meta.url).pathname;

describe('locatorCode', () => {
  it.each<[Locator, string]>([
    [
      { by: 'role', role: 'button', name: 'Sign in' },
      `page.getByRole('button', { name: 'Sign in' })`,
    ],
    [
      { by: 'role', role: 'heading', exact: true, name: "Ada's" },
      `page.getByRole('heading', { name: 'Ada\\'s', exact: true })`,
    ],
    [{ by: 'label', text: 'Email' }, `page.getByLabel('Email')`],
    [{ by: 'testId', testId: 'x', nth: 2 }, `page.getByTestId('x').nth(2)`],
    [{ by: 'css', selector: 'tbody tr' }, `page.locator('tbody tr')`],
    [{ by: 'xpath', selector: '//a' }, `page.locator('xpath=//a')`],
    [{ by: 'text', text: 'Hi', exact: true }, `page.getByText('Hi', { exact: true })`],
  ])('%j', (l, code) => expect(locatorCode(l)).toBe(code));
});

describe('stepCode', () => {
  const s = (step: Omit<Step, 'id'>) => stepCode({ id: 'x', ...step } as Step);
  it('maps actions and assertions', () => {
    expect(s({ action: 'navigate', value: '/a' })).toEqual([`await page.goto('/a');`]);
    expect(
      s({
        action: 'click',
        target: { by: 'role', role: 'button', name: 'Go' },
        options: { modifiers: ['Shift'] },
        timeoutMs: 500,
      }),
    ).toEqual([
      `await page.getByRole('button', { name: 'Go' }).click({ modifiers: ['Shift'], timeout: 500 });`,
    ]);
    expect(s({ action: 'rightClick', target: { by: 'css', selector: '#m' } })).toEqual([
      `await page.locator('#m').click({ button: 'right' });`,
    ]);
    expect(s({ action: 'press', value: 'Enter' })).toEqual([`await page.keyboard.press('Enter');`]);
    expect(s({ action: 'waitForUrl', value: 'dashboard.html' })).toEqual([
      `await page.waitForURL(/dashboard\\.html/);`,
    ]);
    expect(s({ action: 'assert', assert: { type: 'urlContains', value: '/login.html' } })).toEqual([
      `await expect(page).toHaveURL(/\\/login\\.html/);`,
    ]);
    expect(
      s({
        action: 'assert',
        target: { by: 'role', role: 'alert' },
        assert: { type: 'textContains', value: 'invalid', ignoreCase: true, not: true },
      }),
    ).toEqual([
      `await expect(page.getByRole('alert')).not.toContainText('invalid', { ignoreCase: true });`,
    ]);
    expect(
      s({ action: 'assert', target: { by: 'css', selector: 'x' }, assert: { type: 'unchecked' } }),
    ).toEqual([`await expect(page.locator('x')).not.toBeChecked();`]);
    expect(
      s({
        action: 'assert',
        target: { by: 'css', selector: 'x' },
        assert: { type: 'textMatches', value: '/^Ada/i' },
      }),
    ).toEqual([`await expect(page.locator('x')).toHaveText(/^Ada/i);`]);
    expect(
      s({
        action: 'fill',
        target: { by: 'label', text: 'Email' },
        value: 'a',
        assert: { type: 'valueEquals', value: 'a' },
      }),
    ).toEqual([
      `await page.getByLabel('Email').fill('a');`,
      `await expect(page.getByLabel('Email')).toHaveValue('a');`,
    ]);
    expect(() => s({ action: 'click' })).toThrow('needs a target');
  });

  it('reaches into iframes with frameLocator', () => {
    expect(
      s({
        action: 'fill',
        frame: ['#payment', "iframe[name='card']"],
        target: { by: 'label', text: 'Card number' },
        fallbacks: [{ by: 'css', selector: '#number' }],
        value: '4111',
      }),
    ).toEqual([
      `// fallbacks: page.frameLocator('#payment').frameLocator('iframe[name=\\'card\\']').locator('#number')`,
      `await page.frameLocator('#payment').frameLocator('iframe[name=\\'card\\']').getByLabel('Card number').fill('4111');`,
    ]);
    expect(
      s({
        action: 'assert',
        frame: ['#payment'],
        target: { by: 'role', role: 'status' },
        assert: { type: 'textEquals', value: 'Paid' },
      }),
    ).toEqual([
      `await expect(page.frameLocator('#payment').getByRole('status')).toHaveText('Paid');`,
    ]);
  });
});

describe('stepLabel', () => {
  const cases = JSON.parse(readFileSync(join(here, 'labels.json'), 'utf8')) as {
    step: Step;
    label: string;
  }[];
  it.each(cases)('$label', ({ step, label }) => expect(stepLabel(step)).toBe(label));
});

describe('toSpec', () => {
  it('generates a readable spec for the demo project', () => {
    const dir = join(here, '../../../examples/demo-project/tests/auth');
    const tests = readdirSync(dir).map(
      (f) => parse(readFileSync(join(dir, f), 'utf8')) as TestCase,
    );
    const code = toSpec(tests, { baseUrl: 'http://127.0.0.1:4400' });
    expect(code).toContain(`import { test, expect } from '@playwright/test';`);
    expect(code).toContain(`test.use({ baseURL: 'http://127.0.0.1:4400' });`);
    expect(code).toContain(
      `test('Sign in with valid credentials', { tag: ['@smoke', '@auth'] }, async ({ page }) => {`,
    );
    expect(code).toContain(
      `  await expect(page.getByRole('button', { name: 'Sign in' })).toBeDisabled();`,
    );
    expect(code).toContain(`  // fallbacks: page.locator('#submit')`);
  });
});

describe('variables', () => {
  const step = (s: Partial<Step>) => ({ id: 's', action: 'fill', ...s }) as Step;

  it('turns {{name}} into template literals and keeps \\{{ literal', () => {
    expect(stepCode(step({ action: 'navigate', value: '/u/{{id}}?q={{first name}}' }))).toEqual([
      "await page.goto(`/u/${vars.id}?q=${vars['first name']}`);",
    ]);
    expect(
      stepCode(step({ target: { by: 'label', text: '{{field}}' }, value: '\\{{raw}} `x` ${y}' })),
    ).toEqual(["await page.getByLabel(`${vars.field}`).fill('{{raw}} `x` ${y}');"]);
    expect(stepCode(step({ action: 'navigate', value: '{{$uuid}}-{{$fake.email}}' }))[0]).toContain(
      "`${crypto.randomUUID()}-${fake('email')}`",
    );
  });

  it('builds a RegExp at run time for URL checks with variables', () => {
    const [line] = stepCode(
      step({ action: 'assert', assert: { type: 'urlContains', value: '/orders/{{id}}' } }),
    );
    expect(line).toBe(
      "await expect(page).toHaveURL(new RegExp(`/orders/${vars.id}`.replace(/[.*+?^${}()|[\\]\\\\/]/g, '\\\\$&')));",
    );
  });

  it('stores setVariable and evaluate results', () => {
    expect(
      stepCode(step({ action: 'setVariable', value: 'x{{a}}', options: { variable: 'b' } })),
    ).toEqual(['vars.b = `x${vars.a}`;']);
    expect(
      stepCode(
        step({ action: 'evaluate', value: 'document.title', options: { variable: 'title' } }),
      ),
    ).toEqual(["vars.title = String(await page.evaluate('document.title'));"]);
  });

  it('emits one test per data row with a vars object', () => {
    const code = toSpec([
      {
        schemaVersion: 1,
        id: 'T1',
        title: 'Rows',
        variables: { page: '/a' },
        data: { rows: [{ email: 'a@x', 'full name': 'A' }] },
        steps: [
          step({ action: 'navigate', value: '{{page}}?e={{email}}' }),
          step({ value: '{{$fake.name}}', target: { by: 'css', selector: '#n' } }),
        ],
      } as TestCase,
    ]);
    expect(code).toContain(
      `for (const [i, row] of [\n  { email: 'a@x', 'full name': 'A' },\n].entries()) {`,
    );
    expect(code).toContain('  test(`Rows #${i + 1}`, async ({ page }) => {');
    expect(code).toContain(
      "    const vars: Record<string, string> = { ...(process.env as Record<string, string>), ...{ page: '/a' }, ...row };",
    );
    expect(code).toContain('function fake(kind: string): string {');
  });

  it('emits page.route calls for mocks', () => {
    const code = toSpec([
      {
        schemaVersion: 1,
        id: 'M1',
        title: 'Mocked API',
        useAuth: 'admin',
        mocks: [
          {
            url: '**/api/items',
            method: 'GET',
            status: 200,
            contentType: 'application/json',
            body: '[]',
          },
          { url: '**/ads/*', abort: true },
        ],
        steps: [{ id: 's1', action: 'navigate', value: '/' }],
      } as TestCase,
    ]);
    expect(code).toContain('// Auth state: admin');
    expect(code).toContain(
      `await page.route('**/api/items', async (route) => { if (route.request().method() !== 'GET') return route.fallback(); await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }); });`,
    );
    expect(code).toContain(
      `await page.route('**/ads/*', async (route) => { await route.abort(); });`,
    );
  });

  it('generates Playwright code for API, visual, a11y and perf steps', () => {
    const code = toSpec([
      {
        schemaVersion: 1,
        id: 'SPEC-7',
        title: 'Specialized steps',
        steps: [
          {
            id: 'api',
            action: 'callApi',
            value: '/api/session',
            options: {
              api: {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: '{"ok":true}',
                extract: { token: '$.token' },
              },
            },
            assert: { type: 'apiJsonPath', attribute: 'user.role', value: 'admin' },
          },
          {
            id: 'vis',
            action: 'assert',
            assert: {
              type: 'screenshotMatch',
              baseline: 'dashboard',
              threshold: 0.5,
              fullPage: true,
            },
          },
          { id: 'a11y', action: 'a11yScan', value: '#app' },
          { id: 'perf', action: 'perfCheck' },
        ],
      } as TestCase,
    ]);
    expect(code).toContain(`page.request.fetch('/api/session'`);
    expect(code).toContain(`vars.token = String('token'.split('.').filter(Boolean)`);
    expect(code).toContain(`toHaveScreenshot('dashboard.png'`);
    expect(code).toContain(`Accessibility scan (#app)`);
    expect(code).toContain(`Performance check`);
  });
});

describe('selectors', () => {
  it('quotes XPath literals', () => {
    expect(xpathLiteral('a')).toBe(`'a'`);
    expect(xpathLiteral(`it's`)).toBe(`"it's"`);
    expect(xpathLiteral(`it's "x"`)).toBe(`concat('it', "'", 's "x"')`);
  });
  it('turns simple CSS into XPath and refuses the rest', () => {
    expect(cssToXPath('#email')).toBe(`//*[@id='email']`);
    expect(cssToXPath('form > input[name="q"].big')).toBe(
      `//form/input[@name='q'][contains(concat(' ', normalize-space(@class), ' '), ' big ')]`,
    );
    expect(cssToXPath('li:nth-child(2)')).toBeNull();
  });
  it('gives CSS only where CSS can express the locator', () => {
    expect(toCss({ by: 'testId', testId: 'x' })).toBe('[data-testid="x"]');
    expect(toCss({ by: 'placeholder', text: 'Search', exact: true })).toBe(
      '[placeholder="Search"]',
    );
    expect(toCss({ by: 'role', role: 'button', name: 'Go' })).toBeNull();
    expect(toXPath({ by: 'testId', testId: 'x', nth: 1 })).toBe(`(//*[@data-testid='x'])[2]`);
  });
});
