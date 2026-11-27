import { useEffect, useRef, useState } from 'react';
import type { FrameHeader } from '@qastudio/protocol';
import { commands, subscribeFrames, type MouseInput, type MouseKind } from '@/ipc';
import { useApp } from '@/stores/app';
import { useWorkspace } from '@/stores/workspace';
import { letterbox, streamSize, toContainer, toPage, type Point, type Size } from './geometry';
import {
  ClickCounter,
  buttonOf,
  isAppShortcut,
  isMacPlatform,
  isPasteShortcut,
  modifiersOf,
  wheelPixels,
} from './input';
import type { FromWorker, ToWorker } from './frameWorker';
import { MatchBoxes, PickerLayer } from './PickerLayer';
import { usePicker } from '@/editor/picker';
import { cn } from '@/lib/utils';

const IS_MAC = isMacPlatform();
const RESIZE_DEBOUNCE_MS = 200;

interface Ripple {
  id: number;
  page: Point;
}

/** Fire-and-forget; input errors are not actionable for the user. */
const send = (p: Promise<unknown>) => void p.catch(() => undefined);

/**
 * Live preview surface. Frames are painted by a worker on an OffscreenCanvas; this
 * component only forwards input and keeps the geometry needed to map coordinates.
 */
/** Box around the element the current step acts on, with an action label. */
function HighlightBox({ container, page }: { container: Size; page: Size }) {
  const h = useWorkspace((s) => s.highlight);
  if (!h) return null;
  const tl = toContainer({ x: h.rect.x, y: h.rect.y }, container, page);
  const scale = letterbox(container, page).scale;
  const color =
    h.state === 'failed'
      ? 'border-red-500 bg-red-500/10'
      : h.state === 'passed'
        ? 'border-emerald-500 bg-emerald-500/5'
        : 'border-sky-500 bg-sky-500/10';
  const chip =
    h.state === 'failed' ? 'bg-red-500' : h.state === 'passed' ? 'bg-emerald-500' : 'bg-sky-500';
  return (
    <div
      className={cn(
        'pointer-events-none absolute rounded-sm border-2 transition-colors duration-150',
        color,
      )}
      style={{
        left: tl.x - 2,
        top: tl.y - 2,
        width: h.rect.width * scale + 4,
        height: h.rect.height * scale + 4,
      }}
      data-testid="highlight-box"
    >
      <span
        className={cn(
          'absolute -top-5 left-0 rounded px-1.5 py-0.5 font-mono text-[10px] whitespace-nowrap text-white',
          chip,
        )}
      >
        {h.stepIndex + 1}. {h.action}
      </span>
    </div>
  );
}

