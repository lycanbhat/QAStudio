import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Locator as PwLocator, Page } from 'playwright-core';
import type { ApiResponse, Box, Locator, Step, StepContext, StepResult } from '@qastudio/protocol';
import { sendApiRequest } from '../api.ts';
import { IMPACT_RANK, scanA11y } from '../a11y.ts';
import { measurePerf } from '../perf.ts';
import { StepFailure, classify, shortMessage } from './errors.ts';
import { describeIn, toPlaywright } from './locator.ts';
import { runAssertion } from './assertions.ts';

const HEAL_POLL_MS = 100;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Actions that operate on an element and therefore need a target. */
const ELEMENT_ACTIONS = new Set<Step['action']>([
  'click',
  'dblclick',
  'rightClick',
  'hover',
  'fill',
  'type',
  'selectOption',
  'check',
  'uncheck',
  'waitFor',
]);
const NEEDS_VALUE = new Set<Step['action']>([
  'navigate',
  'fill',
  'type',
  'press',
  'selectOption',
  'wait',
  'waitForUrl',
  'evaluate',
  'playwright',
  'callApi',
]);
const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (
  ...args: string[]
) => (...a: unknown[]) => Promise<unknown>;

export interface ExecuteEnv {
  page: Page;
  stepIndex: number;
  step: Step;
  context: StepContext;
  /** Called with the target box before acting, so the UI can highlight it. */
  onHighlight: (box: Box) => void;
}

interface Resolved {
  loc: PwLocator;
  label: string;
  healedWith?: number;
}

/**
 * Resolve the step target. Without fallbacks the locator is returned as-is
 * (Playwright's actions wait for it). With fallbacks, poll all candidates and
 * prefer the primary, so a broken primary heals quickly instead of timing out.
 */
async function resolveTarget(page: Page, step: Step, timeoutMs: number): Promise<Resolved | null> {
  if (!step.target) return null;
  const primary = {
    loc: toPlaywright(page, step.target, step.frame),
    label: describeIn(step.target, step.frame),
  };
  if (!step.fallbacks?.length) return primary;
  const candidates: Array<{ loc: PwLocator; label: string; index?: number }> = [
    primary,
    ...step.fallbacks.map((l: Locator, index) => ({
      loc: toPlaywright(page, l, step.frame),
      label: describeIn(l, step.frame),
      index,
    })),
  ];
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    for (const c of candidates) {
      if ((await c.loc.count().catch(() => 0)) > 0) {
        return c.index === undefined
          ? primary
          : { loc: c.loc, label: c.label, healedWith: c.index };
      }
    }
    if (Date.now() >= deadline) {
      throw new StepFailure(
        'notFound',
        `No element matches ${primary.label} or any of ${step.fallbacks.length} fallback(s)`,
      );
    }
    await sleep(HEAL_POLL_MS);
  }
}

function resolveUrl(value: string, baseUrl: string | undefined): string {
  try {
    return new URL(value, baseUrl).href;
  } catch {
    throw new StepFailure(
      'invalidStep',
      `Invalid URL "${value}"${baseUrl ? '' : ' (relative URL but no baseUrl)'}`,
    );
  }
}

function validate(step: Step): void {
  if (ELEMENT_ACTIONS.has(step.action) && !step.target) {
    throw new StepFailure('invalidStep', `"${step.action}" needs a target`);
  }
  if (NEEDS_VALUE.has(step.action) && step.value === undefined) {
    throw new StepFailure('invalidStep', `"${step.action}" needs a value`);
  }
  if (step.action === 'assert' && !step.assert)
    throw new StepFailure('invalidStep', '"assert" needs an assertion');
  if (step.action === 'setVariable' && !step.options?.variable) {
    throw new StepFailure(
      'invalidStep',
      '"setVariable" needs options.variable (the variable name)',
    );
  }
  if (step.action === 'wait' && Number.isNaN(Number(step.value))) {
    throw new StepFailure('invalidStep', `"wait" value must be milliseconds, got "${step.value}"`);
  }
}

