/**
 * Tests as Cypress code. Role, label and text locators use Testing Library's Cypress commands
 * (`cy.findByRole`…), the closest match to Playwright's locators; iframes use cypress-iframe.
 */
import type { Assertion, Locator, Step, TestCase } from '@qastudio/protocol';
import { toCss, toXPath } from './selectors.ts';
import { expectedText, parts, rowsOf, stepComment } from './targets.ts';

export interface CypressOptions {
  baseUrl?: string | undefined;
}

const jsStr = (s: string) =>
  `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;

/** A JS expression for a value with `{{variables}}`. */
function jsVal(s: string, row: boolean): string {
  const ps = parts(s);
  if (ps.every((p) => 'text' in p)) return jsStr(s.replace(/\\\{\{/g, '{{'));
  const esc = (t: string) => t.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
  return `\`${ps
    .map((p) =>
      'text' in p
        ? esc(p.text)
        : row
          ? `\${v(${jsStr(p.variable)}, row)}`
          : `\${v(${jsStr(p.variable)})}`,
    )
    .join('')}\``;
}

const regexEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** A name/text matcher: exact string, or a case-insensitive substring regex. */
function matcher(text: string, exact: boolean | undefined): string {
  return exact ? jsStr(text) : `/${regexEscape(text)}/i`;
}

let needsXPath = false;
let needsIframe = false;

/** Cypress chain that finds the element, e.g. `cy.findByRole('button', { name: 'Go' })`. */
function find(l: Locator, root: string): string {
  const all = l.nth !== undefined;
  const fb = (cmd: string, args: string) =>
    `${root}.find${all ? 'All' : ''}By${cmd}(${args})${all ? `.eq(${l.nth})` : ''}`;
  switch (l.by) {
    case 'role':
      return fb(
        'Role',
        `${jsStr(l.role)}${l.name !== undefined ? `, { name: ${matcher(l.name, l.exact)} }` : ''}`,
      );
    case 'label':
      return fb('LabelText', matcher(l.text, l.exact));
    case 'placeholder':
      return fb('PlaceholderText', matcher(l.text, l.exact));
    case 'altText':
      return fb('AltText', matcher(l.text, l.exact));
    case 'title':
      return fb('Title', matcher(l.text, l.exact));
    case 'text':
      return fb('Text', matcher(l.text, l.exact));
    case 'testId': {
      const css = toCss({ ...l, nth: undefined } as Locator) ?? '';
      return `${root === 'cy' ? 'cy.get' : `${root}.find`}(${jsStr(css)})${all ? `.eq(${l.nth})` : ''}`;
    }
    case 'css':
      return `${root === 'cy' ? 'cy.get' : `${root}.find`}(${jsStr(l.selector)})${all ? `.eq(${l.nth})` : ''}`;
    case 'xpath': {
      needsXPath = true;
      const xp = toXPath(l) ?? l.selector;
      return `cy.xpath(${jsStr(xp)})`;
    }
  }
}

function rootFor(step: Step): string {
  if (!step.frame?.length) return 'cy';
  needsIframe = true;
  // cypress-iframe reaches one level; nested frames are noted.
  const outer = step.frame[0] ?? 'iframe';
  return `cy.iframe(${jsStr(outer.replace(/\s*>>\s*nth=\d+$/, ''))})`;
}

const KEYS: Record<string, string> = {
  Enter: '{enter}',
  Escape: '{esc}',
  Backspace: '{backspace}',
  Delete: '{del}',
  ArrowUp: '{uparrow}',
  ArrowDown: '{downarrow}',
  ArrowLeft: '{leftarrow}',
  ArrowRight: '{rightarrow}',
  Home: '{home}',
  End: '{end}',
  PageUp: '{pageup}',
  PageDown: '{pagedown}',
  Control: '{ctrl}',
  Meta: '{meta}',
  ControlOrMeta: '{ctrl}',
  Shift: '{shift}',
  Alt: '{alt}',
};

function cyKeys(key: string): string | null {
  const out: string[] = [];
  for (const k of key.split('+')) {
    if (k === 'Tab') return null;
    out.push(KEYS[k] ?? (k.length === 1 ? k.toLowerCase() : `{${k.toLowerCase()}}`));
  }
  return out.join('');
}

