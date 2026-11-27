/**
 * Test model -> Playwright Test code. Output is meant to be read and kept, so it
 * uses the recommended locator APIs and web-first assertions.
 */
import type { Assertion, Step, StepOptions, TestCase } from '@qastudio/protocol';
import { locatorCode, str } from './locator.ts';
import { stepLabel } from './label.ts';

export interface SpecOptions {
  /** Emitted as `test.use({ baseURL })` so relative URLs keep working. */
  baseUrl?: string | undefined;
  /** Header comment, e.g. where the file came from. */
  header?: string;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** "/re/flags" stays a regex literal; anything else becomes a literal-matching regex. */
function regexLiteral(src: string, literal: boolean, ignoreCase = false): string {
  const m = /^\/(.*)\/([a-z]*)$/s.exec(src);
  if (!literal && m) {
    const [, body = '', flags = ''] = m;
    return `/${body}/${ignoreCase && !flags.includes('i') ? `${flags}i` : flags}`;
  }
  const body = literal ? escapeRegExp(src) : src.replace(/\//g, '\\/');
  return `/${body}/${ignoreCase ? 'i' : ''}`;
}

function obj(o: Record<string, unknown>): string {
  const parts = Object.entries(o)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => {
      if (typeof v === 'string') return `${k}: ${str(v)}`;
      if (Array.isArray(v))
        return `${k}: [${v.map((x) => (typeof x === 'string' ? str(x) : String(x))).join(', ')}]`;
      return `${k}: ${String(v)}`;
    });
  return parts.length ? `{ ${parts.join(', ')} }` : '';
}

const withOpts = (o: Record<string, unknown>) => {
  const s = obj(o);
  return s ? `, ${s}` : '';
};

function actionOpts(step: Step, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const o: StepOptions = step.options ?? {};
  return {
    ...extra,
    clickCount: o.clickCount,
    modifiers: o.modifiers,
    force: o.force || undefined,
    timeout: step.timeoutMs,
  };
}

function assertionCode(a: Assertion, stepTarget: Step['target']): string {
  const target = a.target ?? stepTarget;
  const subject = (() => {
    if (a.type.startsWith('url') || a.type.startsWith('title')) return 'page';
    if (!target) throw new Error(`assertion "${a.type}" needs a target`);
    return locatorCode(target);
  })();
  const e = `expect(${subject})${a.not ? '.not' : ''}`;
  const timeout = a.timeoutMs !== undefined ? { timeout: a.timeoutMs } : {};
  const ic = a.ignoreCase ? { ignoreCase: true } : {};
  const v = a.value ?? '';
  const one = (matcher: string, arg?: string, o: Record<string, unknown> = {}) => {
    const rest = obj({ ...o, ...timeout });
    const args = [arg, rest].filter((x) => x !== undefined && x !== '').join(', ');
    return `await ${e}.${matcher}(${args});`;
  };
  switch (a.type) {
    case 'visible':
      return one('toBeVisible');
    case 'hidden':
      return one('toBeHidden');
    case 'enabled':
      return one('toBeEnabled');
    case 'disabled':
      return one('toBeDisabled');
    case 'checked':
      return one('toBeChecked');
    case 'unchecked':
      return `await expect(${subject})${a.not ? '' : '.not'}.toBeChecked(${obj(timeout)});`;
    case 'editable':
      return one('toBeEditable');
    case 'focused':
      return one('toBeFocused');
    case 'textEquals':
      return one('toHaveText', str(v), ic);
    case 'textContains':
      return one('toContainText', str(v), ic);
    case 'textMatches':
      return one('toHaveText', regexLiteral(v, false, a.ignoreCase));
    case 'valueEquals':
      return a.ignoreCase
        ? one('toHaveValue', regexLiteral(`^${escapeRegExp(v)}$`, false, true))
        : one('toHaveValue', str(v));
    case 'attributeEquals':
      return one('toHaveAttribute', `${str(a.attribute ?? '')}, ${str(v)}`);
    case 'attributeContains':
      return one('toHaveAttribute', `${str(a.attribute ?? '')}, ${regexLiteral(v, true)}`);
    case 'count':
      return one('toHaveCount', String(a.count ?? Number(v)));
    case 'urlEquals':
      return one('toHaveURL', str(v));
    case 'urlContains':
      return one('toHaveURL', regexLiteral(v, true));
    case 'urlMatches':
      return one('toHaveURL', regexLiteral(v, false, a.ignoreCase));
    case 'titleEquals':
      return one('toHaveTitle', str(v));
    case 'titleContains':
      return one('toHaveTitle', regexLiteral(v, true));
  }
}

/** Code lines for one step (without indentation). */
export function stepCode(step: Step): string[] {
  const v = step.value ?? '';
  const loc = step.target ? locatorCode(step.target) : null;
  const needLoc = () => {
    if (!loc) throw new Error(`"${step.action}" needs a target`);
    return loc;
  };
  const lines: string[] = [];
  const t = step.timeoutMs !== undefined ? { timeout: step.timeoutMs } : {};
  switch (step.action) {
    case 'navigate':
      lines.push(
        `await page.goto(${str(v)}${withOpts({ waitUntil: step.options?.loadState, ...t })});`,
      );
      break;
    case 'goBack':
    case 'goForward':
    case 'reload':
      lines.push(`await page.${step.action}(${obj(t)});`);
      break;
    case 'click':
      lines.push(
        `await ${needLoc()}.click(${obj(actionOpts(step, { button: step.options?.button }))});`,
      );
      break;
    case 'dblclick':
      lines.push(`await ${needLoc()}.dblclick(${obj(actionOpts(step))});`);
      break;
    case 'rightClick':
      lines.push(`await ${needLoc()}.click(${obj(actionOpts(step, { button: 'right' }))});`);
      break;
    case 'hover':
      lines.push(`await ${needLoc()}.hover(${obj(actionOpts(step))});`);
      break;
    case 'fill':
      lines.push(
        `await ${needLoc()}.fill(${str(v)}${withOpts({ force: step.options?.force || undefined, ...t })});`,
      );
      break;
    case 'type':
      lines.push(
        `await ${needLoc()}.pressSequentially(${str(v)}${withOpts({ delay: step.options?.delayMs, ...t })});`,
      );
      break;
    case 'press':
      lines.push(
        loc
          ? `await ${loc}.press(${str(v)}${withOpts(t)});`
          : `await page.keyboard.press(${str(v)});`,
      );
      break;
    case 'selectOption':
      lines.push(`await ${needLoc()}.selectOption(${str(v)}${withOpts(t)});`);
      break;
    case 'check':
    case 'uncheck':
      lines.push(
        `await ${needLoc()}.${step.action}(${obj({ force: step.options?.force || undefined, ...t })});`,
      );
      break;
    case 'scroll':
      if (loc) lines.push(`await ${loc}.scrollIntoViewIfNeeded(${obj(t)});`);
      else {
        const [dx = '0', dy = '600'] = (v || '0,600').split(',').map((s) => s.trim());
        lines.push(`await page.mouse.wheel(${Number(dx)}, ${Number(dy)});`);
      }
      break;
    case 'wait':
      lines.push(`await page.waitForTimeout(${Number(v)});`);
      break;
    case 'waitFor':
      lines.push(`await ${needLoc()}.waitFor(${obj({ state: step.options?.state, ...t })});`);
      break;
    case 'waitForUrl':
      lines.push(
        `await page.waitForURL(${regexLiteral(v, !/^\/.*\/[a-z]*$/s.test(v))}${withOpts(t)});`,
      );
      break;
    case 'waitForLoadState':
      lines.push(
        `await page.waitForLoadState(${str(step.options?.loadState ?? 'load')}${withOpts(t)});`,
      );
      break;
    case 'evaluate':
      lines.push(`await page.evaluate(${str(v)});`);
      break;
    case 'playwright':
      lines.push(...v.split('\n'));
      break;
    case 'assert':
      break;
    case 'manual':
      lines.push(
        `// Manual: ${(step.description ?? '').replace(/\n/g, ' ')}${step.expected ? ` (expected: ${step.expected.replace(/\n/g, ' ')})` : ''}`,
      );
      break;
  }
  if (step.assert) lines.push(assertionCode(step.assert, step.target));
  if (step.fallbacks?.length) {
    lines.unshift(`// fallbacks: ${step.fallbacks.map((f) => locatorCode(f)).join(' | ')}`);
  }
  return lines;
}

function testBody(tc: TestCase): string[] {
  const out: string[] = [];
  const meta = [
    tc.id,
    tc.tags?.length ? `tags: ${tc.tags.join(', ')}` : '',
    tc.requirements?.length ? `requirements: ${tc.requirements.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  out.push(`  // ${meta}`);
  for (const step of tc.steps) {
    let lines: string[];
    try {
      lines = stepCode(step);
    } catch (e) {
      lines = [`// TODO ${stepLabel(step)}: ${e instanceof Error ? e.message : String(e)}`];
    }
    if (step.description?.trim()) lines.unshift(`// ${step.description.replace(/\n/g, ' ')}`);
    if (step.enabled === false)
      lines = lines.map((l) => (l.startsWith('//') ? l : `// (disabled) ${l}`));
    out.push(...lines.map((l) => `  ${l}`));
  }
  return out;
}

/** A full `.spec.ts` file for one or more tests. */
export function toSpec(tests: TestCase[], options: SpecOptions = {}): string {
  const out: string[] = [];
  if (options.header) out.push(...options.header.split('\n').map((l) => `// ${l}`), '');
  const usesExpect = tests.some((t) => t.steps.some((s) => s.assert));
  out.push(`import { test${usesExpect ? ', expect' : ''} } from '@playwright/test';`, '');
  if (options.baseUrl) out.push(`test.use({ baseURL: ${str(options.baseUrl)} });`, '');
  for (const tc of tests) {
    const tags = (tc.tags ?? []).map((t) => `@${t.replace(/\s+/g, '-')}`);
    const details = tags.length ? `, { tag: [${tags.map(str).join(', ')}] }` : '';
    const manual = tc.type === 'manual';
    out.push(`test${manual ? '.fixme' : ''}(${str(tc.title)}${details}, async ({ page }) => {`);
    out.push(...testBody(tc));
    out.push('});', '');
  }
  return `${out.join('\n').trimEnd()}\n`;
}
