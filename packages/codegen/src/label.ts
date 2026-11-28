/** Step labels. Mirrors `step_label` in crates/qa-core/src/model.rs (tests keep them in sync). */
import type { Assertion, Locator, Step } from '@qastudio/protocol';
import { describeLocator } from './locator.ts';

const q = (s: string) => `"${s}"`;

function isSecret(l: Locator): boolean {
  const t =
    l.by === 'label' || l.by === 'placeholder'
      ? l.text
      : l.by === 'css' || l.by === 'xpath'
        ? l.selector
        : l.by === 'testId'
          ? l.testId
          : '';
  return /password|secret|token/i.test(t);
}

export function describeAssertion(a: Assertion, stepTarget?: Locator): string {
  const target = a.target ?? stepTarget;
  const t = target ? describeLocator(target) : undefined;
  const v = a.value !== undefined ? q(a.value) : '';
  const neg = a.not ? 'not ' : '';
  let phrase: string;
  switch (a.type) {
    case 'visible':
    case 'hidden':
    case 'enabled':
    case 'disabled':
    case 'checked':
    case 'unchecked':
    case 'editable':
    case 'focused':
      phrase = `is ${neg}${a.type}`;
      break;
    case 'textEquals':
      phrase = `text ${neg}equals ${v}`;
      break;
    case 'textContains':
      phrase = `text ${neg}contains ${v}`;
      break;
    case 'textMatches':
      phrase = `text ${neg}matches ${a.value ?? ''}`;
      break;
    case 'valueEquals':
      phrase = `value ${neg}equals ${v}`;
      break;
    case 'attributeEquals':
    case 'attributeContains':
      phrase = `${a.attribute ?? 'attribute'} ${neg}${a.type === 'attributeEquals' ? 'equals' : 'contains'} ${v}`;
      break;
    case 'count':
      phrase = `count ${neg}is ${a.count ?? a.value ?? ''}`;
      break;
    case 'urlEquals':
      return `URL ${neg}equals ${v}`;
    case 'urlContains':
      return `URL ${neg}contains ${v}`;
    case 'urlMatches':
      return `URL ${neg}matches ${a.value ?? ''}`;
    case 'titleEquals':
      return `title ${neg}equals ${v}`;
    case 'titleContains':
      return `title ${neg}contains ${v}`;
    case 'screenshotMatch':
      return `matches baseline ${a.baseline ?? 'screenshot'}`;
    case 'apiStatus':
      return `API status ${neg}is ${v}`;
    case 'apiBodyContains':
      return `API body ${neg}contains ${v}`;
    case 'apiJsonPath':
      return `API ${a.attribute ?? 'JSON'} ${neg}equals ${v}`;
  }
  return t ? `${t} ${phrase}` : phrase;
}

export function stepLabel(step: Step): string {
  if (step.description?.trim()) return step.description;
  const t = step.target ? describeLocator(step.target) : 'page';
  const v = step.value ?? '';
  const shown = step.target && isSecret(step.target) ? '••••••' : v;
  switch (step.action) {
    case 'navigate':
      return `Navigate to ${v}`;
    case 'goBack':
      return 'Go back';
    case 'goForward':
      return 'Go forward';
    case 'reload':
      return 'Reload';
    case 'click':
      return `Click ${t}`;
    case 'dblclick':
      return `Double-click ${t}`;
    case 'rightClick':
      return `Right-click ${t}`;
    case 'hover':
      return `Hover ${t}`;
    case 'fill':
      return `Fill ${t} with ${q(shown)}`;
    case 'type':
      return `Type ${q(shown)} into ${t}`;
    case 'press':
      return step.target ? `Press ${v} in ${t}` : `Press ${v}`;
    case 'selectOption':
      return `Select ${q(v)} in ${t}`;
    case 'check':
      return `Check ${t}`;
    case 'uncheck':
      return `Uncheck ${t}`;
    case 'scroll':
      return step.target ? `Scroll to ${t}` : `Scroll by ${v || '0,600'}`;
    case 'wait':
      return `Wait ${v} ms`;
    case 'waitFor':
      return `Wait for ${t} to be ${step.options?.state ?? 'visible'}`;
    case 'waitForUrl':
      return `Wait for URL ${q(v)}`;
    case 'waitForLoadState':
      return `Wait for ${step.options?.loadState ?? 'load'}`;
    case 'evaluate':
      return 'Run script';
    case 'playwright':
      return 'Run Playwright code';
    case 'setVariable': {
      const name = step.options?.variable ?? '?';
      return step.target ? `Set {{${name}}} from ${t}` : `Set {{${name}}} = ${q(v)}`;
    }
    case 'runTest':
      return `Run test ${v}`;
    case 'callApi':
      return `API ${step.options?.api?.method ?? 'GET'} ${v}`;
    case 'a11yScan':
      return v ? `Accessibility scan (${v})` : 'Accessibility scan';
    case 'perfCheck':
      return 'Performance check';
    case 'assert':
      return step.assert ? `Assert ${describeAssertion(step.assert, step.target)}` : 'Assert';
    case 'manual':
      return `Manual: ${step.expected ?? 'check by hand'}`;
  }
}