function assertion(
  a: Assertion,
  target: Locator | undefined,
  root: string,
  row: boolean,
): string[] {
  const t = a.target ?? target;
  const v = jsVal(a.value ?? '', row);
  const neg = a.not ? 'not.' : '';
  const el = t ? find(t, root) : 'cy.root()';
  const should = (chainer: string, ...args: string[]) => [
    `${el}.should(${[jsStr(neg + chainer), ...args].join(', ')});`,
  ];
  switch (a.type) {
    case 'visible':
      return should('be.visible');
    case 'hidden':
      return t
        ? [`${find(t, root)}.should(${jsStr(a.not ? 'be.visible' : 'not.be.visible')});`]
        : [];
    case 'enabled':
      return should('be.enabled');
    case 'disabled':
      return should('be.disabled');
    case 'checked':
      return should('be.checked');
    case 'unchecked':
      return [`${el}.should(${jsStr(a.not ? 'be.checked' : 'not.be.checked')});`];
    case 'editable':
      return [
        `${el}.should(${jsStr(`${neg}be.enabled`)}).and(${jsStr('not.have.attr')}, 'readonly');`,
      ];
    case 'focused':
      return should('have.focus');
    case 'textEquals':
      return [
        `${el}.should(($el) => expect($el.text().trim()${a.ignoreCase ? '.toLowerCase()' : ''}).${a.not ? 'not.' : ''}to.equal(${v}${a.ignoreCase ? '.toLowerCase()' : ''}));`,
      ];
    case 'textContains':
      return should('contain.text', v);
    case 'textMatches':
      return [
        `${el}.should(($el) => expect($el.text()).${a.not ? 'not.' : ''}to.match(new RegExp(${v}${a.ignoreCase ? ", 'i'" : ''})));`,
      ];
    case 'valueEquals':
      return should('have.value', v);
    case 'attributeEquals':
      return should('have.attr', jsStr(a.attribute ?? ''), v);
    case 'attributeContains':
      return [
        `${el}.invoke('attr', ${jsStr(a.attribute ?? '')}).should(${jsStr(`${neg}contain`)}, ${v});`,
      ];
    case 'count': {
      const n = a.count ?? Number(a.value ?? 0);
      const base = t
        ? find({ ...t, nth: undefined } as Locator, root).replace('.findBy', '.findAllBy')
        : 'cy.get("*")';
      return [`${base}.should(${jsStr(`${neg}have.length`)}, ${n});`];
    }
    case 'urlEquals':
      return [
        `cy.url().should(${jsStr(`${neg}eq`)}, new URL(${v}, Cypress.config('baseUrl') ?? undefined).href);`,
      ];
    case 'urlContains':
      return [`cy.url().should(${jsStr(`${neg}include`)}, ${v});`];
    case 'urlMatches':
      return [`cy.url().should(${jsStr(`${neg}match`)}, new RegExp(${v}));`];
    case 'titleEquals':
      return [`cy.title().should(${jsStr(`${neg}eq`)}, ${v});`];
    case 'titleContains':
      return [`cy.title().should(${jsStr(`${neg}include`)}, ${v});`];
    default:
      return [`// Not available in Cypress: ${a.type} check`];
  }
}

function stepLines(s: Step, row: boolean): string[] {
  const v = s.value ?? '';
  const val = jsVal(v, row);
  const root = rootFor(s);
  const el = s.target ? find(s.target, root) : 'cy.focused()';
  const out: string[] = [];
  if ((s.frame?.length ?? 0) > 1)
    out.push('// Nested iframes: cypress-iframe reaches the outer one only.');
  switch (s.action) {
    case 'navigate':
      out.push(`cy.visit(${val});`);
      break;
    case 'goBack':
      out.push("cy.go('back');");
      break;
    case 'goForward':
      out.push("cy.go('forward');");
      break;
    case 'reload':
      out.push('cy.reload();');
      break;
    case 'click':
      out.push(`${el}.click();`);
      break;
    case 'dblclick':
      out.push(`${el}.dblclick();`);
      break;
    case 'rightClick':
      out.push(`${el}.rightclick();`);
      break;
    case 'hover':
      out.push(`${el}.trigger('mouseover');`);
      break;
    case 'fill':
      out.push(v ? `${el}.clear().type(${val});` : `${el}.clear();`);
      break;
    case 'type':
      out.push(`${el}.type(${val});`);
      break;
    case 'press': {
      const keys = cyKeys(v);
      out.push(
        keys
          ? `${el}.type(${jsStr(keys)});`
          : `// Press ${v}: Cypress can't press Tab without a plugin`,
      );
      break;
    }
    case 'selectOption':
      out.push(`${el}.select(${val});`);
      break;
    case 'check':
      out.push(`${el}.check();`);
      break;
    case 'uncheck':
      out.push(`${el}.uncheck();`);
      break;
    case 'scroll':
      out.push(
        s.target
          ? `${el}.scrollIntoView();`
          : `cy.scrollTo(0, ${Number((v || '0,600').split(',')[1]) || 600});`,
      );
      break;
    case 'wait':
      out.push(`cy.wait(${Number(v) || 0});`);
      break;
    case 'waitFor': {
      const state = s.options?.state ?? 'visible';
      out.push(
        `${el}.should(${jsStr(state === 'hidden' ? 'not.be.visible' : state === 'detached' ? 'not.exist' : state === 'attached' ? 'exist' : 'be.visible')});`,
      );
      break;
    }
    case 'waitForUrl':
      out.push(`cy.url().should('include', ${val});`);
      break;
    case 'waitForLoadState':
      out.push("cy.document().its('readyState').should('eq', 'complete');");
      break;
    case 'assert':
      if (s.assert) out.push(...assertion(s.assert, s.target, root, row));
      break;
    case 'evaluate': {
      const name = s.options?.variable;
      out.push(
        name
          ? `cy.window().then((win) => { VARS[${jsStr(name)}] = String(win.eval(${jsStr(v)})); });`
          : `cy.window().then((win) => win.eval(${jsStr(v)}));`,
      );
      break;
    }
    case 'setVariable': {
      const name = jsStr(s.options?.variable ?? 'value');
      out.push(
        s.target
          ? `${el}.then(($el) => { VARS[${name}] = ['INPUT', 'TEXTAREA', 'SELECT'].includes($el[0].tagName) ? String($el.val()) : $el.text().trim(); });`
          : `VARS[${name}] = ${val};`,
      );
      break;
    }
    default:
      out.push(`// ${stepComment(s).replace(/\n/g, ' ')}`);
      if (s.action !== 'manual') out.push('// (no Cypress equivalent; do this by hand)');
  }
  return out;
}

