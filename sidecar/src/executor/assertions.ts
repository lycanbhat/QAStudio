import type { Locator as PwLocator, Page } from 'playwright-core';
import type { ApiResponse, Assertion } from '@qastudio/protocol';
import { extractJsonPath } from '../api.ts';
import { StepFailure, shortMessage } from './errors.ts';

const POLL_MS = 100;
const q = (s: string) => JSON.stringify(s);
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Check {
  /** Human description of what is expected, e.g. `text contains "Ada"`. */
  expected: string;
  /** Returns the actual value and whether the (un-negated) condition holds. */
  probe: () => Promise<{ pass: boolean; actual: string }>;
}

export interface AssertionEnv {
  page: Page;
  /** Locator for element assertions (assertion target or step target). */
  target: PwLocator | null;
  targetLabel: string | null;
  baseUrl: string | undefined;
  apiResponse?: ApiResponse;
}

/** Turn a "/regex/flags" or plain string into a RegExp. */
export function toRegExp(source: string, ignoreCase = false): RegExp {
  const m = /^\/(.*)\/([a-z]*)$/s.exec(source);
  if (m) {
    const [, body = '', flags = ''] = m;
    return new RegExp(body, ignoreCase && !flags.includes('i') ? `${flags}i` : flags);
  }
  return new RegExp(source, ignoreCase ? 'i' : '');
}

function resolveUrl(value: string, baseUrl: string | undefined): string {
  try {
    return new URL(value, baseUrl).href;
  } catch {
    return value;
  }
}

function needs<T>(v: T | undefined, what: string, type: string): T {
  if (v === undefined) throw new StepFailure('invalidStep', `Assertion "${type}" needs ${what}`);
  return v;
}

/** Wrap an element probe: report "element not found" instead of throwing. */
function el(
  target: PwLocator | null,
  type: string,
  fn: (l: PwLocator) => Promise<{ pass: boolean; actual: string }>,
) {
  const loc = needs(target ?? undefined, 'a target', type);
  return async () => {
    const n = await loc.count();
    if (n === 0) return { pass: false, actual: 'no matching element' };
    if (n > 1) return { pass: false, actual: `${n} matching elements (expected one)` };
    return fn(loc);
  };
}

function textCheck(
  a: Assertion,
  target: PwLocator | null,
  mode: 'equals' | 'contains' | 'matches',
): Check {
  const value = needs(a.value, 'a value', a.type);
  const ic = a.ignoreCase ?? false;
  const cmp = (actual: string) => {
    if (mode === 'matches') return toRegExp(value, ic).test(actual);
    const [x, y] = ic
      ? [norm(actual).toLowerCase(), norm(value).toLowerCase()]
      : [norm(actual), norm(value)];
    return mode === 'equals' ? x === y : x.includes(y);
  };
  return {
    expected: `text ${mode} ${mode === 'matches' ? value : q(value)}`,
    probe: el(target, a.type, async (l) => {
      const actual = norm(await l.innerText({ timeout: POLL_MS * 5 }));
      return { pass: cmp(actual), actual: q(actual) };
    }),
  };
}

