/**
 * Best-effort `.spec.ts` -> tests. Recognised Playwright calls become steps; anything
 * else is kept as a `playwright` step (raw code) and reported as a warning.
 */
import ts from 'typescript';
import type { Assertion, ImportedTest, Locator, Step, StepOptions } from '@qastudio/protocol';

/** A regex literal, kept as its source text `/body/flags`. */
class RegexLit {
  readonly regex: string;
  constructor(regex: string) {
    this.regex = regex;
  }
}
type Lit = string | number | boolean | null | RegexLit | Lit[] | { [k: string]: Lit };
interface Call {
  name: string;
  args: readonly ts.Expression[] | null;
}

const isObj = (v: Lit | undefined): v is { [k: string]: Lit } =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof RegexLit);
const isRegex = (v: Lit | undefined): v is RegexLit => v instanceof RegexLit;

/** Evaluate a literal expression, or undefined if it isn't one. */
function lit(n: ts.Expression): Lit | undefined {
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
  if (ts.isNumericLiteral(n)) return Number(n.text);
  if (n.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (n.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (n.kind === ts.SyntaxKind.NullKeyword) return null;
  if (
    ts.isPrefixUnaryExpression(n) &&
    n.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(n.operand)
  ) {
    return -Number(n.operand.text);
  }
  if (ts.isRegularExpressionLiteral(n)) return new RegexLit(n.text);
  if (ts.isArrayLiteralExpression(n)) {
    const out: Lit[] = [];
    for (const e of n.elements) {
      const v = lit(e);
      if (v === undefined) return undefined;
      out.push(v);
    }
    return out;
  }
  if (ts.isObjectLiteralExpression(n)) {
    const out: { [k: string]: Lit } = {};
    for (const p of n.properties) {
      if (!ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)))
        return undefined;
      const v = lit(p.initializer);
      if (v === undefined) return undefined;
      out[p.name.text] = v;
    }
    return out;
  }
  if (ts.isParenthesizedExpression(n)) return lit(n.expression);
  return undefined;
}

/** `a.b(x).c` -> root "a", calls [b(x), c]. */
function flatten(n: ts.Expression): { root: ts.Expression; calls: Call[] } {
  const calls: Call[] = [];
  let cur: ts.Expression = n;
  for (;;) {
    if (ts.isCallExpression(cur) && ts.isPropertyAccessExpression(cur.expression)) {
      calls.unshift({ name: cur.expression.name.text, args: cur.arguments });
      cur = cur.expression.expression;
    } else if (ts.isPropertyAccessExpression(cur)) {
      calls.unshift({ name: cur.name.text, args: null });
      cur = cur.expression;
    } else if (ts.isParenthesizedExpression(cur)) {
      cur = cur.expression;
    } else break;
  }
  return { root: cur, calls };
}

const isIdent = (n: ts.Node, name: string) => ts.isIdentifier(n) && n.text === name;
const str = (v: Lit | undefined): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: Lit | undefined): number | undefined => (typeof v === 'number' ? v : undefined);

/** If a regex source is just an escaped literal, return the literal text. */
function regexLiteralText(regex: string): { text: string; ignoreCase: boolean } | null {
  const m = /^\/(.*)\/([a-z]*)$/s.exec(regex);
  if (!m) return null;
  const [, body = '', flags = ''] = m;
  if (flags.replace('i', '')) return null;
  if (!/^(?:[^.*+?^${}()|[\]\\]|\\[.*+?^${}()|[\]\\/-])*$/.test(body)) return null;
  return { text: body.replace(/\\(.)/g, '$1'), ignoreCase: flags.includes('i') };
}

