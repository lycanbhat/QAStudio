import { useEffect, useRef, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import {
  Activity,
  Bug,
  Camera,
  ChevronRight,
  Code2,
  Columns2,
  FileArchive,
  Film,
  Pause,
  Play,
  Redo2,
  SkipForward,
  Square,
  StepForward,
  Wand2,
} from 'lucide-react';
import { debugCommand, retryPausedStep, stopRun } from '@/run/actions';
import { useEvidence } from '@/evidence/store';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import type { StepRecord_Serialize as StepRecord } from '@/ipc/bindings';
import { formatDuration, type StepView, type TestView } from '@/run/runModel';
import { StatusIcon } from '@/run/StatusIcon';
import { STATUS_TEXT } from '@/run/statusStyle';
import { useWorkspace } from '@/stores/workspace';
import { useEditor } from '@/editor/store';
import { TestEditor } from '@/editor/TestEditor';
import { ManualRunner } from '@/manual/ManualRunner';
import { useManual } from '@/manual/store';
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

function Failure({ r, testResultId }: { r: StepRecord; testResultId: string }) {
  const runId = useWorkspace((s) => s.run?.runId ?? null);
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
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {r.domSnapshotPath && (
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              const path = r.domSnapshotPath;
              if (path)
                useEvidence
                  .getState()
                  .openDom({ path, title: `Step ${r.stepIndex + 1}: ${r.label}` });
            }}
          >
            <Code2 /> DOM snapshot
          </Button>
        )}
        {(r.visualActualPath || r.visualDiffPath) && (
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              useEvidence.getState().openVisualDiff({
                title: `Step ${r.stepIndex + 1}: ${r.label}`,
                baselinePath: r.visualBaselinePath,
                actualPath: r.visualActualPath,
                diffPath: r.visualDiffPath,
                diffPercent: r.visualDiffPercent,
              })
            }
          >
            <Columns2 /> Visual diff
            {r.visualDiffPercent !== null ? ` (${r.visualDiffPercent}%)` : ''}
          </Button>
        )}
        {runId && (
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              useEvidence.getState().openBugReport({
                runId,
                testResultId,
                stepIndex: r.stepIndex,
              })
            }
          >
            <Bug /> Report bug
          </Button>
        )}
      </div>
    </div>
  );
}

function StepRow({
  step,
  testResultId,
  active,
}: {
  step: StepView;
  testResultId: string;
  active: boolean;
}) {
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
        {r?.visualActualPath && r.status === 'passed' && (
          <Button
            size="xs"
            variant="ghost"
            className="h-5 px-1.5 text-[10px]"
            onClick={() =>
              useEvidence.getState().openVisualDiff({
                title: `Step ${r.stepIndex + 1}: ${r.label}`,
                baselinePath: r.visualBaselinePath,
                actualPath: r.visualActualPath,
                diffPath: r.visualDiffPath,
                diffPercent: r.visualDiffPercent,
              })
            }
          >
            <Columns2 className="size-3" />{' '}
            {r.visualDiffPercent !== null ? `${r.visualDiffPercent}%` : 'visual'}
          </Button>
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
          {r.status === 'failed' && <Failure r={r} testResultId={testResultId} />}
          {r.screenshotPath && <Screenshot path={r.screenshotPath} label={step.label} />}
        </div>
      )}
    </li>
  );
}

