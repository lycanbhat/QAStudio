import type { ReactNode } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type {
  A11yImpact,
  ApiAuth,
  ApiRequest,
  Assertion,
  AssertionType,
  HttpMethod,
  PerfBudget,
  Region,
  Step,
  StepAction,
  StepOptions,
} from '@qastudio/protocol';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LocatorField } from './LocatorField';
import { SelectorsInfo } from './SelectorsInfo';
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
  callApi: 'Request URL (relative to base URL, or absolute)',
  a11yScan: 'CSS selector to scope scan (optional; default whole page)',
};
const MULTILINE = new Set<StepAction>(['evaluate', 'playwright']);

const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

function formatPairs(map: Record<string, string> | undefined, sep: string): string {
  if (!map) return '';
  return Object.entries(map)
    .map(([k, v]) => `${k}${sep} ${v}`)
    .join('\n');
}

function parsePairs(text: string, sep: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const idx = line.indexOf(sep);
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + sep.length).trim();
    if (k) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

function formatRegions(regions: Region[] | undefined): string {
  if (!regions?.length) return '';
  return regions.map((r) => `${r.x}, ${r.y}, ${r.width}, ${r.height}`).join('\n');
}

function parseRegions(text: string): Region[] | undefined {
  const out: Region[] = [];
  for (const line of text.split('\n')) {
    const nums = line
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => !Number.isNaN(n));
    const [x, y, width, height] = nums;
    if (
      x !== undefined &&
      y !== undefined &&
      width !== undefined &&
      height !== undefined &&
      width > 0 &&
      height > 0
    ) {
      out.push({ x, y, width, height });
    }
  }
  return out.length ? out : undefined;
}

