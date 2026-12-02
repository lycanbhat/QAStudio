import { useEffect, useState } from 'react';
import { Crosshair, Eye, EyeOff } from 'lucide-react';
import type { Locator } from '@qastudio/protocol';
import { locatorCode } from '@qastudio/codegen';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { commands } from '@/ipc';
import { useApp } from '@/stores/app';
import { cn } from '@/lib/utils';
import { usePicker } from './picker';
import { compact as compactObject } from './draftModel';

const KINDS: { by: Locator['by']; label: string }[] = [
  { by: 'role', label: 'Role' },
  { by: 'label', label: 'Label' },
  { by: 'testId', label: 'Test id' },
  { by: 'text', label: 'Text' },
  { by: 'placeholder', label: 'Placeholder' },
  { by: 'altText', label: 'Alt text' },
  { by: 'title', label: 'Title' },
  { by: 'css', label: 'CSS' },
  { by: 'xpath', label: 'XPath' },
];

const ROLES = [
  'button',
  'link',
  'textbox',
  'checkbox',
  'radio',
  'combobox',
  'heading',
  'listitem',
  'row',
  'cell',
  'columnheader',
  'dialog',
  'alert',
  'status',
  'tab',
  'menuitem',
  'option',
  'img',
  'navigation',
  'progressbar',
  'searchbox',
  'switch',
];

/** Convert between kinds, keeping the main text where it makes sense. */
function convert(l: Locator | undefined, by: Locator['by']): Locator {
  const text = !l
    ? ''
    : l.by === 'role'
      ? (l.name ?? '')
      : l.by === 'testId'
        ? l.testId
        : l.by === 'css' || l.by === 'xpath'
          ? l.selector
          : l.text;
  const nth = l?.nth !== undefined ? { nth: l.nth } : {};
  switch (by) {
    case 'role':
      return {
        by,
        role: l?.by === 'role' ? l.role : 'button',
        ...(text ? { name: text } : {}),
        ...nth,
      };
    case 'testId':
      return { by, testId: text, ...nth };
    case 'css':
    case 'xpath':
      return { by, selector: text, ...nth };
    default:
      return { by, text, ...nth };
  }
}

function valid(l: Locator): boolean {
  switch (l.by) {
    case 'role':
      return !!l.role.trim();
    case 'testId':
      return !!l.testId;
    case 'css':
    case 'xpath':
      return !!l.selector.trim();
    default:
      return !!l.text;
  }
}