/** Consume locator calls from the front of `calls`. Returns null if not a plain locator chain. */
function parseLocator(calls: Call[]): { locator: Locator; rest: Call[] } | null {
  const [first, ...rest] = calls;
  if (!first?.args) return null;
  const a0 = first.args[0] ? lit(first.args[0]) : undefined;
  const o = first.args[1] ? lit(first.args[1]) : undefined;
  if (first.args[1] && !isObj(o)) return null;
  const exact = isObj(o) && o.exact === true ? { exact: true } : {};
  let base: Locator | null;
  const text = str(a0);
  switch (first.name) {
    case 'getByRole': {
      if (!text) return null;
      if (isObj(o) && o.name !== undefined && typeof o.name !== 'string') return null;
      const name = isObj(o) ? str(o.name) : undefined;
      if (isObj(o) && Object.keys(o).some((k) => k !== 'name' && k !== 'exact')) return null;
      base = { by: 'role', role: text, ...(name !== undefined ? { name } : {}), ...exact };
      break;
    }
    case 'getByText':
    case 'getByLabel':
    case 'getByPlaceholder':
    case 'getByAltText':
    case 'getByTitle': {
      if (text === undefined) return null;
      const by = {
        getByText: 'text',
        getByLabel: 'label',
        getByPlaceholder: 'placeholder',
        getByAltText: 'altText',
        getByTitle: 'title',
      }[first.name] as 'text' | 'label' | 'placeholder' | 'altText' | 'title';
      base = { by, text, ...exact };
      break;
    }
    case 'getByTestId':
      if (text === undefined) return null;
      base = { by: 'testId', testId: text };
      break;
    case 'locator': {
      if (text === undefined || first.args.length > 1) return null;
      if (text.startsWith('xpath=')) base = { by: 'xpath', selector: text.slice(6) };
      else if (text.startsWith('//') || text.startsWith('(//'))
        base = { by: 'xpath', selector: text };
      else if (text.startsWith('css=')) base = { by: 'css', selector: text.slice(4) };
      else if (/^(internal:|text=|id=|data-testid=|role=)/.test(text)) return null;
      else base = { by: 'css', selector: text };
      break;
    }
    default:
      return null;
  }
  if (!base) return null;
  let locator: Locator = base;
  let remaining = rest;
  const next = remaining[0];
  if (next?.args && next.name === 'nth' && next.args[0] && num(lit(next.args[0])) !== undefined) {
    locator = { ...locator, nth: num(lit(next.args[0])) as number };
    remaining = remaining.slice(1);
  } else if (next?.args && next.name === 'first' && next.args.length === 0) {
    locator = { ...locator, nth: 0 };
    remaining = remaining.slice(1);
  }
  return { locator, rest: remaining };
}

type PartialStep = Omit<Step, 'id'>;

/** Leading `.frameLocator('…')` calls (iframes), then the rest of the chain. */
function takeFrames(calls: Call[]): { frame: string[]; rest: Call[] } | null {
  const frame: string[] = [];
  let i = 0;
  for (; i < calls.length; i++) {
    const c = calls[i] as Call;
    if (c.name !== 'frameLocator') break;
    const sel = c.args?.length === 1 && c.args[0] ? str(lit(c.args[0])) : undefined;
    if (sel === undefined) return null;
    frame.push(sel);
  }
  return { frame, rest: calls.slice(i) };
}

const withFrame = (step: PartialStep | null, frame: string[]): PartialStep | null =>
  step && frame.length ? { ...step, frame } : step;

function actionOptions(
  o: Lit | undefined,
): { options: StepOptions; timeoutMs?: number; button?: string } | null {
  if (o === undefined) return { options: {} };
  if (!isObj(o)) return null;
  const options: StepOptions = {};
  let timeoutMs: number | undefined;
  let button: string | undefined;
  for (const [k, v] of Object.entries(o)) {
    if (k === 'timeout' && typeof v === 'number') timeoutMs = v;
    else if (k === 'button' && typeof v === 'string') button = v;
    else if (k === 'clickCount' && typeof v === 'number') options.clickCount = v;
    else if (k === 'force' && typeof v === 'boolean') options.force = v;
    else if (k === 'delay' && typeof v === 'number') options.delayMs = v;
    else if (k === 'modifiers' && Array.isArray(v) && v.every((m) => typeof m === 'string')) {
      options.modifiers = v as StepOptions['modifiers'];
    } else if (k === 'state' && typeof v === 'string') options.state = v as StepOptions['state'];
    else if (k === 'waitUntil' && typeof v === 'string' && v !== 'commit')
      options.loadState = v as StepOptions['loadState'];
    else return null;
  }
  return {
    options,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(button ? { button } : {}),
  };
}

function withOpts(
  step: PartialStep,
  parsed: { options: StepOptions; timeoutMs?: number },
): PartialStep {
  return {
    ...step,
    ...(Object.keys(parsed.options).length ? { options: parsed.options } : {}),
    ...(parsed.timeoutMs !== undefined ? { timeoutMs: parsed.timeoutMs } : {}),
  };
}

