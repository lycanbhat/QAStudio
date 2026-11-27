import { describe, expect, it } from 'vitest';
import { decodeFrame, encodeFrame, type FrameHeader } from '../src/index.ts';

const header: FrameHeader = {
  streamId: 'st1',
  sessionId: 's1',
  seq: 3,
  timestamp: 1,
  mode: 'cdp',
  deviceWidth: 1280,
  deviceHeight: 720,
  pageScaleFactor: 1,
  offsetTop: 0,
  scrollOffsetX: 0,
  scrollOffsetY: 10,
};

describe('frame codec', () => {
  it('round-trips header and image', () => {
    const img = new Uint8Array([0xff, 0xd8, 1, 2, 3]);
    const { header: h, image } = decodeFrame(encodeFrame(header, img));
    expect(h).toEqual(header);
    expect([...image]).toEqual([...img]);
  });

  it('decodes from an ArrayBuffer and from an offset view', () => {
    const msg = encodeFrame(header, new Uint8Array([9]));
    expect(decodeFrame(msg.slice().buffer).header.seq).toBe(3);
    const padded = new Uint8Array(msg.length + 4);
    padded.set(msg, 4);
    expect(decodeFrame(padded.subarray(4)).header.streamId).toBe('st1');
  });

  it('rejects malformed frames', () => {
    expect(() => decodeFrame(new Uint8Array([0, 0]))).toThrow('too short');
    expect(() => decodeFrame(new Uint8Array([0, 0, 0, 99, 1]))).toThrow('header length');
  });
});
