import type { Locator } from '@qastudio/protocol';

/** JS string literal with single quotes. */
export function str(s: string): string {
  return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;
}

const opts = (o: Record<string, unknown>): string => {
  const parts = Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== false)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? str(v) : String(v)}`);
  return parts.length ? `, { ${parts.join(', ')} }` : '';
};

/** Playwright code for a locator, e.g. `page.getByRole('button', { name: 'Sign in' })`. */
export function locatorCode(l: Locator, root = 'page'): string {
  let code: string;
  switch (l.by) {
    case 'role':
      code = `${root}.getByRole(${str(l.role)}${opts({ name: l.name, exact: l.exact })})`;
      break;
    case 'text':
      code = `${root}.getByText(${str(l.text)}${opts({ exact: l.exact })})`;
      break;
    case 'label':
      code = `${root}.getByLabel(${str(l.text)}${opts({ exact: l.exact })})`;
      break;
    case 'placeholder':
      code = `${root}.getByPlaceholder(${str(l.text)}${opts({ exact: l.exact })})`;
      break;
    case 'altText':
      code = `${root}.getByAltText(${str(l.text)}${opts({ exact: l.exact })})`;
      break;
    case 'title':
      code = `${root}.getByTitle(${str(l.text)}${opts({ exact: l.exact })})`;
      break;
    case 'testId':
      code = `${root}.getByTestId(${str(l.testId)})`;
      break;
    case 'css':
      code = `${root}.locator(${str(l.selector)})`;
      break;
    case 'xpath':
      code = `${root}.locator(${str(`xpath=${l.selector}`)})`;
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
