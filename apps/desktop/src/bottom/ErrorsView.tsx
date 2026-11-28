import { AlertTriangle, History, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useEvidence } from '@/evidence/store';

export function ErrorsView() {
  const live = useEvidence((s) => s.errors);
  const history = useEvidence((s) => s.history);
  const clearLive = useEvidence((s) => s.clearLive);
  const backToLive = useEvidence((s) => s.backToLive);

  const items = history ? history.data.errors : live;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b px-2 py-1 text-xs">
        {history && (
          <Badge variant="secondary" className="gap-1 text-[10px]">
            <History className="size-3" /> {history.title}
            <button
              type="button"
              onClick={backToLive}
              className="ml-1 underline hover:no-underline"
            >
              Back to live
            </button>
          </Badge>
        )}
        <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
          {items.length} error{items.length === 1 ? '' : 's'}
        </span>
        {!history && (
          <Button variant="ghost" size="icon-xs" aria-label="Clear errors" onClick={clearLive}>
            <Trash2 />
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 space-y-1.5 overflow-auto p-2 text-xs">
        {items.length === 0 ? (
          <p className="p-1 text-muted-foreground">
            Uncaught JavaScript exceptions from the page appear here.
          </p>
        ) : (
          items.map((err, i) => (
            <div key={i} className="rounded-md border border-red-500/30 bg-red-500/5 px-2.5 py-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="size-3.5 shrink-0 text-red-500" />
                <span className="font-mono font-semibold text-red-700 dark:text-red-300">
                  {err.name}: {err.message}
                </span>
                <span className="ml-auto shrink-0 text-[10px] text-muted-foreground tabular-nums">
                  {err.timestamp ? new Date(err.timestamp).toLocaleTimeString() : ''}
                </span>
              </div>
              {err.stack && (
                <pre className="mt-1.5 overflow-x-auto font-mono text-[11px] whitespace-pre-wrap text-muted-foreground">
                  {err.stack}
                </pre>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
