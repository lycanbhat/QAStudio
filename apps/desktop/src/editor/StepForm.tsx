import type { ReactNode } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { Assertion, AssertionType, Step, StepAction, StepOptions } from '@qastudio/protocol';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LocatorField } from './LocatorField';
import { usePicker } from './picker';
import { useEditor } from './store';
import { useWorkspace } from '@/stores/workspace';
import { ACTIONS } from './actionList';
import { compact } from './draftModel';

const TARGET_REQUIRED = new Set<StepAction>([
  'click',
  'dblclick',
  'rightClick',
  'hover',
  'fill',
  'type',
  'selectOption',
  'check',
  'uncheck',
  'waitFor',
]);
const TARGET_OPTIONAL = new Set<StepAction>(['press', 'scroll', 'assert', 'setVariable']);
const VALUE_LABEL: Partial<Record<StepAction, string>> = {
  navigate: 'URL (relative to the base URL, or absolute)',
  fill: 'Text',
  type: 'Text',
  press: 'Key, e.g. Enter, Control+A',
  selectOption: 'Option label or value',
  wait: 'Milliseconds',
  waitForUrl: 'URL contains (or /regex/)',
  evaluate: 'JavaScript expression',
  playwright: 'Playwright code (page and context are in scope)',
  scroll: 'dx,dy (used when there is no target)',
  setVariable: "Value (used when there is no target; otherwise the element's value or text)",
};
const MULTILINE = new Set<StepAction>(['evaluate', 'playwright']);

const ASSERTIONS: {
  value: AssertionType;
  label: string;
  needs: 'none' | 'value' | 'attribute' | 'count';
  page?: boolean;
}[] = [
  { value: 'visible', label: 'is visible', needs: 'none' },
  { value: 'hidden', label: 'is hidden', needs: 'none' },
  { value: 'enabled', label: 'is enabled', needs: 'none' },
  { value: 'disabled', label: 'is disabled', needs: 'none' },
  { value: 'checked', label: 'is checked', needs: 'none' },
  { value: 'unchecked', label: 'is unchecked', needs: 'none' },
  { value: 'editable', label: 'is editable', needs: 'none' },
  { value: 'focused', label: 'is focused', needs: 'none' },
  { value: 'textEquals', label: 'text equals', needs: 'value' },
  { value: 'textContains', label: 'text contains', needs: 'value' },
  { value: 'textMatches', label: 'text matches /regex/', needs: 'value' },
  { value: 'valueEquals', label: 'value equals', needs: 'value' },
  { value: 'attributeEquals', label: 'attribute equals', needs: 'attribute' },
  { value: 'attributeContains', label: 'attribute contains', needs: 'attribute' },
  { value: 'count', label: 'count is', needs: 'count' },
  { value: 'urlEquals', label: 'URL equals', needs: 'value', page: true },
  { value: 'urlContains', label: 'URL contains', needs: 'value', page: true },
  { value: 'urlMatches', label: 'URL matches /regex/', needs: 'value', page: true },
  { value: 'titleEquals', label: 'title equals', needs: 'value', page: true },
  { value: 'titleContains', label: 'title contains', needs: 'value', page: true },
];

