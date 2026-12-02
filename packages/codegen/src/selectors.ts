/**
 * Locators as plain CSS / XPath, for tools without Playwright's locators (Selenium, Cypress
 * without plugins) and for testers who think in selectors. Role, label and text locators
 * become XPath approximations of Playwright's accessible-name matching: good for ordinary
 * markup, not a full accessibility tree.
 */
import type { Locator } from '@qastudio/protocol';

/** An XPath string literal (XPath 1.0 has no escapes, so mixed quotes need concat()). */
export function xpathLiteral(s: string): string {
  if (!s.includes("'")) return `'${s}'`;
  if (!s.includes('"')) return `"${s}"`;
  return `concat(${s
    .split("'")
    .map((p) => `'${p}'`)
    .join(`, "'", `)})`;
}

/** Elements that have a role without a `role` attribute. */
const IMPLICIT: Record<string, string> = {
  button:
    "self::button or self::input[@type='button' or @type='submit' or @type='reset' or @type='image']",
  link: 'self::a[@href] or self::area[@href]',
  textbox:
    "self::textarea or self::input[not(@type) or @type='text' or @type='email' or @type='tel' or @type='url' or @type='password']",
  searchbox: "self::input[@type='search']",
  checkbox: "self::input[@type='checkbox']",
  radio: "self::input[@type='radio']",
  combobox: 'self::select[not(@multiple)]',
  listbox: 'self::select[@multiple]',
  option: 'self::option',
  heading: 'self::h1 or self::h2 or self::h3 or self::h4 or self::h5 or self::h6',
  img: 'self::img[@alt]',
  list: 'self::ul or self::ol',
  listitem: 'self::li',
  table: 'self::table',
  row: 'self::tr',
  cell: 'self::td',
  columnheader: 'self::th',
  navigation: 'self::nav',
  main: 'self::main',
  dialog: 'self::dialog',
  form: 'self::form',
  slider: "self::input[@type='range']",
  spinbutton: "self::input[@type='number']",
  progressbar: 'self::progress',
};

function textMatch(expr: string, v: string, exact: boolean): string {
  return exact ? `${expr}=${xpathLiteral(v)}` : `contains(${expr}, ${xpathLiteral(v)})`;
}

/** The accessible name, approximately: content, aria-label, value, title, placeholder or a <label>. */
function namePredicate(name: string, exact: boolean): string {
  const lit = xpathLiteral(name);
  const label = exact
    ? `//label[normalize-space(.)=${lit}]/@for`
    : `//label[contains(normalize-space(.), ${lit})]/@for`;
  return [
    textMatch('normalize-space(.)', name, exact),
    textMatch('@aria-label', name, exact),
    textMatch('@value', name, exact),
    textMatch('@title', name, exact),
    textMatch('@alt', name, exact),
    `@id=${label}`,
  ].join(' or ');
}

function withNth(xpath: string, nth: number | undefined): string {
  return nth === undefined ? xpath : `(${xpath})[${nth + 1}]`;
}

/** XPath equivalent of a locator, or null for CSS that has no simple XPath form. */
export function toXPath(l: Locator): string | null {
  const exact = 'exact' in l && l.exact === true;
  let x: string;
  switch (l.by) {
    case 'role': {
      const is = IMPLICIT[l.role];
      const kind = `@role=${xpathLiteral(l.role)}${is ? ` or ${is}` : ''}`;
      x = `//*[${kind}]`;
      if (l.name !== undefined) x += `[${namePredicate(l.name, exact)}]`;
      break;
    }
    case 'text': {
      const m = textMatch('normalize-space(.)', l.text, exact);
      // The innermost element with the text.
      x = `//*[${m}][not(.//*[${m}])]`;
      break;
    }
    case 'label': {
      const lit = xpathLiteral(l.text);
      const lbl = exact ? `normalize-space(.)=${lit}` : `contains(normalize-space(.), ${lit})`;
      x =
        `//*[@id=//label[${lbl}]/@for or ${textMatch('@aria-label', l.text, exact)}]` +
        ` | //label[${lbl}]//*[self::input or self::select or self::textarea]`;
      break;
    }
    case 'placeholder':
      x = `//*[${textMatch('@placeholder', l.text, exact)}]`;
      break;
    case 'altText':
      x = `//*[${textMatch('@alt', l.text, exact)}]`;
      break;
    case 'title':
      x = `//*[${textMatch('@title', l.text, exact)}]`;
      break;
    case 'testId':
      x = `//*[@data-testid=${xpathLiteral(l.testId)}]`;
      break;
    case 'xpath':
      x = l.selector;
      break;
    case 'css': {
      const c = cssToXPath(l.selector);
      if (c === null) return null;
      x = c;
      break;
    }
  }
  return withNth(x, l.nth);
}

