/**
 * Test model -> Playwright Test code. Output is meant to be read and kept, so it
 * uses the recommended locator APIs and web-first assertions.
 */
import type { Assertion, Step, StepOptions, TestCase } from '@qastudio/protocol';
import { hasVars, locatorCode, str, usage, val } from './locator.ts';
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
  if (hasVars(src)) {
    // Only known at run time: build the RegExp then.
    const m = literal ? null : /^\/(.*)\/([a-z]*)$/s.exec(src);
    const flags = (m?.[2] ?? '') + (ignoreCase && !(m?.[2] ?? '').includes('i') ? 'i' : '');
    const body = literal
      ? `${val(src)}.replace(/[.*+?^\${}()|[\\]\\\\/]/g, '\\\\$&')`
      : val(m ? (m[1] ?? '') : src);
    return `new RegExp(${body}${flags ? `, ${str(flags)}` : ''})`;
  }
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

/** `page`, or the iframe chain a step's target lives in. */
export function frameRootCode(frame: readonly string[] | undefined): string {
  return (frame ?? []).reduce((root, sel) => `${root}.frameLocator(${str(sel)})`, 'page');
}

function assertionCode(a: Assertion, stepTarget: Step['target'], root = 'page'): string {
  const target = a.target ?? stepTarget;
  const subject = (() => {
    if (a.type.startsWith('url') || a.type.startsWith('title') || a.type.startsWith('api')) {
      return 'page';
    }
    if (a.type === 'screenshotMatch') return target ? locatorCode(target, root) : 'page';
    if (!target) throw new Error(`assertion "${a.type}" needs a target`);
    return locatorCode(target, root);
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
      return one('toHaveText', val(v), ic);
    case 'textContains':
      return one('toContainText', val(v), ic);
    case 'textMatches':
      return one('toHaveText', regexLiteral(v, false, a.ignoreCase));
    case 'valueEquals':
      return a.ignoreCase
        ? one('toHaveValue', regexLiteral(`^${escapeRegExp(v)}$`, false, true))
        : one('toHaveValue', val(v));
    case 'attributeEquals':
      return one('toHaveAttribute', `${str(a.attribute ?? '')}, ${val(v)}`);
    case 'attributeContains':
      return one('toHaveAttribute', `${str(a.attribute ?? '')}, ${regexLiteral(v, true)}`);
    case 'count':
      return one('toHaveCount', String(a.count ?? Number(v)));
    case 'urlEquals':
      return one('toHaveURL', val(v));
    case 'urlContains':
      return one('toHaveURL', regexLiteral(v, true));
    case 'urlMatches':
      return one('toHaveURL', regexLiteral(v, false, a.ignoreCase));
    case 'titleEquals':
      return one('toHaveTitle', val(v));
    case 'titleContains':
      return one('toHaveTitle', regexLiteral(v, true));
    case 'screenshotMatch': {
      const name = a.baseline ? `${a.baseline.replace(/\.png$/i, '')}.png` : undefined;
      const opts: Record<string, unknown> = {
        fullPage: !target && a.fullPage ? true : undefined,
        maxDiffPixelRatio: a.threshold !== undefined ? a.threshold / 100 : undefined,
        ...timeout,
      };
      const args = [name ? str(name) : undefined, obj(opts)].filter(Boolean).join(', ');
      return `await ${e}.toHaveScreenshot(${args});`;
    }
    case 'apiStatus':
      return `expect(apiRes.status())${a.not ? '.not' : ''}.toBe(${Number(v) || 200});`;
    case 'apiBodyContains':
      return `expect(apiText)${a.not ? '.not' : ''}.toContain(${val(v)});`;
    case 'apiJsonPath': {
      const cleanPath = (a.attribute ?? '').replace(/^\$\.?/, '').replace(/\[(\d+)\]/g, '.$1');
      return `expect(String(${str(cleanPath)}.split('.').filter(Boolean).reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), apiJson) ?? ''))${a.not ? '.not' : ''}.toBe(${val(v)});`;
    }
  }
}

const varRef = (name: string) =>
  /^[A-Za-z_$][\w$]*$/.test(name) ? `vars.${name}` : `vars[${str(name)}]`;

/** Code lines for one step (without indentation). */
export function stepCode(step: Step): string[] {
  const v = step.value ?? '';
  const root = frameRootCode(step.frame);
  const loc = step.target ? locatorCode(step.target, root) : null;
  const needLoc = () => {
    if (!loc) throw new Error(`"${step.action}" needs a target`);
    return loc;
  };
  const lines: string[] = [];
  const t = step.timeoutMs !== undefined ? { timeout: step.timeoutMs } : {};
  switch (step.action) {
    case 'navigate':
      lines.push(
        `await page.goto(${val(v)}${withOpts({ waitUntil: step.options?.loadState, ...t })});`,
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
        `await ${needLoc()}.fill(${val(v)}${withOpts({ force: step.options?.force || undefined, ...t })});`,
      );
      break;
    case 'type':
      lines.push(
        `await ${needLoc()}.pressSequentially(${val(v)}${withOpts({ delay: step.options?.delayMs, ...t })});`,
      );
      break;
    case 'press':
      lines.push(
        loc
          ? `await ${loc}.press(${val(v)}${withOpts(t)});`
          : `await page.keyboard.press(${val(v)});`,
      );
      break;
    case 'selectOption':
      lines.push(`await ${needLoc()}.selectOption(${val(v)}${withOpts(t)});`);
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
      if (step.options?.variable) {
        usage.vars = true;
        lines.push(`${varRef(step.options.variable)} = String(await page.evaluate(${val(v)}));`);
      } else lines.push(`await page.evaluate(${val(v)});`);
      break;
    case 'setVariable': {
      usage.vars = true;
      const name = step.options?.variable;
      if (!name) throw new Error('"setVariable" needs a variable name');
      lines.push(
        loc
          ? `${varRef(name)} = await ${loc}.evaluate((el) => ('value' in el ? String((el as HTMLInputElement).value) : (el.textContent ?? '').trim()));`
          : `${varRef(name)} = ${val(v)};`,
      );
      break;
    }
    case 'callApi': {
      const api = step.options?.api;
      const method = api?.method ?? 'GET';
      const reqOpts: string[] = [`method: ${str(method)}`];
      if (api?.headers && Object.keys(api.headers).length) {
        const hdrs = Object.entries(api.headers)
          .map(([k, hv]) => `${str(k)}: ${val(hv)}`)
          .join(', ');
        reqOpts.push(`headers: { ${hdrs} }`);
      }
      if (api?.body !== undefined && !['GET', 'HEAD'].includes(method)) {
        reqOpts.push(`data: ${val(api.body)}`);
      }
      lines.push(`const apiRes = await page.request.fetch(${val(v)}, { ${reqOpts.join(', ')} });`);
      lines.push('const apiText = await apiRes.text();');
      const hasJsonExtract = Boolean(api?.extract && Object.keys(api.extract).length);
      if (hasJsonExtract || step.assert?.type === 'apiJsonPath') {
        lines.push('const apiJson = JSON.parse(apiText) as unknown;');
      }
      if (step.options?.variable) {
        usage.vars = true;
        lines.push(`${varRef(step.options.variable)} = apiText;`);
      }
      if (api?.extract) {
        usage.vars = true;
        for (const [varName, jsonPath] of Object.entries(api.extract)) {
          const cleanPath = jsonPath.replace(/^\$\.?/, '').replace(/\[(\d+)\]/g, '.$1');
          lines.push(
            `${varRef(varName)} = String(${str(cleanPath)}.split('.').filter(Boolean).reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), apiJson) ?? '');`,
          );
        }
      }
      break;
    }
    case 'a11yScan':
      lines.push(`// Accessibility scan${v ? ` (${v})` : ''} (axe-core via QA Studio sidecar)`);
      break;
    case 'perfCheck':
      lines.push('// Performance check (Web Vitals via QA Studio sidecar)');
      break;
    case 'runTest':
      // Export inlines sub-flows; this only shows up for a lone step.
      lines.push(`// Run test ${v} (its steps are inlined when exporting)`);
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
  if (step.assert) lines.push(assertionCode(step.assert, step.target, root));
  if (step.fallbacks?.length) {
    lines.unshift(`// fallbacks: ${step.fallbacks.map((f) => locatorCode(f, root)).join(' | ')}`);
  }
  return lines;
}

function testBody(tc: TestCase, row?: Record<string, string>): string[] {
  const out: string[] = [];
  usage.vars = false;
  const meta = [
    tc.id,
    tc.tags?.length ? `tags: ${tc.tags.join(', ')}` : '',
    tc.requirements?.length ? `requirements: ${tc.requirements.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  out.push(`  // ${meta}`);
  if (tc.useAuth) out.push(`  // Auth state: ${tc.useAuth} (.qastudio/auth/${tc.useAuth}.json)`);
  for (const m of tc.mocks ?? []) {
    if (m.enabled === false) continue;
    const pat = /^\/.*\/[a-z]*$/s.test(m.url) ? regexLiteral(m.url, false) : val(m.url);
    const guard = m.method
      ? `if (route.request().method() !== ${str(m.method.toUpperCase())}) return route.fallback(); `
      : '';
    const action = m.abort
      ? 'await route.abort();'
      : `await route.fulfill(${obj({ status: m.status ?? 200, contentType: m.contentType, body: m.body ?? '' })});`;
    out.push(`  await page.route(${pat}, async (route) => { ${guard}${action} });`);
  }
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
  if (usage.vars || row) {
    // Environment values and secrets are not exported: they come from process.env.
    const layers = ['...(process.env as Record<string, string>)'];
    if (tc.variables && Object.keys(tc.variables).length)
      layers.push(`...${dataObj(tc.variables)}`);
    if (row) layers.push('...row');
    out.splice(1, 0, `  const vars: Record<string, string> = { ${layers.join(', ')} };`);
  }
  return out;
}

const FAKE_HELPER = [
  "/** Stand-in for QA Studio's {{$fake.*}} generators (swap in @faker-js/faker if you like). */",
  'function fake(kind: string): string {',
  '  const n = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;',
  "  if (kind === 'email') return `user.${n}@example.com`;",
  "  if (kind === 'number' || kind === 'zip' || kind === 'phone') return String(Math.floor(Math.random() * 1e6));",
  "  if (kind === 'date' || kind === 'futureDate')",
  "    return new Date(Date.now() + (kind === 'date' ? -1 : 1) * 864e5 * 30).toISOString().slice(0, 10);",
  '  return `${kind}-${n}`;',
  '}',
];

const tplTitle = (s: string) =>
  s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');

/** Object literal for user keys (CSV headers, variable names). */
function dataObj(o: Record<string, string>): string {
  const parts = Object.entries(o).map(
    ([k, v]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : str(k)}: ${str(v)}`,
  );
  return parts.length ? `{ ${parts.join(', ')} }` : '{}';
}

function rowsCode(rows: Record<string, string>[]): string {
  return `[\n${rows.map((r) => `  ${dataObj(r)},`).join('\n')}\n]`;
}

/** A full `.spec.ts` file for one or more tests. */
export function toSpec(tests: TestCase[], options: SpecOptions = {}): string {
  const out: string[] = [];
  if (options.header) out.push(...options.header.split('\n').map((l) => `// ${l}`), '');
  const usesExpect = tests.some((t) => t.steps.some((s) => s.assert));
  out.push(`import { test${usesExpect ? ', expect' : ''} } from '@playwright/test';`, '');
  if (options.baseUrl) out.push(`test.use({ baseURL: ${str(options.baseUrl)} });`, '');
  usage.fake = false;
  const helperAt = out.length;
  for (const tc of tests) {
    const tags = (tc.tags ?? []).map((t) => `@${t.replace(/\s+/g, '-')}`);
    const details = tags.length ? `, { tag: [${tags.map(str).join(', ')}] }` : '';
    const manual = tc.type === 'manual';
    const fn = `test${manual ? '.fixme' : ''}`;
    const rows = tc.data?.rows;
    if (rows?.length) {
      // Data-driven: one test per row, named like QA Studio's iterations.
      out.push(`for (const [i, row] of ${rowsCode(rows)}.entries()) {`);
      out.push(`  ${fn}(\`${tplTitle(tc.title)} #\${i + 1}\`${details}, async ({ page }) => {`);
      out.push(...testBody(tc, rows[0]).map((l) => `  ${l}`));
      out.push('  });', '}', '');
    } else {
      out.push(`${fn}(${str(tc.title)}${details}, async ({ page }) => {`);
      out.push(...testBody(tc));
      out.push('});', '');
    }
  }
  if (usage.fake) out.splice(helperAt, 0, ...FAKE_HELPER, '');
  return `${out.join('\n').trimEnd()}\n`;
}
