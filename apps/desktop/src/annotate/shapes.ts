/** Annotation shapes in image pixel coordinates, and how to draw them. */
export type Tool = 'arrow' | 'box' | 'text' | 'blur';

export type Shape =
  | { kind: 'arrow'; x1: number; y1: number; x2: number; y2: number; color: string; width: number }
  | { kind: 'box'; x: number; y: number; w: number; h: number; color: string; width: number }
  | { kind: 'text'; x: number; y: number; text: string; color: string; size: number }
  | { kind: 'blur'; x: number; y: number; w: number; h: number; cell: number };

export interface Point {
  x: number;
  y: number;
}

/** Rectangle from two drag points (any direction). */
export function rectFrom(a: Point, b: Point): { x: number; y: number; w: number; h: number } {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(b.x - a.x),
    h: Math.abs(b.y - a.y),
  };
}

/** The two back corners of an arrow head at (x2, y2). */
export function arrowHead(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  size: number,
): [Point, Point] {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const spread = Math.PI / 7;
  return [
    { x: x2 - size * Math.cos(angle - spread), y: y2 - size * Math.sin(angle - spread) },
    { x: x2 - size * Math.cos(angle + spread), y: y2 - size * Math.sin(angle + spread) },
  ];
}

/** Stroke width / text size that reads well at any screenshot size. */
export function scaleFor(imageWidth: number): { width: number; text: number; cell: number } {
  const k = Math.max(1, imageWidth / 1280);
  return { width: Math.round(4 * k), text: Math.round(22 * k), cell: Math.round(12 * k) };
}

/** Drop shapes too small to mean anything (a click without a drag). */
export function meaningful(s: Shape): boolean {
  switch (s.kind) {
    case 'arrow':
      return Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > 6;
    case 'box':
    case 'blur':
      return s.w > 4 && s.h > 4;
    case 'text':
      return s.text.trim().length > 0;
  }
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Draw the image and all shapes. Blur pixelates the region of the original image. */
export function render(
  ctx: Ctx,
  image: CanvasImageSource & { width: number; height: number },
  shapes: Shape[],
): void {
  ctx.drawImage(image, 0, 0);
  for (const s of shapes) {
    ctx.save();
    switch (s.kind) {
      case 'blur': {
        const w = Math.max(1, Math.ceil(s.w / s.cell));
        const h = Math.max(1, Math.ceil(s.h / s.cell));
        const tmp = new OffscreenCanvas(w, h);
        const t = tmp.getContext('2d');
        if (!t) break;
        t.drawImage(image, s.x, s.y, s.w, s.h, 0, 0, w, h);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(tmp, 0, 0, w, h, s.x, s.y, s.w, s.h);
        break;
      }
      case 'box':
        ctx.strokeStyle = s.color;
        ctx.lineWidth = s.width;
        ctx.strokeRect(s.x, s.y, s.w, s.h);
        break;
      case 'arrow': {
        ctx.strokeStyle = s.color;
        ctx.fillStyle = s.color;
        ctx.lineWidth = s.width;
        ctx.lineCap = 'round';
        const head = s.width * 4;
        const [a, b] = arrowHead(s.x1, s.y1, s.x2, s.y2, head);
        // Stop the shaft inside the head so the tip stays sharp.
        const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1) || 1;
        const ex = s.x2 - ((s.x2 - s.x1) / len) * head * 0.6;
        const ey = s.y2 - ((s.y2 - s.y1) / len) * head * 0.6;
        ctx.beginPath();
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(ex, ey);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(s.x2, s.y2);
        ctx.lineTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.closePath();
        ctx.fill();
        break;
      }
      case 'text': {
        ctx.font = `600 ${s.size}px system-ui, sans-serif`;
        ctx.textBaseline = 'top';
        const m = ctx.measureText(s.text);
        const pad = s.size * 0.3;
        ctx.fillStyle = 'rgba(0,0,0,0.65)';
        ctx.fillRect(s.x - pad, s.y - pad, m.width + pad * 2, s.size + pad * 2);
        ctx.fillStyle = s.color;
        ctx.fillText(s.text, s.x, s.y);
        break;
      }
    }
    ctx.restore();
  }
}
