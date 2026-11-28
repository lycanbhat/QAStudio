import { useState } from 'react';
import { Accessibility, Crosshair, ExternalLink, Plus } from 'lucide-react';
import type { Step } from '@qastudio/protocol';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { commands, errorMessage } from '@/ipc';
import type {
  A11yResultDto_Serialize as A11yResultDto,
  A11yViolationDto_Serialize as A11yViolationDto,
} from '@/ipc/bindings';
import { useApp } from '@/stores/app';
import { useWorkspace } from '@/stores/workspace';
import { useEditor } from '@/editor/store';
import { createTest } from '@/editor/actions';

const IMPACT_ORDER: Record<string, number> = {
  critical: 0,
  serious: 1,
  moderate: 2,
  minor: 3,
};

const IMPACT_BADGE: Record<string, string> = {
  critical: 'border-red-600/50 bg-red-600/10 text-red-700 dark:text-red-300',
  serious: 'border-orange-500/50 bg-orange-500/10 text-orange-700 dark:text-orange-300',
  moderate: 'border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  minor: 'border-sky-500/50 bg-sky-500/10 text-sky-700 dark:text-sky-300',
};

export function A11yView() {
  const previewOpen = useApp((s) => s.preview.status === 'open');
  const hasProject = useWorkspace((s) => s.project !== null);
  const [selector, setSelector] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<A11yResultDto | null>(null);

  const scan = async () => {
    setBusy(true);
    setError(null);
    useWorkspace.getState().setHighlight(null);
    try {
      const r = await commands.a11yScan(selector.trim() || null);
      setResult(r);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const highlightNode = (
    rect: {
      x: number | null;
      y: number | null;
      width: number | null;
      height: number | null;
    } | null,
  ) => {
    if (
      !rect ||
      rect.x === null ||
      rect.y === null ||
      rect.width === null ||
      rect.height === null
    ) {
      return;
    }
    useWorkspace.getState().setHighlight({
      stepIndex: 0,
      action: 'a11y',
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      state: 'failed',
    });
  };

  const addStep = async () => {
    let ed = useEditor.getState();
    if (!ed.draft) {
      const id = await createTest('Accessibility Check');
      if (!id) return;
      ed = useEditor.getState();
    }
    const step: Step = {
      id: `a11y-${Date.now().toString(36).slice(-4)}`,
      action: 'a11yScan',
      ...(selector.trim() ? { value: selector.trim() } : {}),
      options: { a11yImpact: 'serious' },
    };
    ed.insertStep(step);
    useWorkspace.getState().setBottomTab('steps');
  };

  const sorted: A11yViolationDto[] = [...(result?.violations ?? [])].sort(
    (a, b) => (IMPACT_ORDER[a.impact] ?? 9) - (IMPACT_ORDER[b.impact] ?? 9),
  );

  return (
    <div className="flex h-full flex-col gap-2 overflow-auto p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="h-8 max-w-xs font-mono text-xs"
          placeholder="Optional CSS selector (default: whole page)"
          value={selector}
          onChange={(e) => setSelector(e.target.value)}
        />
        <Button size="sm" disabled={!previewOpen || busy} onClick={() => void scan()}>
          <Accessibility /> {busy ? 'Scanning…' : 'Scan preview'}
        </Button>
        <Button size="sm" variant="outline" disabled={!hasProject} onClick={() => void addStep()}>
          <Plus /> Add scan step
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => useWorkspace.getState().setHighlight(null)}
        >
          Clear highlight
        </Button>
        {!previewOpen && (
          <span className="text-muted-foreground">Open a page in the preview to scan.</span>
        )}
      </div>

      {error && (
        <p className="rounded-md border border-red-500/30 bg-red-500/10 p-2 text-red-600">
          {error}
        </p>
      )}

      {result && (
        <>
          <div className="flex flex-wrap items-center gap-2 border-b pb-2">
            <Badge variant="outline" className="border-red-500/40 text-red-700 dark:text-red-300">
              {result.violations.length} violation{result.violations.length === 1 ? '' : 's'}
            </Badge>
            <Badge
              variant="outline"
              className="border-emerald-500/40 text-emerald-700 dark:text-emerald-300"
            >
              {result.passesCount} passed rules
            </Badge>
            <Badge variant="outline">{result.incompleteCount} incomplete</Badge>
            <span className="truncate font-mono text-[11px] text-muted-foreground">
              {result.url}
            </span>
          </div>

          {sorted.length === 0 ? (
            <p className="py-6 text-center text-muted-foreground">
              No accessibility violations detected for this scan.
            </p>
          ) : (
            <ul className="space-y-2">
              {sorted.map((v) => (
                <li key={v.id} className="rounded-md border p-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className={IMPACT_BADGE[v.impact] ?? ''}>
                      {v.impact}
                    </Badge>
                    <span className="font-medium">{v.help}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">{v.id}</span>
                    <a
                      href={v.helpUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="ml-auto inline-flex items-center gap-1 text-[11px] text-sky-600 hover:underline"
                    >
                      Docs <ExternalLink className="size-3" />
                    </a>
                  </div>
                  <p className="mt-1 text-muted-foreground">{v.description}</p>
                  <div className="mt-2 space-y-1">
                    {v.nodes.map((n, i) => (
                      <div
                        key={i}
                        className="flex items-start gap-2 rounded bg-muted/40 p-1.5 font-mono text-[11px]"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-foreground">{n.target.join(' > ')}</div>
                          <div className="truncate text-muted-foreground">{n.html}</div>
                          {n.failureSummary && (
                            <div className="mt-0.5 font-sans text-[11px] text-red-600 dark:text-red-400">
                              {n.failureSummary}
                            </div>
                          )}
                        </div>
                        {n.boxRect && (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => highlightNode(n.boxRect)}
                            title="Highlight element in preview"
                          >
                            <Crosshair className="size-3" /> Highlight
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
