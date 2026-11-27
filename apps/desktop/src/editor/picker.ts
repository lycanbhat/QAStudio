import { create } from 'zustand';
import type { Box, ElementInfo, Locator, LocatorSuggestion } from '@qastudio/protocol';

/** What the picked element is for. */
export type PickPurpose =
  { kind: 'target'; stepIndex: number; field: 'target' | 'assert' | 'fallback' } | { kind: 'add' };

interface PickerStore {
  purpose: PickPurpose | null;
  hover: { element: ElementInfo; best?: Locator } | null;
  result: {
    element?: ElementInfo;
    suggestions: LocatorSuggestion[];
    at: { x: number; y: number };
  } | null;
  /** Boxes of everything a locator matches (locator editor "show matches"). */
  matches: Box[] | null;
  start(p: PickPurpose): void;
  cancel(): void;
  setHover(h: PickerStore['hover']): void;
  setResult(r: PickerStore['result']): void;
  setMatches(m: Box[] | null): void;
}

export const usePicker = create<PickerStore>((set) => ({
  purpose: null,
  hover: null,
  result: null,
  matches: null,
  start: (purpose) => set({ purpose, hover: null, result: null, matches: null }),
  cancel: () => set({ purpose: null, hover: null, result: null }),
  setHover: (hover) => set({ hover }),
  setResult: (result) => set({ result }),
  setMatches: (matches) => set({ matches }),
}));
