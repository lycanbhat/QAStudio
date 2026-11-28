import { create } from 'zustand';
import type {
  ProjectInfo_Serialize as ProjectInfo,
  RunEvent_Serialize as RunEvent,
  RunSummary_Serialize as RunSummary,
  VariablesInfo_Serialize,
  Status,
} from '@/ipc/bindings';
import { applyRunEvent, type RunView } from '@/run/runModel';
import { NO_FILTERS, type TreeFilters } from '@/layout/tree';

export type BottomTab =
  | 'steps'
  | 'code'
  | 'runs'
  | 'dashboard'
  | 'coverage'
  | 'console'
  | 'network'
  | 'errors'
  | 'api'
  | 'a11y'
  | 'perf'
  | 'data'
  | 'server'
  | 'log';

export interface Highlight {
  stepIndex: number;
  action: string;
  rect: { x: number; y: number; width: number; height: number };
  state: 'active' | 'passed' | 'failed';
}

interface WorkspaceStore {
  project: ProjectInfo | null;
  query: string;
  filters: TreeFilters;
  /** Selected test ids (what Run runs). */
  selected: string[];
  /** Test whose steps are shown when no run is displayed. */
  focused: string | null;
  /** Run shown in the Steps tab: the live run, or one picked from history. */
  run: RunView | null;
  runActive: boolean;
  runs: RunSummary[];
  /** Latest status per test id, from runs in this session. */
  lastStatus: Record<string, Status>;
  highlight: Highlight | null;
  bottomTab: BottomTab;
  /** Environments and variables of the open project (+ global). */
  vars: VariablesInfo_Serialize | null;
  /** The active run is a debug run (Pause/Step enabled). */
  debugging: boolean;
  stepsMode: 'test' | 'run' | 'manual';

  setProject(p: ProjectInfo | null): void;
  setQuery(q: string): void;
  setFilters(f: Partial<TreeFilters>): void;
  select(ids: string[], focus?: string | null): void;
  toggle(id: string): void;
  onRunEvent(e: RunEvent): void;
  showRun(run: RunView): void;
  setRuns(r: RunSummary[]): void;
  setHighlight(h: Highlight | null): void;
  setBottomTab(t: BottomTab): void;
  setStepsMode(m: 'test' | 'run' | 'manual'): void;
}

export const useWorkspace = create<WorkspaceStore>((set, get) => ({
  project: null,
  query: '',
  filters: NO_FILTERS,
  selected: [],
  focused: null,
  run: null,
  runActive: false,
  runs: [],
  lastStatus: {},
  highlight: null,
  bottomTab: 'log',
  vars: null,
  debugging: false,
  stepsMode: 'test',

  setProject: (project) =>
    set({
      project,
      selected: [],
      focused: null,
      run: null,
      runs: [],
      lastStatus: {},
    }),
  setQuery: (query) => set((s) => ({ query, filters: { ...s.filters, query } })),
  setFilters: (f) => set((s) => ({ filters: { ...s.filters, ...f } })),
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
