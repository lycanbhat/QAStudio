/** Element picker, locator suggestions and the recorder (sidecar side). */
import { randomUUID } from 'node:crypto';
import type { BrowserContext, Page } from 'playwright-core';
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
}

const stripNth = (l: Locator): Locator => {
  const copy = { ...l };
  delete copy.nth;
  return copy;
};

/** Install the page script and the recorder binding on a fresh context (before pages exist). */
export async function installPageScript(
  context: BrowserContext,
  onRecord: (page: Page, p: RecordPayload) => void,
): Promise<void> {
  await context.addInitScript(PAGE_SCRIPT);
  await context.exposeBinding('__qasRecord', (source, payload: RecordPayload) => {
    if (source.frame === source.page.mainFrame()) onRecord(source.page, payload);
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
): Promise<ResultOf<'locator.count'>> {
  const loc = toPlaywright(page, locator);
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

/** Turns recorder payloads into steps, coalescing typing and double-clicks. */
export class Recorder {
  active = false;
  private readonly sessionId: string;
  private readonly peer: Peer;
  private readonly log: Logger;
  private n = 0;
  /** Recently emitted steps (for coalescing). */
  private recent: { key: string; action: Step['action']; t: number }[] = [];

  constructor(sessionId: string, peer: Peer, log: Logger) {
    this.sessionId = sessionId;
    this.peer = peer;
    this.log = log;
  }

  start(): void {
    this.active = true;
    this.recent = [];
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
    const key = step.target ? JSON.stringify(step.target) : '';
    this.recent.splice(this.recent.length - replaceCount, replaceCount);
    this.recent.push({ key, action: step.action, t: Date.now() });
    this.recent = this.recent.slice(-5);
    this.peer.notify('recorder.step', { sessionId: this.sessionId, step: full, replaceCount });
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
    const base = { ...(target ? { target } : {}), ...(fallbacks.length ? { fallbacks } : {}) };
    const key = target ? JSON.stringify(target) : '';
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
