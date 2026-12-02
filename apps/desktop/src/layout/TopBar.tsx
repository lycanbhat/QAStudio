import { useEffect, useState, type ReactNode } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  Bug,
  CalendarClock,
  Circle,
  Globe2,
  KeyRound,
  MonitorSmartphone,
  Pause,
  Play,
  RefreshCw,
  Settings,
  Settings2,
  SkipForward,
  Square,
  Trash2,
  Braces,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  commands,
  errorMessage,
  type EmulationInput,
  type EvidenceModeKind,
  type PreviewBrowser,
} from '@/ipc';
import type { DeviceInfoDto } from '@/ipc/bindings';
import { VIEWPORT_PRESETS, useApp } from '@/stores/app';
import { useWorkspace } from '@/stores/workspace';
import { debugCommand, log, startRun, stopRun } from '@/run/actions';
import { useEditor } from '@/editor/store';
import { useManual } from '@/manual/store';
import { useEvidence } from '@/evidence/store';
import { useSettings } from '@/stores/settings';
import { startRecording, stopRecording } from '@/editor/actions';
import { openVariables } from '@/vars/store';
import { cn } from '@/lib/utils';
import { ServerButton } from '@/project/ServerButton';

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

const BROWSERS: { value: PreviewBrowser; label: string }[] = [
  { value: 'chromium', label: 'Chromium' },
  { value: 'chrome', label: 'Google Chrome' },
  { value: 'msedge', label: 'Microsoft Edge' },
  { value: 'firefox', label: 'Firefox (preview mode)' },
  { value: 'webkit', label: 'WebKit (preview mode)' },
];

const STATE_STYLE: Record<string, string> = {
  ready: 'text-emerald-500',
  degraded: 'text-amber-500',
  starting: 'text-sky-500 animate-pulse',
  restarting: 'text-amber-500 animate-pulse',
  failed: 'text-red-500',
  stopped: 'text-muted-foreground',
};

const selectCls = 'h-8 rounded-md border bg-background px-2 text-xs disabled:opacity-50';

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

/** Close and reopen the preview so context-level settings (device, locale…) apply. */
async function reopenPreview() {
  const app = useApp.getState();
  if (app.preview.status !== 'open') return;
  const url = app.preview.url || 'about:blank';
  try {
    await commands.previewClose();
    const info = await commands.previewOpen({
      url,
      browser: app.browser,
      viewport: app.viewport,
      headed: false,
      emulation: app.emulation,
      authProfile: useEvidence.getState().activeAuth,
    });
    useApp
      .getState()
      .patchPreview({ status: 'open', browserVersion: info.browserVersion, url, message: null });
  } catch (e) {
    useApp.getState().patchPreview({ status: 'error', message: errorMessage(e) });
  }
}

function DeviceSelect({ disabled }: { disabled: boolean }) {
  const viewport = useApp((s) => s.viewport);
  const emulation = useApp((s) => s.emulation);
  const engineReady = useApp((s) => s.sidecar?.state === 'ready');
  const [devices, setDevices] = useState<DeviceInfoDto[]>([]);
  useEffect(() => {
    if (engineReady && !devices.length)
      void commands
        .devicesList()
        .then(setDevices)
        .catch(() => undefined);
  }, [engineReady, devices.length]);
  const value = emulation.device
    ? `dev:${emulation.device}`
    : `vp:${viewport.width}x${viewport.height}`;
  const onChange = (v: string) => {
    const app = useApp.getState();
    if (v.startsWith('dev:')) {
      const d = devices.find((x) => x.name === v.slice(4));
      if (!d) return;
      app.setEmulation({ ...app.emulation, device: d.name });
      app.setViewport({ width: d.width, height: d.height });
      void reopenPreview();
    } else {
      const [w = 1280, h = 720] = v.slice(3).split('x').map(Number);
      const hadDevice = !!app.emulation.device;
      app.setEmulation({ ...app.emulation, device: null });
      app.setViewport({ width: w, height: h });
      if (hadDevice) void reopenPreview();
      else if (app.preview.status === 'open') {
        void commands
          .previewSetViewport({ width: w, height: h })
          .catch((e: unknown) => app.patchPreview({ message: errorMessage(e) }));
      }
    }
  };
  const phones = devices.filter((d) => d.isMobile && d.width < 600);
  const tablets = devices.filter((d) => d.isMobile && d.width >= 600);
  const desktops = devices.filter((d) => !d.isMobile);
  return (
    <select
      className={cn(selectCls, 'w-44')}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
      aria-label="Device or viewport"
    >
      <optgroup label="Viewport">
        {VIEWPORT_PRESETS.map((p) => (
          <option key={p.label} value={`vp:${p.size.width}x${p.size.height}`}>
            {p.label}
          </option>
        ))}
        {!emulation.device &&
          !VIEWPORT_PRESETS.some(
            (p) => p.size.width === viewport.width && p.size.height === viewport.height,
          ) && (
            <option value={value}>
              Custom {viewport.width}×{viewport.height}
            </option>
          )}
      </optgroup>
      {[
        ['Phones', phones],
        ['Tablets', tablets],
        ['Desktop devices', desktops],
      ].map(([label, list]) =>
        (list as DeviceInfoDto[]).length ? (
          <optgroup key={label as string} label={label as string}>
            {(list as DeviceInfoDto[]).map((d) => (
              <option key={d.name} value={`dev:${d.name}`}>
                {d.name} ({d.width}×{d.height})
              </option>
            ))}
          </optgroup>
        ) : null,
      )}
    </select>
  );
}

