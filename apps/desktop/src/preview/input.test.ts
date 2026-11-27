import { describe, expect, it } from 'vitest';
import {
  ClickCounter,
  MOD,
  buttonOf,
  isAppShortcut,
  isPasteShortcut,
  modifiersOf,
  wheelPixels,
} from './input.ts';

const keys = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };

describe('input helpers', () => {
  it('builds the CDP modifier mask', () => {
    expect(modifiersOf(keys)).toBe(0);
    expect(modifiersOf({ ...keys, shiftKey: true, metaKey: true })).toBe(MOD.Shift | MOD.Meta);
    expect(modifiersOf({ altKey: true, ctrlKey: true, metaKey: true, shiftKey: true })).toBe(15);
  });

  it('maps DOM buttons', () => {
    expect([0, 1, 2, 3, 4, 9].map(buttonOf)).toEqual([
      'left',
      'middle',
      'right',
      'back',
      'forward',
      'none',
    ]);
  });

  it('counts double and triple clicks', () => {
    const c = new ClickCounter();
    expect(c.down(0, 10, 10, 0)).toBe(1);
    expect(c.down(0, 12, 11, 200)).toBe(2);
    expect(c.down(0, 12, 11, 400)).toBe(3);
    expect(c.current()).toBe(3);
    expect(c.down(0, 12, 11, 1200)).toBe(1); // too slow
    expect(c.down(0, 40, 40, 1300)).toBe(1); // moved
    expect(c.down(2, 40, 40, 1350)).toBe(1); // other button
  });

  it('normalises wheel delta modes', () => {
    expect(wheelPixels({ deltaX: 0, deltaY: 3, deltaMode: 1 }, 700)).toEqual({ dx: 0, dy: 48 });
    expect(wheelPixels({ deltaX: 5, deltaY: 1, deltaMode: 2 }, 700)).toEqual({ dx: 3500, dy: 700 });
    expect(wheelPixels({ deltaX: 1, deltaY: 2, deltaMode: 0 }, 700)).toEqual({ dx: 1, dy: 2 });
  });

  it('reserves app shortcuts per platform', () => {
    expect(isAppShortcut({ ...keys, metaKey: true, key: 'q' }, true)).toBe(true);
    expect(isAppShortcut({ ...keys, ctrlKey: true, key: 'q' }, true)).toBe(false);
    expect(isAppShortcut({ ...keys, ctrlKey: true, key: 'W' }, false)).toBe(true);
    expect(isAppShortcut({ ...keys, metaKey: true, key: 'a' }, true)).toBe(false);
    expect(isPasteShortcut({ ...keys, metaKey: true, key: 'v' }, true)).toBe(true);
    expect(isPasteShortcut({ ...keys, ctrlKey: true, key: 'v' }, true)).toBe(false);
  });
});
