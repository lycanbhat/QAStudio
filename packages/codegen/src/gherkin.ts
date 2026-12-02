/**
 * Tests as Gherkin (`.feature`): one Scenario per test, Given/When/Then from the steps.
 * Data rows become a Scenario Outline with Examples, `{{name}}` becomes `<name>`.
 */
import type { Locator, Step, TestCase } from '@qastudio/protocol';
import { describeLocator } from './locator.ts';
import { describeAssertion } from './label.ts';

type Keyword = 'Given' | 'When' | 'Then';

const SECRET = /password|secret|token/i;
const isSecret = (l?: Locator) => !!l && SECRET.test(JSON.stringify(l));

/** Data columns and test variables of the scenario being written. */
let ctx: { cols: Set<string>; vars: Record<string, string> } = { cols: new Set(), vars: {} };

/**
 * `{{email}}` -> `<email>` for data columns (Scenario Outline parameters); test variables
 * are filled in; anything else (secrets, values set at run time) stays as `{{name}}`.
 */
const outline = (s: string) =>
  s.replace(/\{\{\s*([\w.$-]+)\s*\}\}/g, (m, name: string) =>
    ctx.cols.has(name) ? `<${name}>` : (ctx.vars[name] ?? m),
  );
const q = (s: string) => `"${outline(s).replace(/"/g, '\\"')}"`;

/** The step as a Gherkin phrase, and which keyword it naturally takes. */
function phrase(s: Step): [Keyword, string] | null {
  const t = s.target ? describeLocator(s.target) : 'the page';
  const v = s.value ?? '';
  const shown = isSecret(s.target) && !v.includes('{{') ? '••••••' : v;
  const frame = s.frame?.length ? ` in the frame ${q(s.frame.join(' > '))}` : '';
  if (s.description?.trim() && s.action !== 'manual' && s.action !== 'assert') {
    return ['When', outline(s.description.trim())];
  }
  switch (s.action) {
    case 'navigate':
      return ['Given', `I open ${q(v)}`];
    case 'goBack':
      return ['When', 'I go back'];
    case 'goForward':
      return ['When', 'I go forward'];
    case 'reload':
      return ['When', 'I reload the page'];
    case 'click':
      return ['When', `I click ${outline(t)}${frame}`];
    case 'dblclick':
      return ['When', `I double-click ${outline(t)}${frame}`];
    case 'rightClick':
      return ['When', `I right-click ${outline(t)}${frame}`];
    case 'hover':
      return ['When', `I hover over ${outline(t)}${frame}`];
    case 'fill':
    case 'type':
      return ['When', `I enter ${q(shown)} in ${outline(t)}${frame}`];
    case 'press':
      return ['When', s.target ? `I press ${q(v)} in ${outline(t)}${frame}` : `I press ${q(v)}`];
    case 'selectOption':
      return ['When', `I select ${q(v)} in ${outline(t)}${frame}`];
    case 'check':
      return ['When', `I check ${outline(t)}${frame}`];
    case 'uncheck':
      return ['When', `I uncheck ${outline(t)}${frame}`];
    case 'scroll':
      return ['When', s.target ? `I scroll to ${outline(t)}` : 'I scroll down'];
    case 'wait':
      return ['When', `I wait ${v || '0'} ms`];
    case 'waitFor':
      return ['Then', `${outline(t)} is ${s.options?.state ?? 'visible'}`];
    case 'waitForUrl':
      return ['Then', `the URL is ${q(v)}`];
    case 'waitForLoadState':
      return ['When', 'the page has loaded'];
    case 'assert':
      if (s.expected?.trim()) return ['Then', outline(s.expected.trim())];
      return s.assert ? ['Then', outline(describeAssertion(s.assert, s.target)) + frame] : null;
    case 'manual':
      return ['When', outline(s.description?.trim() || 'Do the manual check')];
    case 'runTest':
      return ['Given', `the steps of ${q(v)} are done`];
    case 'setVariable':
      return ['Given', `${q(s.options?.variable ?? 'value')} is ${q(v)}`];
    case 'callApi':
      return ['When', `I call ${s.options?.api?.method ?? 'GET'} ${q(v)}`];
    case 'a11yScan':
      return ['Then', 'the page has no accessibility violations'];
    case 'perfCheck':
      return ['Then', 'the page meets its performance budget'];
    case 'evaluate':
    case 'playwright':
      return ['When', 'custom code runs'];
    default:
      return null;
  }
}

/** Expected results worth a Then line: not for typing, which already says what is typed. */
const EXPECT_AFTER = new Set(['click', 'dblclick', 'press', 'manual', 'navigate', 'callApi']);

/** Gherkin lines for one test (without the Feature header). */
function scenario(tc: TestCase): string[] {
  const out: string[] = [];
  const tags = [...(tc.tags ?? []), tc.id].map((t) => `@${t.replace(/\s+/g, '-')}`);
  const rows = tc.data?.rows ?? [];
  ctx = { cols: new Set(rows.flatMap((r) => Object.keys(r))), vars: tc.variables ?? {} };
  out.push(`  ${tags.join(' ')}`);
  out.push(`  Scenario${rows.length ? ' Outline' : ''}: ${tc.title}`);
  for (const line of (tc.description ?? '').split('\n').filter((l) => l.trim())) {
    out.push(`    ${line.trim()}`);
  }
  let last: Keyword | null = null;
  const add = (kw: Keyword, text: string) => {
    // "Given … When … Then", with "And" for repeats; a When after a Then starts again.
    const word = last === kw ? 'And' : kw;
    out.push(`    ${word} ${text}`);
    last = kw;
  };
  if (tc.preconditions?.trim()) add('Given', outline(tc.preconditions.trim().replace(/\s+/g, ' ')));
  for (const s of tc.steps) {
    if (s.enabled === false) continue;
    const p = phrase(s);
    if (!p) continue;
    const text = p[1];
    let kw = p[0];
    // Steps before the first action are setup.
    if (kw === 'When' && last === 'Given' && s.action === 'navigate') kw = 'Given';
    if (kw === 'Given' && last && last !== 'Given') kw = 'When';
    add(kw, text);
    if (s.expected?.trim() && s.action !== 'assert' && EXPECT_AFTER.has(s.action)) {
      add('Then', outline(s.expected.trim()));
    }
  }
  if (tc.data?.file && !rows.length) {
    out.push(`    # Examples come from ${tc.data.file}`);
  }
  if (rows.length) {
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    const cell = (s: string) => s.replace(/\|/g, '\\|');
    out.push('', '    Examples:');
    out.push(`      | ${cols.map(cell).join(' | ')} |`);
    for (const r of rows) out.push(`      | ${cols.map((c) => cell(r[c] ?? '')).join(' | ')} |`);
  }
  return out;
}

/** A `.feature` file for the tests. */
export function toGherkin(tests: TestCase[], feature = 'Tests'): string {
  const lines = [`Feature: ${feature}`, ''];
  for (const [i, tc] of tests.entries()) {
    if (i > 0) lines.push('');
    lines.push(...scenario(tc));
  }
  return `${lines.join('\n')}\n`;
}

/** One test as Gherkin, for copying. */
export function stepsAsGherkin(tc: TestCase): string {
  return scenario(tc)
    .map((l) => l.replace(/^ {2}/, ''))
    .join('\n');
}
