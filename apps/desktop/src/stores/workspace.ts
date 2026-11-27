import { create } from 'zustand';
import type {
  ProjectInfo_Serialize as ProjectInfo,
  RunEvent_Serialize as RunEvent,
  RunSummary_Serialize as RunSummary,
  Status,
  TestDetail_Serialize as TestDetail,
} from '@/ipc/bindings';
import type { TestCase } from '@qastudio/protocol';
import { applyRunEvent, type RunView } from '@/run/runModel';

export type BottomTab = 'steps' | 'runs' | 'console' | 'network' | 'errors' | 'data' | 'log';

export interface Highlight {
  stepIndex: number;
  action: string;
  rect: { x: number; y: number; width: number; height: number };
  state: 'active' | 'passed' | 'failed';
}

interface WorkspaceStore {
  project: ProjectInfo | null;
  query: string;
  /** Selected test ids (what Run runs). */
  selected: string[];
  /** Test whose steps are shown when no run is displayed. */
  focused: string | null;
  testDetail: (TestDetail & { document: TestCase }) | null;
  /** Run shown in the Steps tab: the live run, or one picked from history. */
  run: RunView | null;
  runActive: boolean;
  runs: RunSummary[];
  /** Latest status per test id, from runs in this session. */
  lastStatus: Record<string, Status>;
  highlight: Highlight | null;
  bottomTab: BottomTab;
  stepsMode: 'test' | 'run';

  setProject(p: ProjectInfo | null): void;
  setQuery(q: string): void;
  select(ids: string[], focus?: string | null): void;
  toggle(id: string): void;
  setTestDetail(d: (TestDetail & { document: TestCase }) | null): void;
  onRunEvent(e: RunEvent): void;
  showRun(run: RunView): void;
  setRuns(r: RunSummary[]): void;
  setHighlight(h: Highlight | null): void;
  setBottomTab(t: BottomTab): void;
  setStepsMode(m: 'test' | 'run'): void;
}

export const useWorkspace = create<WorkspaceStore>((set, get) => ({
  project: null,
  query: '',
  selected: [],
  focused: null,
  testDetail: null,
  run: null,
  runActive: false,
  runs: [],
  lastStatus: {},
  highlight: null,
  bottomTab: 'log',
  stepsMode: 'test',

  setProject: (project) =>
    set({
      project,
      selected: [],
      focused: null,
      testDetail: null,
      run: null,
      runs: [],
      lastStatus: {},
    }),
  setQuery: (query) => set({ query }),
  select: (ids, focus = null) =>
    set((s) => ({
      selected: ids,
      focused: focus,
      stepsMode: s.runActive ? s.stepsMode : 'test',
      bottomTab: focus && !s.runActive ? 'steps' : s.bottomTab,
    })),
  toggle: (id) =>
    set((s) => ({
      selected: s.selected.includes(id) ? s.selected.filter((x) => x !== id) : [...s.selected, id],
    })),
  setTestDetail: (testDetail) => set({ testDetail }),
  onRunEvent: (e) => {
    const s = get();
    const run = applyRunEvent(e.type === 'runStarted' ? null : s.run, e);
    const patch: Partial<WorkspaceStore> = { run };
    if (e.type === 'runStarted') {
      Object.assign(patch, {
        runActive: true,
        stepsMode: 'run',
        bottomTab: 'steps',
        highlight: null,
      });
    }
    if (e.type === 'testFinished' && run) {
      const t = run.tests.find((x) => x.testResultId === e.testResultId);
      if (t) patch.lastStatus = { ...s.lastStatus, [t.testId]: e.status };
    }
    if (e.type === 'stepFinished' && s.highlight?.stepIndex === e.step.stepIndex) {
      patch.highlight = { ...s.highlight, state: e.step.status === 'failed' ? 'failed' : 'passed' };
    }
    if (e.type === 'runFinished') Object.assign(patch, { runActive: false });
    set(patch);
  },
  showRun: (run) => set({ run, stepsMode: 'run', bottomTab: 'steps' }),
  setRuns: (runs) => set({ runs }),
  setHighlight: (highlight) => set({ highlight }),
  setBottomTab: (bottomTab) => set({ bottomTab }),
  setStepsMode: (stepsMode) => set({ stepsMode }),
}));
