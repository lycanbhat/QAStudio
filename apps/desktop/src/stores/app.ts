import { create } from 'zustand';
import type {
  EmulationInput,
  EvidenceModeKind,
  LogLevelKind,
  PreviewBrowser,
  SidecarStatusEvent,
  ViewportSize,
} from '@/ipc';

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
  /** Environment name from qastudio.yaml (null = none). */
  environment: string | null;
  emulation: EmulationInput;
  /** Run options. */
  runOptions: {
    workers: number;
    retries: number;
    background: boolean;
    video: EvidenceModeKind;
    trace: EvidenceModeKind;
    /** Step screenshots; 'project' uses the project default. */
    screenshots: EvidenceModeKind | 'project';
    domSnapshotOnFailure: boolean;
  };
  stats: PreviewStats;
  logs: LogEntry[];

  setSidecar(s: SidecarStatusEvent): void;
  patchPreview(p: Partial<AppStore['preview']>): void;
  setBrowser(b: PreviewBrowser): void;
  setViewport(v: ViewportSize): void;
  setEnvironment(e: string | null): void;
  setEmulation(e: EmulationInput): void;
  setRunOptions(o: Partial<AppStore['runOptions']>): void;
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
  environment: null,
  emulation: {
    device: null,
    locale: null,
    timezoneId: null,
    latitude: null,
    longitude: null,
    colorScheme: null,
    throttling: null,
  },
  runOptions: {
    workers: 1,
    retries: 0,
    background: false,
    video: 'onFailure',
    trace: 'onFailure',
    screenshots: 'project',
    domSnapshotOnFailure: true,
  },
  stats: { fps: 0, latencyMs: 0, frameWidth: 0, frameHeight: 0 },
  logs: [],

  setSidecar: (sidecar) => set({ sidecar }),
  patchPreview: (p) => set((s) => ({ preview: { ...s.preview, ...p } })),
  setBrowser: (browser) => set({ browser }),
  setViewport: (viewport) => set({ viewport }),
  setEnvironment: (environment) => set({ environment }),
  setEmulation: (emulation) => set({ emulation }),
  setRunOptions: (o) => set((s) => ({ runOptions: { ...s.runOptions, ...o } })),
  setStats: (stats) => set({ stats }),
  addLog: (e) =>
    set((s) => {
      const logs = s.logs.length >= MAX_LOGS ? s.logs.slice(-MAX_LOGS + 1) : s.logs.slice();
      logs.push({ ...e, id: ++logId });
      return { logs };
    }),
  clearLogs: () => set({ logs: [] }),
}));
