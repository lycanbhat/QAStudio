import { create } from 'zustand';
import type { LogLevelKind, PreviewBrowser, SidecarStatusEvent, ViewportSize } from '@/ipc';

export type PreviewStatus = 'idle' | 'opening' | 'open' | 'closed' | 'error';

export interface LogEntry {
  id: number;
  level: LogLevelKind;
  message: string;
  timestamp: number;
  source: string | null;
}

export interface PreviewStats {
  fps: number;
  latencyMs: number;
  frameWidth: number;
  frameHeight: number;
}

export const VIEWPORT_PRESETS: { label: string; size: ViewportSize }[] = [
  { label: 'Desktop 1280×720', size: { width: 1280, height: 720 } },
  { label: 'Desktop 1440×900', size: { width: 1440, height: 900 } },
  { label: 'Full HD 1920×1080', size: { width: 1920, height: 1080 } },
  { label: 'Tablet 820×1180', size: { width: 820, height: 1180 } },
  { label: 'Phone 390×844', size: { width: 390, height: 844 } },
];

const MAX_LOGS = 2000;
let logId = 0;

interface AppStore {
  sidecar: SidecarStatusEvent | null;
  preview: {
    status: PreviewStatus;
    url: string;
    title: string;
    canGoBack: boolean;
    canGoForward: boolean;
    loading: boolean;
    message: string | null;
    browserVersion: string | null;
  };
  browser: PreviewBrowser;
  viewport: ViewportSize;
  stats: PreviewStats;
  logs: LogEntry[];

  setSidecar(s: SidecarStatusEvent): void;
  patchPreview(p: Partial<AppStore['preview']>): void;
  setBrowser(b: PreviewBrowser): void;
  setViewport(v: ViewportSize): void;
  setStats(s: PreviewStats): void;
  addLog(e: Omit<LogEntry, 'id'>): void;
  clearLogs(): void;
}

export const useApp = create<AppStore>((set) => ({
  sidecar: null,
  preview: {
    status: 'idle',
    url: '',
    title: '',
    canGoBack: false,
    canGoForward: false,
    loading: false,
    message: null,
    browserVersion: null,
  },
  browser: 'chromium',
  viewport: { width: 1280, height: 720 },
  stats: { fps: 0, latencyMs: 0, frameWidth: 0, frameHeight: 0 },
  logs: [],

  setSidecar: (sidecar) => set({ sidecar }),
  patchPreview: (p) => set((s) => ({ preview: { ...s.preview, ...p } })),
  setBrowser: (browser) => set({ browser }),
  setViewport: (viewport) => set({ viewport }),
  setStats: (stats) => set({ stats }),
  addLog: (e) =>
    set((s) => {
      const logs = s.logs.length >= MAX_LOGS ? s.logs.slice(-MAX_LOGS + 1) : s.logs.slice();
      logs.push({ ...e, id: ++logId });
      return { logs };
    }),
  clearLogs: () => set({ logs: [] }),
}));