/** Highlight the target (scrolling it into view) and pause so a viewer can see it. */
async function highlight(
  env: ExecuteEnv,
  loc: PwLocator,
  timeoutMs: number,
): Promise<Box | undefined> {
  const { step } = env;
  const skip =
    step.action === 'waitFor' ||
    (step.action === 'assert' && ['hidden', 'count'].includes(step.assert?.type ?? ''));
  if (skip) return undefined;
  try {
    await loc.scrollIntoViewIfNeeded({ timeout: timeoutMs });
    const box = await loc.boundingBox({ timeout: timeoutMs });
    if (!box) return undefined;
    env.onHighlight(box);
    if (env.context.highlightMs > 0) await sleep(env.context.highlightMs);
    return box;
  } catch (e) {
    // Assertions report their own, more precise failure; actions fail below.
    if (step.action === 'assert') return undefined;
    throw e;
  }
}

async function perform(
  env: ExecuteEnv,
  target: Resolved | null,
  timeout: number,
): Promise<{ output?: string; apiResponse?: ApiResponse }> {
  const { page, step, context } = env;
  const o = step.options ?? {};
  const loc = target?.loc as PwLocator; // validate() guarantees presence for element actions
  const clickOpts = {
    timeout,
    ...(o.clickCount !== undefined ? { clickCount: o.clickCount } : {}),
    ...(o.modifiers ? { modifiers: o.modifiers } : {}),
    ...(o.force ? { force: true } : {}),
  };
  const value = step.value ?? '';
  switch (step.action) {
    case 'navigate':
      await page.goto(resolveUrl(value, context.baseUrl), {
        timeout,
        waitUntil: o.loadState ?? 'load',
      });
      return {};
    case 'goBack':
      await page.goBack({ timeout });
      return {};
    case 'goForward':
      await page.goForward({ timeout });
      return {};
    case 'reload':
      await page.reload({ timeout });
      return {};
    case 'click':
      await loc.click({ ...clickOpts, ...(o.button ? { button: o.button } : {}) });
      return {};
    case 'dblclick':
      await loc.dblclick({
        timeout,
        ...(o.modifiers ? { modifiers: o.modifiers } : {}),
        ...(o.force ? { force: true } : {}),
      });
      return {};
    case 'rightClick':
      await loc.click({ ...clickOpts, button: 'right' });
      return {};
    case 'hover':
      await loc.hover({
        timeout,
        ...(o.modifiers ? { modifiers: o.modifiers } : {}),
        ...(o.force ? { force: true } : {}),
      });
      return {};
    case 'fill':
      await loc.fill(value, { timeout, ...(o.force ? { force: true } : {}) });
      return {};
    case 'type':
      await loc.pressSequentially(value, {
        timeout,
        ...(o.delayMs !== undefined ? { delay: o.delayMs } : {}),
      });
      return {};
    case 'press':
      if (target) await target.loc.press(value, { timeout });
      else await page.keyboard.press(value);
      return {};
    case 'selectOption':
      await loc.selectOption(value, { timeout });
      return {};
    case 'check':
      await loc.check({ timeout, ...(o.force ? { force: true } : {}) });
      return {};
    case 'uncheck':
      await loc.uncheck({ timeout, ...(o.force ? { force: true } : {}) });
      return {};
    case 'scroll':
      if (target) {
        await target.loc.scrollIntoViewIfNeeded({ timeout });
      } else {
        const [dx = 0, dy = 0] = (value || '0,600').split(',').map((n) => Number(n.trim()));
        await page.evaluate(([x, y]) => window.scrollBy(x ?? 0, y ?? 0), [dx, dy]);
      }
      return {};
    case 'wait':
      await page.waitForTimeout(Number(value));
      return {};
    case 'waitFor':
      await loc.waitFor({ state: o.state ?? 'visible', timeout });
      return {};
    case 'waitForUrl': {
      const re = /^\/.*\/[a-z]*$/s.test(value) ? value : null;
      await page.waitForURL(
        (url) =>
          re
            ? new RegExp(re.slice(1, re.lastIndexOf('/')), re.slice(re.lastIndexOf('/') + 1)).test(
                url.href,
              )
            : url.href.includes(value),
        { timeout, waitUntil: o.loadState === 'networkidle' ? 'networkidle' : 'commit' },
      );
      return {};
    }
    case 'waitForLoadState':
      await page.waitForLoadState(o.loadState ?? 'load', { timeout });
      return {};
    case 'evaluate':
      try {
        const out: unknown = await page.evaluate(value);
        return { output: out === undefined ? undefined : JSON.stringify(out) };
      } catch (e) {
        throw new StepFailure('script', shortMessage(e));
      }
    case 'playwright':
      // Raw Playwright code (e.g. imported from a .spec.ts). `page` and `context` are in scope.
      try {
        await new AsyncFunction('page', 'context', value)(page, page.context());
        return {};
      } catch (e) {
        throw new StepFailure('script', shortMessage(e));
      }
    case 'setVariable':
      // The runner stores the output in `options.variable`.
      if (!target) return { output: value };
      return {
        output: await target.loc.evaluate((el) =>
          el instanceof HTMLInputElement ||
          el instanceof HTMLTextAreaElement ||
          el instanceof HTMLSelectElement
            ? el.value
            : ((el as HTMLElement).innerText ?? el.textContent ?? '').trim(),
        ),
      };
    case 'callApi': {
      const apiResponse = await sendApiRequest({
        requestContext: page.context().request,
        url: value,
        ...(context.baseUrl ? { baseUrl: context.baseUrl } : {}),
        request: o.api ?? { method: 'GET' },
        timeoutMs: timeout,
      });
      return { output: JSON.stringify(apiResponse), apiResponse };
    }
    case 'a11yScan': {
      const res = await scanA11y(page, value || undefined);
      const minRank = IMPACT_RANK[o.a11yImpact ?? 'serious'];
      const failing = res.violations.filter((v) => IMPACT_RANK[v.impact] >= minRank);
      if (failing.length > 0) {
        const top = failing
          .slice(0, 3)
          .map((v) => `[${v.impact}] ${v.id} (${v.nodes.length})`)
          .join(', ');
        throw new StepFailure('assertion', `${failing.length} accessibility violation(s): ${top}`, {
          expected: `0 violations (${o.a11yImpact ?? 'serious'}+)`,
          actual: `${failing.length} violation(s)`,
        });
      }
      return { output: JSON.stringify(res) };
    }
    case 'perfCheck': {
      const metrics = await measurePerf(page);
      const b = o.perfBudget;
      if (b) {
        const checks: [string, number | undefined, number | undefined][] = [
          ['LCP', metrics.lcpMs, b.lcpMs],
          ['CLS', metrics.cls, b.cls],
          ['TTFB', metrics.ttfbMs, b.ttfbMs],
          ['Load', metrics.loadMs, b.loadMs],
        ];
        for (const [name, actual, limit] of checks) {
          if (limit !== undefined && actual !== undefined && actual > limit) {
            throw new StepFailure('assertion', `${name} ${actual} exceeded budget ${limit}`, {
              expected: `<= ${limit}`,
              actual: String(actual),
            });
          }
        }
      }
      return { output: JSON.stringify(metrics) };
    }
    case 'runTest':
      throw new StepFailure(
        'invalidStep',
        'runTest steps are expanded by the runner before execution',
      );
    case 'assert':
    case 'manual':
      return {};
  }
}

