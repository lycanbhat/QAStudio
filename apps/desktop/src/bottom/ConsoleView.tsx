import { useEffect, useMemo, useRef, useState } from 'react';
import { History, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { useEvidence } from '@/evidence/store';
import { cn } from '@/lib/utils';

const LEVEL_CLS: Record<string, string> = {
  debug: 'text-muted-foreground',
  log: 'text-foreground',
  info: 'text-sky-600 dark:text-sky-400',
  warn: 'text-amber-600 dark:text-amber-400',
  error: 'text-red-600 dark:text-red-400',
};

export function ConsoleView() {
  const live = useEvidence((s) => s.console);
  const history = useEvidence((s) => s.history);
  const clearLive = useEvidence((s) => s.clearLive);
  const backToLive = useEvidence((s) => s.backToLive);
  const [level, setLevel] = useState<string>('all');
  const [query, setQuery] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const items = history ? history.data.console : live;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((c) => {
      if (level !== 'all' && c.level !== level) return false;
      if (q && !c.text.toLowerCase().includes(q) && !(c.url ?? '').toLowerCase().includes(q))
        return false;
      return true;
    });
  }, [items, level, query]);

  useEffect(() => {
    const el = scroller.current;
    if (!history && el && stick.current) el.scrollTop = el.scrollHeight;
  }, [filtered.length, history]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1.5 border-b px-2 py-1 text-xs">
        <select
          className="h-7 rounded border bg-background px-1.5 text-xs"
          value={level}
          onChange={(e) => setLevel(e.target.value)}
          aria-label="Console level filter"
        >
          <option value="all">All levels</option>
          <option value="log">Log</option>
          <option value="info">Info</option>
          <option value="warn">Warn</option>
          <option value="error">Error</option>
          <option value="debug">Debug</option>
        </select>
        <Input
          className="h-7 max-w-xs text-xs"
          placeholder="Filter console…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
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
          {filtered.length} message{filtered.length === 1 ? '' : 's'}
        </span>
        {!history && (
          <Button variant="ghost" size="icon-xs" aria-label="Clear console" onClick={clearLive}>
            <Trash2 />
          </Button>
        )}
      </div>
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
        className="min-h-0 flex-1 overflow-auto px-3 py-1 font-mono text-xs leading-5"
      >
        {filtered.length === 0 ? (
          <p className="py-2 text-muted-foreground">
            {items.length === 0
              ? 'Browser console output from the preview and runs appears here.'
              : 'No console messages match the filter.'}
          </p>
        ) : (
          filtered.map((c, i) => (
            <div
              key={i}
              className={cn(
                'flex items-baseline gap-2 border-b border-border/40 py-0.5 whitespace-pre-wrap',
                c.level === 'error' && 'bg-red-500/5',
                c.level === 'warn' && 'bg-amber-500/5',
              )}
            >
              <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
                {c.timestamp ? new Date(c.timestamp).toLocaleTimeString() : ''}
              </span>
              <span className={cn('w-11 shrink-0 text-[10px] uppercase', LEVEL_CLS[c.level])}>
                {c.level}
              </span>
              <span className="min-w-0 flex-1 break-words">{c.text}</span>
              {c.url && (
                <span className="max-w-xs shrink-0 truncate text-[10px] text-muted-foreground">
                  {c.url}
                  {c.line ? `:${c.line}` : ''}
                </span>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
