import { describe, expect, it } from 'vitest';
import { letterbox, streamSize, toContainer, toPage } from './geometry.ts';

const page = { width: 1280, height: 720 };

describe('letterbox', () => {
  it('fits a wide container with side bars', () => {
    expect(letterbox({ width: 1000, height: 360 }, page)).toEqual({
      x: 180,
      y: 0,
      width: 640,
      height: 360,
      scale: 0.5,
    });
  });
  it('fits a tall container with top/bottom bars', () => {
    expect(letterbox({ width: 640, height: 1000 }, page)).toEqual({
      x: 0,
      y: 320,
      width: 640,
      height: 360,
      scale: 0.5,
    });
  });
  it('never upscales past maxScale', () => {
    const b = letterbox({ width: 2560, height: 1440 }, page);
    expect(b).toEqual({ x: 640, y: 360, width: 1280, height: 720, scale: 1 });
    expect(letterbox({ width: 2560, height: 1440 }, page, 2).scale).toBe(2);
  });
  it('handles empty sizes', () => {
    expect(letterbox({ width: 0, height: 10 }, page).scale).toBe(0);
    expect(letterbox({ width: 10, height: 10 }, { width: 0, height: 0 }).scale).toBe(0);
  });
});

describe('toPage / toContainer', () => {
  const container = { width: 1000, height: 360 };
  it('maps the image corners and centre', () => {
    expect(toPage({ x: 180, y: 0 }, container, page)).toEqual({ x: 0, y: 0, inside: true });
    expect(toPage({ x: 820, y: 360 }, container, page)).toEqual({ x: 1280, y: 720, inside: true });
    expect(toPage({ x: 500, y: 180 }, container, page)).toEqual({ x: 640, y: 360, inside: true });
  });
  it('flags and clamps points on the letterbox bars', () => {
    expect(toPage({ x: 10, y: 100 }, container, page)).toEqual({ x: 0, y: 200, inside: false });
    expect(toPage({ x: 990, y: 100 }, container, page)).toMatchObject({ x: 1280, inside: false });
  });
  it('round-trips', () => {
    const p = toPage({ x: 333, y: 123 }, container, page);
    const back = toContainer(p, container, page);
    expect(back.x).toBeCloseTo(333);
    expect(back.y).toBeCloseTo(123);
  });
});

describe('streamSize', () => {
  it('requests drawn size in device pixels', () => {
    expect(streamSize({ width: 1000, height: 360 }, page, 2)).toEqual({ width: 1280, height: 720 });
    expect(streamSize({ width: 1000, height: 360 }, page, 1)).toEqual({ width: 640, height: 360 });
    expect(streamSize({ width: 0, height: 0 }, page, 1)).toEqual({ width: 1, height: 1 });
  });
});
