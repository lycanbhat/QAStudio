import { create } from 'zustand';

/** Breakpoints per test (step ids). Kept for the session, not written to test files. */
interface DebugStore {
  breakpoints: Record<string, string[]>;
  toggle(testId: string, stepId: string): void;
  clear(testId: string): void;
}

export const useDebug = create<DebugStore>((set) => ({
  breakpoints: {},
  toggle: (testId, stepId) =>
    set((s) => {
      const cur = s.breakpoints[testId] ?? [];
      const next = cur.includes(stepId) ? cur.filter((x) => x !== stepId) : [...cur, stepId];
      return { breakpoints: { ...s.breakpoints, [testId]: next } };
    }),
  clear: (testId) => set((s) => ({ breakpoints: { ...s.breakpoints, [testId]: [] } })),
}));
