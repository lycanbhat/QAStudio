import type { Locator } from '@qastudio/protocol';

/** JS string literal with single quotes. */
export function str(s: string): string {
  return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;
}

/** What the generated code needs besides Playwright (set while generating). */
export const usage = { vars: false, fake: false };

const VAR_RE = /\\\{\{|\{\{\s*([^{}]+?)\s*\}\}/g;
const tplEsc = (s: string) =>
  s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${').replace(/\r/g, '\\r');

/** JS for one `{{name}}`: a generator call or a lookup in `vars`. */
function varExpr(name: string): string {
  switch (name) {
    case '$uuid':
      return 'crypto.randomUUID()';
    case '$now':
      return 'new Date().toISOString()';
    case '$today':
      return 'new Date().toISOString().slice(0, 10)';
    case '$timestamp':
      return 'Date.now()';
  }
  if (name.startsWith('$fake.')) {
    usage.fake = true;
    return `fake(${str(name.slice(6))})`;
  }
  usage.vars = true;
  return /^[A-Za-z_$][\w$]*$/.test(name) ? `vars.${name}` : `vars[${str(name)}]`;
}

/**
 * A value typed by the user: a template literal when it uses `{{variables}}`,
 * otherwise a plain string literal (`\{{` stays a literal `{{`).
 */
export function val(s: string): string {
  if (!s.includes('{{')) return str(s);
  let out = '';
  let plain = '';
  let last = 0;
  let dynamic = false;
  for (const m of s.matchAll(VAR_RE)) {
    const chunk = s.slice(last, m.index);
    out += tplEsc(chunk);
    plain += chunk;
    last = m.index + m[0].length;
    if (m[1] === undefined) {
      out += '{{';
      plain += '{{';
    } else {
      dynamic = true;
      out += `\${${varExpr(m[1])}}`;
    }
  }
  out += tplEsc(s.slice(last));
  plain += s.slice(last);
  return dynamic ? `\`${out}\`` : str(plain);
}

/** Whether a value uses `{{variables}}` (and so is only known at run time). */
export const hasVars = (s: string): boolean =>
  /\{\{\s*[^{}]+?\s*\}\}/.test(s.replace(/\\\{\{/g, ''));

const opts = (o: Record<string, unknown>): string => {
  const parts = Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== false)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? val(v) : String(v)}`);
  return parts.length ? `, { ${parts.join(', ')} }` : '';
};

/** Playwright code for a locator, e.g. `page.getByRole('button', { name: 'Sign in' })`. */
export function locatorCode(l: Locator, root = 'page'): string {
  let code: string;
  switch (l.by) {
    case 'role':
      code = `${root}.getByRole(${val(l.role)}${opts({ name: l.name, exact: l.exact })})`;
      break;
    case 'text':
      code = `${root}.getByText(${val(l.text)}${opts({ exact: l.exact })})`;
      break;
    case 'label':
      code = `${root}.getByLabel(${val(l.text)}${opts({ exact: l.exact })})`;
      break;
    case 'placeholder':
      code = `${root}.getByPlaceholder(${val(l.text)}${opts({ exact: l.exact })})`;
      break;
    case 'altText':
      code = `${root}.getByAltText(${val(l.text)}${opts({ exact: l.exact })})`;
      break;
    case 'title':
      code = `${root}.getByTitle(${val(l.text)}${opts({ exact: l.exact })})`;
      break;
    case 'testId':
      code = `${root}.getByTestId(${val(l.testId)})`;
      break;
    case 'css':
      code = `${root}.locator(${val(l.selector)})`;
      break;
    case 'xpath':
      code = `${root}.locator(${val(`xpath=${l.selector}`)})`;
      break;
  }
  return l.nth !== undefined ? `${code}.nth(${l.nth})` : code;
}

const q = (s: string) => `"${s}"`;

/** Short human-readable locator (same wording as the Rust core). */
export function describeLocator(l: Locator): string {
  let s: string;
  switch (l.by) {
    case 'role':
      s = l.name !== undefined ? `${l.role} ${q(l.name)}` : l.role;
      break;
    case 'text':
      s = q(l.text);
      break;
    case 'label':
      s = `field ${q(l.text)}`;
      break;
    case 'placeholder':
      s = `placeholder ${q(l.text)}`;
      break;
    case 'altText':
      s = `image ${q(l.text)}`;
      break;
    case 'title':
      s = `title ${q(l.text)}`;
      break;
    case 'testId':
      s = `testId ${q(l.testId)}`;
      break;
    case 'css':
      s = `css ${l.selector}`;
      break;
    case 'xpath':
      s = `xpath ${l.selector}`;
      break;
  }
  return l.nth !== undefined ? `${s} (#${l.nth})` : s;
}
