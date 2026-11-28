import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ArrowUpRight, Droplets, Square, Type, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { commands, errorMessage } from '@/ipc';
import { cn } from '@/lib/utils';
import {
  meaningful,
  rectFrom,
  render,
  scaleFor,
  type Point,
  type Shape,
  type Tool,
} from './shapes';
import { useAnnotator } from './store';

const COLORS = ['#ef4444', '#f59e0b', '#22c55e', '#3b82f6', '#ffffff'];
const TOOLS: { tool: Tool; label: string; icon: typeof Square }[] = [
  { tool: 'arrow', label: 'Arrow', icon: ArrowUpRight },
  { tool: 'box', label: 'Box', icon: Square },
  { tool: 'text', label: 'Text', icon: Type },
  { tool: 'blur', label: 'Blur (hide sensitive data)', icon: Droplets },
];

export function Annotator() {
  const request = useAnnotator((s) => s.request);
  const close = useAnnotator((s) => s.close);
  return (
    <Dialog open={!!request} onOpenChange={(o) => !o && close(null)}>
      {request && (
        <AnnotatorBody
          key={request.path}
          path={request.path}
          title={request.title}
          stepIndex={request.stepIndex}
          close={close}
        />
      )}
    </Dialog>
  );
}

function AnnotatorBody({
  path,
  title,
  stepIndex,
  close,
}: {
  path: string;
  title: string;
  stepIndex: number | null;
  close: (saved: string | null) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [draft, setDraft] = useState<Shape | null>(null);
  const [tool, setTool] = useState<Tool>('arrow');
  const [color, setColor] = useState(COLORS[0] ?? '#ef4444');
  const [textAt, setTextAt] = useState<Point | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const start = useRef<Point | null>(null);

  // Load the image as a data URL (keeps the canvas exportable).
  useEffect(() => {
    let cancelled = false;
    void commands
      .artifactRead(path)
      .then((b64) => {
        const img = new Image();
        img.onload = () => !cancelled && setImage(img);
        img.src = `data:image/png;base64,${b64}`;
      })
      .catch((e: unknown) => setError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [path]);

  // Redraw on every change.
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !image) return;
    c.width = image.naturalWidth;
    c.height = image.naturalHeight;
    const ctx = c.getContext('2d');
    if (ctx) render(ctx, image, draft ? [...shapes, draft] : shapes);
  }, [image, shapes, draft]);

  const point = (e: PointerEvent<HTMLCanvasElement>): Point => {
    const c = e.currentTarget;
    const r = c.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * c.width,
      y: ((e.clientY - r.top) / r.height) * c.height,
    };
  };
  const scale = scaleFor(image?.naturalWidth ?? 1280);

  const onDown = (e: PointerEvent<HTMLCanvasElement>) => {
    const p = point(e);
    if (tool === 'text') {
      setTextAt(p);
      setText('');
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = p;
  };
  const shapeTo = (p: Point): Shape | null => {
    const a = start.current;
    if (!a) return null;
    if (tool === 'arrow')
      return { kind: 'arrow', x1: a.x, y1: a.y, x2: p.x, y2: p.y, color, width: scale.width };
    const r = rectFrom(a, p);
    return tool === 'box'
      ? { kind: 'box', ...r, color, width: scale.width }
      : { kind: 'blur', ...r, cell: scale.cell };
  };
  const onMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (start.current) setDraft(shapeTo(point(e)));
  };
  const onUp = (e: PointerEvent<HTMLCanvasElement>) => {
    const s = shapeTo(point(e));
    start.current = null;
    setDraft(null);
    if (s && meaningful(s)) setShapes((x) => [...x, s]);
  };

  const addText = () => {
    if (textAt && text.trim())
      setShapes((x) => [
        ...x,
        { kind: 'text', x: textAt.x, y: textAt.y, text: text.trim(), color, size: scale.text },
      ]);
    setTextAt(null);
  };

  const save = async () => {
    const c = canvasRef.current;
    if (!c) return;
    setSaving(true);
    try {
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
      if (!blob) throw new Error('Could not encode the image');
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const headers: Record<string, string> =
        stepIndex !== null ? { 'x-step-index': String(stepIndex) } : {};
      const saved = await invoke<string>('attachment_upload', bytes, { headers });
      close(saved);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <DialogContent className="max-w-6xl">
        <DialogTitle>{title}</DialogTitle>
        <div className="flex flex-wrap items-center gap-1">
          {TOOLS.map((t) => (
            <Button
              key={t.tool}
              size="xs"
              variant={tool === t.tool ? 'secondary' : 'ghost'}
              onClick={() => setTool(t.tool)}
              title={t.label}
            >
              <t.icon /> {t.label.split(' ')[0]}
            </Button>
          ))}
          <span className="mx-2 h-4 w-px bg-border" />
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Colour ${c}`}
              onClick={() => setColor(c)}
              className={cn(
                'size-5 rounded-full border',
                color === c && 'ring-2 ring-ring ring-offset-1',
              )}
              style={{ background: c }}
            />
          ))}
          <Button
            size="xs"
            variant="ghost"
            className="ml-2"
            disabled={!shapes.length}
            onClick={() => setShapes((x) => x.slice(0, -1))}
          >
            <Undo2 /> Undo
          </Button>
          <div className="ml-auto flex gap-1">
            <Button size="sm" variant="ghost" onClick={() => close(null)}>
              Cancel
            </Button>
            <Button size="sm" disabled={!image || saving} onClick={() => void save()}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
        <div className="relative max-h-[70vh] overflow-auto rounded border bg-muted">
          {image ? (
            <canvas
              ref={canvasRef}
              className={cn(
                'block h-auto w-full',
                tool === 'text' ? 'cursor-text' : 'cursor-crosshair',
              )}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              data-testid="annotator-canvas"
            />
          ) : (
            !error && <p className="p-6 text-sm text-muted-foreground">Loading screenshot…</p>
          )}
          {textAt && image && (
            <form
              className="absolute flex gap-1"
              style={{
                left: `${(textAt.x / image.naturalWidth) * 100}%`,
                top: `${(textAt.y / image.naturalHeight) * 100}%`,
              }}
              onSubmit={(e) => {
                e.preventDefault();
                addText();
              }}
            >
              <Input
                autoFocus
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setTextAt(null)}
                className="h-7 w-56 bg-background text-xs"
                placeholder="Label, Enter to add"
              />
            </form>
          )}
        </div>
      </DialogContent>
    </>
  );
}
