/** Element picker, locator suggestions and the recorder (sidecar side). */
import { randomUUID } from 'node:crypto';
import type { BrowserContext, Frame, Page } from 'playwright-core';
import type { ElementInfo, Locator, LocatorSuggestion, ResultOf, Step } from '@qastudio/protocol';
import { qasPageScript } from './injected/pageScript.ts';
import { toPlaywright } from './executor/locator.ts';
import type { Peer } from './peer.ts';
import type { Logger } from './logger.ts';

export const PAGE_SCRIPT = `(${qasPageScript.toString()})();`;
const MAX_VALIDATE = 12;

interface InPageCandidate {
  locator: Locator;
  count: number;
  index: number;
  score: number;
}

interface RecordPayload {
  kind: 'click' | 'dblclick' | 'rightClick' | 'fill' | 'select' | 'check' | 'uncheck' | 'press';
  value?: string;
  candidates: Locator[];
  /** Set by the sidecar: iframe selectors from the top page down to the frame it came from. */
  frame?: string[];
}

const stripNth = (l: Locator): Locator => {
  const copy = { ...l };
  delete copy.nth;
  return copy;
};

/**
 * A selector for an <iframe>, unique in its parent document. Runs in the parent frame.
 * Prefers id, name and title; falls back to the iframe's position.
 */
function iframeSelector(el: Element): string {
  const doc = el.ownerDocument;
  const frames = Array.from(doc.querySelectorAll('iframe, frame'));
  const tag = el.tagName.toLowerCase();
  const unique = (sel: string) => {
    try {
      return doc.querySelectorAll(sel).length === 1;
    } catch {
      return false;
    }
  };
  const generated = /\d{4,}|[a-f0-9]{8,}|^(:r|ember|react|mui|css-)/i;
  const cands: string[] = [];
  if (el.id && !generated.test(el.id)) cands.push(`#${CSS.escape(el.id)}`);
  for (const attr of ['name', 'title', 'data-testid', 'aria-label']) {
    const v = el.getAttribute(attr);
    if (v && v.length <= 80 && !generated.test(v)) cands.push(`${tag}[${attr}="${CSS.escape(v)}"]`);
  }
  const src = el.getAttribute('src');
  if (src) {
    try {
      const u = new URL(src, doc.baseURI);
      const key = u.origin === location.origin ? u.pathname : u.host + u.pathname;
      if (key.length > 1 && key.length <= 120) cands.push(`${tag}[src*="${CSS.escape(key)}"]`);
    } catch {
      /* not a URL */
    }
  }
  for (const c of cands) if (unique(c)) return c;
  return `${tag} >> nth=${Math.max(0, frames.indexOf(el))}`;
}

/** iframe selectors from the top page down to `frame`; empty for the main frame. */
export async function framePath(frame: Frame): Promise<string[]> {
  const path: string[] = [];
  let f: Frame | null = frame;
  while (f?.parentFrame()) {
    const el = await f.frameElement();
    path.unshift(await el.evaluate(iframeSelector));
    await el.dispose();
    f = f.parentFrame();
  }
  return path;
}

/** Install the page script and the recorder binding on a fresh context (before pages exist). */
export async function installPageScript(
  context: BrowserContext,
  onRecord: (page: Page, p: RecordPayload) => void,
  log?: Logger,
): Promise<void> {
  await context.addInitScript(PAGE_SCRIPT);
  await context.exposeBinding('__qasRecord', async (source, payload: RecordPayload) => {
    if (source.frame === source.page.mainFrame()) return onRecord(source.page, payload);
    try {
      onRecord(source.page, { ...payload, frame: await framePath(source.frame) });
    } catch (e) {
      log?.debug(`recorder: could not locate the iframe: ${String(e)}`);
    }
  });
}

async function ensureScript(page: Page): Promise<void> {
  const present = await page.evaluate(() => '__qas' in window).catch(() => false);
  if (!present) await page.evaluate(PAGE_SCRIPT).catch(() => undefined);
}

export async function inspectAt(
  page: Page,
  x: number,
  y: number,
): Promise<ResultOf<'locator.inspect'>> {
  await ensureScript(page);
  const r = await page
    .evaluate(
      ([px, py]) => {
        const qas = (
          window as unknown as {
            __qas: {
              at(x: number, y: number): Element | null;
              describe(e: Element): unknown;
              candidates(e: Element): { locator: unknown }[];
            };
          }
        ).__qas;
        const el = qas.at(px ?? 0, py ?? 0);
        if (!el) return null;
        return { element: qas.describe(el), best: qas.candidates(el)[0]?.locator };
      },
      [x, y],
    )
    .catch(() => null);
  if (!r) return {};
  return { element: r.element as ElementInfo, ...(r.best ? { best: r.best as Locator } : {}) };
}

/**
 * Suggestions for the element at (x, y): generated in the page, then re-checked with
 * real Playwright locators (the same engine that runs tests) and ranked.
 */