/** `#id`, `tag`, `.class`, `[attr="v"]` compounds, joined by spaces or `>`. Else null. */
export function cssToXPath(css: string): string | null {
  const parts = css
    .trim()
    .split(/\s*(>)\s*|\s+/)
    .filter((p) => p !== undefined && p !== '');
  let out = '';
  let child = false;
  for (const part of parts) {
    if (part === '>') {
      child = true;
      continue;
    }
    const m =
      /^([a-zA-Z][\w-]*|\*)?((?:#[\w-]+|\.[\w-]+|\[[\w-]+(?:[*^$]?=(?:"[^"]*"|'[^']*'|[\w-]+))?\])*)$/.exec(
        part,
      );
    if (!m) return null;
    const preds: string[] = [];
    for (const t of (m[2] ?? '').match(/#[\w-]+|\.[\w-]+|\[[^\]]+\]/g) ?? []) {
      if (t.startsWith('#')) preds.push(`@id=${xpathLiteral(t.slice(1))}`);
      else if (t.startsWith('.'))
        preds.push(`contains(concat(' ', normalize-space(@class), ' '), ' ${t.slice(1)} ')`);
      else {
        const a = /^\[([\w-]+)(?:([*^$]?)=(?:"([^"]*)"|'([^']*)'|([\w-]+)))?\]$/.exec(t);
        if (!a) return null;
        const [, name, op, v1, v2, v3] = a;
        const v = v1 ?? v2 ?? v3;
        if (v === undefined) preds.push(`@${name}`);
        else if (op === '*') preds.push(`contains(@${name}, ${xpathLiteral(v)})`);
        else if (op === '^') preds.push(`starts-with(@${name}, ${xpathLiteral(v)})`);
        else if (op === '$') return null;
        else preds.push(`@${name}=${xpathLiteral(v)}`);
      }
    }
    out += `${child ? '/' : '//'}${m[1] ?? '*'}${preds.map((p) => `[${p}]`).join('')}`;
    child = false;
  }
  return out || null;
}

const ROLE_CSS: Record<string, string> = {
  button: 'button, input[type="button"], input[type="submit"], input[type="reset"]',
  link: 'a[href]',
  textbox:
    'textarea, input:not([type]), input[type="text"], input[type="email"], input[type="password"]',
  checkbox: 'input[type="checkbox"]',
  radio: 'input[type="radio"]',
  combobox: 'select:not([multiple])',
  heading: 'h1, h2, h3, h4, h5, h6',
  listitem: 'li',
  row: 'tr',
  cell: 'td',
  columnheader: 'th',
  navigation: 'nav',
  dialog: 'dialog',
};

const cssString = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** CSS equivalent of a locator, or null when CSS can't express it (text, names, nth). */
export function toCss(l: Locator): string | null {
  if (l.nth !== undefined && l.by !== 'css') return null;
  const exact = 'exact' in l && l.exact === true;
  const attr = (name: string, v: string) => `[${name}${exact ? '' : '*'}=${cssString(v)}]`;
  switch (l.by) {
    case 'testId':
      return `[data-testid=${cssString(l.testId)}]`;
    case 'placeholder':
      return attr('placeholder', l.text);
    case 'altText':
      return attr('alt', l.text);
    case 'title':
      return attr('title', l.text);
    case 'css':
      return l.nth === undefined ? l.selector : null;
    case 'role':
      return l.name === undefined
        ? [ROLE_CSS[l.role], `[role=${cssString(l.role)}]`].filter(Boolean).join(', ')
        : null;
    default:
      return null;
  }
}