export function toCypress(
  tests: TestCase[],
  options: CypressOptions = {},
  feature = 'QA Studio tests',
): string {
  needsXPath = false;
  needsIframe = false;
  const vars: Record<string, string> = {};
  for (const tc of tests) Object.assign(vars, tc.variables ?? {});
  const body: string[] = [];
  for (const tc of tests) {
    const rows = rowsOf(tc);
    const runnable = tc.steps.filter((s) => s.enabled !== false);
    const manualOnly = runnable.every((s) => s.action === 'manual');
    const it = manualOnly ? 'it.skip' : 'it';
    const lines: string[] = [];
    if (tc.data?.file && !rows.length) lines.push(`// Data rows come from ${tc.data.file}`);
    // Values set while the test runs are read later inside cy.then(), after Cypress has
    // run the commands queued before it.
    let depth = 0;
    const ind = () => '  '.repeat(depth);
    for (const s of runnable) {
      lines.push(`${ind()}// ${stepComment(s).replace(/\n/g, ' ')}`);
      lines.push(...stepLines(s, rows.length > 0).map((l) => ind() + l));
      const exp = expectedText(s);
      if (exp && s.action !== 'assert')
        lines.push(`${ind()}// Expected: ${exp.replace(/\n/g, ' ')}`);
      const setsLater =
        (s.action === 'setVariable' && s.target) ||
        (s.action === 'evaluate' && s.options?.variable);
      if (setsLater && s !== runnable.at(-1)) {
        lines.push(`${ind()}cy.then(() => {`);
        depth++;
      }
    }
    while (depth > 0) {
      depth--;
      lines.push(`${ind()}});`);
    }
    const title = jsStr(`${tc.id} ${tc.title}`);
    if (rows.length) {
      body.push(`  ${JSON.stringify(rows)}.forEach((row, i) => {`);
      body.push(`    ${it}(\`\${${title}} [#\${i + 1}]\`, () => {`);
      body.push(...lines.map((l) => `      ${l}`));
      body.push('    });', '  });');
    } else {
      body.push(`  ${it}(${title}, () => {`);
      body.push(...lines.map((l) => `    ${l}`));
      body.push('  });');
    }
    body.push('');
  }
  if (body.at(-1) === '') body.pop();
  const setup = [
    '// Generated by QA Studio.',
    '// Needs: npm i -D cypress @testing-library/cypress' +
      (needsIframe ? ' cypress-iframe' : '') +
      (needsXPath ? ' @cypress/xpath' : ''),
    "// and in cypress/support/e2e.js: import '@testing-library/cypress/add-commands';" +
      (needsIframe ? " import 'cypress-iframe';" : '') +
      (needsXPath ? " import '@cypress/xpath';" : ''),
    options.baseUrl ? `// Set baseUrl: '${options.baseUrl}' in cypress.config.js (e2e).` : '',
    '',
    `const VARS = ${JSON.stringify(vars)};`,
    '/** A {{variable}}: data row first, then VARS, then Cypress.env (secrets). */',
    "const v = (name, row) => (row && name in row ? row[name] : (VARS[name] ?? Cypress.env(name) ?? ''));",
    '',
    `describe(${jsStr(feature)}, () => {`,
  ].filter((l, i) => l !== '' || i > 3);
  return `${[...setup, ...body, '});'].join('\n')}\n`;
}
