import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Page } from 'playwright-core';
import type { A11yImpact, A11yResult, A11yViolation, Box } from '@qastudio/protocol';

const require = createRequire(import.meta.url);
const AXE_SOURCE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

interface AxeNodeRaw {
  html: string;
  target: string[];
  failureSummary?: string;
}

interface AxeViolationRaw {
  id: string;
  impact?: string | null;
  description: string;
  help: string;
  helpUrl: string;
  tags: string[];
  nodes: AxeNodeRaw[];
}

interface AxeRunRaw {
  passes: unknown[];
  incomplete: unknown[];
  violations: AxeViolationRaw[];
}

const VALID_IMPACTS = new Set<A11yImpact>(['minor', 'moderate', 'serious', 'critical']);

export const IMPACT_RANK: Record<A11yImpact, number> = {
  minor: 0,
  moderate: 1,
  serious: 2,
  critical: 3,
};

export async function scanA11y(page: Page, selector?: string): Promise<A11yResult> {
  const hasAxe = await page.evaluate(
    () => typeof (window as unknown as { axe?: unknown }).axe === 'object',
  );
  if (!hasAxe) {
    await page.addScriptTag({ content: AXE_SOURCE });
  }
  const raw = await page.evaluate(async (sel) => {
    const axe = (window as unknown as { axe: { run: (ctx: unknown) => Promise<AxeRunRaw> } }).axe;
    const ctx = sel ? document.querySelector(sel) || document : document;
    return await axe.run(ctx);
  }, selector ?? null);

  const violations: A11yViolation[] = [];
  for (const v of raw.violations) {
    const impact: A11yImpact =
      v.impact && VALID_IMPACTS.has(v.impact as A11yImpact) ? (v.impact as A11yImpact) : 'moderate';
    const nodes = await Promise.all(
      v.nodes.map(async (n) => {
        let box: Box | undefined;
        const firstSel = n.target[0];
        if (firstSel) {
          box = await page
            .evaluate((s) => {
              const el = document.querySelector(s);
              if (!el) return undefined;
              const r = el.getBoundingClientRect();
              return r.width > 0 || r.height > 0
                ? { x: r.x, y: r.y, width: r.width, height: r.height }
                : undefined;
            }, firstSel)
            .catch(() => undefined);
        }
        return {
          html: n.html,
          target: n.target,
          ...(n.failureSummary ? { failureSummary: n.failureSummary } : {}),
          ...(box ? { box } : {}),
        };
      }),
    );
    violations.push({
      id: v.id,
      impact,
      description: v.description,
      help: v.help,
      helpUrl: v.helpUrl,
      tags: v.tags,
      nodes,
    });
  }

  return {
    url: page.url(),
    title: await page.title().catch(() => ''),
    passesCount: raw.passes.length,
    incompleteCount: raw.incomplete.length,
    violations,
    timestamp: Date.now(),
  };
}
