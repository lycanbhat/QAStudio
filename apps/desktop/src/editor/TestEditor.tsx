import { useState, type DragEvent } from 'react';
import {
  AlertCircle,
  ClipboardCheck,
  History,
  Copy,
  Crosshair,
  FileDown,
  GripVertical,
  Bug,
  ClipboardCopy,
  FileText,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Undo2,
  Trash2,
} from 'lucide-react';
import type { StepAction, TestCase } from '@qastudio/protocol';
import { stepLabel } from '@qastudio/codegen';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useWorkspace } from '@/stores/workspace';
import { useManual } from '@/manual/store';
import { startManualRun } from '@/manual/actions';
import { openHistory } from '@/manage/historyStore';
import { useDebug } from '@/debug/store';
import { useEvidence } from '@/evidence/store';
import { debugCommand, log, startRun } from '@/run/actions';
import { useApp } from '@/stores/app';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { cn } from '@/lib/utils';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from '@/components/ui/menu';
import { openTestDoc } from '@/manage/testDocStore';
import { copySteps, type CopyFormat } from './copySteps';
import { CODE_FORMATS, exportSpec, revertDraft, saveDraft, type CodeFormat } from './actions';
import { usePicker } from './picker';
import { StepForm } from './StepForm';
import { ACTIONS } from './actionList';
import { useEditor } from './store';

const list = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

