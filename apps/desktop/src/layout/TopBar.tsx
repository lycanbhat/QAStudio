import { Circle, Pause, Play, RefreshCw, SkipForward, Square } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { commands, errorMessage, type PreviewBrowser } from '@/ipc';
import { VIEWPORT_PRESETS, useApp } from '@/stores/app';
import { useWorkspace } from '@/stores/workspace';
import { startRun, stopRun } from '@/run/actions';
import { useEditor } from '@/editor/store';
import { useManual } from '@/manual/store';
import { startRecording, stopRecording } from '@/editor/actions';
import { cn } from '@/lib/utils';

function Hint({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0}>{children}</span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

const BROWSERS: { value: PreviewBrowser | 'firefox' | 'webkit'; label: string; soon?: boolean }[] =
  [
    { value: 'chromium', label: 'Chromium' },
    { value: 'chrome', label: 'Google Chrome' },
    { value: 'msedge', label: 'Microsoft Edge' },
    { value: 'firefox', label: 'Firefox (Phase 5)', soon: true },
    { value: 'webkit', label: 'WebKit (Phase 5)', soon: true },
  ];

const STATE_STYLE: Record<string, string> = {
  ready: 'text-emerald-500',
  degraded: 'text-amber-500',
  starting: 'text-sky-500 animate-pulse',
  restarting: 'text-amber-500 animate-pulse',
  failed: 'text-red-500',
  stopped: 'text-muted-foreground',
};

function EngineStatus() {
  const s = useApp((st) => st.sidecar);
  const state = s?.state ?? 'starting';
  return (
    <div className="flex items-center gap-1">
      <Tooltip>
        <TooltipTrigger asChild>
          <div
            className="flex cursor-default items-center gap-1.5 rounded-md px-2 py-1 text-xs hover:bg-accent"
            data-testid="engine-status"
          >
            <Circle className={cn('size-2.5 fill-current', STATE_STYLE[state])} />
            <span className="capitalize">Engine {state}</span>
          </div>
        </TooltipTrigger>
        <TooltipContent className="max-w-sm text-xs whitespace-pre-wrap">
          {s ? (
            <>
              {s.message ? `${s.message}\n\n` : ''}
              Playwright {s.playwrightVersion ?? '–'} · Node {s.nodeVersion ?? '–'}
              {'\n'}pid {s.pid ?? '–'} · restarts {s.restarts}
            </>
          ) : (
            'Connecting to the automation engine…'
          )}
        </TooltipContent>
      </Tooltip>
      {(state === 'failed' || state === 'degraded') && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Restart engine"
          onClick={() => void commands.sidecarRestart()}
        >
          <RefreshCw />
        </Button>
      )}
    </div>
  );
}

export function TopBar() {
  const browser = useApp((s) => s.browser);
  const setBrowser = useApp((s) => s.setBrowser);
  const viewport = useApp((s) => s.viewport);
  const setViewport = useApp((s) => s.setViewport);
  const previewOpen = useApp((s) => s.preview.status === 'open');
  const patchPreview = useApp((s) => s.patchPreview);
  const viewportKey = `${viewport.width}x${viewport.height}`;
  const runActive = useWorkspace((s) => s.runActive);
  const selected = useWorkspace((s) => s.selected.length);
  const hasProject = useWorkspace((s) => s.project !== null);
  const engineReady = useApp(
    (s) => s.sidecar?.state === 'ready' || s.sidecar?.state === 'degraded',
  );
  const recording = useEditor((s) => s.recording);
  const manualActive = useManual((s) => s.session !== null);
  const canRun =
    hasProject && selected > 0 && engineReady && !runActive && !recording && !manualActive;
  const runHint = !hasProject
    ? 'Open a project first'
    : selected === 0
      ? 'Select tests or a folder in the tree'
      : !engineReady
        ? 'Waiting for the automation engine'
        : `Run ${selected} test${selected === 1 ? '' : 's'} (⌘/Ctrl+Enter)`;

  const onViewport = (key: string) => {
    const preset = VIEWPORT_PRESETS.find((p) => `${p.size.width}x${p.size.height}` === key);
    if (!preset) return;
    setViewport(preset.size);
    if (previewOpen) {
      void commands
        .previewSetViewport(preset.size)
        .catch((e: unknown) => patchPreview({ message: errorMessage(e) }));
    }
  };

  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
      <div className="flex items-center gap-2 pr-2">
        <div className="size-5 rounded-md bg-indigo-600" aria-hidden />
        <span className="text-sm font-semibold">QA Studio</span>
      </div>
      <Separator orientation="vertical" className="h-5" />

      <Hint label="Environments arrive in Phase 5">
        <Select disabled value="local">
          <SelectTrigger size="sm" className="w-28" aria-label="Environment">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="local">Local</SelectItem>
          </SelectContent>
        </Select>
      </Hint>

      <Select
        value={browser}
        onValueChange={(v) => setBrowser(v as PreviewBrowser)}
        disabled={previewOpen}
      >
        <SelectTrigger
          size="sm"
          className="w-40"
          aria-label="Browser"
          title={previewOpen ? 'Close the preview to switch browser' : undefined}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {BROWSERS.map((b) => (
            <SelectItem key={b.value} value={b.value} disabled={b.soon}>
              {b.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select value={viewportKey} onValueChange={onViewport} disabled={runActive}>
        <SelectTrigger size="sm" className="w-44" aria-label="Viewport">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {VIEWPORT_PRESETS.map((p) => (
            <SelectItem key={p.label} value={`${p.size.width}x${p.size.height}`}>
              {p.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <div className="mx-auto flex items-center gap-1">
        <Hint label={runActive ? 'A run is in progress' : runHint}>
          <Button
            size="sm"
            disabled={!canRun}
            onClick={() => void startRun()}
            data-testid="run-button"
          >
            <Play /> Run{selected > 1 ? ` ${selected}` : ''}
          </Button>
        </Hint>
        <Hint label="Pause (Phase 5)">
          <Button size="icon-sm" variant="ghost" disabled aria-label="Pause">
            <Pause />
          </Button>
        </Hint>
        <Hint label="Step (Phase 5)">
          <Button size="icon-sm" variant="ghost" disabled aria-label="Step">
            <SkipForward />
          </Button>
        </Hint>
        <Hint label={runActive ? 'Stop the run' : 'Nothing running'}>
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={!runActive}
            aria-label="Stop"
            onClick={stopRun}
          >
            <Square className={runActive ? 'fill-red-500 text-red-500' : undefined} />
          </Button>
        </Hint>
        <Separator orientation="vertical" className="mx-1 h-5" />
        <Hint
          label={
            recording
              ? 'Stop recording'
              : !hasProject
                ? 'Open a project first'
                : 'Record your actions in the preview as steps of the selected test (a new test if none)'
          }
        >
          <Button
            size="sm"
            variant={recording ? 'destructive' : 'outline'}
            disabled={!hasProject || !engineReady || runActive}
            onClick={() => void (recording ? stopRecording() : startRecording())}
            data-testid="record-button"
          >
            <Circle
              className={
                recording ? 'animate-pulse fill-white text-white' : 'fill-red-500 text-red-500'
              }
            />{' '}
            {recording ? 'Stop recording' : 'Record'}
          </Button>
        </Hint>
      </div>

      <EngineStatus />
    </header>
  );
}
