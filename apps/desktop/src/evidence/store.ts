import { create } from 'zustand';
import { commands, errorMessage } from '@/ipc';
import type {
  ConsoleRecord_Serialize as ConsoleRecord,
  MockRuleDto_Serialize as MockRuleDto,
  NetworkItemEvent_Serialize as NetworkItemEvent,
  NetworkRecord_Serialize as NetworkRecord,
  PageConsoleEvent_Serialize as PageConsoleEvent,
  PageErrorEvent_Serialize as PageErrorEvent,
  PageErrorRecord_Serialize as PageErrorRecord,
  TestEvidence_Serialize as TestEvidence,
} from '@/ipc/bindings';
import { log } from '@/run/actions';

const MAX_CONSOLE = 2000;
const MAX_ERRORS = 500;
const MAX_NETWORK = 1000;

interface EvidenceStore {
  console: ConsoleRecord[];
  errors: PageErrorRecord[];
  network: NetworkRecord[];
  /** When viewing a stored test's evidence instead of the live stream. */
  history: { testResultId: string; title: string; data: TestEvidence } | null;
  loadingHistory: boolean;

  sessionMocks: MockRuleDto[];
  projectMocks: MockRuleDto[];
  authProfiles: string[];
  activeAuth: string | null;

  traceViewerPath: string | null;
  videoViewer: { path: string; title: string } | null;
  domViewer: { path: string; title: string } | null;
  visualDiff: {
    title: string;
    baselinePath: string | null;
    actualPath: string | null;
    diffPath: string | null;
    diffPercent: number | null;
  } | null;
  responsiveOpen: boolean;
  bugReportTarget: { runId: string; testResultId: string; stepIndex: number } | null;
  plansOpen: boolean;
  integrationsOpen: boolean;

  onConsole(e: PageConsoleEvent): void;
  onError(e: PageErrorEvent): void;
  onNetwork(e: NetworkItemEvent): void;
  clearLive(): void;
  inspectTest(testResultId: string, title: string): Promise<void>;
  backToLive(): void;

  setSessionMocks(mocks: MockRuleDto[]): Promise<void>;
  saveProjectMocks(mocks: MockRuleDto[]): Promise<void>;
  refreshMeta(): Promise<void>;
  captureAuth(name: string): Promise<void>;
  deleteAuth(name: string): Promise<void>;
  setActiveAuth(name: string | null): void;

  openTrace(path: string | null): void;
  openVideo(v: { path: string; title: string } | null): void;
  openDom(v: { path: string; title: string } | null): void;
  openVisualDiff(
    v: {
      title: string;
      baselinePath: string | null;
      actualPath: string | null;
      diffPath: string | null;
      diffPercent: number | null;
    } | null,
  ): void;
  openResponsive(open: boolean): void;
  openBugReport(target: { runId: string; testResultId: string; stepIndex: number } | null): void;
  openPlans(open: boolean): void;
  openIntegrations(open: boolean): void;
}

