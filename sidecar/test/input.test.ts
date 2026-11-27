import { describe, expect, it } from 'vitest';
import type { CDPSession, Page } from 'playwright-core';
import { InputQueue } from '../src/input.ts';
import { Logger } from '../src/logger.ts';

function harness() {
  const calls: string[] = [];
  let release: () => void = () => undefined;
  let gate: Promise<void> | null = null;
  const cdp = {
    send: async (_m: string, p: { type: string; x: number }) => {
      if (gate) await gate;
      calls.push(`${p.type}@${p.x}`);
    },
  } as unknown as CDPSession;
  const page = {
    keyboard: {
      down: async (k: string) => {
        if (k === 'é') throw new Error('Unknown key: "é"');
        calls.push(`down:${k}`);
      },
      up: async (k: string) => {
        if (k === 'é') throw new Error('Unknown key: "é"');
        calls.push(`up:${k}`);
      },
      insertText: async (t: string) => void calls.push(`text:${t}`),
    },
  } as unknown as Page;
  const q = new InputQueue(cdp, page, new Logger(null, 'test'));
  return {
    q,
    calls,
    block() {
      gate = new Promise((r) => (release = r));
    },
    unblock() {
      gate = null;
      release();
    },
  };
}

const m = (type: 'move' | 'down' | 'up', x: number) => ({ sessionId: 's', type, x, y: 0 });

describe('InputQueue', () => {
  it('coalesces queued moves but keeps order around clicks', async () => {
    const h = harness();
    h.block();
    h.q.mouse(m('down', 0)); // in flight, blocked
    h.q.mouse(m('move', 1));
    h.q.mouse(m('move', 2));
    h.q.mouse(m('move', 3));
    h.q.mouse(m('up', 4));
    h.q.mouse(m('move', 5));
    h.q.mouse(m('move', 6));
    h.unblock();
    await h.q.idle();
    expect(h.calls).toEqual(['mousePressed@0', 'mouseMoved@3', 'mouseReleased@4', 'mouseMoved@6']);
  });

  it('falls back to insertText for keys outside the layout and ignores dead keys', async () => {
    const h = harness();
    h.q.key({ sessionId: 's', type: 'down', key: 'é' });
    h.q.key({ sessionId: 's', type: 'up', key: 'é' });
    h.q.key({ sessionId: 's', type: 'down', key: 'Dead' });
    h.q.key({ sessionId: 's', type: 'down', key: 'a' });
    await h.q.idle();
    expect(h.calls).toEqual(['text:é', 'down:a']);
  });
});
