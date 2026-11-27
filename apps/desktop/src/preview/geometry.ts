/**
 * Coordinate mapping between the preview container (CSS px of our UI) and the page
 * under test (CSS px of the browser viewport). The page image is letterboxed: scaled
 * to fit, never above `maxScale`, and centred.
 */
export interface Size {
  width: number;
  height: number;
}
export interface Point {
  x: number;
  y: number;
}
export interface Box extends Point, Size {
  scale: number;
}

export function letterbox(container: Size, content: Size, maxScale = 1): Box {
  if (content.width <= 0 || content.height <= 0 || container.width <= 0 || container.height <= 0) {
    return { x: 0, y: 0, width: 0, height: 0, scale: 0 };
  }
  const scale = Math.min(
    container.width / content.width,
    container.height / content.height,
    maxScale,
  );
  const width = content.width * scale;
  const height = content.height * scale;
  return {
    x: (container.width - width) / 2,
    y: (container.height - height) / 2,
    width,
    height,
    scale,
  };
}

/** Container point -> page point. `inside` is false over the letterbox bars; the point is clamped. */
export function toPage(
  p: Point,
  container: Size,
  page: Size,
  maxScale = 1,
): Point & { inside: boolean } {
  const box = letterbox(container, page, maxScale);
  if (box.scale === 0) return { x: 0, y: 0, inside: false };
  const x = (p.x - box.x) / box.scale;
  const y = (p.y - box.y) / box.scale;
  const inside = x >= 0 && y >= 0 && x <= page.width && y <= page.height;
  return {
    x: Math.min(Math.max(x, 0), page.width),
    y: Math.min(Math.max(y, 0), page.height),
    inside,
  };
}

/** Page point -> container point (for overlays such as highlight boxes). */
export function toContainer(p: Point, container: Size, page: Size, maxScale = 1): Point {
  const box = letterbox(container, page, maxScale);
  return { x: box.x + p.x * box.scale, y: box.y + p.y * box.scale };
}

/** Screencast resolution to request: the drawn size in device pixels. */
export function streamSize(container: Size, page: Size, dpr: number, maxScale = 1): Size {
  const box = letterbox(container, page, maxScale);
  return {
    width: Math.max(1, Math.round(box.width * dpr)),
    height: Math.max(1, Math.round(box.height * dpr)),
  };
}