export async function suggestAt(
  page: Page,
  x: number,
  y: number,
): Promise<ResultOf<'locator.suggest'>> {
  await ensureScript(page);
  const nonce = randomUUID();
  const r = await page
    .evaluate(
      ([px, py, n]) => {
        const qas = (
          window as unknown as {
            __qas: {
              at(x: number, y: number): Element | null;
              describe(e: Element): unknown;
              candidates(e: Element): unknown[];
            };
          }
        ).__qas;
        const el = qas.at(Number(px), Number(py));
        if (!el) return null;
        el.setAttribute('data-qas-pick', String(n));
        return { element: qas.describe(el), candidates: qas.candidates(el) };
      },
      [x, y, nonce] as const,
    )
    .catch(() => null);
  if (!r) return { suggestions: [] };

  const out: LocatorSuggestion[] = [];
  for (const c of (r.candidates as InPageCandidate[]).slice(0, MAX_VALIDATE)) {
    try {
      const base = stripNth(c.locator);
      const { count, index } = await toPlaywright(page, base).evaluateAll(
        (els, n) => ({
          count: els.length,
          index: els.findIndex((e) => e.getAttribute('data-qas-pick') === n),
        }),
        nonce,
      );
      if (index < 0) continue; // the in-page approximation was wrong; drop it
      const locator = count > 1 ? { ...base, nth: index } : base;
      out.push({
        locator,
        count: 1,
        score:
          count > 1
            ? Math.min(c.score, c.score - 30)
            : c.score + (c.locator.nth !== undefined ? 30 : 0),
        validated: true,
      });
    } catch {
      out.push({ locator: c.locator, count: c.count, score: c.score - 50, validated: false });
    }
  }
  await page
    .evaluate(
      (n) => document.querySelector(`[data-qas-pick="${n}"]`)?.removeAttribute('data-qas-pick'),
      nonce,
    )
    .catch(() => undefined);
  const seen = new Set<string>();
  const unique = out.filter((s) => {
    const k = JSON.stringify(s.locator);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  unique.sort((a, b) => b.score - a.score);
  return { element: r.element as ElementInfo, suggestions: unique };
}

export async function countLocator(
  page: Page,
  locator: Locator,
  frame?: string[],
): Promise<ResultOf<'locator.count'>> {
  const loc = toPlaywright(page, locator, frame);
  const count = await loc.count().catch(() => 0);
  const boxes = (
    await Promise.all(
      Array.from({ length: Math.min(count, 20) }, (_, i) =>
        loc
          .nth(i)
          .boundingBox({ timeout: 500 })
          .catch(() => null),
      ),
    )
  ).filter((b): b is NonNullable<typeof b> => b !== null);
  return { count, boxes };
}

/** What a locator points at, in words: `"Email"`, `button "Save"`. */
function nameOfTarget(l: Locator | undefined): string {
  if (!l) return 'the page';
  switch (l.by) {
    case 'role':
      return l.name !== undefined ? `"${l.name}"` : `the ${l.role}`;
    case 'testId':
      return `"${l.testId}"`;
    case 'css':
    case 'xpath':
      return 'the element';
    default:
      return `"${l.text}"`;
  }
}

const SECRET = /password|secret|token|pin\b|cvv|cvc/i;
const isSecretTarget = (l: Locator | undefined) => !!l && SECRET.test(JSON.stringify(l));

/** A short path for messages: `/dashboard.html`, or the host for another site's home page. */
function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    const path = `${u.pathname}${u.search}`;
    return path === '/' ? u.host : path.length > 60 ? `${path.slice(0, 57)}…` : path;
  } catch {
    return url;
  }
}

/**
 * The expected result recorded with a step, from simple rules (no AI, nothing leaves the
 * machine). Clicks get one only when they lead to a new page (see `pageNavigated`).
 */
export function expectedFor(step: Omit<Step, 'id'>): string | undefined {
  const t = nameOfTarget(step.target);
  const v = step.value ?? '';
  switch (step.action) {
    case 'navigate':
      return v ? `The ${shortUrl(v)} page opens` : undefined;
    case 'fill':
    case 'type':
      if (!v) return `${t} is empty`;
      return isSecretTarget(step.target) ? `${t} is filled in (hidden)` : `${t} contains "${v}"`;
    case 'selectOption':
      return `${t} shows "${v}"`;
    case 'check':
      return `${t} is checked`;
    case 'uncheck':
      return `${t} is not checked`;
    default:
      return undefined;
  }
}

