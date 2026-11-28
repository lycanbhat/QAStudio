import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Download,
  FolderOpen,
  Globe,
  Loader2,
  RotateCw,
  Sparkles,
  X,
} from 'lucide-react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Button } from '@/components/ui/button';
import { BrandMark } from '@/components/BrandLogo';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { commands, errorMessage, events, inTauri } from '@/ipc';
import { useApp } from '@/stores/app';
import { PreviewCanvas } from './PreviewCanvas';
import { captureFor } from '@/manual/actions';
import { useManual } from '@/manual/store';
import { useEvidence } from '@/evidence/store';
import { DEMO_URL, normalizeUrl } from './url';
import { useWorkspace } from '@/stores/workspace';
import { openProject } from '@/run/actions';
import { useSettings } from '@/stores/settings';

export function PreviewPanel() {
  const preview = useApp((s) => s.preview);
  const browser = useApp((s) => s.browser);
  const viewport = useApp((s) => s.viewport);
  const sidecarState = useApp((s) => s.sidecar?.state);
  const stats = useApp((s) => s.stats);
  const patch = useApp((s) => s.patchPreview);
  const [draft, setDraft] = useState('');
  const open = preview.status === 'open';
  const runActive = useWorkspace((s) => s.runActive);
  const runName = useWorkspace((s) => s.run?.name);
  const hasProject = useWorkspace((s) => s.project !== null);
  const engineReady = sidecarState === 'ready' || sidecarState === 'degraded';
  const [missingChromium, setMissingChromium] = useState(false);
  const [installingBrowser, setInstallingBrowser] = useState(false);
  const [installLine, setInstallLine] = useState<string | null>(null);

  useEffect(() => {
    if (!inTauri() || !engineReady) return;
    let cancelled = false;
    void commands
      .browsersCheck()
      .then((list) => {
        if (cancelled) return;
        const cr = list.find((b) => b.browser === 'chromium');
        setMissingChromium(!!cr && !cr.installed);
      })
      .catch(() => undefined);
    const unlisten = events.browserInstallEvent.listen((e) => {
      if (cancelled || e.payload.browser !== 'chromium') return;
      setInstallLine(e.payload.line);
      if (e.payload.done) {
        setInstallingBrowser(false);
        if (e.payload.ok) setMissingChromium(false);
      }
    });
    return () => {
      cancelled = true;
      void unlisten.then((fn) => fn());
    };
  }, [engineReady]);

  const go = async (raw: string) => {
    const url = normalizeUrl(raw);
    if (!url) return;
    setDraft(url);
    patch({ status: open ? 'open' : 'opening', loading: true, message: null, url });
    try {
      if (open) {
        await commands.previewNavigate(url);
      } else {
        const info = await commands.previewOpen({
          url,
          browser,
          viewport,
          headed: false,
          emulation: useApp.getState().emulation,
          authProfile: useEvidence.getState().activeAuth,
        });
        patch({ status: 'open', browserVersion: info.browserVersion });
      }
    } catch (e) {
      // Navigation errors keep the session open; launch errors do not.
      patch({ status: open ? 'open' : 'error', loading: false, message: errorMessage(e) });
    }
  };

  // Dev/smoke-test hook: VITE_QASTUDIO_AUTO_OPEN=<url> opens it once the engine is ready.
  const autoOpened = useRef(false);
  useEffect(() => {
    const url = import.meta.env.VITE_QASTUDIO_AUTO_OPEN as string | undefined;
    if (!url || !engineReady || autoOpened.current) return;
    autoOpened.current = true;
    void go(url);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once when ready
  }, [engineReady]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void go(draft);
  };

  const history = (action: 'back' | 'forward' | 'reload') =>
    void commands.previewHistory(action).catch((e: unknown) => patch({ message: errorMessage(e) }));

  const close = () => {
    void commands
      .previewClose()
      .finally(() => patch({ status: 'idle', loading: false, title: '', message: null }));
  };

  return (
    <div className="flex h-full flex-col">
      <form onSubmit={onSubmit} className="flex items-center gap-1 border-b px-2 py-1.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Back"
          disabled={!open || !preview.canGoBack}
          onClick={() => history('back')}
        >
          <ArrowLeft />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Forward"
          disabled={!open || !preview.canGoForward}
          onClick={() => history('forward')}
        >
          <ArrowRight />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Reload"
          disabled={!open}
          onClick={() => history('reload')}
        >
          {preview.loading ? <Loader2 className="animate-spin" /> : <RotateCw />}
        </Button>
        <div className="relative flex-1">
          <Globe className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={draft || preview.url}
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => e.target.select()}
            placeholder="Enter a URL to preview, e.g. localhost:3000"
            className="h-8 pl-8 font-mono text-xs"
            aria-label="URL"
            spellCheck={false}
          />
        </div>
        <Button
          type="submit"
          size="sm"
          disabled={!engineReady || runActive || !(draft || preview.url)}
        >
          {open ? 'Go' : 'Open'}
        </Button>
        {open && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Close preview"
            onClick={close}
          >
            <X />
          </Button>
        )}
      </form>

      <div className="relative min-h-0 flex-1">
        <PreviewCanvas active={open} interactive={!runActive} />
        {runActive && (
          <div className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 rounded-full bg-sky-600/90 px-3 py-1 text-xs text-white shadow">
            Running {runName} · input paused
          </div>
        )}
        {!open && (
          <div className="absolute inset-0 flex items-center justify-center p-6">
            <div className="max-w-sm rounded-xl border bg-background/95 p-6 text-center shadow-sm">
              {!inTauri() ? (
                <p className="text-sm text-muted-foreground">
                  The live preview needs the desktop app. Run <code>pnpm dev</code> from the repo
                  root.
                </p>
              ) : preview.status === 'opening' ? (
                <p className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" /> Launching {browser}…
                </p>
              ) : (
                <>
                  {missingChromium && (
                    <div className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-left text-xs">
                      <p className="font-medium text-amber-800 dark:text-amber-200">
                        Playwright Chromium is not installed yet
                      </p>
                      <p className="mt-0.5 text-muted-foreground">
                        {installLine ??
                          'Download Chromium once (~150 MB) to preview and run tests.'}
                      </p>
                      <div className="mt-2 flex gap-2">
                        <Button
                          size="xs"
                          disabled={installingBrowser}
                          onClick={() => {
                            setInstallingBrowser(true);
                            void commands
                              .browsersInstall('chromium')
                              .catch(() => setInstallingBrowser(false));
                          }}
                        >
                          <Download className="size-3" />{' '}
                          {installingBrowser ? 'Downloading…' : 'Download Chromium'}
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => useSettings.getState().openSettings('browsers')}
                        >
                          Manage browsers
                        </Button>
                      </div>
                    </div>
                  )}
                  {!hasProject ? (
                    <>
                      <BrandMark className="mx-auto mb-3 size-12" />
                      <h2 className="text-base font-medium">Welcome to QA Studio</h2>
                      <p className="mt-1 text-sm text-muted-foreground">
                        Start with the bundled onboarding sample project (login, forms, tables,
                        modals, and hybrid tests) or open your own folder.
                      </p>
                      <div className="mt-4 flex flex-wrap justify-center gap-2">
                        <Button
                          size="sm"
                          onClick={() => void openProject('demo').catch(() => undefined)}
                        >
                          <Sparkles /> Open sample project
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={async () => {
                            const dir = await openDialog({
                              directory: true,
                              title: 'Open QA Studio project',
                            });
                            if (typeof dir === 'string') {
                              await openProject(dir).catch(() => undefined);
                            }
                          }}
                        >
                          <FolderOpen /> Open project…
                        </Button>
                      </div>
                      <ul className="mt-4 space-y-1 text-left text-xs text-muted-foreground">
                        <li>• Record interactions or pick locators visually from live preview</li>
                        <li>
                          • Run locally or via CLI (`qastudio run`) with JUnit, HTML & PDF reports
                        </li>
                        <li>• Press ⌘/Ctrl+, anytime for theme, browsers & diagnostics</li>
                      </ul>
                    </>
                  ) : (
                    <>
                      <h2 className="text-base font-medium">Live preview</h2>
                      <p className="mt-1 text-sm text-muted-foreground">
                        Open any URL to drive it from here. Click, type and scroll as you would in a
                        browser.
                      </p>
                      {preview.message && (
                        <p className="mt-3 text-sm break-words text-destructive">
                          {preview.message}
                        </p>
                      )}
                      <Button
                        className="mt-4"
                        size="sm"
                        disabled={!engineReady}
                        onClick={() => void go(DEMO_URL)}
                      >
                        Open demo app
                      </Button>
                      <p className="mt-2 text-xs text-muted-foreground">
                        Serve it with <code>pnpm demo</code> (started automatically by{' '}
                        <code>pnpm dev</code>).
                      </p>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="flex h-7 items-center gap-3 border-t px-3 text-xs text-muted-foreground">
        {open ? (
          <>
            <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
              {browser === 'firefox' || browser === 'webkit' ? 'Preview mode' : 'Live · CDP'}
            </Badge>
            <span className="truncate">{preview.title || preview.url}</span>
            {preview.message && (
              <span className="truncate text-destructive">{preview.message}</span>
            )}
            <span className="ml-auto tabular-nums">
              {viewport.width}×{viewport.height} · {stats.fps} fps · {stats.latencyMs} ms · frame{' '}
              {stats.frameWidth}×{stats.frameHeight}
            </span>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Screenshot and annotate"
              title="Screenshot and annotate"
              onClick={() => void captureFor(useManual.getState().session ? -1 : null)}
            >
              <Camera />
            </Button>
          </>
        ) : (
          <span>No page open</span>
        )}
      </div>
    </div>
  );
}
