import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { commands, errorMessage } from '@/ipc';
import { useEvidence } from './store';

export function DomSnapshotDialog() {
  const target = useEvidence((s) => s.domViewer);
  const close = () => useEvidence.getState().openDom(null);
  const [loaded, setLoaded] = useState<{
    path: string;
    html: string;
    error: string | null;
  } | null>(null);
  const [mode, setMode] = useState<'rendered' | 'source'>('rendered');

  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    void commands
      .domSnapshotRead(target.path)
      .then((html) => {
        if (!cancelled) setLoaded({ path: target.path, html, error: null });
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoaded({ path: target.path, html: '', error: errorMessage(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [target]);

  const current = target && loaded?.path === target.path ? loaded : null;
  const html = current?.html ?? '';
  const error = current?.error ?? null;

  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && close()}>
      <DialogContent className="flex h-[85vh] max-w-5xl flex-col">
        <div className="flex items-center gap-2 pr-6">
          <DialogTitle className="truncate">DOM snapshot · {target?.title}</DialogTitle>
          <div className="ml-auto flex gap-1">
            <Button
              size="xs"
              variant={mode === 'rendered' ? 'secondary' : 'ghost'}
              onClick={() => setMode('rendered')}
            >
              Rendered
            </Button>
            <Button
              size="xs"
              variant={mode === 'source' ? 'secondary' : 'ghost'}
              onClick={() => setMode('source')}
            >
              HTML source
            </Button>
          </div>
        </div>
        {error ? (
          <p className="text-xs text-red-600">{error}</p>
        ) : mode === 'rendered' ? (
          <iframe
            title="DOM snapshot"
            sandbox=""
            srcDoc={html}
            className="min-h-0 flex-1 rounded border bg-white"
          />
        ) : (
          <pre className="min-h-0 flex-1 overflow-auto rounded border bg-muted/30 p-3 font-mono text-[11px] whitespace-pre-wrap">
            {html}
          </pre>
        )}
        {target && (
          <p className="truncate font-mono text-[11px] text-muted-foreground">{target.path}</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