export function PreviewCanvas({
  active,
  interactive: interactiveProp = true,
}: {
  active: boolean;
  interactive?: boolean;
}) {
  // The picker layer takes over pointer input while picking.
  const picking = usePicker((s) => s.purpose !== null);
  const interactive = interactiveProp && !picking;
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const keyTrapRef = useRef<HTMLTextAreaElement>(null);
  const workerRef = useRef<Worker | null>(null);
  const containerRef = useRef<Size>({ width: 0, height: 0 });
  const pageRef = useRef<FrameHeader | null>(null);
  const [pageSize, setPageSize] = useState<Size | null>(null);
  const [container, setContainer] = useState<Size>({ width: 0, height: 0 });
  const [ripples, setRipples] = useState<Ripple[]>([]);
  const setStats = useApp((s) => s.setStats);

  // ----- worker + canvas + frame subscription
  useEffect(() => {
    const host = hostRef.current;
    const canvasHost = canvasHostRef.current;
    if (!host || !canvasHost) return;
    // Created imperatively: transferControlToOffscreen() can only run once per
    // element, and React StrictMode mounts effects twice in development.
    const canvas = document.createElement('canvas');
    canvas.className = 'absolute inset-0 h-full w-full';
    canvasHost.appendChild(canvas);
    const worker = new Worker(new URL('./frameWorker.ts', import.meta.url), { type: 'module' });
    workerRef.current = worker;
    const offscreen = canvas.transferControlToOffscreen();
    worker.postMessage({ type: 'init', canvas: offscreen } satisfies ToWorker, [offscreen]);

    const stats = { frames: 0, latency: 0, w: 0, h: 0 };
    worker.onmessage = (e: MessageEvent<FromWorker>) => {
      send(commands.previewFrameAck());
      const m = e.data;
      if (!m.painted) return;
      const prev = pageRef.current;
      pageRef.current = m.header;
      if (
        !prev ||
        prev.deviceWidth !== m.header.deviceWidth ||
        prev.deviceHeight !== m.header.deviceHeight
      ) {
        setPageSize({ width: m.header.deviceWidth, height: m.header.deviceHeight });
      }
      stats.frames += 1;
      stats.latency += m.latencyMs;
      stats.w = m.imageWidth;
      stats.h = m.imageHeight;
    };
    const statsTimer = window.setInterval(() => {
      setStats({
        fps: stats.frames,
        latencyMs: stats.frames ? Math.round(stats.latency / stats.frames) : 0,
        frameWidth: stats.w,
        frameHeight: stats.h,
      });
      stats.frames = 0;
      stats.latency = 0;
    }, 1000);

    let unsubscribe: (() => void) | null = null;
    let disposed = false;
    void subscribeFrames((data) =>
      worker.postMessage({ type: 'frame', data } satisfies ToWorker, [data]),
    ).then((u) => (disposed ? u() : (unsubscribe = u)));

    const resize = () => {
      const r = host.getBoundingClientRect();
      containerRef.current = { width: r.width, height: r.height };
      setContainer({ width: r.width, height: r.height });
      const background = getComputedStyle(host).backgroundColor || '#000';
      worker.postMessage({
        type: 'resize',
        width: r.width,
        height: r.height,
        dpr: window.devicePixelRatio || 1,
        background,
      } satisfies ToWorker);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    resize();

    return () => {
      disposed = true;
      unsubscribe?.();
      ro.disconnect();
      window.clearInterval(statsTimer);
      worker.terminate();
      workerRef.current = null;
      canvas.remove();
    };
  }, [setStats]);

  // ----- clear when the preview closes
  useEffect(() => {
    if (!active) {
      workerRef.current?.postMessage({ type: 'clear' } satisfies ToWorker);
      pageRef.current = null;
    }
  }, [active]);

  // ----- ask for frames at the drawn resolution (debounced)
  useEffect(() => {
    if (!active || !pageSize || container.width === 0) return;
    const t = window.setTimeout(() => {
      const s = streamSize(container, pageSize, window.devicePixelRatio || 1);
      send(commands.previewSetStreamSize(s.width, s.height));
    }, RESIZE_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [active, pageSize, container]);

  // ----- input
  useEffect(() => {
    const host = hostRef.current;
    const keyTrap = keyTrapRef.current;
    if (!host || !keyTrap || !active || !interactive) return;

    const clicks = new ClickCounter();
    const heldKeys = new Map<string, { key: string; code: string }>();
    let pendingMove: MouseInput | null = null;
    let wheel = { dx: 0, dy: 0, x: 0, y: 0, modifiers: 0 };
    let raf = 0;
    let captured = false;

    const local = (e: MouseEvent): Point => {
      const r = host.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const mapped = (e: MouseEvent) => {
      const page = pageRef.current;
      if (!page) return null;
      return toPage(local(e), containerRef.current, {
        width: page.deviceWidth,
        height: page.deviceHeight,
      });
    };
    const mouse = (
      kind: MouseKind,
      e: MouseEvent,
      p: Point,
      extra: Partial<MouseInput> = {},
    ): MouseInput => ({
      kind,
      x: p.x,
      y: p.y,
      button: kind === 'move' ? 'none' : buttonOf(e.button),
      buttons: e.buttons,
      clickCount: 0,
      modifiers: modifiersOf(e),
      deltaX: 0,
      deltaY: 0,
      ...extra,
    });
    const flush = () => {
      raf = 0;
      if (pendingMove) send(commands.previewMouse(pendingMove));
      pendingMove = null;
      if (wheel.dx || wheel.dy) {
        send(
          commands.previewMouse({
            kind: 'wheel',
            x: wheel.x,
            y: wheel.y,
            button: 'none',
            buttons: 0,
            clickCount: 0,
            modifiers: wheel.modifiers,
            deltaX: wheel.dx,
            deltaY: wheel.dy,
          }),
        );
        wheel = { ...wheel, dx: 0, dy: 0 };
      }
    };
    const schedule = () => {
      raf ||= requestAnimationFrame(flush);
    };
    const flushNow = () => {
      if (raf) cancelAnimationFrame(raf);
      flush();
    };

    const onPointerDown = (e: PointerEvent) => {
      const p = mapped(e);
      if (!p?.inside) return;
      e.preventDefault();
      keyTrap.focus({ preventScroll: true });
      host.setPointerCapture(e.pointerId);
      captured = true;
      flushNow();
      const count = clicks.down(e.button, e.clientX, e.clientY, e.timeStamp);
      send(commands.previewMouse(mouse('down', e, p, { clickCount: count })));
      const id = Date.now() + Math.random();
      setRipples((r) => [...r, { id, page: { x: p.x, y: p.y } }]);
      window.setTimeout(() => setRipples((r) => r.filter((x) => x.id !== id)), 450);
    };
    const onPointerMove = (e: PointerEvent) => {
      const p = mapped(e);
      if (!p || (!p.inside && !captured)) return;
      pendingMove = mouse('move', e, p);
      schedule();
    };
    const onPointerUp = (e: PointerEvent) => {
      if (!captured) return;
      captured = false;
      if (host.hasPointerCapture(e.pointerId)) host.releasePointerCapture(e.pointerId);
      const p = mapped(e);
      if (!p) return;
      flushNow();
      send(commands.previewMouse(mouse('up', e, p, { clickCount: clicks.current() })));
    };
    const onWheel = (e: WheelEvent) => {
      const p = mapped(e);
      if (!p?.inside) return;
      e.preventDefault();
      const d = wheelPixels(e, pageRef.current?.deviceHeight ?? 800);
      wheel = {
        dx: wheel.dx + d.dx,
        dy: wheel.dy + d.dy,
        x: p.x,
        y: p.y,
        modifiers: modifiersOf(e),
      };
      schedule();
    };
    const onContextMenu = (e: Event) => e.preventDefault();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.key === 'Process' || e.key === 'Unidentified') return;
      if (isAppShortcut(e, IS_MAC)) return;
      if (isPasteShortcut(e, IS_MAC)) return; // let the paste event fire
      e.preventDefault();
      flushNow();
      heldKeys.set(e.code || e.key, { key: e.key, code: e.code });
      send(
        commands.previewKey({ down: true, key: e.key, code: e.code, modifiers: modifiersOf(e) }),
      );
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const held = heldKeys.get(e.code || e.key);
      if (!held) return;
      heldKeys.delete(e.code || e.key);
      e.preventDefault();
      send(
        commands.previewKey({
          down: false,
          key: held.key,
          code: held.code,
          modifiers: modifiersOf(e),
        }),
      );
    };
    const onPaste = (e: ClipboardEvent) => {
      e.preventDefault();
      const text = e.clipboardData?.getData('text/plain');
      if (text) send(commands.previewInsertText(text));
    };
    const onCompositionEnd = (e: CompositionEvent) => {
      if (e.data) send(commands.previewInsertText(e.data));
      keyTrap.value = '';
    };
    /** Release keys still held when focus leaves, so the page doesn't see a stuck Meta/Shift. */
    const onBlur = () => {
      for (const k of heldKeys.values()) {
        send(commands.previewKey({ down: false, key: k.key, code: k.code, modifiers: 0 }));
      }
      heldKeys.clear();
    };

    host.addEventListener('pointerdown', onPointerDown);
    host.addEventListener('pointermove', onPointerMove);
    host.addEventListener('pointerup', onPointerUp);
    host.addEventListener('pointercancel', onPointerUp);
    host.addEventListener('wheel', onWheel, { passive: false });
    host.addEventListener('contextmenu', onContextMenu);
    keyTrap.addEventListener('keydown', onKeyDown);
    keyTrap.addEventListener('keyup', onKeyUp);
    keyTrap.addEventListener('paste', onPaste);
    keyTrap.addEventListener('compositionend', onCompositionEnd);
    keyTrap.addEventListener('blur', onBlur);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      onBlur();
      host.removeEventListener('pointerdown', onPointerDown);
      host.removeEventListener('pointermove', onPointerMove);
      host.removeEventListener('pointerup', onPointerUp);
      host.removeEventListener('pointercancel', onPointerUp);
      host.removeEventListener('wheel', onWheel);
      host.removeEventListener('contextmenu', onContextMenu);
      keyTrap.removeEventListener('keydown', onKeyDown);
      keyTrap.removeEventListener('keyup', onKeyUp);
      keyTrap.removeEventListener('paste', onPaste);
      keyTrap.removeEventListener('compositionend', onCompositionEnd);
      keyTrap.removeEventListener('blur', onBlur);
    };
  }, [active, interactive]);

  return (
    <div
      ref={hostRef}
      data-testid="preview-surface"
      className="relative h-full w-full touch-none overflow-hidden bg-muted select-none"
    >
      <div ref={canvasHostRef} className="absolute inset-0" />
      {active && pageSize && <HighlightBox container={container} page={pageSize} />}
      {active && pageSize && <MatchBoxes container={container} page={pageSize} />}
      {active && pageSize && <PickerLayer container={container} page={pageSize} />}
      {/* Overlay layer. Phase 2 draws step highlight boxes here with the same mapping. */}
      {active &&
        pageSize &&
        ripples.map((r) => {
          const c = toContainer(r.page, container, pageSize);
          return (
            <span
              key={r.id}
              className="pointer-events-none absolute size-6 -translate-x-1/2 -translate-y-1/2 animate-ping rounded-full border-2 border-sky-500"
              style={{ left: c.x, top: c.y }}
            />
          );
        })}
      <textarea
        ref={keyTrapRef}
        aria-label="Keyboard input for the page under test"
        className="pointer-events-none absolute -left-[9999px] size-px opacity-0"
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        tabIndex={-1}
      />
    </div>
  );
}
