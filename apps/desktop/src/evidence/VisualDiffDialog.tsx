import { useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { Check, X } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { commands, errorMessage } from '@/ipc';
import { useEvidence } from './store';

type ViewMode = 'sideBySide' | 'diff' | 'baseline' | 'actual';

export function VisualDiffDialog() {
  const target = useEvidence((s) => s.visualDiff);
  const close = () => useEvidence.getState().openVisualDiff(null);
  const [mode, setMode] = useState<ViewMode>('sideBySide');
  const [approving, setApproving] = useState(false);
  const [rev, setRev] = useState(0);
  const [approvedMsg, setApprovedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const baselineUrl = target?.baselinePath
    ? `${convertFileSrc(target.baselinePath)}?v=${rev}`
    : null;
  const actualUrl = target?.actualPath ? convertFileSrc(target.actualPath) : null;
  const diffUrl = target?.diffPath ? convertFileSrc(target.diffPath) : null;

  const approve = async () => {
    if (!target?.actualPath || !target.baselinePath) return;
    setApproving(true);
    setError(null);
    try {
      const saved = await commands.visualApprove(target.actualPath, target.baselinePath);
      setRev((r) => r + 1);
      setApprovedMsg(`Saved baseline to ${saved}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setApproving(false);
    }
  };

  return (
    <Dialog
      open={!!target}
      onOpenChange={(o) => {
        if (!o) {
          setApprovedMsg(null);
          setError(null);
          close();
        }
      }}
    >
      <DialogContent className="flex h-[85vh] max-w-6xl flex-col">
        <div className="flex flex-wrap items-center gap-2 pr-6">
          <DialogTitle className="truncate">Visual comparison · {target?.title}</DialogTitle>
          {target?.diffPercent !== null && target?.diffPercent !== undefined && (
            <Badge variant="outline" className="font-mono">
              {target.diffPercent}% diff
            </Badge>
          )}
          <div className="ml-auto flex items-center gap-1">
            {(
              [
                ['sideBySide', 'Side by side'],
                ['diff', 'Diff'],
                ['baseline', 'Baseline'],
                ['actual', 'Actual'],
              ] as const
            ).map(([k, label]) => (
              <Button
                key={k}
                size="xs"
                variant={mode === k ? 'secondary' : 'ghost'}
                onClick={() => setMode(k)}
              >
                {label}
              </Button>
            ))}
            {target?.actualPath && target.baselinePath && (
              <Button size="xs" disabled={approving} onClick={() => void approve()}>
                <Check /> {approving ? 'Approving…' : 'Approve as baseline'}
              </Button>
            )}
            <Button size="xs" variant="outline" onClick={close}>
              <X /> Close
            </Button>
          </div>
        </div>

        {error && <p className="text-xs text-red-600">{error}</p>}
        {approvedMsg && (
          <p className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-xs text-emerald-700 dark:text-emerald-300">
            {approvedMsg}
          </p>
        )}

        <div className="min-h-0 flex-1 overflow-auto">
          {mode === 'sideBySide' ? (
            <div className="grid gap-3 md:grid-cols-3">
              <ShotPane title="Baseline" url={baselineUrl} emptyText="No baseline yet" />
              <ShotPane title="Actual" url={actualUrl} emptyText="No actual screenshot" />
              <ShotPane
                title="Diff"
                url={diffUrl}
                emptyText="No diff generated (matched or missing baseline)"
              />
            </div>
          ) : mode === 'diff' ? (
            <ShotPane title="Diff" url={diffUrl} emptyText="No diff generated" />
          ) : mode === 'baseline' ? (
            <ShotPane title="Baseline" url={baselineUrl} emptyText="No baseline yet" />
          ) : (
            <ShotPane title="Actual" url={actualUrl} emptyText="No actual screenshot" />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ShotPane({
  title,
  url,
  emptyText,
}: {
  title: string;
  url: string | null;
  emptyText: string;
}) {
  return (
    <div className="flex flex-col rounded-md border">
      <div className="border-b bg-muted/40 px-2.5 py-1 text-xs font-medium">{title}</div>
      <div className="flex flex-1 items-center justify-center p-2">
        {url ? (
          <img src={url} alt={title} className="max-h-[65vh] rounded border object-contain" />
        ) : (
          <span className="py-12 text-xs text-muted-foreground">{emptyText}</span>
        )}
      </div>
    </div>
  );
}
