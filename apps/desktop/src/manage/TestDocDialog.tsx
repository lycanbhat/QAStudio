import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, FileText, FolderOpen, Plus, Trash2 } from 'lucide-react';
import { save as saveDialog } from '@tauri-apps/plugin-dialog';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import type { DocColumn, DocField, DocTemplate } from '@qastudio/protocol';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { commands, errorMessage } from '@/ipc';
import type { TestDocSummary_Serialize } from '@/ipc/bindings';
import { useWorkspace } from '@/stores/workspace';
import { useApp } from '@/stores/app';
import { log } from '@/run/actions';
import { cn } from '@/lib/utils';
import { useTestDoc, type DocRequest } from './testDocStore';

type Format = 'docx' | 'pdf' | 'xlsx' | 'html';
const FORMATS: { value: Format; label: string; hint: string }[] = [
  { value: 'docx', label: 'Word', hint: '.docx, editable' },
  { value: 'pdf', label: 'PDF', hint: 'to share or print' },
  { value: 'xlsx', label: 'Excel', hint: 'a sheet per test' },
  { value: 'html', label: 'HTML', hint: 'one web page' },
];

/** Same defaults as `default_label` in crates/qa-core/src/testdoc.rs. */
const FIELDS: { field: DocField; label: string; help: string }[] = [
  { field: 'step', label: '#', help: 'Step number' },
  { field: 'description', label: 'Step', help: 'What the step does' },
  { field: 'data', label: 'Test data', help: 'Text typed or option chosen' },
  { field: 'expected', label: 'Expected result', help: '' },
  { field: 'actual', label: 'Actual result', help: 'From the run' },
  { field: 'status', label: 'Status', help: 'Passed / Failed, from the run' },
  { field: 'screenshot', label: 'Screenshot', help: 'From the run' },
  { field: 'action', label: 'Action', help: 'click, fill, assert…' },
  { field: 'target', label: 'Element', help: 'Locator of the element' },
  { field: 'url', label: 'Page URL', help: 'From the run' },
  { field: 'time', label: 'Time', help: 'When the step ran' },
  { field: 'duration', label: 'Duration', help: 'From the run' },
  { field: 'notes', label: 'Notes', help: 'Manual test notes' },
];
const DEFAULT_ON: DocField[] = [
  'step',
  'description',
  'data',
  'expected',
  'actual',
  'status',
  'screenshot',
];

interface Col {
  field: DocField;
  label: string;
  on: boolean;
}

const defaultLabel = (f: DocField) => FIELDS.find((x) => x.field === f)?.label ?? 'Comments';

/** Template columns -> editable list: enabled ones in order, then the rest. */
function toCols(t: DocTemplate): Col[] {
  const list: DocColumn[] = t.columns?.length ? t.columns : DEFAULT_ON.map((field) => ({ field }));
  const chosen: Col[] = list.map((c) => ({
    field: c.field,
    label: c.label?.trim() || defaultLabel(c.field),
    on: true,
  }));
  const rest = FIELDS.filter((f) => !chosen.some((c) => c.field === f.field)).map((f) => ({
    field: f.field,
    label: f.label,
    on: false,
  }));
  return [...chosen, ...rest];
}

function toTemplate(title: string, cols: Col[], details: boolean, environment: boolean) {
  const t: DocTemplate = {
    columns: cols
      .filter((c) => c.on)
      .map((c) => ({
        field: c.field,
        ...(c.label.trim() && c.label.trim() !== defaultLabel(c.field)
          ? { label: c.label.trim() }
          : {}),
      })),
  };
  if (title.trim()) t.title = title.trim();
  if (!details) t.details = false;
  if (!environment) t.environment = false;
  return t;
}

export function TestDocDialog() {
  const req = useTestDoc((s) => s.req);
  const project = useWorkspace((s) => s.project);
  if (!req || !project) return null;
  // A fresh body (and state) for every request.
  return <DocDialogBody key={JSON.stringify(req)} req={req} projectName={project.name} />;
}