function Field({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <label className={wide ? 'col-span-full block' : 'block'}>
      <span className="mb-0.5 block text-[11px] text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

const MODIFIERS = ['Alt', 'Control', 'Meta', 'Shift'] as const;

export function StepForm({ index, step }: { index: number; step: Step }) {
  const update = (fn: (s: Step) => Step) => useEditor.getState().updateStep(index, fn);
  const patch = (p: Partial<Step>) =>
    update((s) => {
      return compact({ ...s, ...p }) as Step;
    });
  const opts = step.options ?? {};
  const setOpt = (p: Partial<StepOptions>) => {
    const next = compact({ ...opts, ...p }, true);
    patch({ options: Object.keys(next).length ? next : undefined });
  };
  const assertion = step.assert;
  const setAssert = (p: Partial<Assertion> | null) => {
    if (p === null) return patch({ assert: undefined });
    patch({
      assert: compact({ ...(assertion ?? { type: 'visible' as const }), ...p }, true) as Assertion,
    });
  };
  const aDef = ASSERTIONS.find((a) => a.value === assertion?.type);
  const showTarget =
    TARGET_REQUIRED.has(step.action) || TARGET_OPTIONAL.has(step.action) || step.target;
  const pick = (field: 'target' | 'assert' | 'fallback') =>
    usePicker.getState().start({ kind: 'target', stepIndex: index, field });
  const clickLike = ['click', 'dblclick', 'rightClick', 'hover'].includes(step.action);
  const tests = useWorkspace((s) => s.project?.tests) ?? [];
  const selfId = useEditor((s) => s.draft?.id);

  return (
    <div className="space-y-3 rounded-md border bg-muted/30 p-3 text-sm" data-testid="step-form">
      <div className="grid grid-cols-[180px_1fr] items-end gap-3">
        <Field label="Action">
          <select
            className="h-8 w-full rounded-md border bg-background px-2 text-sm"
            value={step.action}
            onChange={(e) => {
              const action = e.target.value as StepAction;
              patch({
                action,
                ...(action === 'assert' && !step.assert ? { assert: { type: 'visible' } } : {}),
              });
            }}
          >
            {[...new Set(ACTIONS.map((a) => a.group))].map((g) => (
              <optgroup key={g} label={g}>
                {ACTIONS.filter((a) => a.group === g).map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </Field>
        <Field label="Description (optional, shown in logs and reports)">
          <Input
            className="h-8"
            value={step.description ?? ''}
            onChange={(e) => patch({ description: e.target.value || undefined })}
          />
        </Field>
      </div>

      {(step.action === 'setVariable' || step.action === 'evaluate') && (
        <Field
          label={`Store the result in variable${step.action === 'evaluate' ? ' (optional)' : ''}; use it later as {{name}}`}
          wide
        >
          <Input
            className="h-8 font-mono"
            placeholder="e.g. orderId"
            value={opts.variable ?? ''}
            onChange={(e) => setOpt({ variable: e.target.value.trim() || undefined })}
          />
        </Field>
      )}

      {step.action === 'runTest' && (
        <Field label="Test to run here (its steps are inlined; variables are shared)" wide>
          <select
            className="h-8 w-full rounded-md border bg-background px-2 text-sm"
            value={step.value ?? ''}
            onChange={(e) => patch({ value: e.target.value })}
          >
            <option value="">Choose a test…</option>
            {tests
              .filter((t) => t.id !== selfId)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id} · {t.title}
                </option>
              ))}
          </select>
        </Field>
      )}

      {showTarget && (
        <Field label={`Target${TARGET_REQUIRED.has(step.action) ? '' : ' (optional)'}`} wide>
          <LocatorField
            value={step.target}
            onChange={(target) => patch({ target })}
            onPick={() => pick('target')}
          />
        </Field>
      )}

      {step.target && (
        <details className="text-xs" open={!!step.fallbacks?.length}>
          <summary className="cursor-pointer text-muted-foreground">
            Fallback locators ({step.fallbacks?.length ?? 0}): tried if the target matches nothing
          </summary>
          <div className="mt-1.5 space-y-1.5">
            {(step.fallbacks ?? []).map((f, i) => (
              <div key={i} className="flex items-start gap-1">
                <div className="min-w-0 flex-1">
                  <LocatorField
                    compact
                    value={f}
                    onChange={(l) =>
                      patch({
                        fallbacks: (step.fallbacks ?? []).flatMap((x, j) =>
                          j === i ? (l ? [l] : []) : [x],
                        ),
                      })
                    }
                  />
                </div>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Remove fallback"
                  onClick={() =>
                    patch({ fallbacks: (step.fallbacks ?? []).filter((_, j) => j !== i) })
                  }
                >
                  <Trash2 />
                </Button>
              </div>
            ))}
            <div className="flex gap-1">
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  patch({ fallbacks: [...(step.fallbacks ?? []), { by: 'css', selector: '' }] })
                }
              >
                <Plus /> Add fallback
              </Button>
              <Button size="xs" variant="ghost" onClick={() => pick('fallback')}>
                Pick fallback
              </Button>
            </div>
          </div>
        </details>
      )}

      {VALUE_LABEL[step.action] && (
        <Field label={VALUE_LABEL[step.action] ?? 'Value'} wide>
          {MULTILINE.has(step.action) ? (
            <textarea
              className="min-h-20 w-full rounded-md border bg-background p-2 font-mono text-xs"
              value={step.value ?? ''}
              onChange={(e) => patch({ value: e.target.value })}
              spellCheck={false}
            />
          ) : (
            <Input
              className="h-8"
              value={step.value ?? ''}
              onChange={(e) => patch({ value: e.target.value })}
              type={step.action === 'wait' ? 'number' : 'text'}
            />
          )}
        </Field>
      )}

      {(step.action === 'assert' || assertion) && (
        <div className="space-y-2 rounded-md border border-sky-500/30 bg-sky-500/5 p-2">
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Assertion">
              <select
                className="h-8 rounded-md border bg-background px-2 text-sm"
                value={assertion?.type ?? 'visible'}
                onChange={(e) => setAssert({ type: e.target.value as AssertionType })}
              >
                <optgroup label="Element">
                  {ASSERTIONS.filter((a) => !a.page).map((a) => (
                    <option key={a.value} value={a.value}>
                      {a.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Page">
                  {ASSERTIONS.filter((a) => a.page).map((a) => (
                    <option key={a.value} value={a.value}>
                      {a.label}
                    </option>
                  ))}
                </optgroup>
              </select>
            </Field>
            {aDef?.needs === 'attribute' && (
              <Field label="Attribute">
                <Input
                  className="h-8 w-36"
                  value={assertion?.attribute ?? ''}
                  onChange={(e) => setAssert({ attribute: e.target.value })}
                />
              </Field>
            )}
            {(aDef?.needs === 'value' || aDef?.needs === 'attribute') && (
              <Field label="Expected">
                <Input
                  className="h-8 w-64"
                  value={assertion?.value ?? ''}
                  onChange={(e) => setAssert({ value: e.target.value })}
                />
              </Field>
            )}
            {aDef?.needs === 'count' && (
              <Field label="Count">
                <Input
                  className="h-8 w-20"
                  type="number"
                  min={0}
                  value={assertion?.count ?? ''}
                  onChange={(e) =>
                    setAssert({ count: e.target.value === '' ? undefined : Number(e.target.value) })
                  }
                />
              </Field>
            )}
            <label className="flex h-8 items-center gap-1 text-xs">
              <input
                type="checkbox"
                checked={assertion?.not ?? false}
                onChange={(e) => setAssert({ not: e.target.checked })}
              />{' '}
              not
            </label>
            {aDef?.needs === 'value' && (
              <label className="flex h-8 items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  checked={assertion?.ignoreCase ?? false}
                  onChange={(e) => setAssert({ ignoreCase: e.target.checked })}
                />{' '}
                ignore case
              </label>
            )}
            {step.action !== 'assert' && (
              <Button size="xs" variant="ghost" className="ml-auto" onClick={() => setAssert(null)}>
                Remove assertion
              </Button>
            )}
          </div>
          {!aDef?.page && (
            <Field
              label={`Assert on ${step.target ? 'a different element (optional; defaults to the step target)' : 'element'}`}
              wide
            >
              <LocatorField
                compact
                value={assertion?.target}
                onChange={(target) => setAssert({ target })}
                onPick={() => pick('assert')}
              />
            </Field>
          )}
        </div>
      )}
      {step.action !== 'assert' &&
        !assertion &&
        !['manual', 'runTest', 'setVariable'].includes(step.action) && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => setAssert({ type: step.target ? 'visible' : 'urlContains' })}
          >
            <Plus /> Add assertion after this step
          </Button>
        )}

      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">More options</summary>
        <div className="mt-2 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Field label="Timeout (ms)">
            <Input
              className="h-8"
              type="number"
              min={0}
              value={step.timeoutMs ?? ''}
              onChange={(e) =>
                patch({ timeoutMs: e.target.value === '' ? undefined : Number(e.target.value) })
              }
              placeholder="default"
            />
          </Field>
          {clickLike && (
            <Field label="Modifiers">
              <div className="flex h-8 items-center gap-2">
                {MODIFIERS.map((m) => (
                  <label key={m} className="flex items-center gap-0.5">
                    <input
                      type="checkbox"
                      checked={opts.modifiers?.includes(m) ?? false}
                      onChange={(e) => {
                        const set = new Set(opts.modifiers ?? []);
                        if (e.target.checked) set.add(m);
                        else set.delete(m);
                        setOpt({ modifiers: set.size ? [...set] : undefined });
                      }}
                    />
                    {m}
                  </label>
                ))}
              </div>
            </Field>
          )}
          {step.action === 'click' && (
            <Field label="Click count">
              <Input
                className="h-8"
                type="number"
                min={1}
                value={opts.clickCount ?? ''}
                onChange={(e) =>
                  setOpt({ clickCount: e.target.value === '' ? undefined : Number(e.target.value) })
                }
              />
            </Field>
          )}
          {step.action === 'type' && (
            <Field label="Delay between keys (ms)">
              <Input
                className="h-8"
                type="number"
                min={0}
                value={opts.delayMs ?? ''}
                onChange={(e) =>
                  setOpt({ delayMs: e.target.value === '' ? undefined : Number(e.target.value) })
                }
              />
            </Field>
          )}
          {step.action === 'waitFor' && (
            <Field label="State">
              <select
                className="h-8 w-full rounded-md border bg-background px-2"
                value={opts.state ?? 'visible'}
                onChange={(e) => setOpt({ state: e.target.value as StepOptions['state'] })}
              >
                {['visible', 'hidden', 'attached', 'detached'].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </Field>
          )}
          {(step.action === 'waitForLoadState' || step.action === 'navigate') && (
            <Field label="Wait until">
              <select
                className="h-8 w-full rounded-md border bg-background px-2"
                value={opts.loadState ?? 'load'}
                onChange={(e) => setOpt({ loadState: e.target.value as StepOptions['loadState'] })}
              >
                {['load', 'domcontentloaded', 'networkidle'].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </Field>
          )}
          {(clickLike || ['fill', 'check', 'uncheck'].includes(step.action)) && (
            <label className="flex items-end gap-1 pb-2">
              <input
                type="checkbox"
                checked={opts.force ?? false}
                onChange={(e) => setOpt({ force: e.target.checked })}
              />{' '}
              force (skip checks)
            </label>
          )}
          <label className="flex items-end gap-1 pb-2">
            <input
              type="checkbox"
              checked={step.screenshot ?? false}
              onChange={(e) => patch({ screenshot: e.target.checked || undefined })}
            />{' '}
            screenshot after
          </label>
          <Field label="Expected result (for reports / manual runs)" wide>
            <Input
              className="h-8"
              value={step.expected ?? ''}
              onChange={(e) => patch({ expected: e.target.value || undefined })}
            />
          </Field>
          <Field label="Step id">
            <Input
              className="h-8 font-mono"
              value={step.id}
              onChange={(e) => patch({ id: e.target.value.replace(/\s+/g, '-') })}
            />
          </Field>
        </div>
      </details>
    </div>
  );
}
