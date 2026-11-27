import { useRef, type MouseEvent } from 'react';
import { Crosshair, X } from 'lucide-react';
import type { Locator } from '@qastudio/protocol';
import { describeLocator, locatorCode } from '@qastudio/codegen';
import { Button } from '@/components/ui/button';
import { commands, errorMessage } from '@/ipc';
import { usePicker } from '@/editor/picker';
import { useEditor } from '@/editor/store';
import { quickActions } from '@/editor/quickActions';
import { targetFromSuggestions } from '@/editor/draftModel';
import { useApp } from '@/stores/app';
import { cn } from '@/lib/utils';
import { letterbox, toContainer, toPage, type Size } from './geometry';

const HOVER_THROTTLE_MS = 80;

function BoxAt({
  box,
  container,
  page,
  className,
  label,
}: {
  box: { x: number; y: number; width: number; height: number };
  container: Size;
  page: Size;
  className: string;
  label?: string;
}) {
  const tl = toContainer(box, container, page);
  const s = letterbox(container, page).scale;
  return (
    <div
      className={cn('pointer-events-none absolute rounded-sm border-2', className)}
      style={{ left: tl.x, top: tl.y, width: box.width * s, height: box.height * s }}
    >
      {label && (
        <span className="absolute -top-5 left-0 max-w-80 truncate rounded bg-violet-600 px-1.5 py-0.5 font-mono text-[10px] whitespace-nowrap text-white">
          {label}
        </span>
      )}
    </div>
  );
}

/** Boxes for every match of a locator being edited. */
export function MatchBoxes({ container, page }: { container: Size; page: Size }) {
  const matches = usePicker((s) => s.matches);
  if (!matches) return null;
  return (
    <>
      {matches.map((b, i) => (
        <BoxAt
          key={i}
          box={b}
          container={container}
          page={page}
          className="border-amber-400 bg-amber-400/15"
          label={matches.length > 1 ? `#${i}` : undefined}
        />
      ))}
    </>
  );
}