function EmulationPopover({ disabled }: { disabled: boolean }) {
  const emulation = useApp((s) => s.emulation);
  const [draft, setDraft] = useState<EmulationInput>(emulation);
  const active = [
    emulation.locale,
    emulation.timezoneId,
    emulation.latitude,
    emulation.colorScheme,
    emulation.throttling && emulation.throttling !== 'none' ? 1 : null,
  ].filter((x) => x !== null && x !== undefined && x !== '').length;
  const set = (p: Partial<EmulationInput>) => setDraft((d) => ({ ...d, ...p }));
  return (
    <Popover onOpenChange={(o) => o && setDraft(useApp.getState().emulation)}>
      <Hint label="Locale, timezone, location, colour scheme, network">
        <PopoverTrigger asChild>
          <Button
            variant={active ? 'secondary' : 'ghost'}
            size="icon-sm"
            disabled={disabled}
            aria-label="Emulation"
            className="relative"
          >
            <Globe2 />
            {active > 0 && (
              <span className="absolute -top-1 -right-1 rounded-full bg-sky-600 px-1 text-[9px] text-white">
                {active}
              </span>
            )}
          </Button>
        </PopoverTrigger>
      </Hint>
      <PopoverContent className="w-80 space-y-2 text-xs">
        <p className="font-medium">Emulation (applies to the preview and runs)</p>
        <label className="block">
          Locale
          <Input
            className="h-8"
            placeholder="e.g. de-DE"
            value={draft.locale ?? ''}
            onChange={(e) => set({ locale: e.target.value || null })}
          />
        </label>
        <label className="block">
          Timezone
          <Input
            className="h-8"
            placeholder="e.g. Asia/Kolkata"
            value={draft.timezoneId ?? ''}
            onChange={(e) => set({ timezoneId: e.target.value || null })}
          />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            Latitude
            <Input
              className="h-8"
              type="number"
              value={draft.latitude ?? ''}
              onChange={(e) =>
                set({ latitude: e.target.value === '' ? null : Number(e.target.value) })
              }
            />
          </label>
          <label className="block">
            Longitude
            <Input
              className="h-8"
              type="number"
              value={draft.longitude ?? ''}
              onChange={(e) =>
                set({ longitude: e.target.value === '' ? null : Number(e.target.value) })
              }
            />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            Colour scheme
            <select
              className={cn(selectCls, 'w-full')}
              value={draft.colorScheme ?? ''}
              onChange={(e) => set({ colorScheme: e.target.value || null })}
            >
              <option value="">Default</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
          <label className="block">
            Network
            <select
              className={cn(selectCls, 'w-full')}
              value={draft.throttling ?? 'none'}
              onChange={(e) => set({ throttling: e.target.value })}
            >
              <option value="none">No throttling</option>
              <option value="fast3g">Fast 3G</option>
              <option value="slow3g">Slow 3G</option>
              <option value="offline">Offline</option>
            </select>
          </label>
        </div>
        <p className="text-[11px] text-muted-foreground">
          Network throttling needs a Chromium-based browser.
        </p>
        <div className="flex justify-end gap-1">
          <Button
            size="xs"
            variant="ghost"
            onClick={() =>
              setDraft({
                ...draft,
                locale: null,
                timezoneId: null,
                latitude: null,
                longitude: null,
                colorScheme: null,
                throttling: null,
              })
            }
          >
            Reset
          </Button>
          <Button
            size="xs"
            onClick={() => {
              useApp
                .getState()
                .setEmulation({ ...draft, device: useApp.getState().emulation.device });
              void reopenPreview();
            }}
          >
            Apply
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function AuthPopover({ disabled }: { disabled: boolean }) {
  const hasProject = useWorkspace((s) => s.project !== null);
  const previewOpen = useApp((s) => s.preview.status === 'open');
  const profiles = useEvidence((s) => s.authProfiles);
  const active = useEvidence((s) => s.activeAuth);
  const [name, setName] = useState('user');

  const save = async () => {
    try {
      await useEvidence.getState().captureAuth(name);
    } catch (e) {
      log('error', `Could not save auth state: ${errorMessage(e)}`);
    }
  };

  return (
    <Popover>
      <Hint label="Signed-in auth state (storageState)">
        <PopoverTrigger asChild>
          <Button
            variant={active ? 'secondary' : 'ghost'}
            size="icon-sm"
            disabled={disabled || !hasProject}
            aria-label="Auth state"
          >
            <KeyRound />
          </Button>
        </PopoverTrigger>
      </Hint>
      <PopoverContent className="w-72 space-y-2.5 text-xs">
        <p className="font-medium">Signed-in auth state</p>
        <label className="block">
          Use profile when opening preview
          <select
            className={cn(selectCls, 'mt-1 w-full')}
            value={active ?? ''}
            onChange={(e) => {
              useEvidence.getState().setActiveAuth(e.target.value || null);
              void reopenPreview();
            }}
          >
            <option value="">None (fresh session)</option>
            {profiles.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <div className="space-y-1 border-t pt-2">
          <p className="text-[11px] text-muted-foreground">
            Save cookies & localStorage from the open preview:
          </p>
          <div className="flex gap-1">
            <Input
              className="h-7 flex-1 font-mono text-xs"
              placeholder="profile name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Button size="xs" disabled={!previewOpen || !name.trim()} onClick={() => void save()}>
              Save
            </Button>
          </div>
        </div>
        {profiles.length > 0 && (
          <div className="space-y-1 border-t pt-2">
            {profiles.map((p) => (
              <div key={p} className="flex items-center justify-between">
                <span className="font-mono">{p}</span>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={`Delete ${p}`}
                  onClick={() => void useEvidence.getState().deleteAuth(p)}
                >
                  <Trash2 />
                </Button>
              </div>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function RunOptions({ disabled }: { disabled: boolean }) {
  const o = useApp((s) => s.runOptions);
  const set = useApp((s) => s.setRunOptions);
  const custom =
    o.workers > 1 ||
    o.retries > 0 ||
    o.background ||
    o.video !== 'never' ||
    o.trace !== 'onFailure';
  return (
    <Popover>
      <Hint label="Run options: workers, retries, video, trace, DOM snapshot">
        <PopoverTrigger asChild>
          <Button
            variant={custom ? 'secondary' : 'ghost'}
            size="icon-sm"
            disabled={disabled}
            aria-label="Run options"
          >
            <Settings2 />
          </Button>
        </PopoverTrigger>
      </Hint>
      <PopoverContent className="w-72 space-y-3 text-xs">
        <label className="flex items-center justify-between gap-2">
          Parallel workers
          <Input
            className="h-8 w-20"
            type="number"
            min={1}
            max={8}
            value={o.workers}
            onChange={(e) =>
              set({ workers: Math.min(8, Math.max(1, Number(e.target.value) || 1)) })
            }
          />
        </label>
        <label className="flex items-center justify-between gap-2">
          Retries for failing tests
          <Input
            className="h-8 w-20"
            type="number"
            min={0}
            max={5}
            value={o.retries}
            onChange={(e) =>
              set({ retries: Math.min(5, Math.max(0, Number(e.target.value) || 0)) })
            }
          />
        </label>
        <label className="flex items-center justify-between gap-2">
          Step screenshots
          <select
            className={cn(selectCls, 'w-28')}
            value={o.screenshots}
            onChange={(e) => set({ screenshots: e.target.value as EvidenceModeKind | 'project' })}
          >
            <option value="project">Project default</option>
            <option value="never">Never</option>
            <option value="onFailure">On failure</option>
            <option value="always">Every step</option>
          </select>
        </label>
        <label className="flex items-center justify-between gap-2">
          Record video
          <select
            className={cn(selectCls, 'w-28')}
            value={o.video}
            onChange={(e) => set({ video: e.target.value as EvidenceModeKind })}
          >
            <option value="never">Never</option>
            <option value="onFailure">On failure</option>
            <option value="always">Always</option>
          </select>
        </label>
        <label className="flex items-center justify-between gap-2">
          Record Playwright trace
          <select
            className={cn(selectCls, 'w-28')}
            value={o.trace}
            onChange={(e) => set({ trace: e.target.value as EvidenceModeKind })}
          >
            <option value="never">Never</option>
            <option value="onFailure">On failure</option>
            <option value="always">Always</option>
          </select>
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={o.domSnapshotOnFailure}
            onChange={(e) => set({ domSnapshotOnFailure: e.target.checked })}
          />
          Capture DOM snapshot on failure
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={o.background || o.workers > 1}
            disabled={o.workers > 1}
            onChange={(e) => set({ background: e.target.checked })}
          />
          Run in the background (headless, not in the preview)
        </label>
        <p className="text-[11px] text-muted-foreground">
          More than one worker always runs in the background. Debugging always runs in the preview.
        </p>
      </PopoverContent>
    </Popover>
  );
}

/**
 * On macOS the window has no title bar: this bar sits beside the window buttons, so it leaves
 * room for them (except in full screen, where they're hidden).
 */
function useTitleBarInset(): number {
  const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.userAgent);
  const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    if (!isMac || !inTauri) return;
    const win = getCurrentWindow();
    let cancelled = false;
    const check = () =>
      void win
        .isFullscreen()
        .then((f) => !cancelled && setFullscreen(f))
        .catch(() => undefined);
    check();
    let unlisten: (() => void) | undefined;
    void win.onResized(check).then((u) => {
      if (cancelled) u();
      else unlisten = u;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [isMac, inTauri]);
  return isMac && inTauri && !fullscreen ? 84 : 0;
}

export function TopBar() {
  const inset = useTitleBarInset();
  const browser = useApp((s) => s.browser);
  const setBrowser = useApp((s) => s.setBrowser);
  const environment = useApp((s) => s.environment);
  const setEnvironment = useApp((s) => s.setEnvironment);
  const previewOpen = useApp((s) => s.preview.status === 'open');
  const runActive = useWorkspace((s) => s.runActive);
  const debugging = useWorkspace((s) => s.debugging);
  const paused = useWorkspace((s) => !!s.run?.paused);
  const selected = useWorkspace((s) => s.selected.length);
  const hasProject = useWorkspace((s) => s.project !== null);
  const envs = useWorkspace((s) => s.vars?.environments) ?? [];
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

  return (
    <header
      className="flex h-11 shrink-0 items-center gap-1.5 border-b px-3"
      style={inset ? { paddingLeft: inset } : undefined}
      data-tauri-drag-region
    >
      <select
        className={cn(selectCls, 'w-32')}
        value={environment ?? ''}
        onChange={(e) => setEnvironment(e.target.value || null)}
        disabled={!hasProject || runActive}
        aria-label="Environment"
        title="Environment: base URL, variables and secrets"
      >
        <option value="">No environment</option>
        {envs.map((e) => (
          <option key={e.name} value={e.name}>
            {e.name}
          </option>
        ))}
      </select>
      <Hint label="Variables, environments and secrets">
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!hasProject}
          aria-label="Variables and environments"
          onClick={openVariables}
        >
          <Braces />
        </Button>
      </Hint>

      <select
        className={cn(selectCls, 'w-44')}
        value={browser}
        onChange={(e) => setBrowser(e.target.value as PreviewBrowser)}
        disabled={previewOpen || runActive}
        aria-label="Browser"
        title={previewOpen ? 'Close the preview to switch browser' : 'Browser'}
      >
        {BROWSERS.map((b) => (
          <option key={b.value} value={b.value}>
            {b.label}
          </option>
        ))}
      </select>
      <DeviceSelect disabled={runActive} />
      <EmulationPopover disabled={runActive} />
      <AuthPopover disabled={runActive} />
      <Hint
        label={previewOpen ? 'Compare page across viewports' : 'Open a page in the preview first'}
      >
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={!previewOpen || runActive}
          aria-label="Responsive check"
          onClick={() => useEvidence.getState().openResponsive(true)}
        >
          <MonitorSmartphone />
        </Button>
      </Hint>
      <Hint label="Test plans, cron schedules & notifications">
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={!hasProject}
          aria-label="Test plans and schedules"
          onClick={() => useEvidence.getState().openPlans(true)}
        >
          <CalendarClock />
        </Button>
      </Hint>
      <Hint label="Issue tracker integrations & linked bugs">
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={!hasProject}
          aria-label="Bug reporting integrations"
          onClick={() => useEvidence.getState().openIntegrations(true)}
        >
          <Bug />
        </Button>
      </Hint>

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
        <RunOptions disabled={runActive} />
        <Hint
          label={
            debugging
              ? 'Pause before the next step'
              : 'Pause works in debug runs (Debug in the editor)'
          }
        >
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={!runActive || !debugging || paused}
            aria-label="Pause"
            onClick={() => debugCommand({ type: 'pause' })}
          >
            <Pause />
          </Button>
        </Hint>
        <Hint label={paused ? 'Run this step and pause again' : 'Step works while paused'}>
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={!paused}
            aria-label="Step"
            onClick={() => debugCommand({ type: 'step' })}
          >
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

      <ServerButton />
      <EngineStatus />
      <Hint label="Settings, theme, browsers, shortcuts & diagnostics (⌘/Ctrl+,)">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Settings"
          onClick={() => useSettings.getState().openSettings()}
        >
          <Settings />
        </Button>
      </Hint>
    </header>
  );
}
