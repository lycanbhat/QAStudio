/** Helpers shared by the Selenium and Cypress generators. */
import type { Locator, Step, TestCase } from '@qastudio/protocol';
import { toCss, toXPath } from './selectors.ts';
import { describeAssertion, stepLabel } from './label.ts';

/** A value split into literal text and `{{variables}}`. */
export type Part = { text: string } | { variable: string };

export function parts(s: string): Part[] {
  const out: Part[] = [];
  let last = 0;
  for (const m of s.matchAll(/\\\{\{|\{\{\s*([^{}]+?)\s*\}\}/g)) {
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    out.push(m[1] === undefined ? { text: '{{' } : { variable: m[1] });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out.length ? out : [{ text: '' }];
}

/** Selenium-style selector for a locator: CSS when it can be, else XPath. */
export function bySelector(l: Locator): { by: 'css' | 'xpath'; value: string } {
  const css = toCss(l);
  if (css) return { by: 'css', value: css };
  const xpath = toXPath(l);
  if (xpath) return { by: 'xpath', value: xpath };
  // CSS too complex for XPath, with an nth: keep CSS and pick the n-th match in code.
  return { by: 'css', value: l.by === 'css' ? l.selector : '*' };
}

/** n-th match that `bySelector` couldn't fold into the selector. */
export function extraNth(l: Locator): number | undefined {
  return l.by === 'css' && l.nth !== undefined && !toCss(l) && !toXPath(l) ? l.nth : undefined;
}

/** An iframe selector from a step's `frame` (Playwright's `iframe >> nth=2` becomes XPath). */
export function frameSelector(sel: string): { by: 'css' | 'xpath'; value: string } {
  const m = /^(.*?)\s*>>\s*nth=(\d+)$/.exec(sel);
  if (m) return { by: 'xpath', value: `(//${m[1] || 'iframe'})[${Number(m[2]) + 1}]` };
  return { by: 'css', value: sel };
}

/** Lines of comments describing a step, for steps that have no code equivalent. */
export function stepComment(s: Step): string {
  if (s.action === 'manual') return `Manual: ${s.description ?? ''}`.trim();
  return stepLabel(s);
}

/** Expected result in words, if any. */
export function expectedText(s: Step): string | undefined {
  if (s.expected?.trim()) return s.expected.trim();
  if (s.action === 'assert' && s.assert) return describeAssertion(s.assert, s.target);
  return undefined;
}

/** Selenium key names for Playwright key names. */
export const KEYS: Record<string, string> = {
  Enter: 'ENTER',
  Tab: 'TAB',
  Escape: 'ESCAPE',
  Backspace: 'BACK_SPACE',
  Delete: 'DELETE',
  ArrowUp: 'ARROW_UP',
  ArrowDown: 'ARROW_DOWN',
  ArrowLeft: 'ARROW_LEFT',
  ArrowRight: 'ARROW_RIGHT',
  Home: 'HOME',
  End: 'END',
  PageUp: 'PAGE_UP',
  PageDown: 'PAGE_DOWN',
  Space: 'SPACE',
  Control: 'CONTROL',
  Meta: 'COMMAND',
  ControlOrMeta: 'CONTROL',
  Shift: 'SHIFT',
  Alt: 'ALT',
};

/** Rows for data-driven tests (inline only; file data is noted in a comment). */
export const rowsOf = (tc: TestCase): Record<string, string>[] => tc.data?.rows ?? [];

/** A safe identifier from a title: "Sign in works" -> "sign_in_works". */
export function snake(s: string): string {
  const id = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return /^[a-z_]/.test(id) ? id || 'test' : `t_${id}`;
}

export function camel(s: string): string {
  const parts = snake(s).split('_').filter(Boolean);
  return parts.map((p, i) => (i ? p.charAt(0).toUpperCase() + p.slice(1) : p)).join('') || 'test';
}

/** Join a relative URL to the base URL at run time is left to the generated code. */
export const isAbsolute = (u: string) => /^[a-z][a-z0-9+.-]*:/i.test(u);