function TestBlock({ test, activeStep }: { test: TestView; activeStep: number | null }) {
  const [open, setOpen] = useState(true);
  const openEvidence = (tab: 'network' | 'console' | 'errors') => {
    void useEvidence.getState().inspectTest(test.testResultId, test.title);
    useWorkspace.getState().setBottomTab(tab);
  };
  return (
    <section className="border-b last:border-0">
      <div className="flex items-center gap-1 pr-2 hover:bg-accent/50">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-3 text-left"
        >
          <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
          <StatusIcon status={test.status} />
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{test.title}</span>
          {test.attempt > 1 && (
            <Badge
              variant="outline"
              className="text-[10px]"
              title="This test failed before and was retried"
            >
              attempt {test.attempt}
            </Badge>
          )}
          <span className="font-mono text-[10px] text-muted-foreground">{test.testId}</span>
        </button>
        {test.videoPath && (
          <Button
            size="xs"
            variant="ghost"
            title="Watch recorded video"
            onClick={() => {
              const path = test.videoPath;
              if (path) useEvidence.getState().openVideo({ path, title: test.title });
            }}
          >
            <Film /> Video
          </Button>
        )}
        {test.tracePath && (
          <Button
            size="xs"
            variant="ghost"
            title="Open Playwright trace viewer"
            onClick={() => useEvidence.getState().openTrace(test.tracePath)}
          >
            <FileArchive /> Trace
          </Button>
        )}
        {test.status !== 'queued' && test.status !== 'running' && (
          <Button
            size="xs"
            variant="ghost"
            title="View captured network, console and errors for this test"
            onClick={() => openEvidence('network')}
          >
            <Activity /> Logs
          </Button>
        )}
        <span className="w-14 text-right text-[11px] text-muted-foreground tabular-nums">
          {formatDuration(test.durationMs)}
        </span>
      </div>
      {open && (
        <>
          {test.error && test.status === 'error' && (
            <p className="px-10 pb-1 text-xs text-red-600">{test.error}</p>
          )}
          <ol className="px-2 pb-2">
            {test.steps.map((s) => (
              <StepRow
                key={s.index}
                step={s}
                testResultId={test.testResultId}
                active={activeStep === s.index}
              />
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

const PAUSE_TEXT: Record<string, string> = {
  breakpoint: 'Paused at a breakpoint',
  requested: 'Paused',
  stepping: 'Paused after stepping',
  failed: 'Step failed: fix it in the editor and retry, skip it, or continue',
};

/** Debugger controls while a debug run is paused. */
function PausedBar() {
  const paused = useWorkspace((s) => s.run?.paused ?? null);
  const step = useWorkspace((s) =>
    s.run?.tests
      .find((t) => t.testResultId === paused?.testResultId)
      ?.steps.find((x) => x.index === paused?.stepIndex),
  );
  if (!paused) return null;
  const failed = paused.reason === 'failed';
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-1.5 border-b px-3 py-1.5 text-xs',
        failed ? 'bg-red-500/10' : 'bg-amber-500/10',
      )}
      data-testid="paused-bar"
    >
      <Pause className="size-3.5" />
      <span className="font-medium">{PAUSE_TEXT[paused.reason] ?? 'Paused'}</span>
      <span className="min-w-0 truncate text-muted-foreground">
        step {paused.stepIndex + 1}
        {step ? `: ${step.label}` : ''}
      </span>
      <div className="ml-auto flex gap-1">
        <Button
          size="xs"
          onClick={() => debugCommand({ type: 'resume' })}
          title="Continue to the next breakpoint"
        >
          <Play /> {failed ? 'Continue (keep failure)' : 'Resume'}
        </Button>
        {!failed && (
          <Button
            size="xs"
            variant="outline"
            onClick={() => debugCommand({ type: 'step' })}
            title="Run this step and pause again"
          >
            <StepForward /> Step
          </Button>
        )}
        <Button
          size="xs"
          variant="outline"
          onClick={() => debugCommand({ type: 'skip' })}
          title="Skip this step"
        >
          <SkipForward /> Skip
        </Button>
        {failed && (
          <Button
            size="xs"
            variant="outline"
            onClick={retryPausedStep}
            title="Run the step again, with your edits from the editor"
          >
            <Redo2 /> Retry step
          </Button>
        )}
        <Button size="xs" variant="ghost" onClick={stopRun} title="Stop the run">
          <Square className="fill-red-500 text-red-500" /> Stop
        </Button>
      </div>
    </div>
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

function Empty({ text }: { text: string }) {
  return <p className="p-3 text-sm text-muted-foreground">{text}</p>;
}

export function StepsView() {
  const mode = useWorkspace((s) => s.stepsMode);
  const hasRun = useWorkspace((s) => s.run !== null);
  const hasTest = useEditor((s) => s.draft !== null);
  const hasManual = useManual((s) => s.session !== null);
  const setMode = useWorkspace((s) => s.setStepsMode);
  return (
    <div className="relative h-full">
      {(hasRun || hasManual) && hasTest && (
        <div className="absolute right-2 bottom-1.5 z-10 flex gap-1 rounded-md border bg-background p-0.5 shadow-sm">
          {hasManual && (
            <Button
              size="xs"
              variant={mode === 'manual' ? 'secondary' : 'ghost'}
              onClick={() => setMode('manual')}
            >
              Manual run
            </Button>
          )}
          {hasRun && (
            <Button
              size="xs"
              variant={mode === 'run' ? 'secondary' : 'ghost'}
              onClick={() => setMode('run')}
            >
              Last run
            </Button>
          )}
          <Button
            size="xs"
            variant={mode === 'test' ? 'secondary' : 'ghost'}
            onClick={() => setMode('test')}
          >
            Edit test
          </Button>
        </div>
      )}
      <div className="flex h-full flex-col">
        {mode !== 'manual' && <PausedBar />}
        <div className="min-h-0 flex-1">
          {mode === 'manual' && hasManual ? (
            <ManualRunner />
          ) : mode === 'run' ? (
            <RunSteps />
          ) : (
            <TestEditor />
          )}
        </div>
      </div>
    </div>
  );
}
