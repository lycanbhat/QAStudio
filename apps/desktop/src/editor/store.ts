import { create } from 'zustand';
import type { Step, TestCase } from '@qastudio/protocol';
import type { TestDetail_Serialize as TestDetail } from '@/ipc/bindings';
import { applyRecorded, clone, moveItem, newStepId, same, tidy, validate } from './draftModel';

interface EditorStore {
  testId: string | null;
  path: string | null;
  revision: string | null;
  original: TestCase | null;
  draft: TestCase | null;
  dirty: boolean;
  errors: string[];
  selected: number | null;
  saving: boolean;
  recording: boolean;
  /** Ids of steps added by the current recording (only these may be coalesced). */
  recordedIds: string[];

  load(d: TestDetail): void;
  clear(): void;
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
  dirty: false,
  errors: [],
  selected: null,
  saving: false,
  recording: false,
  recordedIds: [],

  load: (d) => {
    const doc = JSON.parse(d.documentJson) as TestCase;
    const keepSelection = get().testId === d.entry.id ? get().selected : null;
    set({
      testId: d.entry.id,
      path: d.entry.path,
      revision: d.revision,
      original: doc,
      draft: clone(doc),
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
      dirty: false,
      errors: [],
      selected: null,
      recordedIds: [],
    }),
  edit: (fn) => {
    const { draft, original } = get();
    if (!draft) return;
    const copy = clone(draft);
    const next = fn(copy) ?? copy;
    set({ draft: next, ...derive(original, next) });
  },
  replaceDraft: (t) => set((s) => ({ draft: t, ...derive(s.original, t) })),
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
