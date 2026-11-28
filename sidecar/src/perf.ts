import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Page } from 'playwright-core';
import type { LighthouseResult, PerfMetrics } from '@qastudio/protocol';

const execFileAsync = promisify(execFile);

export async function measurePerf(page: Page): Promise<PerfMetrics> {
  const m = await page.evaluate(async () => {
    const nav = performance.getEntriesByType('navigation')[0] as
      PerformanceNavigationTiming | undefined;
    const paints = performance.getEntriesByType('paint');
    const fcp = paints.find((p) => p.name === 'first-contentful-paint')?.startTime;
    const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const transferBytes = resources.reduce((sum, r) => sum + (r.transferSize || 0), 0);

    const vitals = await new Promise<{ lcp?: number; cls: number; inp?: number }>((resolve) => {
      let lcp: number | undefined;
      let cls = 0;
      let inp: number | undefined;
      const observers: PerformanceObserver[] = [];
      const observe = (type: string, cb: (list: PerformanceObserverEntryList) => void) => {
        try {
          const po = new PerformanceObserver(cb);
          po.observe({ type, buffered: true });
          observers.push(po);
        } catch {
          /* unsupported entry type in browser */
        }
      };
      observe('largest-contentful-paint', (list) => {
        const entries = list.getEntries();
        const last = entries[entries.length - 1];
        if (last) lcp = last.startTime;
      });
      observe('layout-shift', (list) => {
        for (const e of list.getEntries() as Array<
          PerformanceEntry & { hadRecentInput?: boolean; value?: number }
        >) {
          if (!e.hadRecentInput) cls += e.value ?? 0;
        }
      });
      observe('event', (list) => {
        for (const e of list.getEntries() as Array<
          PerformanceEntry & { interactionId?: number; duration: number }
        >) {
          if (e.interactionId) inp = Math.max(inp ?? 0, e.duration);
        }
      });
      setTimeout(() => {
        observers.forEach((o) => o.disconnect());
        resolve({ lcp, cls: Math.round(cls * 10000) / 10000, inp });
      }, 60);
    });

    const round = (n: number | undefined) =>
      n !== undefined && n >= 0 ? Math.round(n) : undefined;
    return {
      url: location.href,
      ttfbMs: nav ? round(nav.responseStart - nav.requestStart) : undefined,
      fcpMs: round(fcp),
      lcpMs: round(vitals.lcp),
      cls: vitals.cls,
      inpMs: round(vitals.inp),
      domContentLoadedMs: nav ? round(nav.domContentLoadedEventEnd - nav.startTime) : undefined,
      loadMs: nav && nav.loadEventEnd > 0 ? round(nav.loadEventEnd - nav.startTime) : undefined,
      transferBytes,
      resourceCount: resources.length,
    };
  });

  return {
    url: m.url,
    ...(m.ttfbMs !== undefined ? { ttfbMs: m.ttfbMs } : {}),
    ...(m.fcpMs !== undefined ? { fcpMs: m.fcpMs } : {}),
    ...(m.lcpMs !== undefined ? { lcpMs: m.lcpMs } : {}),
    ...(m.cls !== undefined ? { cls: m.cls } : {}),
    ...(m.inpMs !== undefined ? { inpMs: m.inpMs } : {}),
    ...(m.domContentLoadedMs !== undefined ? { domContentLoadedMs: m.domContentLoadedMs } : {}),
    ...(m.loadMs !== undefined ? { loadMs: m.loadMs } : {}),
    transferBytes: m.transferBytes,
    resourceCount: m.resourceCount,
    timestamp: Date.now(),
  };
}

export async function runLighthouse(url: string): Promise<LighthouseResult> {
  try {
    const { stdout } = await execFileAsync(
      'lighthouse',
      [
        url,
        '--output=json',
        '--quiet',
        '--only-categories=performance,accessibility,best-practices,seo',
        '--chrome-flags=--headless --no-sandbox',
      ],
      { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 },
    );
    const data = JSON.parse(stdout) as {
      categories?: Record<string, { score?: number | null }>;
    };
    const score = (k: string) => {
      const s = data.categories?.[k]?.score;
      return typeof s === 'number' ? Math.round(s * 100) : undefined;
    };
    return {
      available: true,
      ...(score('performance') !== undefined ? { performance: score('performance') } : {}),
      ...(score('accessibility') !== undefined ? { accessibility: score('accessibility') } : {}),
      ...(score('best-practices') !== undefined ? { bestPractices: score('best-practices') } : {}),
      ...(score('seo') !== undefined ? { seo: score('seo') } : {}),
    };
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err.code === 'ENOENT') {
      return {
        available: false,
        reason: 'Lighthouse CLI is not installed on PATH (npm i -g lighthouse).',
      };
    }
    return { available: false, reason: err.message };
  }
}