/** Live match count for a locator against the previewed page. */
function useMatchCount(l: Locator | undefined, frame: string[] | undefined) {
  const previewOpen = useApp((s) => s.preview.status === 'open');
  const [state, setState] = useState<{
    key: string;
    count: number | null;
    boxes: { x: number; y: number; width: number; height: number }[];
  }>({
    key: '',
    count: null,
    boxes: [],
  });
  const frameKey = frame?.filter((f) => f.trim()).join('\u0000') ?? '';
  const key = l && valid(l) && previewOpen ? `${frameKey}\u0001${JSON.stringify(l)}` : '';
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const [framePart = '', json = ''] = key.split('\u0001');
    const frames = framePart ? framePart.split('\u0000') : null;
    const t = window.setTimeout(() => {
      void commands
        .locatorCount(json, frames)
        .then((json) => {
          const r = JSON.parse(json) as {
            count: number;
            boxes: { x: number; y: number; width: number; height: number }[];
          };
          if (!cancelled) setState({ key, count: r.count, boxes: r.boxes });
        })
        .catch(() => !cancelled && setState({ key, count: null, boxes: [] }));
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [key]);
  return state.key === key && key ? state : { count: null, boxes: [] };
}

export function LocatorField({
  value,
  onChange,
  onPick,
  compact,
  frame,
}: {
  value: Locator | undefined;
  onChange: (l: Locator | undefined) => void;
  onPick?: () => void;
  compact?: boolean;
  /** iframe selectors the locator is searched in (the step's `frame`). */
  frame?: string[];
}) {
  const { count, boxes } = useMatchCount(value, frame);
  const showing = usePicker((s) => s.matches !== null);
  const setMatches = usePicker((s) => s.setMatches);
  useEffect(() => () => usePicker.getState().setMatches(null), []);

  const set = (patch: Record<string, unknown>) => {
    if (!value) return;
    onChange(compactObject({ ...value, ...patch }) as Locator);
  };

  return (
    <div className={cn('space-y-1.5', !compact && 'rounded-md border p-2')}>
      <div className="flex flex-wrap items-center gap-1.5">
        <select
          className="h-7 rounded-md border bg-background px-1.5 text-xs"
          value={value?.by ?? ''}
          onChange={(e) =>
            onChange(e.target.value ? convert(value, e.target.value as Locator['by']) : undefined)
          }
          aria-label="Locator kind"
        >
          <option value="">— none —</option>
          {KINDS.map((k) => (
            <option key={k.by} value={k.by}>
              {k.label}
            </option>
          ))}
        </select>
        {value?.by === 'role' && (
          <>
            <Input
              className="h-7 w-32 text-xs"
              list="qas-roles"
              value={value.role}
              onChange={(e) => set({ role: e.target.value })}
              placeholder="role"
              aria-label="Role"
            />
            <Input
              className="h-7 min-w-0 flex-1 text-xs"
              value={value.name ?? ''}
              onChange={(e) => set({ name: e.target.value || undefined })}
              placeholder="accessible name"
              aria-label="Name"
            />
          </>
        )}
        {value && (value.by === 'css' || value.by === 'xpath') && (
          <Input
            className="h-7 min-w-0 flex-1 font-mono text-xs"
            value={value.selector}
            onChange={(e) => set({ selector: e.target.value })}
            placeholder={value.by === 'css' ? '#id, .class, [attr=v]' : '//button[1]'}
            aria-label="Selector"
          />
        )}
        {value?.by === 'testId' && (
          <Input
            className="h-7 min-w-0 flex-1 font-mono text-xs"
            value={value.testId}
            onChange={(e) => set({ testId: e.target.value })}
            placeholder="data-testid"
            aria-label="Test id"
          />
        )}
        {value &&
          ['text', 'label', 'placeholder', 'altText', 'title'].includes(value.by) &&
          'text' in value && (
            <Input
              className="h-7 min-w-0 flex-1 text-xs"
              value={value.text}
              onChange={(e) => set({ text: e.target.value })}
              placeholder="text"
              aria-label="Text"
            />
          )}
        {value && value.by !== 'testId' && value.by !== 'css' && value.by !== 'xpath' && (
          <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
            <input
              type="checkbox"
              checked={'exact' in value && value.exact === true}
              onChange={(e) => set({ exact: e.target.checked || undefined })}
            />
            exact
          </label>
        )}
        {value && (
          <Input
            className="h-7 w-14 text-xs"
            type="number"
            min={0}
            value={value.nth ?? ''}
            onChange={(e) =>
              set({ nth: e.target.value === '' ? undefined : Math.max(0, Number(e.target.value)) })
            }
            placeholder="nth"
            aria-label="Index (nth)"
            title="Pick the n-th match (0-based)"
          />
        )}
        {value && count !== null && (
          <button
            type="button"
            className={cn(
              'flex h-6 items-center gap-1 rounded px-1.5 text-[11px]',
              count === 1
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                : count === 0
                  ? 'bg-red-500/15 text-red-600'
                  : 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
            )}
            title={
              count > 1 ? 'Ambiguous: set nth or refine the locator' : 'Show matches in the preview'
            }
            onClick={() => setMatches(showing ? null : boxes)}
          >
            {showing ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
            {count} match{count === 1 ? '' : 'es'}
          </button>
        )}
        {onPick && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={onPick}
            title="Pick the element in the preview"
          >
            <Crosshair /> Pick
          </Button>
        )}
      </div>
      {value && valid(value) && !compact && (
        <p className="truncate font-mono text-[10px] text-muted-foreground">{locatorCode(value)}</p>
      )}
      <datalist id="qas-roles">
        {ROLES.map((r) => (
          <option key={r} value={r} />
        ))}
      </datalist>
    </div>
  );
}