function locatorAction(locator: Locator, call: Call): PartialStep | null {
  if (!call.args) return null;
  const a0 = call.args[0] ? lit(call.args[0]) : undefined;
  const a1 = call.args[1] ? lit(call.args[1]) : undefined;
  const target = { target: locator };
  const simple = (action: Step['action'], optsArg: Lit | undefined, value?: string) => {
    const p = actionOptions(optsArg);
    if (!p) return null;
    return withOpts({ action, ...target, ...(value !== undefined ? { value } : {}) }, p);
  };
  switch (call.name) {
    case 'click': {
      const p = actionOptions(a0);
      if (!p) return null;
      if (p.button === 'right') return withOpts({ action: 'rightClick', ...target }, p);
      if (p.button) p.options.button = p.button as StepOptions['button'];
      return withOpts({ action: 'click', ...target }, p);
    }
    case 'dblclick':
    case 'hover':
    case 'check':
    case 'uncheck':
      return simple(call.name, a0);
    case 'fill':
      return typeof a0 === 'string' ? simple('fill', a1, a0) : null;
    case 'pressSequentially':
    case 'type':
      return typeof a0 === 'string' ? simple('type', a1, a0) : null;
    case 'press':
      return typeof a0 === 'string' ? simple('press', a1, a0) : null;
    case 'selectOption':
      if (typeof a0 === 'string') return simple('selectOption', a1, a0);
      if (isObj(a0) && Object.keys(a0).length === 1 && typeof (a0.label ?? a0.value) === 'string') {
        return simple('selectOption', a1, (a0.label ?? a0.value) as string);
      }
      return null;
    case 'scrollIntoViewIfNeeded':
      return simple('scroll', a0);
    case 'waitFor':
      return simple('waitFor', a0);
    default:
      return null;
  }
}

function pageAction(calls: Call[]): PartialStep | null {
  const [c, ...rest] = calls;
  if (!c) return null;
  if (
    c.name === 'keyboard' &&
    !c.args &&
    rest.length === 1 &&
    rest[0]?.name === 'press' &&
    rest[0].args?.length === 1
  ) {
    const key = str(lit(rest[0].args[0] as ts.Expression));
    return key ? { action: 'press', value: key } : null;
  }
  if (
    c.name === 'mouse' &&
    !c.args &&
    rest.length === 1 &&
    rest[0]?.name === 'wheel' &&
    rest[0].args?.length === 2
  ) {
    const [dx, dy] = rest[0].args.map((a) => num(lit(a)));
    return dx !== undefined && dy !== undefined ? { action: 'scroll', value: `${dx},${dy}` } : null;
  }
  if (rest.length || !c.args) return null;
  const a0 = c.args[0] ? lit(c.args[0]) : undefined;
  const a1 = c.args[1] ? lit(c.args[1]) : undefined;
  switch (c.name) {
    case 'goto': {
      const p = actionOptions(a1);
      return typeof a0 === 'string' && p ? withOpts({ action: 'navigate', value: a0 }, p) : null;
    }
    case 'goBack':
    case 'goForward':
    case 'reload': {
      const p = actionOptions(a0);
      return p ? withOpts({ action: c.name }, p) : null;
    }
    case 'waitForTimeout':
      return typeof a0 === 'number' ? { action: 'wait', value: String(a0) } : null;
    case 'waitForURL': {
      const p = actionOptions(a1);
      if (!p) return null;
      if (typeof a0 === 'string')
        return withOpts({ action: 'waitForUrl', value: a0.replace(/^\*\*\/?|\*\*$/g, '') }, p);
      if (isRegex(a0)) {
        const literal = regexLiteralText(a0.regex);
        return withOpts(
          { action: 'waitForUrl', value: literal && !literal.ignoreCase ? literal.text : a0.regex },
          p,
        );
      }
      return null;
    }
    case 'waitForLoadState': {
      const p = actionOptions(a1);
      if (!p) return null;
      if (a0 !== undefined && typeof a0 !== 'string') return null;
      return withOpts(
        {
          action: 'waitForLoadState',
          ...(a0 ? { options: { ...p.options, loadState: a0 as StepOptions['loadState'] } } : {}),
        },
        { options: {}, ...(p.timeoutMs !== undefined ? { timeoutMs: p.timeoutMs } : {}) },
      );
    }
    case 'evaluate':
      return typeof a0 === 'string' && c.args.length === 1
        ? { action: 'evaluate', value: a0 }
        : null;
    default:
      return null;
  }
}