function DocDialogBody({ req, projectName }: { req: DocRequest; projectName: string }) {
  const close = () => useTestDoc.setState({ req: null });
  const [source, setSource] = useState<'latest' | 'none'>('latest');
  const [format, setFormat] = useState<Format>('docx');
  const [zip, setZip] = useState(false);
  const [title, setTitle] = useState('');
  const [cols, setCols] = useState<Col[]>(toCols({}));
  const [details, setDetails] = useState(true);
  const [environment, setEnvironment] = useState(true);
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ path: string; summary: TestDocSummary_Serialize } | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;
    void commands
      .docTemplateGet()
      .then((json) => {
        if (cancelled) return;
        const t = JSON.parse(json) as DocTemplate;
        setTitle(t.title ?? '');
        setCols(toCols(t));
        setDetails(t.details !== false);
        setEnvironment(t.environment !== false);
        setSaved(JSON.stringify(t));
      })
      .catch((e: unknown) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [req]);

  const count = req.runId ? null : req.ids.length;
  const move = (i: number, d: -1 | 1) =>
    setCols((cs) => {
      const j = i + d;
      if (j < 0 || j >= cs.length) return cs;
      const next = [...cs];
      [next[i], next[j]] = [next[j] as Col, next[i] as Col];
      return next;
    });
  const patchCol = (i: number, p: Partial<Col>) =>
    setCols((cs) => cs.map((c, j) => (j === i ? { ...c, ...p } : c)));

  const run = async () => {
    setError(null);
    setDone(null);
    const template = toTemplate(title, cols, details, environment);
    if (!template.columns?.length) {
      setError('Choose at least one column.');
      return;
    }
    const base = (req.runName ?? projectName).replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '');
    const path = await saveDialog({
      title: 'Save test case document',
      defaultPath: `${base || 'test-cases'}.${format}`,
      filters: [
        { name: FORMATS.find((f) => f.value === format)?.label ?? format, extensions: [format] },
      ],
    });
    if (!path) return;
    setBusy(true);
    try {
      const json = JSON.stringify(template);
      if (json !== saved) {
        await commands.docTemplateSave(json);
        setSaved(json);
      }
      const summary = await commands.testdocExport(
        req.ids,
        req.runId ? `run:${req.runId}` : source,
        format,
        path,
        zip,
      );
      setDone({ path, summary });
      log('info', `Saved test case document: ${path}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const shotsMode = useApp.getState().runOptions.screenshots;

  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-3xl text-xs" data-testid="testdoc-dialog">
        <div className="flex items-center gap-2">
          <FileText className="size-4" />
          <DialogTitle>Test case document</DialogTitle>
        </div>
        <p className="text-muted-foreground">
          {req.runId
            ? `Every test in the run "${req.runName ?? req.runId}", with its actual results and screenshots.`
            : `${count} test case${count === 1 ? '' : 's'}: steps, expected results and, from a run, actual results with a screenshot per step.`}
        </p>

        <div className="grid gap-3 sm:grid-cols-2">
          {!req.runId && (
            <fieldset className="space-y-1.5 rounded-md border p-3">
              <legend className="px-1 font-medium">Results</legend>
              <label className="flex items-start gap-2">
                <input
                  type="radio"
                  checked={source === 'latest'}
                  onChange={() => setSource('latest')}
                />
                <span>
                  From each test&apos;s latest run
                  <span className="block text-muted-foreground">
                    Actual results, status and screenshots
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2">
                <input
                  type="radio"
                  checked={source === 'none'}
                  onChange={() => setSource('none')}
                />
                <span>
                  Steps only
                  <span className="block text-muted-foreground">
                    For review, or to fill in by hand
                  </span>
                </span>
              </label>
            </fieldset>
          )}
          <fieldset className={cn('rounded-md border p-3', req.runId && 'sm:col-span-2')}>
            <legend className="px-1 font-medium">Format</legend>
            <div className="grid grid-cols-2 gap-1.5">
              {FORMATS.map((f) => (
                <label
                  key={f.value}
                  className={cn(
                    'flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5',
                    format === f.value && 'border-primary bg-primary/5',
                  )}
                >
                  <input
                    type="radio"
                    name="doc-format"
                    checked={format === f.value}
                    onChange={() => setFormat(f.value)}
                  />
                  <span>
                    {f.label} <span className="text-muted-foreground">{f.hint}</span>
                  </span>
                </label>
              ))}
            </div>
            <label className="mt-2 flex items-center gap-2">
              <input type="checkbox" checked={zip} onChange={(e) => setZip(e.target.checked)} />
              Also save the screenshots as a ZIP
            </label>
          </fieldset>
        </div>

        <details className="rounded-md border p-3" open>
          <summary className="cursor-pointer font-medium">
            Template{' '}
            <span className="font-normal text-muted-foreground">
              (saved in qastudio.yaml, so your team shares it)
            </span>
          </summary>
          <div className="mt-2 space-y-2">
            <label className="flex items-center gap-2">
              <span className="w-24 shrink-0">Document title</span>
              <Input
                className="h-7 text-xs"
                placeholder="Test case document"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={details}
                  onChange={(e) => setDetails(e.target.checked)}
                />
                Test details (id, priority, tags, preconditions…)
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={environment}
                  onChange={(e) => setEnvironment(e.target.checked)}
                />
                Environment (browser, OS, time zone)
              </label>
            </div>
            <div className="font-medium">Step table columns</div>
            <ul className="space-y-1" data-testid="doc-columns">
              {cols.map((c, i) => (
                <li key={`${c.field}-${i}`} className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={c.on}
                    aria-label={`Show ${c.label}`}
                    onChange={(e) => patchCol(i, { on: e.target.checked })}
                  />
                  <Input
                    className={cn('h-7 w-48 text-xs', !c.on && 'opacity-50')}
                    value={c.label}
                    aria-label="Column heading"
                    onChange={(e) => patchCol(i, { label: e.target.value })}
                  />
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {c.field === 'custom'
                      ? 'Custom column, left empty to fill in'
                      : FIELDS.find((f) => f.field === c.field)?.help}
                  </span>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label="Move up"
                    disabled={i === 0}
                    onClick={() => move(i, -1)}
                  >
                    <ArrowUp />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label="Move down"
                    disabled={i === cols.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    <ArrowDown />
                  </Button>
                  {c.field === 'custom' && (
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label="Remove column"
                      onClick={() => setCols((cs) => cs.filter((_, j) => j !== i))}
                    >
                      <Trash2 />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                setCols((cs) => {
                  const firstOff = cs.findIndex((c) => !c.on);
                  const col: Col = { field: 'custom', label: 'Comments', on: true };
                  return firstOff < 0
                    ? [...cs, col]
                    : [...cs.slice(0, firstOff), col, ...cs.slice(firstOff)];
                })
              }
            >
              <Plus /> Custom column
            </Button>
          </div>
        </details>

        {(req.runId || source === 'latest') && shotsMode !== 'always' && (
          <p className="text-muted-foreground">
            Screenshots come from the run. For one on every step, set{' '}
            <b>Run options → Step screenshots → Every step</b> and run the tests again.
          </p>
        )}
        {error && <p className="text-destructive">{error}</p>}
        {done && (
          <div className="flex items-center gap-2 rounded-md border bg-muted/40 p-2">
            <span className="min-w-0 flex-1">
              Saved {done.summary.tests} test case{done.summary.tests === 1 ? '' : 's'}
              {done.summary.withResults ? `, ${done.summary.withResults} with results` : ''}
              {done.summary.screenshots ? `, ${done.summary.screenshots} screenshots` : ''}.
              {done.summary.missing.length
                ? ` Left out (no longer in the project): ${done.summary.missing.join(', ')}.`
                : ''}
              {done.summary.zipPath ? ' Screenshots ZIP saved next to it.' : ''}
            </span>
            <Button size="xs" variant="outline" onClick={() => void revealItemInDir(done.path)}>
              <FolderOpen /> Show in folder
            </Button>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={close}>
            Close
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void run()}>
            {busy ? 'Saving…' : 'Save document…'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
