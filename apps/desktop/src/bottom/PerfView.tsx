import { useState } from 'react';
import { Gauge, Plus } from 'lucide-react';
import type { Step } from '@qastudio/protocol';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { commands, errorMessage } from '@/ipc';
import type {
  LighthouseResultDto_Serialize as LighthouseResultDto,
  PerfMetricsDto_Serialize as PerfMetricsDto,
} from '@/ipc/bindings';
import { useApp } from '@/stores/app';
import { useWorkspace } from '@/stores/workspace';
import { useEditor } from '@/editor/store';
import { createTest } from '@/editor/actions';

function rating(val: number | null, good: number, poor: number): string {
  if (val === null) return 'text-muted-foreground';
  if (val <= good) return 'text-emerald-600 dark:text-emerald-400';
  if (val <= poor) return 'text-amber-600 dark:text-amber-400';
  return 'text-red-600 dark:text-red-400';
}

function MetricCard({
  label,
  value,
  unit,
  tone,
}: {
  label: string;
  value: number | null;
  unit: string;
  tone: string;
}) {
  return (
    <div className="rounded-md border p-2.5">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className={`mt-0.5 text-lg font-semibold tabular-nums ${tone}`}>
        {value === null ? '—' : `${value}${unit}`}
      </div>
    </div>
  );
}

export function PerfView() {
  const previewOpen = useApp((s) => s.preview.status === 'open');
  const previewUrl = useApp((s) => s.preview.url);
  const hasProject = useWorkspace((s) => s.project !== null);
  const [busy, setBusy] = useState(false);
  const [lhBusy, setLhBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<PerfMetricsDto | null>(null);
  const [lighthouse, setLighthouse] = useState<LighthouseResultDto | null>(null);

  const measure = async () => {
    setBusy(true);
    setError(null);
    try {
      setMetrics(await commands.perfMeasure());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const runLighthouse = async () => {
    const targetUrl = metrics?.url || previewUrl;
    if (!targetUrl) return;
    setLhBusy(true);
    setError(null);
    try {
      setLighthouse(await commands.perfLighthouse(targetUrl));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLhBusy(false);
    }
  };

  const addStep = async () => {
    let ed = useEditor.getState();
    if (!ed.draft) {
      const id = await createTest('Performance Budget');
      if (!id) return;
      ed = useEditor.getState();
    }
    const step: Step = {
      id: `perf-${Date.now().toString(36).slice(-4)}`,
      action: 'perfCheck',
      options: {
        perfBudget: {
          lcpMs: 2500,
          cls: 0.1,
          ttfbMs: 800,
        },
      },
    };
    ed.insertStep(step);
    useWorkspace.getState().setBottomTab('steps');
  };

  return (
    <div className="flex h-full flex-col gap-3 overflow-auto p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={!previewOpen || busy} onClick={() => void measure()}>
          <Gauge /> {busy ? 'Measuring…' : 'Measure Web Vitals'}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={(!previewUrl && !metrics?.url) || lhBusy}
          onClick={() => void runLighthouse()}
        >
          {lhBusy ? 'Running Lighthouse…' : 'Run Lighthouse CLI'}
        </Button>
        <Button size="sm" variant="outline" disabled={!hasProject} onClick={() => void addStep()}>
          <Plus /> Add budget step
        </Button>
        {!previewOpen && (
          <span className="text-muted-foreground">
            Open a page in the preview to measure Web Vitals.
          </span>
        )}
      </div>

      {error && (
        <p className="rounded-md border border-red-500/30 bg-red-500/10 p-2 text-red-600">
          {error}
        </p>
      )}

      {metrics && (
        <div>
          <p className="mb-2 truncate font-mono text-[11px] text-muted-foreground">{metrics.url}</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-5">
            <MetricCard
              label="TTFB"
              value={metrics.ttfbMs}
              unit=" ms"
              tone={rating(metrics.ttfbMs, 800, 1800)}
            />
            <MetricCard
              label="FCP"
              value={metrics.fcpMs}
              unit=" ms"
              tone={rating(metrics.fcpMs, 1800, 3000)}
            />
            <MetricCard
              label="LCP"
              value={metrics.lcpMs}
              unit=" ms"
              tone={rating(metrics.lcpMs, 2500, 4000)}
            />
            <MetricCard
              label="CLS"
              value={metrics.cls}
              unit=""
              tone={rating(metrics.cls, 0.1, 0.25)}
            />
            <MetricCard
              label="INP"
              value={metrics.inpMs}
              unit=" ms"
              tone={rating(metrics.inpMs, 200, 500)}
            />
            <MetricCard
              label="DOMContentLoaded"
              value={metrics.domContentLoadedMs}
              unit=" ms"
              tone="text-foreground"
            />
            <MetricCard label="Load" value={metrics.loadMs} unit=" ms" tone="text-foreground" />
            <MetricCard
              label="Transfer"
              value={
                metrics.transferBytes !== null ? Math.round(metrics.transferBytes / 1024) : null
              }
              unit=" KB"
              tone="text-foreground"
            />
            <MetricCard
              label="Resources"
              value={metrics.resourceCount}
              unit=""
              tone="text-foreground"
            />
          </div>
        </div>
      )}

      {lighthouse && (
        <div className="rounded-md border p-3">
          <div className="mb-2 flex items-center gap-2 font-medium">
            Lighthouse Audit
            {!lighthouse.available && <Badge variant="outline">Unavailable</Badge>}
          </div>
          {!lighthouse.available ? (
            <p className="text-muted-foreground">{lighthouse.reason}</p>
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <MetricCard
                label="Performance"
                value={lighthouse.performance}
                unit="%"
                tone={
                  lighthouse.performance !== null && lighthouse.performance >= 90
                    ? 'text-emerald-600'
                    : 'text-amber-600'
                }
              />
              <MetricCard
                label="Accessibility"
                value={lighthouse.accessibility}
                unit="%"
                tone={
                  lighthouse.accessibility !== null && lighthouse.accessibility >= 90
                    ? 'text-emerald-600'
                    : 'text-amber-600'
                }
              />
              <MetricCard
                label="Best Practices"
                value={lighthouse.bestPractices}
                unit="%"
                tone={
                  lighthouse.bestPractices !== null && lighthouse.bestPractices >= 90
                    ? 'text-emerald-600'
                    : 'text-amber-600'
                }
              />
              <MetricCard
                label="SEO"
                value={lighthouse.seo}
                unit="%"
                tone={
                  lighthouse.seo !== null && lighthouse.seo >= 90
                    ? 'text-emerald-600'
                    : 'text-amber-600'
                }
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