function expectation(call: ts.CallExpression): PartialStep | null {
  // expect(subject)[.not].matcher(args)
  const { root, calls } = flatten(call);
  if (
    !ts.isCallExpression(root) ||
    !isIdent(root.expression, 'expect') ||
    root.arguments.length !== 1
  )
    return null;
  let negate = false;
  let rest = calls;
  if (rest[0]?.name === 'not' && !rest[0].args) {
    negate = true;
    rest = rest.slice(1);
  }
  const [m] = rest;
  if (!m?.args || rest.length !== 1) return null;
  const subject = root.arguments[0] as ts.Expression;
  const sf = flatten(subject);
  const a0 = m.args[0] ? lit(m.args[0]) : undefined;
  const optArg = m.args[m.args.length - 1]
    ? lit(m.args[m.args.length - 1] as ts.Expression)
    : undefined;
  const opts = (o: Lit | undefined): { timeoutMs?: number; ignoreCase?: boolean } | null => {
    if (!isObj(o)) return {};
    const out: { timeoutMs?: number; ignoreCase?: boolean } = {};
    for (const [k, v] of Object.entries(o)) {
      if (k === 'timeout' && typeof v === 'number') out.timeoutMs = v;
      else if (k === 'ignoreCase' && typeof v === 'boolean') out.ignoreCase = v;
      else return null;
    }
    return out;
  };
  const build = (
    a: Omit<Assertion, 'not'>,
    o: { timeoutMs?: number; ignoreCase?: boolean } | null,
    target?: Locator,
  ): PartialStep | null => {
    if (!o) return null;
    const assertion: Assertion = { ...a, ...(negate ? { not: true } : {}), ...o };
    const step: PartialStep = {
      action: 'assert',
      ...(target ? { target } : {}),
      assert: assertion,
    };
    return target && inFrame.length ? { ...step, frame: inFrame } : step;
  };
  let inFrame: string[] = [];

  if (isIdent(sf.root, 'page') && sf.calls.length === 0) {
    const o = opts(m.args.length > 1 ? optArg : undefined);
    if (m.name === 'toHaveURL' || m.name === 'toHaveTitle') {
      const kind = m.name === 'toHaveURL' ? 'url' : 'title';
      if (typeof a0 === 'string')
        return build({ type: kind === 'url' ? 'urlEquals' : 'titleEquals', value: a0 }, o);
      if (isRegex(a0)) {
        const literal = regexLiteralText(a0.regex);
        if (literal)
          return build(
            {
              type: kind === 'url' ? 'urlContains' : 'titleContains',
              value: literal.text,
              ...(literal.ignoreCase ? { ignoreCase: true } : {}),
            },
            o,
          );
        return kind === 'url' ? build({ type: 'urlMatches', value: a0.regex }, o) : null;
      }
    }
    return null;
  }
  if (!isIdent(sf.root, 'page')) return null;
  const framed = takeFrames(sf.calls);
  if (!framed) return null;
  const parsed = parseLocator(framed.rest);
  if (!parsed || parsed.rest.length) return null;
  const target = parsed.locator;
  inFrame = framed.frame;
  const noArgOpts = opts(a0);
  const states: Record<string, Assertion['type']> = {
    toBeVisible: 'visible',
    toBeHidden: 'hidden',
    toBeEnabled: 'enabled',
    toBeDisabled: 'disabled',
    toBeEditable: 'editable',
    toBeFocused: 'focused',
  };
  if (states[m.name])
    return build({ type: states[m.name] as Assertion['type'] }, noArgOpts, target);
  if (m.name === 'toBeChecked') {
    if (isObj(a0) && 'checked' in a0) return null;
    const type = negate ? 'unchecked' : 'checked';
    negate = false;
    return build({ type }, noArgOpts, target);
  }
  const withValueOpts = opts(m.args.length > 1 ? optArg : undefined);
  switch (m.name) {
    case 'toHaveText':
      if (typeof a0 === 'string')
        return build({ type: 'textEquals', value: a0 }, withValueOpts, target);
      if (isRegex(a0))
        return build({ type: 'textMatches', value: a0.regex }, withValueOpts, target);
      return null;
    case 'toContainText':
      return typeof a0 === 'string'
        ? build({ type: 'textContains', value: a0 }, withValueOpts, target)
        : null;
    case 'toHaveValue':
      return typeof a0 === 'string'
        ? build({ type: 'valueEquals', value: a0 }, withValueOpts, target)
        : null;
    case 'toHaveCount':
      return typeof a0 === 'number'
        ? build({ type: 'count', count: a0 }, withValueOpts, target)
        : null;
    case 'toHaveAttribute': {
      const name = str(a0);
      const v = m.args[1] ? lit(m.args[1]) : undefined;
      const o = opts(m.args.length > 2 ? optArg : undefined);
      if (!name) return null;
      if (typeof v === 'string')
        return build({ type: 'attributeEquals', attribute: name, value: v }, o, target);
      if (isRegex(v)) {
        const literal = regexLiteralText(v.regex);
        return literal
          ? build({ type: 'attributeContains', attribute: name, value: literal.text }, o, target)
          : null;
      }
      return null;
    }
    default:
      return null;
  }
}