/** Unique CSS and XPath of the first element `locator` matches (in `frame`). */
export async function selectorsOf(
  page: Page,
  locator: Locator,
  frame?: string[],
): Promise<ResultOf<'locator.selectors'>> {
  const loc = toPlaywright(page, locator, frame);
  const count = await loc.count().catch(() => 0);
  if (!count) return { count };
  await ensureScript(page);
  const r = await loc
    .first()
    .evaluate((el) => {
      const qas = (
        window as unknown as {
          __qas?: { selectorsFor(e: Element): { css: string; xpath: string } };
        }
      ).__qas;
      return qas ? qas.selectorsFor(el) : null;
    })
    .catch(() => null);
  return r ? { count, css: r.css, xpath: r.xpath } : { count };
}

/** Turns recorder payloads into steps, coalescing typing and double-clicks. */
export class Recorder {
  active = false;
  private readonly sessionId: string;
  private readonly peer: Peer;
  private readonly log: Logger;
  private n = 0;
  /** Recently emitted steps (for coalescing). */
  private recent: { key: string; action: Step['action']; t: number }[] = [];
  /** Fill in expected results while recording. */
  private expected = true;
  /** The last step sent, so a page change right after a click can complete it. */
  private last: { step: Step; t: number } | null = null;

  constructor(sessionId: string, peer: Peer, log: Logger) {
    this.sessionId = sessionId;
    this.peer = peer;
    this.log = log;
  }

  start(opts: { expectedResults?: boolean } = {}): void {
    this.active = true;
    this.recent = [];
    this.last = null;
    this.expected = opts.expectedResults ?? true;
  }

  stop(): void {
    this.active = false;
  }

  private id(): string {
    return `rec-${Date.now().toString(36)}-${++this.n}`;
  }

  private emit(step: Omit<Step, 'id'>, replaceCount = 0): void {
    if (!this.active) return;
    const full = { id: this.id(), ...step } as Step;
    if (this.expected && !full.expected) {
      const e = expectedFor(full);
      if (e) full.expected = e;
    }
    this.last = { step: full, t: Date.now() };
    const key = step.target ? JSON.stringify([step.frame ?? [], step.target]) : '';
    this.recent.splice(this.recent.length - replaceCount, replaceCount);
    this.recent.push({ key, action: step.action, t: Date.now() });
    this.recent = this.recent.slice(-5);
    this.peer.notify('recorder.step', { sessionId: this.sessionId, step: full, replaceCount });
  }

  /**
   * The main frame moved to `url`. If the step just recorded was a click or key press, the
   * new page is its expected result.
   */
  pageNavigated(url: string): void {
    const l = this.last;
    if (!this.active || !this.expected || !l || l.step.expected) return;
    if (Date.now() - l.t > 3000) return;
    if (!['click', 'dblclick', 'press'].includes(l.step.action)) return;
    const step = { ...l.step, expected: `The ${shortUrl(url)} page opens` };
    this.last = { step, t: l.t };
    this.peer.notify('recorder.step', { sessionId: this.sessionId, step, replaceCount: 1 });
  }

  /** Navigation the user started from the app (URL bar, back/forward/reload). */
  navigation(kind: 'navigate' | 'goBack' | 'goForward' | 'reload', url?: string): void {
    this.emit(kind === 'navigate' ? { action: 'navigate', value: url ?? '' } : { action: kind });
  }

  onPayload(p: RecordPayload): void {
    if (!this.active) return;
    const [target, ...rest] = p.candidates;
    if (!target && p.kind !== 'press') {
      this.log.debug(`recorder: no locator for ${p.kind}`);
      return;
    }
    // Fallbacks: up to two other unique locators using different strategies.
    const fallbacks = rest.filter((l) => l.nth === undefined && l.by !== target?.by).slice(0, 2);
    const frame = p.frame?.length ? { frame: p.frame } : {};
    const base = {
      ...(target ? { target } : {}),
      ...frame,
      ...(fallbacks.length ? { fallbacks } : {}),
    };
    const key = target ? JSON.stringify([p.frame ?? [], target]) : '';
    const last = this.recent.at(-1);
    const now = Date.now();
    switch (p.kind) {
      case 'click':
        this.emit({ action: 'click', ...base });
        return;
      case 'dblclick': {
        // The browser already reported click(s) on this element: replace them.
        let replace = 0;
        for (let i = this.recent.length - 1; i >= 0 && replace < 2; i--) {
          const r = this.recent[i];
          if (r && r.action === 'click' && r.key === key && now - r.t < 1000) replace++;
          else break;
        }
        this.emit({ action: 'dblclick', ...base }, replace);
        return;
      }
      case 'rightClick':
        this.emit({ action: 'rightClick', ...base });
        return;
      case 'fill':
        this.emit(
          { action: 'fill', ...base, value: p.value ?? '' },
          last?.action === 'fill' && last.key === key ? 1 : 0,
        );
        return;
      case 'select':
        this.emit({ action: 'selectOption', ...base, value: p.value ?? '' });
        return;
      case 'check':
      case 'uncheck':
        this.emit({ action: p.kind, ...base });
        return;
      case 'press':
        this.emit({ action: 'press', ...base, value: p.value ?? '' });
        return;
    }
  }
}
