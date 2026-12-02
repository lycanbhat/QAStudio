import { create } from 'zustand';
import { useApp } from './app';
import { useWorkspace } from './workspace';

export type ThemeMode = 'system' | 'light' | 'dark';
export type SettingsTab = 'general' | 'browsers' | 'shortcuts' | 'diagnostics' | 'about';

const STORAGE_KEY = 'qas-settings-v1';

interface SavedPrefs {
  theme: ThemeMode;
  autosave: boolean;
  /** Fill in an expected result for recorded steps. */
  recordExpected: boolean;
}

function loadPrefs(): SavedPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedPrefs>;
      return {
        theme:
          parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'system'
            ? parsed.theme
            : 'system',
        autosave: parsed.autosave !== false,
        recordExpected: parsed.recordExpected !== false,
      };
    }
  } catch {
    // Ignore corrupt localStorage
  }
  return { theme: 'system', autosave: true, recordExpected: true };
}

function persist(p: SavedPrefs): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
  } catch {
    // Ignore storage quota issues
  }
}

export function applyTheme(theme: ThemeMode): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const isDark = theme === 'dark' || (theme === 'system' && prefersDark);
  document.documentElement.classList.toggle('dark', isDark);
}

interface SettingsStore {
  theme: ThemeMode;
  autosave: boolean;
  recordExpected: boolean;
  open: boolean;
  tab: SettingsTab;
  setTheme(t: ThemeMode): void;
  setAutosave(on: boolean): void;
  setRecordExpected(on: boolean): void;
  openSettings(tab?: SettingsTab): void;
  closeSettings(): void;
}

const initial = loadPrefs();

const prefsOf = (s: SavedPrefs): SavedPrefs => ({
  theme: s.theme,
  autosave: s.autosave,
  recordExpected: s.recordExpected,
});

export const useSettings = create<SettingsStore>((set, get) => ({
  theme: initial.theme,
  autosave: initial.autosave,
  recordExpected: initial.recordExpected,
  open: false,
  tab: 'general',
  setTheme: (theme) => {
    persist({ ...prefsOf(get()), theme });
    applyTheme(theme);
    set({ theme });
  },
  setAutosave: (autosave) => {
    persist({ ...prefsOf(get()), autosave });
    set({ autosave });
  },
  setRecordExpected: (recordExpected) => {
    persist({ ...prefsOf(get()), recordExpected });
    set({ recordExpected });
  },
  openSettings: (tab = 'general') => set({ open: true, tab }),
  closeSettings: () => set({ open: false }),
}));

export function buildDiagnosticsText(): string {
  const app = useApp.getState();
  const ws = useWorkspace.getState();
  const payload = {
    capturedAt: new Date().toISOString(),
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
    engine: app.sidecar,
    preview: app.preview,
    browser: app.browser,
    viewport: app.viewport,
    environment: app.environment,
    project: ws.project
      ? {
          name: ws.project.name,
          root: ws.project.root,
          testsCount: ws.project.tests.length,
          git: ws.project.git,
        }
      : null,
    recentLogs: app.logs.slice(-100).map((l) => ({
      time: new Date(l.timestamp).toISOString(),
      level: l.level,
      source: l.source,
      message: l.message,
    })),
  };
  return JSON.stringify(payload, null, 2);
}