/** One statement -> one step (or null if unsupported). */
function statementToStep(stmt: ts.Statement): PartialStep | null {
  if (!ts.isExpressionStatement(stmt)) return null;
  let e = stmt.expression;
  if (ts.isAwaitExpression(e)) e = e.expression;
  if (!ts.isCallExpression(e)) return null;
  const exp = expectation(e);
  if (exp) return exp;
  const { root, calls } = flatten(e);
  if (!isIdent(root, 'page')) return null;
  const framed = takeFrames(calls);
  if (!framed) return null;
  const loc = parseLocator(framed.rest);
  if (loc) {
    if (loc.rest.length !== 1) return null;
    return withFrame(locatorAction(loc.locator, loc.rest[0] as Call), framed.frame);
  }
  return framed.frame.length ? null : pageAction(calls);
}

const TEST_FNS = new Set(['test', 'it']);

export function importSpec(
  source: string,
  fileName = 'test.spec.ts',
): { tests: ImportedTest[]; warnings: string[] } {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const tests: ImportedTest[] = [];
  const warnings: string[] = [];
  const line = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;

  const visit = (statements: readonly ts.Statement[], prefix: string) => {
    for (const st of statements) {
      if (!ts.isExpressionStatement(st) || !ts.isCallExpression(st.expression)) continue;
      const call = st.expression;
      const callee = call.expression;
      const base = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
          ? callee.expression.text
          : '';
      const member = ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
      if (!TEST_FNS.has(base) && base !== 'describe') continue;
      const fn = call.arguments[call.arguments.length - 1];
      const title = call.arguments[0] ? str(lit(call.arguments[0])) : undefined;
      if (member === 'describe' || base === 'describe') {
        if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isBlock(fn.body)) {
          visit(fn.body.statements, title ? `${prefix}${title} › ` : prefix);
        }
        continue;
      }
      if (member && !['only', 'skip', 'fixme', 'fail', 'slow'].includes(member)) {
        if (['beforeEach', 'afterEach', 'beforeAll', 'afterAll'].includes(member)) {
          warnings.push(`Line ${line(st)}: test.${member} hooks are not imported`);
        } else if (member === 'use') {
          warnings.push(
            `Line ${line(st)}: test.use(...) is not imported (set baseUrl in qastudio.yaml)`,
          );
        }
        continue;
      }
      if (
        !title ||
        !fn ||
        !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ||
        !ts.isBlock(fn.body)
      ) {
        warnings.push(`Line ${line(st)}: could not read this test (dynamic title or body)`);
        continue;
      }
      const steps: Step[] = [];
      for (const inner of fn.body.statements) {
        const step = statementToStep(inner);
        const id = `s${steps.length + 1}`;
        if (step) {
          steps.push({ id, ...step } as Step);
        } else {
          const code = inner.getText(sf);
          steps.push({
            id,
            action: 'playwright',
            value: code,
            description: `Imported code: ${code.split('\n')[0]?.slice(0, 60) ?? ''}`,
          });
          warnings.push(
            `Line ${line(inner)}: kept as raw Playwright code: ${code.split('\n')[0]?.slice(0, 80) ?? ''}`,
          );
        }
      }
      tests.push({ title: `${prefix}${title}`, steps });
    }
  };
  visit(sf.statements, '');
  if (tests.length === 0) warnings.push('No test(...) blocks found');
  return { tests, warnings };
}
