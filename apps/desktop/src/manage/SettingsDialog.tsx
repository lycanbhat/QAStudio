import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCopy,
  Download,
  ExternalLink,
  Keyboard,
  Settings,
  XCircle,
} from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { commands, errorMessage, events, inTauri, type PreviewBrowser } from '@/ipc';
import type { BrowserStatusDto } from '@/ipc/bindings';
import { useApp } from '@/stores/app';
import { BrandLogo } from '@/components/BrandLogo';
import { AUTHOR, AUTHOR_URL, openAuthorSite, useAppVersion } from '@/lib/credit';
import { buildDiagnosticsText, useSettings, type ThemeMode } from '@/stores/settings';

const SHORTCUTS: { keys: string; description: string }[] = [
  { keys: '⌘/Ctrl + Enter', description: 'Run selected test(s)' },
  { keys: '⌘/Ctrl + S', description: 'Save current test draft' },
  { keys: '⌘/Ctrl + ,', description: 'Open Settings' },
  { keys: 'Esc', description: 'Cancel element picker' },
];

export function SettingsDialog() {
  const open = useSettings((s) => s.open);
  const tab = useSettings((s) => s.tab);
  const theme = useSettings((s) => s.theme);
  const autosave = useSettings((s) => s.autosave);
  const recordExpected = useSettings((s) => s.recordExpected);
  const browser = useApp((s) => s.browser);
  const sidecar = useApp((s) => s.sidecar);

  const [browsers, setBrowsers] = useState<BrowserStatusDto[]>([]);
  const [installing, setInstalling] = useState<string | null>(null);
  const [installLog, setInstallLog] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const version = useAppVersion();

  useEffect(() => {
    if (!open || !inTauri()) return;
    let cancelled = false;
    void commands
      .browsersCheck()
      .then((list) => {
        if (!cancelled) setBrowsers(list);
      })
      .catch(() => undefined);

    const unlistenPromise = events.browserInstallEvent.listen((e) => {
      if (cancelled) return;
      setInstallLog((lines) => [...lines.slice(-40), e.payload.line]);
      if (e.payload.done) {
        setInstalling(null);
        void commands.browsersCheck().then((list) => {
          if (!cancelled) setBrowsers(list);
        });
      }
    });
    return () => {
      cancelled = true;
      void unlistenPromise.then((fn) => fn());
    };
  }, [open]);

  const startInstall = async (b: string) => {
    setInstalling(b);
    setInstallLog([`Starting installation for ${b}...`]);
    try {
      await commands.browsersInstall(b);
    } catch (e) {
      setInstallLog((lines) => [...lines, errorMessage(e)]);
      setInstalling(null);
    }
  };

  const copyDiagnostics = async () => {
    await navigator.clipboard.writeText(buildDiagnosticsText());
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && useSettings.getState().closeSettings()}>
      <DialogContent className="flex h-[75vh] max-w-2xl flex-col text-xs">
        <div className="flex items-center gap-2 pr-6">
          <Settings className="size-4" />
          <DialogTitle>Settings</DialogTitle>
          <div className="ml-auto flex gap-1">
            {(
              [
                ['general', 'General'],
                ['browsers', 'Browsers'],
                ['shortcuts', 'Shortcuts'],
                ['diagnostics', 'Diagnostics'],
                ['about', 'About'],
              ] as const
            ).map(([k, lbl]) => (
              <Button
                key={k}
                size="xs"
                variant={tab === k ? 'secondary' : 'ghost'}
                onClick={() => useSettings.getState().openSettings(k)}
              >
                {lbl}
              </Button>
            ))}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto pr-1">
          {tab === 'general' && (
            <div className="space-y-4">
              <div className="rounded-md border p-3">
                <div className="mb-1.5 font-medium">Appearance theme</div>
                <div className="flex gap-2">
                  {(['system', 'light', 'dark'] as ThemeMode[]).map((t) => (
                    <Button
                      key={t}
                      size="xs"
                      variant={theme === t ? 'default' : 'outline'}
                      className="capitalize"
                      onClick={() => useSettings.getState().setTheme(t)}
                    >
                      {t}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="rounded-md border p-3">
                <div className="mb-1.5 font-medium">Editor & Recovery</div>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={autosave}
                    onChange={(e) => useSettings.getState().setAutosave(e.target.checked)}
                  />
                  Auto-save valid test edits after idle (crash-safe recovery always active)
                </label>
              </div>

              <div className="rounded-md border p-3">
                <div className="mb-1.5 font-medium">Recording</div>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={recordExpected}
                    onChange={(e) => useSettings.getState().setRecordExpected(e.target.checked)}
                  />
                  Fill in an expected result for each recorded step (e.g. "Email" contains
                  "ada@example.com", or the page that opens after a click)
                </label>
              </div>

              <div className="rounded-md border p-3">
                <div className="mb-1.5 font-medium">Default browser engine</div>
                <select
                  className="h-8 rounded border bg-background px-2"
                  value={browser}
                  onChange={(e) => useApp.getState().setBrowser(e.target.value as PreviewBrowser)}
                >
                  <option value="chromium">Chromium (Playwright)</option>
                  <option value="chrome">Google Chrome (system)</option>
                  <option value="msedge">Microsoft Edge (system)</option>
                  <option value="firefox">Firefox (Playwright)</option>
                  <option value="webkit">WebKit (Playwright)</option>
                </select>
              </div>
            </div>
          )}

          {tab === 'browsers' && (
            <div className="space-y-3">
              <p className="text-muted-foreground">
                Playwright browser binaries are stored locally in your user cache and downloaded on
                demand.
              </p>
              <div className="space-y-2">
                {browsers.map((b) => (
                  <div
                    key={b.browser}
                    className="flex items-center gap-3 rounded-md border px-3 py-2"
                  >
                    {b.installed ? (
                      <CheckCircle2 className="size-4 text-emerald-600" />
                    ) : (
                      <XCircle className="size-4 text-muted-foreground" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="font-medium capitalize">{b.browser}</div>
                      <div className="truncate font-mono text-[11px] text-muted-foreground">
                        {b.installed ? (b.path ?? 'Installed') : 'Not installed'}
                      </div>
                    </div>
                    <Button
                      size="xs"
                      variant={b.installed ? 'outline' : 'default'}
                      disabled={!inTauri() || installing !== null}
                      onClick={() => void startInstall(b.browser)}
                    >
                      <Download className="size-3" />{' '}
                      {installing === b.browser
                        ? 'Installing…'
                        : b.installed
                          ? 'Reinstall'
                          : 'Download'}
                    </Button>
                  </div>
                ))}
              </div>
              {installLog.length > 0 && (
                <pre className="max-h-40 overflow-auto rounded border bg-muted/40 p-2 font-mono text-[11px]">
                  {installLog.join('\n')}
                </pre>
              )}
            </div>
          )}

          {tab === 'shortcuts' && (
            <div className="rounded-md border">
              {SHORTCUTS.map((s) => (
                <div
                  key={s.keys}
                  className="flex items-center justify-between border-b px-3 py-2 last:border-0"
                >
                  <span className="flex items-center gap-2">
                    <Keyboard className="size-3.5 text-muted-foreground" />
                    {s.description}
                  </span>
                  <Badge variant="outline" className="font-mono">
                    {s.keys}
                  </Badge>
                </div>
              ))}
            </div>
          )}

          {tab === 'diagnostics' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between rounded-md border p-3">
                <div className="space-y-0.5">
                  <div className="font-medium">Runtime Info</div>
                  <div className="text-muted-foreground">
                    Sidecar: {sidecar?.sidecarVersion ?? '—'} · Playwright:{' '}
                    {sidecar?.playwrightVersion ?? '—'} · Node: {sidecar?.nodeVersion ?? '—'}
                  </div>
                </div>
                <Button size="xs" onClick={() => void copyDiagnostics()}>
                  <ClipboardCopy className="size-3" /> {copied ? 'Copied!' : 'Copy diagnostics'}
                </Button>
              </div>
              <pre className="max-h-64 overflow-auto rounded border bg-muted/40 p-2 font-mono text-[11px]">
                {buildDiagnosticsText()}
              </pre>
            </div>
          )}

          {tab === 'about' && (
            <div className="flex flex-col items-center gap-2 py-8 text-center">
              <BrandLogo size="lg" />
              <div className="text-muted-foreground">Version {version ?? '1.0.0'}</div>
              <div className="mt-2 text-sm">
                Developed by <span className="font-medium">{AUTHOR}</span>
              </div>
              <Button size="xs" variant="outline" onClick={openAuthorSite}>
                <ExternalLink className="size-3" /> {AUTHOR_URL.replace('https://', '')}
              </Button>
              <div className="mt-4 text-[11px] text-muted-foreground">© 2026 {AUTHOR}</div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
