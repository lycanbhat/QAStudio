/**
 * Binary screencast frame wire format (one WebSocket binary message per frame):
 *
 *   [u32 big-endian: header byte length N][N bytes: UTF-8 JSON FrameHeader][JPEG bytes]
 *
 * The host forwards the message to the UI unchanged, so the UI decodes the same layout.
 */
import type { FrameHeader } from './schema.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const MAX_FRAME_HEADER_BYTES = 64 * 1024;

export function encodeFrame(header: FrameHeader, image: Uint8Array): Uint8Array {
  const json = encoder.encode(JSON.stringify(header));
  const out = new Uint8Array(4 + json.byteLength + image.byteLength);
  new DataView(out.buffer).setUint32(0, json.byteLength, false);
  out.set(json, 4);
  out.set(image, 4 + json.byteLength);
  return out;
}

export interface DecodedFrame {
  header: FrameHeader;
  image: Uint8Array;
}

export function decodeFrame(data: ArrayBuffer | Uint8Array): DecodedFrame {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength < 4) throw new Error('frame too short');
  const len = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, false);
  if (len > MAX_FRAME_HEADER_BYTES || 4 + len > bytes.byteLength) {
    throw new Error(`invalid frame header length ${len}`);
  }
  const header = JSON.parse(decoder.decode(bytes.subarray(4, 4 + len))) as FrameHeader;
  return { header, image: bytes.subarray(4 + len) };
}
