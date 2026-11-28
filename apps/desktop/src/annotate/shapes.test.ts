import { expect, it } from 'vitest';
import { arrowHead, meaningful, rectFrom, scaleFor } from './shapes';

it('normalizes drag rectangles', () => {
  expect(rectFrom({ x: 50, y: 40 }, { x: 10, y: 100 })).toEqual({ x: 10, y: 40, w: 40, h: 60 });
});

it('puts arrow head corners behind the tip, symmetric around the shaft', () => {
  const [a, b] = arrowHead(0, 0, 100, 0, 20);
  expect(a.x).toBeLessThan(100);
  expect(b.x).toBeCloseTo(a.x);
  expect(a.y).toBeCloseTo(-b.y);
});

it('scales strokes with the image and drops accidental clicks', () => {
  expect(scaleFor(1280).width).toBe(4);
  expect(scaleFor(2560).width).toBe(8);
  expect(scaleFor(400).width).toBe(4);
  expect(meaningful({ kind: 'box', x: 0, y: 0, w: 2, h: 50, color: 'red', width: 2 })).toBe(false);
  expect(meaningful({ kind: 'arrow', x1: 0, y1: 0, x2: 30, y2: 0, color: 'red', width: 2 })).toBe(
    true,
  );
  expect(meaningful({ kind: 'text', x: 0, y: 0, text: '  ', color: 'red', size: 10 })).toBe(false);
});