export const useEvidence = create<EvidenceStore>((set, get) => ({
  console: [],
  errors: [],
  network: [],
  history: null,
  loadingHistory: false,

  sessionMocks: [],
  projectMocks: [],
  authProfiles: [],
  activeAuth: null,

  traceViewerPath: null,
  videoViewer: null,
  domViewer: null,
  visualDiff: null,
  responsiveOpen: false,
  bugReportTarget: null,
  plansOpen: false,
  integrationsOpen: false,

  onConsole: (e) =>
    set((s) => {
      const next =
        s.console.length >= MAX_CONSOLE ? s.console.slice(-MAX_CONSOLE + 1) : s.console.slice();
      next.push({
        level: e.level,
        text: e.text,
        url: e.url,
        line: e.line,
        col: e.column,
        timestamp: e.timestamp,
      });
      return { console: next };
    }),

  onError: (e) =>
    set((s) => {
      const next =
        s.errors.length >= MAX_ERRORS ? s.errors.slice(-MAX_ERRORS + 1) : s.errors.slice();
      next.push({ name: e.name, message: e.message, stack: e.stack, timestamp: e.timestamp });
      return { errors: next };
    }),

  onNetwork: (e) =>
    set((s) => {
      const rec: NetworkRecord = {
        requestId: e.requestId,
        method: e.method,
        url: e.url,
        resourceType: e.resourceType,
        status: e.status,
        statusText: e.statusText,
        requestHeaders: e.requestHeaders,
        responseHeaders: e.responseHeaders,
        postData: e.postData,
        responseBody: e.responseBody,
        responseBodyTruncated: e.responseBodyTruncated,
        mimeType: e.mimeType,
        durationMs: e.durationMs,
        sizeBytes: e.sizeBytes,
        errorText: e.errorText,
        mocked: e.mocked,
        timestamp: e.timestamp,
      };
      const idx = s.network.findIndex((x) => x.requestId === e.requestId);
      if (idx >= 0) {
        const next = s.network.slice();
        next[idx] = rec;
        return { network: next };
      }
      const next =
        s.network.length >= MAX_NETWORK ? s.network.slice(-MAX_NETWORK + 1) : s.network.slice();
      next.push(rec);
      return { network: next };
    }),

  clearLive: () => set({ console: [], errors: [], network: [] }),

  inspectTest: async (testResultId, title) => {
    set({ loadingHistory: true });
    try {
      const data = await commands.testEvidence(testResultId);
      set({ history: { testResultId, title, data }, loadingHistory: false });
    } catch (e) {
      set({ loadingHistory: false });
      log('error', `Could not load evidence: ${errorMessage(e)}`);
    }
  },

  backToLive: () => set({ history: null }),

  setSessionMocks: async (mocks) => {
    set({ sessionMocks: mocks });
    const all = [...get().projectMocks, ...mocks];
    await commands.previewSetMocks(all).catch((e: unknown) => log('warn', errorMessage(e)));
  },

  saveProjectMocks: async (mocks) => {
    try {
      const saved = await commands.projectMocksSave(mocks);
      set({ projectMocks: saved });
      await commands.previewSetMocks([...saved, ...get().sessionMocks]);
    } catch (e) {
      log('error', `Could not save mocks: ${errorMessage(e)}`);
    }
  },

  refreshMeta: async () => {
    const [projectMocks, authProfiles] = await Promise.all([
      commands.projectMocksGet().catch(() => [] as MockRuleDto[]),
      commands.authProfilesList().catch(() => [] as string[]),
    ]);
    set((s) => ({
      projectMocks,
      authProfiles,
      activeAuth: s.activeAuth && authProfiles.includes(s.activeAuth) ? s.activeAuth : null,
    }));
  },

  captureAuth: async (name) => {
    const profiles = await commands.authProfileCapture(name);
    set({ authProfiles: profiles, activeAuth: name.trim() });
    log('info', `Saved signed-in state "${name.trim()}"`);
  },

  deleteAuth: async (name) => {
    const profiles = await commands.authProfileDelete(name);
    set((s) => ({
      authProfiles: profiles,
      activeAuth: s.activeAuth === name ? null : s.activeAuth,
    }));
  },

  setActiveAuth: (activeAuth) => set({ activeAuth }),
  openTrace: (traceViewerPath) => set({ traceViewerPath }),
  openVideo: (videoViewer) => set({ videoViewer }),
  openDom: (domViewer) => set({ domViewer }),
  openVisualDiff: (visualDiff) => set({ visualDiff }),
  openResponsive: (responsiveOpen) => set({ responsiveOpen }),
  openBugReport: (bugReportTarget) => set({ bugReportTarget }),
  openPlans: (plansOpen) => set({ plansOpen }),
  openIntegrations: (integrationsOpen) => set({ integrationsOpen }),
}));

export function emptyMockRule(overrides: Partial<MockRuleDto> = {}): MockRuleDto {
  return {
    id: null,
    enabled: true,
    url: '**/api/*',
    method: null,
    status: 200,
    headers: {},
    contentType: 'application/json',
    body: '{}',
    delayMs: null,
    abort: false,
    ...overrides,
  };
}
