import { useEffect, useRef, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { Camera, ChevronRight, Wand2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import type { StepRecord_Serialize as StepRecord } from '@/ipc/bindings';
import { formatDuration, type StepView, type TestView } from '@/run/runModel';
import { StatusIcon } from '@/run/StatusIcon';
import { STATUS_TEXT } from '@/run/statusStyle';
import { useWorkspace } from '@/stores/workspace';
import { cn } from '@/lib/utils';

function Screenshot({ path, label }: { path: string; label: string }) {
  const [open, setOpen] = useState(false);
  const src = convertFileSrc(path);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mt-1.5 block"
        aria-label="Open screenshot"
      >
        <img
          src={src}
          alt={`Screenshot after: ${label}`}
          className="max-h-28 rounded border shadow-sm hover:opacity-90"
        />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>{label}</DialogTitle>
          <img src={src} alt={`Screenshot after: ${label}`} className="w-full rounded border" />
          <p className="truncate font-mono text-[11px] text-muted-foreground">{path}</p>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Failure({ r }: { r: StepRecord }) {
  return (
    <div className="mt-1 rounded-md border border-red-500/30 bg-red-500/5 px-2.5 py-1.5 text-xs">
      <p className="font-medium break-words text-red-700 dark:text-red-300">
        {r.errorKind && (
          <span className="mr-1.5 font-mono text-[10px] uppercase opacity-70">{r.errorKind}</span>
        )}
        {r.errorMessage}
      </p>
      {(r.expected || r.actual) && (
        <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 font-mono text-[11px]">
          {r.expected && (
            <>
              <dt className="text-muted-foreground">expected</dt>
              <dd className="break-all">{r.expected}</dd>
            </>
          )}
          {r.actual && (
            <>
              <dt className="text-muted-foreground">actual</dt>
              <dd className="break-all">{r.actual}</dd>
            </>
          )}
        </dl>
      )}
      {r.url && <p className="mt-1 truncate text-[11px] text-muted-foreground">at {r.url}</p>}
    </div>
  );
}

function StepRow({ step, active }: { step: StepView; active: boolean }) {
  const r = step.record;
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  return (
    <li
      ref={ref}
      className={cn('rounded-md px-2 py-1', active && 'bg-sky-500/10')}
      data-testid={`step-${step.index}`}
    >
      <div className="flex items-center gap-2 text-sm">
        <span className="w-5 shrink-0 text-right font-mono text-[10px] text-muted-foreground">
          {step.index + 1}
        </span>
        <StatusIcon status={step.state} />
        <span
          className={cn(
            'min-w-0 flex-1 truncate',
            !step.enabled && 'text-muted-foreground line-through',
          )}
        >
          {step.label}
        </span>
        {r?.healedWith !== null && r?.healedWith !== undefined && (
          <Badge
            variant="outline"
            className="h-5 gap-1 border-amber-500/50 px-1.5 text-[10px] text-amber-600"
            title="Primary locator failed; a fallback was used. Review this step."
          >
            <Wand2 className="size-3" /> healed
          </Badge>
        )}
        {r?.screenshotPath && (
          <Camera className="size-3.5 text-muted-foreground" aria-label="has screenshot" />
        )}
        {r?.skipReason && step.state !== 'failed' && (
          <span className="text-[11px] text-muted-foreground">{r.skipReason}</span>
        )}
        <span className="w-14 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">
          {r && step.state !== 'skipped' ? formatDuration(r.durationMs) : ''}
        </span>
      </div>
      {r && (r.status === 'failed' || r.screenshotPath) && (
        <div className="pl-9">
          {r.status === 'failed' && <Failure r={r} />}
          {r.screenshotPath && <Screenshot path={r.screenshotPath} label={step.label} />}
        </div>
      )}
    </li>
  );
}

function TestBlock({ test, activeStep }: { test: TestView; activeStep: number | null }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="border-b last:border-0">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent/50"
      >
        <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
        <StatusIcon status={test.status} />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{test.title}</span>
        <span className="font-mono text-[10px] text-muted-foreground">{test.testId}</span>
        <span className="w-14 text-right text-[11px] text-muted-foreground tabular-nums">
          {formatDuration(test.durationMs)}
        </span>
      </button>
      {open && (
        <>
          {test.error && test.status === 'error' && (
            <p className="px-10 pb-1 text-xs text-red-600">{test.error}</p>
          )}
          <ol className="px-2 pb-2">
            {test.steps.map((s) => (
              <StepRow key={s.index} step={s} active={activeStep === s.index} />
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

function RunSteps() {
  const run = useWorkspace((s) => s.run);
  if (!run) return <Empty text="Run a test to see its steps here." />;
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-1.5 text-xs">
        <StatusIcon status={run.status} />
        <span className="font-medium">{run.name}</span>
        <span className={cn('capitalize', STATUS_TEXT[run.status])}>{run.status}</span>
        <span className="text-muted-foreground">
          {run.counts.passed} passed · {run.counts.failed} failed · {run.counts.skipped} skipped
        </span>
        <span className="ml-auto text-muted-foreground">
          {run.live ? 'live' : formatDuration(run.durationMs)}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {run.tests.map((t) => (
          <TestBlock
            key={t.testResultId}
            test={t}
            activeStep={run.active?.testResultId === t.testResultId ? run.active.stepIndex : null}
          />
        ))}
      </div>
    </div>
  );
}

function TestSteps() {
  const d = useWorkspace((s) => s.testDetail);
  if (!d) return <Empty text="Select a test to see its steps." />;
  const doc = d.document;
  return (
    <div className="h-full overflow-auto">
      <div className="border-b px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{doc.title}</span>
          <span className="font-mono text-[10px] text-muted-foreground">{doc.id}</span>
          {doc.priority && (
            <Badge variant="secondary" className="h-5 text-[10px]">
              {doc.priority}
            </Badge>
          )}
          {(doc.tags ?? []).map((t) => (
            <Badge key={t} variant="outline" className="h-5 text-[10px]">
              {t}
            </Badge>
          ))}
          <span className="ml-auto truncate font-mono text-[10px] text-muted-foreground">
            {d.entry.path}
          </span>
        </div>
        {doc.description && <p className="mt-1 text-xs text-muted-foreground">{doc.description}</p>}
        {(doc.requirements ?? []).length > 0 && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            Requirements: {(doc.requirements ?? []).join(', ')}
          </p>
        )}
      </div>
      <ol className="px-2 py-1">
        {d.steps.map((s) => {
          const step = doc.steps[s.index];
          return (
            <li key={s.index} className="flex items-start gap-2 rounded-md px-2 py-1 text-sm">
              <span className="w-5 shrink-0 pt-0.5 text-right font-mono text-[10px] text-muted-foreground">
                {s.index + 1}
              </span>
              <span className="w-24 shrink-0 font-mono text-[11px] text-muted-foreground">
                {s.action}
              </span>
              <span
                className={cn('min-w-0 flex-1', !s.enabled && 'text-muted-foreground line-through')}
              >
                {s.label}
                {step?.expected && (
                  <span className="block text-xs text-muted-foreground">
                    Expected: {step.expected}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="p-3 text-sm text-muted-foreground">{text}</p>;
}

export function StepsView() {
  const mode = useWorkspace((s) => s.stepsMode);
  const hasRun = useWorkspace((s) => s.run !== null);
  const hasTest = useWorkspace((s) => s.testDetail !== null);
  const setMode = useWorkspace((s) => s.setStepsMode);
  return (
    <div className="relative h-full">
      {hasRun && hasTest && (
        <div className="absolute top-1 right-2 z-10 flex gap-1">
          <Button
            size="xs"
            variant={mode === 'run' ? 'secondary' : 'ghost'}
            onClick={() => setMode('run')}
          >
            Run
          </Button>
          <Button
            size="xs"
            variant={mode === 'test' ? 'secondary' : 'ghost'}
            onClick={() => setMode('test')}
          >
            Test
          </Button>
        </div>
      )}
      {mode === 'run' ? <RunSteps /> : <TestSteps />}
    </div>
  );
}
