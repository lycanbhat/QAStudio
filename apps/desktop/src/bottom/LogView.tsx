import { useEffect, useRef } from 'react';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useApp } from '@/stores/app';
import { cn } from '@/lib/utils';

const LEVEL: Record<string, string> = {
  debug: 'text-muted-foreground',
  info: 'text-sky-600 dark:text-sky-400',
  warn: 'text-amber-600 dark:text-amber-400',
  error: 'text-red-600 dark:text-red-400',
};

export function LogView() {
  const logs = useApp((s) => s.logs);
  const clear = useApp((s) => s.clearLogs);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [logs]);

  return (
    <div className="relative h-full">
      <Button
        variant="ghost"
        size="icon-sm"
        className="absolute top-1 right-3 z-10"
        aria-label="Clear log"
        onClick={clear}
      >
        <Trash2 />
      </Button>
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
        className="h-full overflow-auto px-3 py-1 font-mono text-xs leading-5"
      >
        {logs.length === 0 && (
          <p className="py-2 text-muted-foreground">Engine log messages appear here.</p>
        )}
        {logs.map((l) => (
          <div key={l.id} className="flex gap-2 whitespace-pre-wrap">
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {new Date(l.timestamp).toLocaleTimeString()}
            </span>
            <span className={cn('w-10 shrink-0 uppercase', LEVEL[l.level])}>{l.level}</span>
            {l.source && <span className="shrink-0 text-muted-foreground">{l.source}</span>}
            <span className="break-all">{l.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