/** Captures pointer input while picking an element. */
export function PickerLayer({ container, page }: { container: Size; page: Size }) {
  const purpose = usePicker((s) => s.purpose);
  const hover = usePicker((s) => s.hover);
  const result = usePicker((s) => s.result);
  const last = useRef(0);
  const inflight = useRef(false);
  if (!purpose) return null;

  const pagePoint = (e: MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return toPage({ x: e.clientX - r.left, y: e.clientY - r.top }, container, page);
  };

  const onMove = (e: MouseEvent<HTMLDivElement>) => {
    if (result) return;
    const now = performance.now();
    if (now - last.current < HOVER_THROTTLE_MS || inflight.current) return;
    const p = pagePoint(e);
    if (!p.inside) return;
    last.current = now;
    inflight.current = true;
    void commands
      .locatorInspect(p.x, p.y)
      .then((json) => {
        const r = JSON.parse(json) as {
          element?: NonNullable<ReturnType<typeof usePicker.getState>['hover']>['element'];
          best?: Locator;
        };
        usePicker
          .getState()
          .setHover(r.element ? { element: r.element, ...(r.best ? { best: r.best } : {}) } : null);
      })
      .catch(() => undefined)
      .finally(() => (inflight.current = false));
  };

  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (result) {
      usePicker.getState().setResult(null);
      return;
    }
    const p = pagePoint(e);
    if (!p.inside) return;
    void commands
      .locatorSuggest(p.x, p.y)
      .then((json) => {
        const r = JSON.parse(json) as Omit<
          NonNullable<ReturnType<typeof usePicker.getState>['result']>,
          'at'
        >;
        usePicker.getState().setResult({ ...r, at: { x: p.x, y: p.y } });
      })
      .catch((err: unknown) => useApp.getState().patchPreview({ message: errorMessage(err) }));
  };

  const apply = (chosen: Locator) => {
    if (!result || purpose.kind !== 'target') return;
    const all = result.suggestions.map((s) => s.locator);
    const ed = useEditor.getState();
    ed.updateStep(purpose.stepIndex, (s) => {
      if (purpose.field === 'target') return { ...s, ...targetFromSuggestions(all, chosen) };
      if (purpose.field === 'fallback')
        return { ...s, fallbacks: [...(s.fallbacks ?? []), chosen] };
      return { ...s, assert: { ...(s.assert ?? { type: 'visible' }), target: chosen } };
    });
    usePicker.getState().cancel();
  };

  const at = result ? toContainer(result.at, container, page) : null;
  const top = result?.suggestions[0]?.locator;
  const popLeft = at ? Math.min(Math.max(8, at.x + 12), Math.max(8, container.width - 380)) : 0;
  const popTop = at ? Math.min(Math.max(8, at.y + 12), Math.max(8, container.height - 320)) : 0;

  return (
    <div
      className="absolute inset-0 cursor-crosshair"
      onMouseMove={onMove}
      onClick={onClick}
      onContextMenu={(e) => e.preventDefault()}
      data-testid="picker-layer"
    >
      {hover?.element.box && !result && (
        <BoxAt
          box={hover.element.box}
          container={container}
          page={page}
          className="border-violet-500 bg-violet-500/10"
          label={hover.best ? describeLocator(hover.best) : hover.element.tag}
        />
      )}
      {result?.element?.box && (
        <BoxAt
          box={result.element.box}
          container={container}
          page={page}
          className="border-violet-600 bg-violet-600/15"
        />
      )}

      <div className="pointer-events-none absolute top-2 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-violet-600/95 px-3 py-1 text-xs text-white shadow">
        <Crosshair className="size-3.5" />
        {purpose.kind === 'add'
          ? 'Pick an element to add a step'
          : 'Pick the element for this step'}{' '}
        · Esc to cancel
      </div>

      {result && at && (
        <div
          className="absolute z-10 w-[370px] rounded-lg border bg-popover p-2 text-popover-foreground shadow-xl"
          style={{ left: popLeft, top: popTop }}
          onClick={(e) => e.stopPropagation()}
          data-testid="picker-popover"
        >
          <div className="mb-1.5 flex items-center gap-2 px-1 text-xs">
            <span className="font-mono text-muted-foreground">
              &lt;{result.element?.tag ?? '?'}&gt;
            </span>
            <span className="truncate">{result.element?.name ?? result.element?.text ?? ''}</span>
            <Button
              size="icon-xs"
              variant="ghost"
              className="ml-auto"
              aria-label="Close"
              onClick={() => usePicker.getState().setResult(null)}
            >
              <X />
            </Button>
          </div>
          {result.suggestions.length === 0 ? (
            <p className="px-1 py-2 text-xs text-muted-foreground">
              No stable locator found for this element.
            </p>
          ) : (
            <>
              <p className="px-1 text-[10px] tracking-wide text-muted-foreground uppercase">
                Locators (best first)
              </p>
              <ul className="max-h-40 overflow-auto">
                {result.suggestions.slice(0, 8).map((s, i) => (
                  <li key={i}>
                    <button
                      type="button"
                      disabled={purpose.kind !== 'target'}
                      onClick={() => apply(s.locator)}
                      className="flex w-full items-center gap-2 rounded px-1 py-1 text-left font-mono text-[11px] hover:bg-accent disabled:cursor-default disabled:hover:bg-transparent"
                      title={s.validated ? 'Verified on the live page' : 'Not verified'}
                    >
                      <span className="min-w-0 flex-1 truncate">{locatorCode(s.locator)}</span>
                      <span
                        className={cn(
                          'shrink-0 rounded px-1 text-[10px]',
                          s.validated
                            ? 'bg-emerald-500/15 text-emerald-600'
                            : 'bg-amber-500/15 text-amber-600',
                        )}
                      >
                        {s.validated ? '1 match' : '?'}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {purpose.kind === 'add' && top && (
            <div className="mt-2 flex flex-wrap gap-1 border-t pt-2">
              {quickActions(result.element, top).map((a) => (
                <Button
                  key={a.label}
                  size="xs"
                  variant="secondary"
                  onClick={() => {
                    const { suggestions } = result;
                    const t = targetFromSuggestions(
                      suggestions.map((s) => s.locator),
                      top,
                    );
                    useEditor.getState().insertStep({ ...a.step, ...t });
                    usePicker.getState().cancel();
                  }}
                >
                  {a.label}
                </Button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
