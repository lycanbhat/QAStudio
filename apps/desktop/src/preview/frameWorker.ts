/// <reference lib="webworker" />
/**
 * Decodes and paints screencast frames off the UI thread onto an OffscreenCanvas.
 * Every `frame` message gets exactly one `done` reply (painted or dropped) so the
 * host can return the flow-control credit.
 */
import { decodeFrame } from '@qastudio/protocol/frame';
import type { FrameHeader } from '@qastudio/protocol';
import { letterbox } from './geometry.ts';

export type ToWorker =
  | { type: 'init'; canvas: OffscreenCanvas }
  | { type: 'resize'; width: number; height: number; dpr: number; background: string }
  | { type: 'frame'; data: ArrayBuffer }
  | { type: 'clear' };

export type FromWorker =
  | { type: 'done'; painted: false }
  | {
      type: 'done';
      painted: true;
      header: FrameHeader;
      imageWidth: number;
      imageHeight: number;
      latencyMs: number;
    };

const scope = self as unknown as DedicatedWorkerGlobalScope;
let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;
let view = { width: 0, height: 0, dpr: 1, background: '#000' };
let last: { bitmap: ImageBitmap; header: FrameHeader } | null = null;
let newestSeq = -1;

const reply = (m: FromWorker) => scope.postMessage(m);

function paint(): void {
  if (!ctx || !canvas) return;
  ctx.fillStyle = view.background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!last) return;
  const page = { width: last.header.deviceWidth, height: last.header.deviceHeight };
  const box = letterbox({ width: view.width, height: view.height }, page);
  const d = view.dpr;
  ctx.drawImage(last.bitmap, box.x * d, box.y * d, box.width * d, box.height * d);
}

async function onFrame(data: ArrayBuffer): Promise<void> {
  let frame;
  try {
    frame = decodeFrame(data);
  } catch {
    return reply({ type: 'done', painted: false });
  }
  const { header, image } = frame;
  if (header.seq <= newestSeq && last?.header.streamId === header.streamId) {
    return reply({ type: 'done', painted: false });
  }
  newestSeq = header.seq;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([image as BlobPart], { type: 'image/jpeg' }));
  } catch {
    return reply({ type: 'done', painted: false });
  }
  if (header.seq !== newestSeq) {
    // A newer frame overtook this one while decoding.
    bitmap.close();
    return reply({ type: 'done', painted: false });
  }
  last?.bitmap.close();
  last = { bitmap, header };
  paint();
  reply({
    type: 'done',
    painted: true,
    header,
    imageWidth: bitmap.width,
    imageHeight: bitmap.height,
    latencyMs: Date.now() - header.timestamp,
  });
}

scope.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  switch (m.type) {
    case 'init':
      canvas = m.canvas;
      ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
      if (ctx) ctx.imageSmoothingQuality = 'high';
      break;
    case 'resize':
      view = { width: m.width, height: m.height, dpr: m.dpr, background: m.background };
      if (canvas) {
        canvas.width = Math.max(1, Math.round(m.width * m.dpr));
        canvas.height = Math.max(1, Math.round(m.height * m.dpr));
      }
      paint();
      break;
    case 'frame':
      void onFrame(m.data);
      break;
    case 'clear':
      last?.bitmap.close();
      last = null;
      newestSeq = -1;
      paint();
      break;
  }
};
