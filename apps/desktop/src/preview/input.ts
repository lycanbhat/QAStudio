/** Pure helpers for turning DOM input events into preview input. */
import type { MouseButtonKind } from '@/ipc/bindings';

/** CDP modifier bitmask. */
export const MOD = { Alt: 1, Ctrl: 2, Meta: 4, Shift: 8 } as const;

interface ModifierState {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

export function modifiersOf(e: ModifierState): number {
  return (
    (e.altKey ? MOD.Alt : 0) |
    (e.ctrlKey ? MOD.Ctrl : 0) |
    (e.metaKey ? MOD.Meta : 0) |
    (e.shiftKey ? MOD.Shift : 0)
  );
}

const BUTTONS: MouseButtonKind[] = ['left', 'middle', 'right', 'back', 'forward'];
export function buttonOf(domButton: number): MouseButtonKind {
  return BUTTONS[domButton] ?? 'none';
}

/** Counts multi-clicks (double/triple) the way browsers do. */
export class ClickCounter {
  private last: { button: number; x: number; y: number; t: number; count: number } | null = null;
  private readonly intervalMs: number;
  private readonly slopPx: number;
  constructor(intervalMs = 500, slopPx = 5) {
    this.intervalMs = intervalMs;
    this.slopPx = slopPx;
  }
  down(button: number, x: number, y: number, t: number): number {
    const l = this.last;
    const count =
      l &&
      l.button === button &&
      t - l.t <= this.intervalMs &&
      Math.hypot(x - l.x, y - l.y) <= this.slopPx
        ? l.count + 1
        : 1;
    this.last = { button, x, y, t, count };
    return count;
  }
  /** Count of the last press (for the matching release). */
  current(): number {
    return this.last?.count ?? 1;
  }
}

const LINE_PX = 16;
/** Normalise wheel deltas to CSS pixels. */
export function wheelPixels(
  e: { deltaX: number; deltaY: number; deltaMode: number },
  pageHeight: number,
) {
  const k = e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? pageHeight : 1;
  return { dx: e.deltaX * k, dy: e.deltaY * k };
}

interface KeyLike extends ModifierState {
  key: string;
}

/** Shortcuts the app keeps for itself instead of forwarding to the page. */
export function isAppShortcut(e: KeyLike, isMac: boolean): boolean {
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (!mod) return false;
  const k = e.key.toLowerCase();
  return k === 'q' || k === 'w' || k === ',' || (e.shiftKey && k === 'i');
}

/** Paste is handled through the clipboard `paste` event, not as keystrokes. */
export function isPasteShortcut(e: KeyLike, isMac: boolean): boolean {
  return (isMac ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === 'v';
}

export const isMacPlatform = (): boolean =>
  typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent);
