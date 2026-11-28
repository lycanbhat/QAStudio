import { useEffect, useState } from 'react';
import { BarChart3, Bug, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { commands, errorMessage } from '@/ipc';
import type { AnalyticsReport, LinkedBugRecord } from '@/ipc/bindings';
import { openRun, focusTest } from '@/run/actions';
import { formatDuration } from '@/run/runModel';
import { StatusIcon } from '@/run/StatusIcon';
import { useWorkspace } from '@/stores/workspace';

export function DashboardView() {
  const project = useWorkspace((s) => s.project);
  const [data, setData] = useState<{
    root: string;
    analytics: AnalyticsReport;
    bugs: LinkedBugRecord[];
    error: string | null;
  } | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!project) return;
    let cancelled = false;
    void Promise.all([commands.analyticsGet(20), commands.bugsList(null)])
      .then(([analytics, bugs]) => {
        if (!cancelled) setData({ root: project.root, analytics, bugs, error: null });
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setData({
            root: project.root,
            analytics: { trends: [], flaky: [], slowest: [], tags: [], requirements: [] },
            bugs: [],
            error: errorMessage(e),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [project, tick]);

  if (!project) {
    return <p className="p-3 text-sm text-muted-foreground">Open a project to view analytics.</p>;
  }

  const cur = data?.root === project.root ? data : null;
  const analytics = cur?.analytics;
  const trends = analytics?.trends ?? [];
  const avgRate =
    trends.length > 0
      ? Math.round((trends.reduce((acc, t) => acc + (t.passRate ?? 0), 0) / trends.length) * 10) /
        10
      : null;

  return (
    <div className="flex h-full flex-col gap-3 overflow-auto p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <BarChart3 className="size-4 text-muted-foreground" />
        <span className="font-medium">Analytics & Coverage</span>
        <Button size="xs" variant="ghost" className="ml-auto" onClick={() => setTick((t) => t + 1)}>
          <RefreshCw className="size-3" /> Refresh
        </Button>
      </div>

      {cur?.error && <p className="text-red-600">{cur.error}</p>}

      {analytics && (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-md border p-2.5">
              <div className="text-[11px] text-muted-foreground">Recent runs</div>
              <div className="mt-0.5 text-lg font-semibold tabular-nums">{trends.length}</div>
            </div>
            <div className="rounded-md border p-2.5">
              <div className="text-[11px] text-muted-foreground">Avg pass rate</div>
              <div className="mt-0.5 text-lg font-semibold tabular-nums">
                {avgRate !== null ? `${avgRate}%` : '—'}
              </div>
            </div>
            <div className="rounded-md border p-2.5">
              <div className="text-[11px] text-muted-foreground">Flaky tests</div>
              <div className="mt-0.5 text-lg font-semibold text-amber-600 tabular-nums">
                {analytics.flaky.length}
              </div>
            </div>
            <div className="rounded-md border p-2.5">
              <div className="text-[11px] text-muted-foreground">Linked bugs</div>
              <div className="mt-0.5 text-lg font-semibold tabular-nums">
                {cur?.bugs.length ?? 0}
              </div>
            </div>
          </div>

          <section className="rounded-md border p-3">
            <div className="mb-2 font-medium">Pass-rate trends</div>
            {trends.length === 0 ? (
              <p className="text-muted-foreground">Run tests to populate trend history.</p>
            ) : (
              <div className="flex items-end gap-1.5 overflow-x-auto pt-2" style={{ height: 110 }}>
                {trends.map((t) => (
                  <button
                    key={t.runId}
                    type="button"
                    onClick={() => void openRun(t.runId)}
                    title={`${t.name}: ${t.passRate}% (${t.passed}/${t.total})`}
                    className="group flex min-w-7 flex-1 flex-col items-center gap-1"
                  >
                    <div className="flex h-16 w-full items-end overflow-hidden rounded bg-muted">
                      <div
                        className={`w-full transition-all group-hover:opacity-80 ${
                          t.status === 'passed' ? 'bg-emerald-500' : 'bg-amber-500'
                        }`}
                        style={{ height: `${Math.max(6, t.passRate ?? 0)}%` }}
                      />
                    </div>
                    <span className="text-[10px] text-muted-foreground tabular-nums">
                      {Math.round(t.passRate ?? 0)}%
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          <div className="grid gap-3 md:grid-cols-2">
            <section className="rounded-md border p-2.5">
              <div className="mb-1.5 font-medium">Flaky tests</div>
              {analytics.flaky.length === 0 ? (
                <p className="text-muted-foreground">No flaky tests detected across runs.</p>
              ) : (
                <table className="w-full text-xs">
                  <thead className="text-left text-[11px] text-muted-foreground">
                    <tr>
                      <th className="py-1 font-normal">Test</th>
                      <th className="py-1 font-normal">Pass / Fail / Retry</th>
                      <th className="py-1 text-right font-normal">Flaky</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analytics.flaky.map((f) => (
                      <tr key={f.testId} className="border-t">
                        <td className="py-1 pr-2">
                          <button
                            type="button"
                            className="text-left hover:underline"
                            onClick={() => void focusTest(f.testId)}
                          >
                            <span className="font-mono text-muted-foreground">{f.testId}</span>{' '}
                            {f.title}
                          </button>
                        </td>
                        <td className="py-1 whitespace-nowrap">
                          {f.passedCount} / {f.failedCount} / {f.retriedPassCount}
                        </td>
                        <td className="py-1 text-right font-mono text-amber-600">{f.flakyRate}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="rounded-md border p-2.5">
              <div className="mb-1.5 font-medium">Slowest tests</div>
              {analytics.slowest.length === 0 ? (
                <p className="text-muted-foreground">No duration data yet.</p>
              ) : (
                <table className="w-full text-xs">
                  <thead className="text-left text-[11px] text-muted-foreground">
                    <tr>
                      <th className="py-1 font-normal">Test</th>
                      <th className="py-1 text-right font-normal">Avg</th>
                      <th className="py-1 text-right font-normal">Max</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analytics.slowest.map((s) => (
                      <tr key={s.testId} className="border-t">
                        <td className="py-1 pr-2">
                          <button
                            type="button"
                            className="text-left hover:underline"
                            onClick={() => void focusTest(s.testId)}
                          >
                            <span className="font-mono text-muted-foreground">{s.testId}</span>{' '}
                            {s.title}
                          </button>
                        </td>
                        <td className="py-1 text-right tabular-nums">
                          {formatDuration(s.avgDurationMs)}
                        </td>
                        <td className="py-1 text-right text-muted-foreground tabular-nums">
                          {formatDuration(s.maxDurationMs)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="rounded-md border p-2.5">
              <div className="mb-1.5 font-medium">Coverage by tag</div>
              {analytics.tags.length === 0 ? (
                <p className="text-muted-foreground">No tagged tests.</p>
              ) : (
                <div className="space-y-1">
                  {analytics.tags.map((t) => (
                    <div
                      key={t.tag}
                      className="flex items-center gap-2 border-t pt-1 first:border-0"
                    >
                      <Badge variant="outline">#{t.tag}</Badge>
                      <span className="text-emerald-600">{t.passed}✓</span>
                      <span className={t.failed ? 'text-red-600' : 'text-muted-foreground'}>
                        {t.failed}✗
                      </span>
                      <span className="ml-auto text-muted-foreground">{t.notRun} not run</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="rounded-md border p-2.5">
              <div className="mb-1.5 font-medium">Coverage by requirement</div>
              {analytics.requirements.length === 0 ? (
                <p className="text-muted-foreground">No requirements configured.</p>
              ) : (
                <div className="space-y-1">
                  {analytics.requirements.map((r) => (
                    <div
                      key={r.id}
                      className="flex items-center gap-2 border-t pt-1 first:border-0"
                    >
                      <StatusIcon
                        status={
                          r.uncovered || r.failed > 0
                            ? 'failed'
                            : r.passed > 0
                              ? 'passed'
                              : 'skipped'
                        }
                      />
                      <span className="font-mono">{r.id}</span>
                      {r.title && <span className="truncate text-muted-foreground">{r.title}</span>}
                      <span className="ml-auto whitespace-nowrap text-muted-foreground">
                        {r.uncovered ? 'uncovered' : `${r.passed}/${r.total}`}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {cur && cur.bugs.length > 0 && (
            <section className="rounded-md border p-2.5">
              <div className="mb-1.5 flex items-center gap-1.5 font-medium">
                <Bug className="size-3.5" /> Linked bugs
              </div>
              <ul className="space-y-1">
                {cur.bugs.slice(0, 10).map((b) => (
                  <li key={b.id} className="flex items-center gap-2 border-t pt-1 first:border-0">
                    <Badge variant="outline">{b.tracker}</Badge>
                    <a
                      href={b.issueUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-sky-600 hover:underline"
                    >
                      {b.issueKey}
                    </a>
                    <span className="truncate">{b.title}</span>
                    <span className="ml-auto font-mono text-[11px] text-muted-foreground">
                      {b.testId}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