function buildCheck(a: Assertion, env: AssertionEnv): Check {
  const t = env.target;
  const bool = (
    label: string,
    fn: (l: PwLocator) => Promise<boolean>,
    yes: string,
    no: string,
  ): Check => ({
    expected: label,
    probe: el(t, a.type, async (l) => {
      const v = await fn(l);
      return { pass: v, actual: v ? yes : no };
    }),
  });
  switch (a.type) {
    case 'visible':
      return {
        expected: 'visible',
        probe: async () => {
          const loc = needs(t ?? undefined, 'a target', a.type);
          const n = await loc.count();
          if (n === 0) return { pass: false, actual: 'no matching element' };
          const v = await loc.first().isVisible();
          return { pass: v, actual: v ? 'visible' : 'hidden' };
        },
      };
    case 'hidden':
      return {
        expected: 'hidden',
        probe: async () => {
          const loc = needs(t ?? undefined, 'a target', a.type);
          const n = await loc.count();
          if (n === 0) return { pass: true, actual: 'not present' };
          const v = await loc.first().isVisible();
          return { pass: !v, actual: v ? 'visible' : 'hidden' };
        },
      };
    case 'enabled':
      return bool('enabled', (l) => l.isEnabled(), 'enabled', 'disabled');
    case 'disabled':
      return bool('disabled', (l) => l.isDisabled(), 'disabled', 'enabled');
    case 'checked':
      return bool('checked', (l) => l.isChecked(), 'checked', 'unchecked');
    case 'unchecked':
      return bool('unchecked', async (l) => !(await l.isChecked()), 'unchecked', 'checked');
    case 'editable':
      return bool('editable', (l) => l.isEditable(), 'editable', 'not editable');
    case 'focused':
      return bool(
        'focused',
        (l) => l.evaluate((e) => e === document.activeElement),
        'focused',
        'not focused',
      );
    case 'textEquals':
      return textCheck(a, t, 'equals');
    case 'textContains':
      return textCheck(a, t, 'contains');
    case 'textMatches':
      return textCheck(a, t, 'matches');
    case 'valueEquals': {
      const value = needs(a.value, 'a value', a.type);
      return {
        expected: `value ${q(value)}`,
        probe: el(t, a.type, async (l) => {
          const v = await l.inputValue({ timeout: POLL_MS * 5 });
          return {
            pass: a.ignoreCase ? v.toLowerCase() === value.toLowerCase() : v === value,
            actual: q(v),
          };
        }),
      };
    }
    case 'attributeEquals':
    case 'attributeContains': {
      const name = needs(a.attribute, 'an attribute name', a.type);
      const value = needs(a.value, 'a value', a.type);
      const contains = a.type === 'attributeContains';
      return {
        expected: `attribute ${name} ${contains ? 'contains' : 'equals'} ${q(value)}`,
        probe: el(t, a.type, async (l) => {
          const v = await l.getAttribute(name, { timeout: POLL_MS * 5 });
          if (v === null) return { pass: false, actual: `no ${name} attribute` };
          return { pass: contains ? v.includes(value) : v === value, actual: q(v) };
        }),
      };
    }
    case 'count': {
      const want = a.count ?? (a.value !== undefined ? Number(a.value) : undefined);
      if (want === undefined || Number.isNaN(want))
        throw new StepFailure('invalidStep', 'Assertion "count" needs count');
      const loc = needs(t ?? undefined, 'a target', a.type);
      return {
        expected: `count ${want}`,
        probe: async () => {
          const n = await loc.count();
          return { pass: n === want, actual: String(n) };
        },
      };
    }
    case 'urlEquals':
    case 'urlContains':
    case 'urlMatches': {
      const value = needs(a.value, 'a value', a.type);
      const expectedUrl = a.type === 'urlEquals' ? resolveUrl(value, env.baseUrl) : value;
      return {
        expected: `URL ${a.type.slice(3).toLowerCase()} ${q(expectedUrl)}`,
        probe: async () => {
          const url = env.page.url();
          const pass =
            a.type === 'urlEquals'
              ? url === expectedUrl
              : a.type === 'urlContains'
                ? url.includes(value)
                : toRegExp(value, a.ignoreCase).test(url);
          return { pass, actual: q(url) };
        },
      };
    }
    case 'titleEquals':
    case 'titleContains': {
      const value = needs(a.value, 'a value', a.type);
      return {
        expected: `title ${a.type === 'titleEquals' ? 'equals' : 'contains'} ${q(value)}`,
        probe: async () => {
          const title = await env.page.title();
          const [x, y] = a.ignoreCase ? [title.toLowerCase(), value.toLowerCase()] : [title, value];
          return { pass: a.type === 'titleEquals' ? x === y : x.includes(y), actual: q(title) };
        },
      };
    }
    case 'apiStatus': {
      const value = needs(a.value, 'an expected status code (e.g. 200 or 2xx)', a.type).trim();
      const res = needs(env.apiResponse, 'a preceding callApi action', a.type);
      const pass = /^[1-5]xx$/i.test(value)
        ? Math.floor(res.status / 100) === Number(value[0])
        : res.status === Number(value);
      return {
        expected: `API status ${value}`,
        probe: async () => ({ pass, actual: String(res.status) }),
      };
    }
    case 'apiBodyContains': {
      const value = needs(a.value, 'a value', a.type);
      const res = needs(env.apiResponse, 'a preceding callApi action', a.type);
      const pass = a.ignoreCase
        ? res.body.toLowerCase().includes(value.toLowerCase())
        : res.body.includes(value);
      return {
        expected: `API body contains ${q(value)}`,
        probe: async () => ({ pass, actual: q(res.body.slice(0, 200)) }),
      };
    }
    case 'apiJsonPath': {
      const path = needs(a.attribute, 'a JSON path (attribute)', a.type);
      const value = needs(a.value, 'an expected value', a.type);
      const res = needs(env.apiResponse, 'a preceding callApi action', a.type);
      const got = extractJsonPath(res.body, path);
      const actualStr =
        got === undefined ? 'undefined' : typeof got === 'string' ? got : JSON.stringify(got);
      const pass =
        got !== undefined &&
        (a.ignoreCase ? actualStr.toLowerCase() === value.toLowerCase() : actualStr === value);
      return {
        expected: `JSON ${path} equals ${q(value)}`,
        probe: async () => ({ pass, actual: q(actualStr) }),
      };
    }
    case 'screenshotMatch':
      // Evaluated by the Rust runner using qa-core::visual after capturing the PNG.
      return { expected: 'screenshotMatch', probe: async () => ({ pass: true, actual: 'ok' }) };
  }
}

/** Poll an assertion until it holds or the timeout expires. */
export async function runAssertion(
  a: Assertion,
  env: AssertionEnv,
  timeoutMs: number,
): Promise<void> {
  const check = buildCheck(a, env);
  const negate = a.not ?? false;
  const expected = `${negate ? 'not ' : ''}${check.expected}`;
  const deadline = Date.now() + timeoutMs;
  let actual: string;
  for (;;) {
    try {
      const r = await check.probe();
      actual = r.actual;
      if (r.pass !== negate) return;
    } catch (e) {
      if (e instanceof StepFailure) throw e;
      actual = shortMessage(e);
    }
    if (Date.now() >= deadline || env.apiResponse !== undefined) {
      const subject =
        env.targetLabel && !a.type.startsWith('url') && !a.type.startsWith('title')
          ? `${env.targetLabel}: `
          : '';
      throw new StepFailure('assertion', `Expected ${subject}${expected}, got ${actual}`, {
        expected,
        actual,
      });
    }
    await sleep(POLL_MS);
  }
}