const ASSERTIONS: {
  value: AssertionType;
  label: string;
  needs: 'none' | 'value' | 'attribute' | 'count' | 'visual';
  group: 'element' | 'page' | 'api' | 'visual';
}[] = [
  { value: 'visible', label: 'is visible', needs: 'none', group: 'element' },
  { value: 'hidden', label: 'is hidden', needs: 'none', group: 'element' },
  { value: 'enabled', label: 'is enabled', needs: 'none', group: 'element' },
  { value: 'disabled', label: 'is disabled', needs: 'none', group: 'element' },
  { value: 'checked', label: 'is checked', needs: 'none', group: 'element' },
  { value: 'unchecked', label: 'is unchecked', needs: 'none', group: 'element' },
  { value: 'editable', label: 'is editable', needs: 'none', group: 'element' },
  { value: 'focused', label: 'is focused', needs: 'none', group: 'element' },
  { value: 'textEquals', label: 'text equals', needs: 'value', group: 'element' },
  { value: 'textContains', label: 'text contains', needs: 'value', group: 'element' },
  { value: 'textMatches', label: 'text matches /regex/', needs: 'value', group: 'element' },
  { value: 'valueEquals', label: 'value equals', needs: 'value', group: 'element' },
  { value: 'attributeEquals', label: 'attribute equals', needs: 'attribute', group: 'element' },
  { value: 'attributeContains', label: 'attribute contains', needs: 'attribute', group: 'element' },
  { value: 'count', label: 'count is', needs: 'count', group: 'element' },
  { value: 'urlEquals', label: 'URL equals', needs: 'value', group: 'page' },
  { value: 'urlContains', label: 'URL contains', needs: 'value', group: 'page' },
  { value: 'urlMatches', label: 'URL matches /regex/', needs: 'value', group: 'page' },
  { value: 'titleEquals', label: 'title equals', needs: 'value', group: 'page' },
  { value: 'titleContains', label: 'title contains', needs: 'value', group: 'page' },
  {
    value: 'screenshotMatch',
    label: 'matches baseline screenshot',
    needs: 'visual',
    group: 'visual',
  },
  { value: 'apiStatus', label: 'API status is', needs: 'value', group: 'api' },
  { value: 'apiBodyContains', label: 'API body contains', needs: 'value', group: 'api' },
  { value: 'apiJsonPath', label: 'API JSON path equals', needs: 'attribute', group: 'api' },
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
            frame={step.frame}
            onChange={(target) => patch({ target })}
            onPick={() => pick('target')}
          />
          <FrameField frame={step.frame} onChange={(frame) => patch({ frame })} />
          {step.target && <SelectorsInfo locator={step.target} frame={step.frame} />}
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
                    frame={step.frame}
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

      {step.action === 'callApi' && (
        <div className="grid grid-cols-1 gap-2 rounded-md border bg-muted/20 p-2 md:grid-cols-3">
          <Field label="HTTP method">
            <select
              className="h-8 w-full rounded-md border bg-background px-2 font-mono text-xs"
              value={opts.api?.method ?? 'GET'}
              onChange={(e) =>
                setOpt({
                  api: { ...(opts.api ?? { method: 'GET' }), method: e.target.value as HttpMethod },
                })
              }
            >
              {HTTP_METHODS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Auth">
            <select
              className="h-8 w-full rounded-md border bg-background px-2 text-xs"
              value={opts.api?.auth?.type ?? 'none'}
              onChange={(e) => {
                const t = e.target.value as ApiAuth['type'];
                const curApi: ApiRequest = opts.api ?? { method: 'GET' };
                setOpt({
                  api: {
                    ...curApi,
                    auth: t === 'none' ? undefined : { ...(curApi.auth ?? {}), type: t },
                  },
                });
              }}
            >
              <option value="none">None</option>
              <option value="bearer">Bearer</option>
              <option value="basic">Basic</option>
              <option value="apiKey">API key</option>
            </select>
          </Field>
          {opts.api?.auth && opts.api.auth.type !== 'none' && (
            <Field label={opts.api.auth.type === 'basic' ? 'Username' : 'Token / Key'}>
              <Input
                className="h-8 font-mono text-xs"
                value={
                  opts.api.auth.type === 'basic'
                    ? (opts.api.auth.username ?? '')
                    : (opts.api.auth.token ?? '')
                }
                onChange={(e) => {
                  const curApi: ApiRequest = opts.api ?? { method: 'GET' };
                  const auth = curApi.auth ?? { type: 'bearer' };
                  setOpt({
                    api: {
                      ...curApi,
                      auth:
                        auth.type === 'basic'
                          ? { ...auth, username: e.target.value }
                          : { ...auth, token: e.target.value },
                    },
                  });
                }}
              />
            </Field>
          )}
          {opts.api?.auth?.type === 'basic' && (
            <Field label="Password">
              <Input
                className="h-8 font-mono text-xs"
                value={opts.api.auth.password ?? ''}
                onChange={(e) => {
                  const curApi: ApiRequest = opts.api ?? { method: 'GET' };
                  setOpt({
                    api: {
                      ...curApi,
                      auth: { ...(curApi.auth ?? { type: 'basic' }), password: e.target.value },
                    },
                  });
                }}
              />
            </Field>
          )}
          {opts.api?.auth?.type === 'apiKey' && (
            <Field label="Header name">
              <Input
                className="h-8 font-mono text-xs"
                placeholder="x-api-key"
                value={opts.api.auth.headerName ?? ''}
                onChange={(e) => {
                  const curApi: ApiRequest = opts.api ?? { method: 'GET' };
                  setOpt({
                    api: {
                      ...curApi,
                      auth: { ...(curApi.auth ?? { type: 'apiKey' }), headerName: e.target.value },
                    },
                  });
                }}
              />
            </Field>
          )}
          <Field label="Headers (Key: value)" wide>
            <textarea
              className="h-16 w-full rounded-md border bg-background p-1.5 font-mono text-[11px]"
              value={formatPairs(opts.api?.headers, ':')}
              onChange={(e) =>
                setOpt({
                  api: {
                    ...(opts.api ?? { method: 'GET' }),
                    headers: parsePairs(e.target.value, ':'),
                  },
                })
              }
              spellCheck={false}
            />
          </Field>
          <Field label="Body">
            <textarea
              className="h-16 w-full rounded-md border bg-background p-1.5 font-mono text-[11px]"
              value={opts.api?.body ?? ''}
              onChange={(e) =>
                setOpt({
                  api: { ...(opts.api ?? { method: 'GET' }), body: e.target.value || undefined },
                })
              }
              spellCheck={false}
            />
          </Field>
          <Field label="Extract JSON -> var (var = $.path per line)">
            <textarea
              className="h-16 w-full rounded-md border bg-background p-1.5 font-mono text-[11px]"
              value={formatPairs(opts.api?.extract, ' =')}
              onChange={(e) =>
                setOpt({
                  api: {
                    ...(opts.api ?? { method: 'GET' }),
                    extract: parsePairs(e.target.value, '='),
                  },
                })
              }
              spellCheck={false}
            />
          </Field>
        </div>
      )}

      {step.action === 'a11yScan' && (
        <Field label="Fail on impact">
          <select
            className="h-8 rounded-md border bg-background px-2 text-xs"
            value={opts.a11yImpact ?? 'serious'}
            onChange={(e) => setOpt({ a11yImpact: e.target.value as A11yImpact })}
          >
            <option value="minor">minor (all violations fail)</option>
            <option value="moderate">moderate+</option>
            <option value="serious">serious+</option>
            <option value="critical">critical only</option>
          </select>
        </Field>
      )}

      {step.action === 'perfCheck' && (
        <div className="grid grid-cols-2 gap-2 rounded-md border bg-muted/20 p-2 md:grid-cols-4">
          {(
            [
              ['lcpMs', 'Max LCP (ms)'],
              ['cls', 'Max CLS'],
              ['ttfbMs', 'Max TTFB (ms)'],
              ['loadMs', 'Max Load (ms)'],
            ] as const
          ).map(([k, lbl]) => (
            <Field key={k} label={lbl}>
              <Input
                className="h-8 font-mono text-xs"
                type="number"
                step={k === 'cls' ? '0.01' : '50'}
                min={0}
                value={opts.perfBudget?.[k] ?? ''}
                onChange={(e) => {
                  const nextVal = e.target.value === '' ? undefined : Number(e.target.value);
                  const cur: PerfBudget = { ...(opts.perfBudget ?? {}), [k]: nextVal };
                  const clean = Object.fromEntries(
                    Object.entries(cur).filter(([, v]) => v !== undefined),
                  ) as PerfBudget;
                  setOpt({ perfBudget: Object.keys(clean).length ? clean : undefined });
                }}
              />
            </Field>
          ))}
        </div>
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
                  {ASSERTIONS.filter((a) => a.group === 'element').map((a) => (
                    <option key={a.value} value={a.value}>
                      {a.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Page">
                  {ASSERTIONS.filter((a) => a.group === 'page').map((a) => (
                    <option key={a.value} value={a.value}>
                      {a.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Visual">
                  {ASSERTIONS.filter((a) => a.group === 'visual').map((a) => (
                    <option key={a.value} value={a.value}>
                      {a.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="API">
                  {ASSERTIONS.filter((a) => a.group === 'api').map((a) => (
                    <option key={a.value} value={a.value}>
                      {a.label}
                    </option>
                  ))}
                </optgroup>
              </select>
            </Field>
            {aDef?.needs === 'attribute' && (
              <Field label={aDef.group === 'api' ? 'JSON path' : 'Attribute'}>
                <Input
                  className="h-8 w-40 font-mono"
                  placeholder={aDef.group === 'api' ? '$.user.id' : ''}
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
            {aDef?.needs === 'visual' && (
              <>
                <Field label="Baseline name">
                  <Input
                    className="h-8 w-40 font-mono"
                    placeholder={step.id}
                    value={assertion?.baseline ?? ''}
                    onChange={(e) => setAssert({ baseline: e.target.value })}
                  />
                </Field>
                <Field label="Threshold (%)">
                  <Input
                    className="h-8 w-24"
                    type="number"
                    step="0.1"
                    min={0}
                    max={100}
                    placeholder="0.1"
                    value={assertion?.threshold ?? ''}
                    onChange={(e) =>
                      setAssert({
                        threshold: e.target.value === '' ? undefined : Number(e.target.value),
                      })
                    }
                  />
                </Field>
                <label className="flex h-8 items-center gap-1 text-xs">
                  <input
                    type="checkbox"
                    checked={assertion?.fullPage ?? false}
                    onChange={(e) => setAssert({ fullPage: e.target.checked })}
                  />{' '}
                  full page
                </label>
              </>
            )}
            {aDef?.needs !== 'visual' && (
              <label className="flex h-8 items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  checked={assertion?.not ?? false}
                  onChange={(e) => setAssert({ not: e.target.checked })}
                />{' '}
                not
              </label>
            )}
            {aDef?.needs === 'value' && aDef.group !== 'api' && (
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
          {aDef?.needs === 'visual' && (
            <Field label="Ignore regions (x, y, width, height per line)" wide>
              <textarea
                className="h-14 w-full rounded-md border bg-background p-1.5 font-mono text-[11px]"
                placeholder="0, 0, 120, 40"
                value={formatRegions(assertion?.ignoreRegions)}
                onChange={(e) => setAssert({ ignoreRegions: parseRegions(e.target.value) })}
                spellCheck={false}
              />
            </Field>
          )}
          {(aDef?.group === 'element' || aDef?.group === 'visual') && (
            <Field
              label={`Assert on ${step.target ? 'a different element (optional; defaults to the step target)' : aDef?.group === 'visual' ? 'element (optional; blank captures page)' : 'element'}`}
              wide
            >
              <LocatorField
                compact
                frame={step.frame}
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
        !['manual', 'runTest', 'setVariable', 'a11yScan', 'perfCheck'].includes(step.action) && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() =>
              setAssert({
                type:
                  step.action === 'callApi' ? 'apiStatus' : step.target ? 'visible' : 'urlContains',
              })
            }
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

/**
 * The iframes a step's target is inside, outermost first. Recording fills this in;
 * here it can be added or adjusted by hand.
 */
function FrameField({
  frame,
  onChange,
}: {
  frame: string[] | undefined;
  onChange: (frame: string[] | undefined) => void;
}) {
  const list = frame ?? [];
  const set = (next: string[]) => onChange(next.length ? next : undefined);
  if (!list.length) {
    return (
      <Button
        size="xs"
        variant="ghost"
        className="mt-1 text-muted-foreground"
        onClick={() => set(['iframe'])}
      >
        <Plus /> Target is inside an iframe
      </Button>
    );
  }
  return (
    <div className="mt-1.5 space-y-1 text-xs" data-testid="frame-field">
      <div className="text-muted-foreground">
        Inside iframe{list.length > 1 ? 's (outermost first)' : ''}: CSS selector of the
        &lt;iframe&gt; element
      </div>
      {list.map((sel, i) => (
        <div key={i} className="flex items-center gap-1">
          {i > 0 && <span className="text-muted-foreground">›</span>}
          <Input
            className="h-7 min-w-0 flex-1 font-mono text-xs"
            value={sel}
            placeholder="#payment, iframe[name=card]"
            aria-label={`Iframe ${i + 1} selector`}
            onChange={(e) => set(list.map((x, j) => (j === i ? e.target.value : x)))}
          />
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Remove iframe"
            onClick={() => set(list.filter((_, j) => j !== i))}
          >
            <Trash2 />
          </Button>
        </div>
      ))}
      <Button size="xs" variant="ghost" onClick={() => set([...list, 'iframe'])}>
        <Plus /> Nested iframe
      </Button>
    </div>
  );
}
