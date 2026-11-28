import { create } from 'zustand';
import type {
  ManualSession_Serialize as ManualSession,
  StepRecord_Serialize as StepRecord,
} from '@/ipc/bindings';

interface ManualStore {
  session: ManualSession | null;
  records: Record<number, StepRecord>;
  /** Step currently being executed by automation. */
  busy: number | null;
  current: number;
  /** Attachments added during this run, by step (-1 = not tied to a step). */
  attachments: Record<number, string[]>;
  set(p: Partial<Omit<ManualStore, 'set' | 'record' | 'attach'>>): void;
  record(r: StepRecord): void;
  attach(index: number, path: string): void;
}

export const useManual = create<ManualStore>((set) => ({
  session: null,
  records: {},
  busy: null,
  current: 0,
  attachments: {},
  set: (p) => set(p),
  record: (r) => set((s) => ({ records: { ...s.records, [r.stepIndex]: r } })),
  attach: (index, path) =>
    set((s) => ({
      attachments: { ...s.attachments, [index]: [...(s.attachments[index] ?? []), path] },
    })),
}));

/** Index of the first step after `from` that has no verdict yet (or -1). */
export function nextOpen(
  steps: { info?: unknown; index?: number }[],
  records: Record<number, unknown>,
  from: number,
): number {
  for (let i = from; i < steps.length; i++) if (!records[i]) return i;
  return -1;
}