async function screenshot(env: ExecuteEnv, failed: boolean): Promise<string | undefined> {
  const { context, step, page, stepIndex } = env;
  const want =
    context.screenshot === 'always' ||
    step.screenshot === true ||
    (failed && context.screenshot === 'onFailure');
  if (!want || !context.artifactDir) return undefined;
  const safeId = step.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
  const path = join(context.artifactDir, `${String(stepIndex + 1).padStart(3, '0')}-${safeId}.png`);
  try {
    await mkdir(context.artifactDir, { recursive: true });
    await page.screenshot({ path, timeout: 5000 });
    return path;
  } catch {
    return undefined; // page may be gone; the step result matters more
  }
}

async function domSnapshot(env: ExecuteEnv): Promise<string | undefined> {
  const { context, step, page, stepIndex } = env;
  if (!context.domSnapshotOnFailure || !context.artifactDir) return undefined;
  const safeId = step.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
  const path = join(
    context.artifactDir,
    `dom-${String(stepIndex + 1).padStart(3, '0')}-${safeId}.html`,
  );
  try {
    await mkdir(context.artifactDir, { recursive: true });
    await writeFile(path, await page.content(), 'utf8');
    return path;
  } catch {
    return undefined;
  }
}

/** Execute one step. Never throws for step-level failures; they are in the result. */
export async function executeStep(env: ExecuteEnv): Promise<StepResult> {
  const { page, step, context } = env;
  const started = performance.now();
  const timeout = step.timeoutMs ?? context.defaultTimeoutMs;
  const base = () => ({ durationMs: Math.round(performance.now() - started), url: page.url() });

  if (step.enabled === false) return { status: 'skipped', ...base(), skipReason: 'disabled' };
  if (step.action === 'manual') return { status: 'skipped', ...base(), skipReason: 'manual step' };

  let target: Resolved | null = null;
  let box: Box | undefined;
  let matchedCount: number | undefined;
  try {
    validate(step);
    target = await resolveTarget(page, step, timeout);
    if (target) box = await highlight(env, target.loc, timeout);
    const { output, apiResponse } = await perform(env, target, timeout);
    let visualActualPath: string | undefined;
    if (step.assert) {
      const at = step.assert.target
        ? toPlaywright(page, step.assert.target, step.frame)
        : (target?.loc ?? null);
      const label = step.assert.target
        ? describeIn(step.assert.target, step.frame)
        : (target?.label ?? null);
      if (step.assert.type === 'screenshotMatch' && context.artifactDir) {
        const safeId = step.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
        const vp = join(
          context.artifactDir,
          `visual-${String(env.stepIndex + 1).padStart(3, '0')}-${safeId}.png`,
        );
        await mkdir(context.artifactDir, { recursive: true });
        if (at) await (at as PwLocator).screenshot({ path: vp, timeout });
        else await page.screenshot({ path: vp, fullPage: step.assert.fullPage ?? false, timeout });
        visualActualPath = vp;
      } else {
        if (step.action === 'assert' && step.assert.target && !target) {
          // Pure assertion step whose target lives on the assertion: highlight that.
          box = await highlight(env, at as PwLocator, Math.min(timeout, 2000)).catch(
            () => undefined,
          );
        }
        await runAssertion(
          step.assert,
          { page, target: at, targetLabel: label, baseUrl: context.baseUrl, apiResponse },
          step.assert.timeoutMs ?? timeout,
        );
      }
    }
    if (target) matchedCount = await target.loc.count().catch(() => undefined);
    const shot = await screenshot(env, false);
    return {
      status: 'passed',
      ...base(),
      ...(box ? { box } : {}),
      ...(matchedCount !== undefined ? { matchedCount } : {}),
      ...(target?.healedWith !== undefined ? { healedWith: target.healedWith } : {}),
      ...(shot ? { screenshotPath: shot } : {}),
      ...(visualActualPath ? { visualActualPath } : {}),
      ...(output !== undefined ? { output } : {}),
    };
  } catch (e) {
    let failure = classify(e, step.action === 'navigate' ? 'navigation' : 'internal');
    if (target && (failure.kind === 'timeout' || failure.kind === 'internal')) {
      matchedCount = await target.loc.count().catch(() => undefined);
      if (matchedCount === 0)
        failure = new StepFailure('notFound', `No element matches ${target.label}`);
    }
    const shot = await screenshot(env, true);
    const dom = await domSnapshot(env);
    return {
      status: 'failed',
      ...base(),
      error: failure.toError(),
      ...(box ? { box } : {}),
      ...(matchedCount !== undefined ? { matchedCount } : {}),
      ...(shot ? { screenshotPath: shot } : {}),
      ...(dom ? { domSnapshotPath: dom } : {}),
    };
  }
}
