import { useEffect, useState } from 'react';
import { AlertCircle, Clock } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { commands, errorMessage } from '@/ipc';
import type { TraceData_Serialize as TraceData } from '@/ipc/bindings';
import { useEvidence } from './store';
import { cn } from '@/lib/utils';

export function TraceViewer() {
  const path = useEvidence((s) => s.traceViewerPath);
  const close = () => useEvidence.getState().openTrace(null);
  const [loaded, setLoaded] = useState<{
    path: string;
    trace: TraceData | null;
    error: string | null;
  } | null>(null);
  const [actionIdx, setActionIdx] = useState(0);
  const [snapPhase, setSnapPhase] = useState<'after' | 'before' | 'screen'>('after');
  const [detailTab, setDetailTab] = useState<'call' | 'console' | 'network' | 'errors'>('call');

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    void commands
      .traceLoad(path)
      .then((d) => {
        if (cancelled) return;
        const failIdx = d.actions.findIndex((a) => !!a.error);
        setLoaded({ path, trace: d, error: null });
        setActionIdx(failIdx >= 0 ? failIdx : Math.max(0, d.actions.length - 1));
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoaded({ path, trace: null, error: errorMessage(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [path]);

  const current = path && loaded?.path === path ? loaded : null;
  const trace = current?.trace ?? null;
  const error = current?.error ?? null;

  const action = trace?.actions[actionIdx] ?? null;
  const actionEnd = action?.endMs ?? 0;
  const closestFrame =
    trace && action && trace.frames.length > 0
      ? trace.frames.reduce((best, f) =>
          Math.abs((f.timestampMs ?? 0) - actionEnd) < Math.abs((best.timestampMs ?? 0) - actionEnd)
            ? f
            : best,
        )
      : null;
  const html =
    snapPhase === 'before'
      ? (action?.beforeHtml ?? action?.afterHtml)
      : (action?.afterHtml ?? action?.beforeHtml);

  return (
    <Dialog open={!!path} onOpenChange={(o) => !o && close()}>
      <DialogContent className="flex h-[90vh] w-[94vw] max-w-6xl flex-col gap-2">
        <div className="flex items-center gap-2 pr-6">
          <DialogTitle>Trace Viewer</DialogTitle>
          {trace && (
            <span className="text-xs text-muted-foreground">
              {trace.browserName} · Playwright {trace.playwrightVersion} · {trace.actions.length}{' '}
              actions
            </span>
          )}
        </div>

        {error && <p className="text-xs text-red-600">{error}</p>}
        {!trace && !error && <p className="text-xs text-muted-foreground">Loading trace…</p>}

        {trace && (
          <>
            {trace.frames.length > 0 && (
              <div className="flex shrink-0 gap-1 overflow-x-auto rounded border bg-muted/20 p-1.5">
                {trace.frames.map((f, i) => (
                  <button
                    key={i}
                    type="button"
                    className="shrink-0 rounded border hover:border-indigo-500"
                    onClick={() => {
                      const ts = f.timestampMs ?? 0;
                      const idx = trace.actions.findIndex(
                        (a) => (a.endMs ?? 0) >= ts || (a.startMs ?? 0) >= ts,
                      );
                      if (idx >= 0) setActionIdx(idx);
                      setSnapPhase('screen');
                    }}
                    title={`${Math.round(f.timestampMs ?? 0)} ms`}
                  >
                    <img src={f.dataUrl} alt="" className="h-12 w-20 object-cover" />
                  </button>
                ))}
              </div>
            )}

            <div className="flex min-h-0 flex-1 gap-2">
              <div className="w-64 shrink-0 overflow-auto rounded border">
                {trace.actions.map((a, i) => (
                  <button
                    key={a.callId}
                    type="button"
                    onClick={() => setActionIdx(i)}
                    className={cn(
                      'flex w-full items-center gap-1.5 border-b px-2 py-1.5 text-left text-xs hover:bg-accent/50',
                      i === actionIdx && 'bg-accent',
                    )}
                  >
                    {a.error ? (
                      <AlertCircle className="size-3 shrink-0 text-red-500" />
                    ) : (
                      <Clock className="size-3 shrink-0 text-muted-foreground" />
                    )}
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px]">
                      {a.apiName}
                    </span>
                    <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
                      {Math.round(a.durationMs ?? 0)}ms
                    </span>
                  </button>
                ))}
              </div>

              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <div className="flex min-h-0 flex-1 flex-col rounded border">
                  <div className="flex items-center gap-1 border-b px-2 py-1 text-xs">
                    <Button
                      size="xs"
                      variant={snapPhase === 'after' ? 'secondary' : 'ghost'}
                      onClick={() => setSnapPhase('after')}
                    >
                      After snapshot
                    </Button>
                    <Button
                      size="xs"
                      variant={snapPhase === 'before' ? 'secondary' : 'ghost'}
                      onClick={() => setSnapPhase('before')}
                    >
                      Before snapshot
                    </Button>
                    {closestFrame && (
                      <Button
                        size="xs"
                        variant={snapPhase === 'screen' ? 'secondary' : 'ghost'}
                        onClick={() => setSnapPhase('screen')}
                      >
                        Screenshot
                      </Button>
                    )}
                    {action?.error && (
                      <Badge variant="destructive" className="ml-auto text-[10px]">
                        Failed
                      </Badge>
                    )}
                  </div>
                  <div className="min-h-0 flex-1 overflow-auto bg-white">
                    {snapPhase === 'screen' && closestFrame ? (
                      <img
                        src={closestFrame.dataUrl}
                        alt="Trace frame"
                        className="mx-auto max-h-full object-contain"
                      />
                    ) : html ? (
                      <iframe
                        title="Trace snapshot"
                        sandbox=""
                        srcDoc={html}
                        className="h-full w-full border-0"
                      />
                    ) : closestFrame ? (
                      <img
                        src={closestFrame.dataUrl}
                        alt="Trace frame"
                        className="mx-auto max-h-full object-contain"
                      />
                    ) : (
                      <p className="p-4 text-xs text-muted-foreground">
                        No DOM snapshot or frame captured for this action.
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex h-44 shrink-0 flex-col rounded border text-xs">
                  <div className="flex items-center gap-1 border-b px-2 py-1">
                    <Button
                      size="xs"
                      variant={detailTab === 'call' ? 'secondary' : 'ghost'}
                      onClick={() => setDetailTab('call')}
                    >
                      Action
                    </Button>
                    <Button
                      size="xs"
                      variant={detailTab === 'console' ? 'secondary' : 'ghost'}
                      onClick={() => setDetailTab('console')}
                    >
                      Console ({trace.console.length})
                    </Button>
                    <Button
                      size="xs"
                      variant={detailTab === 'network' ? 'secondary' : 'ghost'}
                      onClick={() => setDetailTab('network')}
                    >
                      Network ({trace.network.length})
                    </Button>
                    <Button
                      size="xs"
                      variant={detailTab === 'errors' ? 'secondary' : 'ghost'}
                      onClick={() => setDetailTab('errors')}
                    >
                      Errors ({trace.errors.length})
                    </Button>
                  </div>
                  <div className="min-h-0 flex-1 overflow-auto p-2 font-mono text-[11px]">
                    {detailTab === 'call' && action && (
                      <div className="space-y-1">
                        {action.error && <p className="text-red-600">{action.error}</p>}
                        <pre className="whitespace-pre-wrap">{action.paramsJson}</pre>
                      </div>
                    )}
                    {detailTab === 'console' &&
                      trace.console.map((c, i) => (
                        <div key={i} className="border-b border-border/30 py-0.5">
                          <span className="mr-2 uppercase text-muted-foreground">{c.level}</span>
                          <span>{c.text}</span>
                        </div>
                      ))}
                    {detailTab === 'network' &&
                      trace.network.map((n, i) => (
                        <div key={i} className="flex gap-2 border-b border-border/30 py-0.5">
                          <span>{n.method}</span>
                          <span>{n.status ?? '—'}</span>
                          <span className="truncate">{n.url}</span>
                        </div>
                      ))}
                    {detailTab === 'errors' &&
                      trace.errors.map((e, i) => (
                        <div key={i} className="text-red-600">
                          {e.name}: {e.message}
                        </div>
                      ))}
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