function Meta() {
  const draft = useEditor((s) => s.draft);
  const edit = useEditor((s) => s.edit);
  if (!draft) return null;
  return (
    <details className="border-b px-3 py-2 text-xs">
      <summary className="cursor-pointer text-muted-foreground">
        Details: priority, tags, requirements, description, variables, data
      </summary>
      <div className="mt-2 grid grid-cols-2 gap-3 md:grid-cols-4">
        <label className="block">
          <span className="mb-0.5 block text-[11px] text-muted-foreground">Priority</span>
          <select
            className="h-8 w-full rounded-md border bg-background px-2"
            value={draft.priority ?? ''}
            onChange={(e) =>
              edit((t) => ({
                ...t,
                priority: (e.target.value || undefined) as TestCase['priority'],
              }))
            }
          >
            <option value="">—</option>
            {['low', 'medium', 'high', 'critical'].map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-0.5 block text-[11px] text-muted-foreground">Type</span>
          <select
            className="h-8 w-full rounded-md border bg-background px-2"
            value={draft.type ?? 'automated'}
            onChange={(e) => edit((t) => ({ ...t, type: e.target.value as TestCase['type'] }))}
          >
            {['automated', 'hybrid', 'manual'].map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-0.5 block text-[11px] text-muted-foreground">
            Tags (comma separated)
          </span>
          <Input
            className="h-8"
            defaultValue={(draft.tags ?? []).join(', ')}
            onBlur={(e) => edit((t) => ({ ...t, tags: list(e.target.value) }))}
          />
        </label>
        <label className="block">
          <span className="mb-0.5 block text-[11px] text-muted-foreground">
            Requirements (comma separated)
          </span>
          <Input
            className="h-8"
            defaultValue={(draft.requirements ?? []).join(', ')}
            onBlur={(e) => edit((t) => ({ ...t, requirements: list(e.target.value) }))}
          />
        </label>
        <label className="col-span-full block">
          <span className="mb-0.5 block text-[11px] text-muted-foreground">Description</span>
          <textarea
            className="min-h-12 w-full rounded-md border bg-background p-2"
            value={draft.description ?? ''}
            onChange={(e) => edit((t) => ({ ...t, description: e.target.value || undefined }))}
          />
        </label>
        <label className="col-span-full block">
          <span className="mb-0.5 block text-[11px] text-muted-foreground">Preconditions</span>
          <Input
            className="h-8"
            value={draft.preconditions ?? ''}
            onChange={(e) => edit((t) => ({ ...t, preconditions: e.target.value || undefined }))}
          />
        </label>
        <label className="block">
          <span className="mb-0.5 block text-[11px] text-muted-foreground">Owner</span>
          <Input
            className="h-8"
            value={draft.owner ?? ''}
            onChange={(e) => edit((t) => ({ ...t, owner: e.target.value || undefined }))}
          />
        </label>
        <label className="block">
          <span className="mb-0.5 block text-[11px] text-muted-foreground">TestRail case</span>
          <Input
            className="h-8 font-mono"
            placeholder="e.g. C123 (set when sent)"
            value={draft.testrailCase ? `C${draft.testrailCase}` : ''}
            onChange={(e) => {
              const n = Number(e.target.value.trim().replace(/^c/i, ''));
              edit((t) => ({ ...t, testrailCase: Number.isInteger(n) && n > 0 ? n : undefined }));
            }}
          />
        </label>
        <label className="flex items-end gap-1.5 pb-2 text-xs">
          <input
            type="checkbox"
            checked={draft.archived ?? false}
            onChange={(e) => edit((t) => ({ ...t, archived: e.target.checked || undefined }))}
          />
          Archived (hidden, never run)
        </label>
        <CustomFields />
        <TestData />
      </div>
    </details>
  );
}

/** Test-scope variables and the data source for data-driven runs. */
function TestData() {
  const draft = useEditor((s) => s.draft);
  const edit = useEditor((s) => s.edit);
  const root = useWorkspace((s) => s.project?.root ?? '');
  const authProfiles = useEvidence((s) => s.authProfiles);
  if (!draft) return null;
  const vars = Object.entries(draft.variables ?? {});
  const setVars = (pairs: [string, string][]) =>
    edit((t) => ({ ...t, variables: pairs.length ? Object.fromEntries(pairs) : undefined }));
  const data = draft.data;
  const mode = data?.file !== undefined ? 'file' : data?.rows !== undefined ? 'rows' : 'none';
  const rowsText = data?.rows ? JSON.stringify(data.rows, null, 1) : '';
  const browse = async () => {
    const picked = await openDialog({
      defaultPath: root || undefined,
      filters: [{ name: 'Data', extensions: ['csv', 'xlsx', 'json'] }],
    });
    if (typeof picked !== 'string') return;
    const rel =
      root && picked.startsWith(root) ? picked.slice(root.length).replace(/^[/\\]+/, '') : picked;
    edit((t) => ({ ...t, data: { file: rel } }));
  };
  return (
    <>
      <div className="col-span-full">
        <span className="mb-0.5 block text-[11px] text-muted-foreground">
          Test variables (use as {'{{name}}'} in any step; override project and environment values)
        </span>
        {vars.map(([k, v], i) => (
          <div key={i} className="mb-1 flex gap-1">
            <Input
              className="h-7 w-40 font-mono"
              value={k}
              placeholder="name"
              onChange={(e) => setVars(vars.map((p, j) => (j === i ? [e.target.value, p[1]] : p)))}
            />
            <Input
              className="h-7 flex-1 font-mono"
              value={v}
              placeholder="value"
              onChange={(e) => setVars(vars.map((p, j) => (j === i ? [p[0], e.target.value] : p)))}
            />
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Remove variable"
              onClick={() => setVars(vars.filter((_, j) => j !== i))}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
        <Button
          size="xs"
          variant="ghost"
          onClick={() => setVars([...vars, [`var${vars.length + 1}`, '']])}
        >
          <Plus /> Add variable
        </Button>
      </div>
      <div className="col-span-full">
        <span className="mb-0.5 block text-[11px] text-muted-foreground">
          Data-driven: run once per row; columns become variables
        </span>
        <div className="flex items-center gap-2">
          <select
            className="h-8 rounded-md border bg-background px-2"
            value={mode}
            onChange={(e) =>
              edit((t) => ({
                ...t,
                data:
                  e.target.value === 'file'
                    ? { file: '' }
                    : e.target.value === 'rows'
                      ? { rows: [{}] }
                      : undefined,
              }))
            }
            aria-label="Data source"
          >
            <option value="none">No data (run once)</option>
            <option value="file">CSV / XLSX / JSON file</option>
            <option value="rows">Inline rows</option>
          </select>
          {mode === 'file' && (
            <>
              <Input
                className="h-8 flex-1 font-mono"
                placeholder="data/users.csv (relative to the project)"
                value={data?.file ?? ''}
                onChange={(e) => edit((t) => ({ ...t, data: { file: e.target.value } }))}
              />
              <Button size="xs" variant="outline" onClick={() => void browse()}>
                Browse…
              </Button>
            </>
          )}
        </div>
        {mode === 'rows' && (
          <textarea
            key={draft.id}
            className="mt-1 min-h-20 w-full rounded-md border bg-background p-2 font-mono"
            defaultValue={rowsText}
            spellCheck={false}
            placeholder='[{"email": "a@example.com", "role": "admin"}]'
            onBlur={(e) => {
              try {
                const rows = JSON.parse(e.target.value) as unknown;
                if (!Array.isArray(rows)) throw new Error('not a list');
                const clean = rows.map((r) =>
                  Object.fromEntries(
                    Object.entries((r ?? {}) as Record<string, unknown>).map(([k, v]) => [
                      k,
                      typeof v === 'string' ? v : JSON.stringify(v),
                    ]),
                  ),
                );
                edit((t) => ({ ...t, data: { rows: clean } }));
              } catch {
                useApp.getState().addLog({
                  level: 'warn',
                  message: 'Inline rows must be a JSON list of objects',
                  timestamp: Date.now(),
                  source: 'app',
                });
              }
            }}
          />
        )}
      </div>
      <label className="block">
        <span className="mb-0.5 block text-[11px] text-muted-foreground">
          Use auth state (load signed-in profile)
        </span>
        <Input
          className="h-8 font-mono"
          list="qas-auth-profiles"
          placeholder="e.g. admin"
          value={draft.useAuth ?? ''}
          onChange={(e) => edit((t) => ({ ...t, useAuth: e.target.value || undefined }))}
        />
        <datalist id="qas-auth-profiles">
          {authProfiles.map((p) => (
            <option key={p} value={p} />
          ))}
        </datalist>
      </label>
      <label className="block">
        <span className="mb-0.5 block text-[11px] text-muted-foreground">
          Save auth state on pass
        </span>
        <Input
          className="h-8 font-mono"
          placeholder="e.g. admin"
          value={draft.saveAuth ?? ''}
          onChange={(e) => edit((t) => ({ ...t, saveAuth: e.target.value || undefined }))}
        />
      </label>
    </>
  );
}

/** Inputs for the custom fields declared in qastudio.yaml. */
function CustomFields() {
  const draft = useEditor((s) => s.draft);
  const edit = useEditor((s) => s.edit);
  const defs = useWorkspace((s) => s.project?.customFields) ?? [];
  if (!draft || !defs.length) return null;
  const set = (key: string, value: string | number | boolean | undefined) =>
    edit((t) => {
      const entries = Object.entries({ ...(t.custom ?? {}), [key]: value }).filter(
        (e): e is [string, string | number | boolean] => e[1] !== undefined && e[1] !== '',
      );
      return { ...t, custom: entries.length ? Object.fromEntries(entries) : undefined };
    });
  return (
    <>
      {defs.map((d) => {
        const v = draft.custom?.[d.key];
        return (
          <label key={d.key} className="block">
            <span className="mb-0.5 block text-[11px] text-muted-foreground">{d.label}</span>
            {d.kind === 'boolean' ? (
              <input
                type="checkbox"
                checked={v === true}
                onChange={(e) => set(d.key, e.target.checked || undefined)}
              />
            ) : d.kind === 'select' ? (
              <select
                className="h-8 w-full rounded-md border bg-background px-2"
                value={typeof v === 'string' ? v : ''}
                onChange={(e) => set(d.key, e.target.value || undefined)}
              >
                <option value="">—</option>
                {d.options.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            ) : (
              <Input
                className="h-8"
                type={d.kind === 'number' ? 'number' : 'text'}
                value={v === undefined ? '' : String(v)}
                onChange={(e) =>
                  set(
                    d.key,
                    d.kind === 'number'
                      ? e.target.value === ''
                        ? undefined
                        : Number(e.target.value)
                      : e.target.value,
                  )
                }
              />
            )}
          </label>
        );
      })}
    </>
  );
}

function AddStepBar() {
  const [action, setAction] = useState<StepAction>('click');
  const recording = useEditor((s) => s.recording);
  const previewOpen = useWorkspace((s) => s.project !== null);
  const insert = () => {
    const defaults: Partial<Record<StepAction, object>> = {
      navigate: { value: '/' },
      assert: { assert: { type: 'visible' } },
      wait: { value: '500' },
      press: { value: 'Enter' },
    };
    useEditor.getState().insertStep({ action, ...(defaults[action] ?? {}) });
  };
  return (
    <div className="flex items-center gap-1.5 border-t px-3 py-1.5">
      <select
        className="h-7 rounded-md border bg-background px-1.5 text-xs"
        value={action}
        onChange={(e) => setAction(e.target.value as StepAction)}
        aria-label="New step action"
      >
        {ACTIONS.map((a) => (
          <option key={a.value} value={a.value}>
            {a.label}
          </option>
        ))}
      </select>
      <Button size="xs" variant="secondary" onClick={insert}>
        <Plus /> Add step
      </Button>
      <Button
        size="xs"
        variant="outline"
        disabled={!previewOpen}
        onClick={() => usePicker.getState().start({ kind: 'add' })}
        title="Pick an element in the preview and choose what to do with it"
      >
        <Crosshair /> Add from page
      </Button>
      {recording && (
        <span className="ml-auto text-xs text-red-600">● Recording: interact with the preview</span>
      )}
    </div>
  );
}

export function TestEditor() {
  const draft = useEditor((s) => s.draft);
  const testId = useEditor((s) => s.testId);
  const path = useEditor((s) => s.path);
  const dirty = useEditor((s) => s.dirty);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const errors = useEditor((s) => s.errors);
  const saving = useEditor((s) => s.saving);
  const selected = useEditor((s) => s.selected);
  const recordedIds = useEditor((s) => s.recordedIds);
  const manualActive = useManual((s) => s.session);
  const git = useWorkspace((s) => s.project?.git ?? false);
  const runActive = useWorkspace((s) => s.runActive);
  const debugging = useWorkspace((s) => s.debugging);
  const engineReady = useApp(
    (s) => s.sidecar?.state === 'ready' || s.sidecar?.state === 'degraded',
  );
  const recording = useEditor((s) => s.recording);
  const recovery = useEditor((s) => s.recovery);
  const breakpoints = useDebug((s) => (testId ? s.breakpoints[testId] : undefined)) ?? [];
  const canDebug = engineReady && !runActive && !recording && !manualActive && errors.length === 0;
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);

  if (!draft || !testId)
    return (
      <p className="p-3 text-sm text-muted-foreground">
        Select a test to edit it, or create one with + in the tree.
      </p>
    );
  const ed = useEditor.getState();

  const onDrop = (e: DragEvent, i: number) => {
    e.preventDefault();
    if (dragFrom !== null && dragFrom !== i) ed.moveStep(dragFrom, i);
    setDragFrom(null);
    setDropAt(null);
  };

  return (
    <div className="flex h-full flex-col" data-testid="test-editor">
      <div className="flex items-center gap-2 border-b px-3 py-1.5">
        <Input
          className="h-8 max-w-md min-w-40 flex-1 font-medium"
          value={draft.title}
          onChange={(e) => ed.edit((t) => ({ ...t, title: e.target.value }))}
          aria-label="Test title"
        />
        <Badge variant="outline" className="font-mono text-[10px]">
          {draft.id}
        </Badge>
        <span className="hidden truncate font-mono text-[10px] text-muted-foreground lg:inline">
          {path}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {dirty && (
            <span className="text-[11px] text-amber-600" title="Unsaved changes">
              ● unsaved
            </span>
          )}
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={!canUndo}
            onClick={() => useEditor.getState().undo()}
            title="Undo (⌘/Ctrl+Z)"
            aria-label="Undo"
          >
            <Undo2 />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={!canRedo}
            onClick={() => useEditor.getState().redo()}
            title="Redo (⇧⌘Z / Ctrl+Y)"
            aria-label="Redo"
          >
            <Redo2 />
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={!dirty}
            onClick={() => void revertDraft()}
            title="Discard changes"
          >
            <RotateCcw /> Revert
          </Button>
          <Button
            size="xs"
            disabled={!dirty || errors.length > 0 || saving}
            onClick={() => void saveDraft()}
            title="Save (⌘/Ctrl+S)"
          >
            <Save /> {saving ? 'Saving…' : 'Save'}
          </Button>
          <Menu>
            <MenuTrigger asChild>
              <Button size="xs" variant="outline" title="Copy the steps to paste elsewhere">
                <ClipboardCopy /> Copy steps
              </Button>
            </MenuTrigger>
            <MenuContent>
              <MenuLabel>Copy {draft.steps.length} steps as</MenuLabel>
              {(
                [
                  ['text', 'Text (numbered list)'],
                  ['table', 'Table (paste into Excel, Sheets, Jira)'],
                  ['markdown', 'Markdown table'],
                  ['gherkin', 'Gherkin (Given / When / Then)'],
                ] as [CopyFormat, string][]
              ).map(([f, label]) => (
                <MenuItem
                  key={f}
                  onSelect={() =>
                    void navigator.clipboard
                      .writeText(copySteps(draft, f))
                      .then(() => log('info', `Copied ${draft.steps.length} steps (${f})`))
                      .catch((e: unknown) => log('error', `Copy failed: ${String(e)}`))
                  }
                >
                  {label}
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
          <Button
            size="xs"
            variant="outline"
            onClick={() => openTestDoc({ ids: [testId] })}
            title="Test case document (Word, PDF, Excel) with steps, results and screenshots"
          >
            <FileText /> Document
          </Button>
          <Menu>
            <MenuTrigger asChild>
              <Button size="xs" variant="outline" title="Export this test as code">
                <FileDown /> Export
              </Button>
            </MenuTrigger>
            <MenuContent>
              <MenuLabel>Export as</MenuLabel>
              {(Object.keys(CODE_FORMATS) as CodeFormat[]).map((f) => (
                <MenuItem
                  key={f}
                  onSelect={() =>
                    void exportSpec([testId], draft.title.replace(/[^\w-]+/g, '-').toLowerCase(), f)
                  }
                >
                  {CODE_FORMATS[f].label}…
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
          <Button
            size="xs"
            variant="outline"
            disabled={!canDebug}
            onClick={() => void startRun({ debug: { testId } })}
            title="Run in the preview with breakpoints; pauses on failure so you can fix and retry the step"
            data-testid="debug-button"
          >
            <Bug /> Debug
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={!!manualActive}
            onClick={() => void startManualRun(testId)}
            title="Execute step by step, judging each step"
          >
            <ClipboardCheck /> Run manually
          </Button>
          {git && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => openHistory(testId)}
              title="Git history of this test"
            >
              <History />
            </Button>
          )}
        </div>
      </div>
      {recovery && (
        <div className="flex items-center gap-2 border-b bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-200">
          <AlertCircle className="size-3.5 shrink-0" />
          <span>Unsaved changes from an earlier session are available.</span>
          <Button size="xs" variant="outline" onClick={() => ed.restoreRecovery()}>
            Restore
          </Button>
          <Button size="xs" variant="ghost" onClick={() => ed.dismissRecovery()}>
            Discard
          </Button>
        </div>
      )}
      {errors.length > 0 && (
        <div className="flex items-start gap-2 border-b bg-red-500/5 px-3 py-1.5 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
          <span>{errors.slice(0, 3).join(' · ')}</span>
        </div>
      )}
      <Meta />
      <ol className="min-h-0 flex-1 overflow-auto px-2 py-1" aria-label="Steps">
        {draft.steps.length === 0 && (
          <li className="p-3 text-sm text-muted-foreground">
            No steps yet. Press Record and use the page, or add steps below.
          </li>
        )}
        {draft.steps.map((s, i) => (
          <li
            key={`${s.id}-${i}`}
            ref={selected === i ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
            onDragOver={(e) => {
              e.preventDefault();
              setDropAt(i);
            }}
            onDrop={(e) => onDrop(e, i)}
            className={cn(dropAt === i && dragFrom !== null && 'border-t-2 border-sky-500')}
          >
            <div
              className={cn(
                'group flex items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-accent/60',
                selected === i && 'bg-accent',
                recordedIds.includes(s.id) && 'border-l-2 border-red-500',
              )}
              onClick={() => ed.select(selected === i ? null : i)}
              data-testid={`edit-step-${i}`}
            >
              <span
                draggable
                onDragStart={() => setDragFrom(i)}
                onDragEnd={() => {
                  setDragFrom(null);
                  setDropAt(null);
                }}
                className="cursor-grab text-muted-foreground opacity-40 group-hover:opacity-100"
                aria-label="Drag to reorder"
              >
                <GripVertical className="size-3.5" />
              </span>
              <button
                className={cn(
                  'size-2.5 shrink-0 rounded-full border',
                  breakpoints.includes(s.id)
                    ? 'border-red-600 bg-red-500'
                    : 'border-transparent opacity-0 group-hover:border-red-400 group-hover:opacity-60',
                )}
                aria-label={breakpoints.includes(s.id) ? 'Remove breakpoint' : 'Add breakpoint'}
                title="Breakpoint: pause before this step in debug runs"
                data-testid={`breakpoint-${i}`}
                onClick={(e) => {
                  e.stopPropagation();
                  useDebug.getState().toggle(testId, s.id);
                  if (runActive && debugging) {
                    debugCommand({
                      type: 'setBreakpoints',
                      stepIds: useDebug.getState().breakpoints[testId] ?? [],
                    });
                  }
                }}
              />
              <span className="w-5 text-right font-mono text-[10px] text-muted-foreground">
                {i + 1}
              </span>
              <span className="w-20 shrink-0 truncate font-mono text-[11px] text-muted-foreground">
                {s.action}
              </span>
              <span
                className={cn(
                  'min-w-0 flex-1 truncate',
                  s.enabled === false && 'text-muted-foreground line-through',
                )}
              >
                {stepLabel(s)}
              </span>
              {s.frame?.length ? (
                <span
                  className="shrink-0 rounded border px-1 font-mono text-[10px] text-muted-foreground"
                  title={`Inside iframe: ${s.frame.join(' › ')}`}
                >
                  iframe
                </span>
              ) : null}
              <label
                className="flex items-center gap-1 text-[10px] text-muted-foreground"
                onClick={(e) => e.stopPropagation()}
                title="Enabled"
              >
                <input
                  type="checkbox"
                  checked={s.enabled !== false}
                  onChange={(e) =>
                    ed.updateStep(i, (x) => ({
                      ...x,
                      enabled: e.target.checked ? undefined : false,
                    }))
                  }
                />
              </label>
              <Button
                size="icon-xs"
                variant="ghost"
                className="opacity-0 group-hover:opacity-100"
                aria-label="Run from here"
                title="Debug run starting at this step (earlier steps are skipped)"
                disabled={!canDebug}
                onClick={(e) => (
                  e.stopPropagation(),
                  void startRun({ debug: { testId, startAt: i } })
                )}
              >
                <Play />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                className="opacity-0 group-hover:opacity-100"
                aria-label="Duplicate step"
                onClick={(e) => (e.stopPropagation(), ed.duplicateStep(i))}
              >
                <Copy />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                className="opacity-0 group-hover:opacity-100"
                aria-label="Delete step"
                onClick={(e) => (e.stopPropagation(), ed.removeStep(i))}
              >
                <Trash2 />
              </Button>
            </div>
            {selected === i && (
              <div className="py-1.5 pl-8">
                <StepForm index={i} step={s} />
              </div>
            )}
          </li>
        ))}
      </ol>
      <AddStepBar />
    </div>
  );
}
