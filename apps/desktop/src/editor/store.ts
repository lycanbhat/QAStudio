import { create } from 'zustand';
import type { Step, TestCase } from '@qastudio/protocol';
import type { TestDetail_Serialize as TestDetail } from '@/ipc/bindings';
import { applyRecorded, clone, moveItem, newStepId, same, tidy, validate } from './draftModel';

const recoveryKey = (id: string) => `qas-recovery:${id}`;

function readRecovery(id: string): TestCase | null {
  try {
    const raw = localStorage.getItem(recoveryKey(id));
    if (!raw) return null;
    return JSON.parse(raw) as TestCase;
  } catch {
    return null;
  }
}

export function clearRecovery(id: string | null): void {
  if (!id) return;
  try {
    localStorage.removeItem(recoveryKey(id));
  } catch {
    // Ignore storage errors
  }
}

function writeRecovery(id: string | null, draft: TestCase, dirty: boolean): void {
  if (!id) return;
  if (!dirty) {
    clearRecovery(id);
    return;
  }
  try {
    localStorage.setItem(recoveryKey(id), JSON.stringify(draft));
  } catch {
    // Ignore storage quota issues
  }
}

interface EditorStore {
  testId: string | null;
  path: string | null;
  revision: string | null;
  original: TestCase | null;
  draft: TestCase | null;
  recovery: TestCase | null;
  dirty: boolean;
  errors: string[];
  selected: number | null;
  saving: boolean;
  recording: boolean;
  /** Ids of steps added by the current recording (only these may be coalesced). */
  recordedIds: string[];

  load(d: TestDetail): void;
  clear(): void;
  restoreRecovery(): void;
  dismissRecovery(): void;
  /** Edit a copy of the draft: mutate it, or return a replacement. */
  // eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- mutating callbacks return nothing
  edit(fn: (t: TestCase) => TestCase | void): void;
  replaceDraft(t: TestCase): void;
  select(i: number | null): void;
  updateStep(i: number, fn: (s: Step) => Step): void;
  insertStep(step: Omit<Step, 'id'>, at?: number): void;
  removeStep(i: number): void;
  duplicateStep(i: number): void;
  moveStep(from: number, to: number): void;
  setRecording(on: boolean): void;
  applyRecorded(step: Step, replaceCount: number, baseUrl?: string | null): void;
  setSaving(on: boolean): void;
}

function derive(original: TestCase | null, draft: TestCase | null) {
  if (!draft) return { dirty: false, errors: [] };
  return { dirty: !same(tidy(draft), tidy(original)), errors: validate(draft) };
}

export const useEditor = create<EditorStore>((set, get) => ({
  testId: null,
  path: null,
  revision: null,
  original: null,
  draft: null,
  recovery: null,
  dirty: false,
  errors: [],
  selected: null,
  saving: false,
  recording: false,
  recordedIds: [],

  load: (d) => {
    const doc = JSON.parse(d.documentJson) as TestCase;
    const savedRecovery = readRecovery(d.entry.id);
    const recovery = savedRecovery && !same(tidy(savedRecovery), tidy(doc)) ? savedRecovery : null;
    if (!recovery) clearRecovery(d.entry.id);
    const keepSelection = get().testId === d.entry.id ? get().selected : null;
    set({
      testId: d.entry.id,
      path: d.entry.path,
      revision: d.revision,
      original: doc,
      draft: clone(doc),
      recovery,
      dirty: false,
      errors: validate(doc),
      selected: keepSelection !== null && keepSelection < doc.steps.length ? keepSelection : null,
      recordedIds: [],
    });
  },
  clear: () =>
    set({
      testId: null,
      path: null,
      revision: null,
      original: null,
      draft: null,
      recovery: null,
      dirty: false,
      errors: [],
      selected: null,
      recordedIds: [],
    }),
  restoreRecovery: () => {
    const { recovery, original, testId } = get();
    if (!recovery) return;
    const next = derive(original, recovery);
    writeRecovery(testId, recovery, next.dirty);
    set({ draft: clone(recovery), recovery: null, ...next });
  },
  dismissRecovery: () => {
    clearRecovery(get().testId);
    set({ recovery: null });
  },
  edit: (fn) => {
    const { draft, original, testId } = get();
    if (!draft) return;
    const copy = clone(draft);
    const next = fn(copy) ?? copy;
    const d = derive(original, next);
    writeRecovery(testId, next, d.dirty);
    set({ draft: next, ...d });
  },
  replaceDraft: (t) =>
    set((s) => {
      const d = derive(s.original, t);
      writeRecovery(s.testId, t, d.dirty);
      return { draft: t, ...d };
    }),
  select: (selected) => set({ selected }),
  updateStep: (i, fn) =>
    get().edit((t) => {
      const s = t.steps[i];
      if (s) t.steps[i] = fn(s);
    }),
  insertStep: (step, at) => {
    const { draft, selected } = get();
    if (!draft) return;
    const index = at ?? (selected !== null ? selected + 1 : draft.steps.length);
    get().edit((t) => {
      t.steps.splice(index, 0, { ...step, id: newStepId(t) } as Step);
    });
    set({ selected: index });
  },
  removeStep: (i) => {
    get().edit((t) => {
      t.steps.splice(i, 1);
    });
    set((s) => ({
      selected:
        s.selected === i
          ? null
          : s.selected !== null && s.selected > i
            ? s.selected - 1
            : s.selected,
    }));
  },
  duplicateStep: (i) => {
    get().edit((t) => {
      const s = t.steps[i];
      if (s) t.steps.splice(i + 1, 0, { ...clone(s), id: newStepId(t) });
    });
    set({ selected: i + 1 });
  },
  moveStep: (from, to) => {
    get().edit((t) => ({ ...t, steps: moveItem(t.steps, from, to) }));
    set((s) => ({
      selected: s.selected === from ? Math.min(to, (s.draft?.steps.length ?? 1) - 1) : s.selected,
    }));
  },
  setRecording: (recording) => set({ recording, recordedIds: [] }),
  applyRecorded: (step, replaceCount, baseUrl) => {
    const { draft, recordedIds, original } = get();
    if (!draft) return;
    const r = applyRecorded(draft, step, replaceCount, recordedIds, baseUrl);
    set({
      draft: r.test,
      recordedIds: r.recordedIds,
      selected: r.test.steps.length - 1,
      ...derive(original, r.test),
    });
  },
  setSaving: (saving) => set({ saving }),
}));
