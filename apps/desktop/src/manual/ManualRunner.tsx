import { useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { Ban, Camera, Check, Loader2, Paperclip, Play, SkipForward, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Status } from '@/ipc/bindings';
import { StatusIcon } from '@/run/StatusIcon';
import { cn } from '@/lib/utils';
import {
  attachFile,
  captureFor,
  finishManualRun,
  giveVerdict,
  runAutomated,
  runStep,
} from './actions';
import { useManual } from './store';

const VERDICTS: { status: Status; label: string; icon: typeof Check; cls: string }[] = [
  {
    status: 'passed',
    label: 'Pass',
    icon: Check,
    cls: 'bg-emerald-600 hover:bg-emerald-700 text-white',
  },
  { status: 'failed', label: 'Fail', icon: X, cls: 'bg-red-600 hover:bg-red-700 text-white' },
  {
    status: 'blocked',
    label: 'Blocked',
    icon: Ban,
    cls: 'bg-amber-500 hover:bg-amber-600 text-white',
  },
  { status: 'skipped', label: 'Skip', icon: SkipForward, cls: '' },
];

function Attachments({ paths }: { paths: string[] }) {
  if (!paths.length) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {paths.map((p) => (
        <a key={p} href={convertFileSrc(p)} target="_blank" rel="noreferrer" title={p}>
          <img
            src={convertFileSrc(p)}
            alt="Attachment"
            className="h-16 rounded border object-cover"
          />
        </a>
      ))}
    </div>
  );
}

function StepCard({ index }: { index: number }) {
  const step = useManual((s) => s.session?.steps[index]);
  const record = useManual((s) => s.records[index]);
  const current = useManual((s) => s.current === index);
  const busy = useManual((s) => s.busy === index);
  const added = useManual((s) => s.attachments[index]);
  const [actual, setActual] = useState('');
  const [notes, setNotes] = useState('');
  if (!step) return null;
  const attachments = [...(record?.attachments ?? []), ...(added ?? [])].filter(
    (v, i, a) => a.indexOf(v) === i,
  );
  const judged = !!record;
  return (
    <li
      className={cn(
        'rounded-md border p-2.5',
        current && !judged && 'border-sky-500 ring-1 ring-sky-500/40',
        !step.enabled && 'opacity-50',
      )}
      onClick={() => useManual.getState().set({ current: index })}
      data-testid={`manual-step-${index}`}
    >
      <div className="flex items-start gap-2">
        <span className="mt-0.5 w-5 text-right font-mono text-[10px] text-muted-foreground">
          {index + 1}
        </span>
        {record ? (
          <StatusIcon status={record.status} className="mt-0.5" />
        ) : busy ? (
          <Loader2 className="mt-0.5 size-3.5 animate-spin text-sky-500" />
        ) : (
          <span className="mt-0.5 size-3.5 rounded-full border" />
        )}
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">
            {step.manual ? (step.description ?? step.label) : step.label}
          </p>
          {step.expected && (
            <p className="text-xs text-muted-foreground">Expected: {step.expected}</p>
          )}
          {!step.manual && (
            <p className="text-[11px] text-sky-600 dark:text-sky-400">Automated step</p>
          )}
          {record?.errorMessage && (
            <p className="mt-1 text-xs text-red-600">{record.errorMessage}</p>
          )}
          {record?.actualResult && <p className="mt-1 text-xs">Actual: {record.actualResult}</p>}
          {record?.notes && <p className="text-xs text-muted-foreground">Notes: {record.notes}</p>}
          <Attachments paths={attachments} />
        </div>
      </div>
      {current && step.enabled && (
        <div className="mt-2 space-y-2 pl-7" onClick={(e) => e.stopPropagation()}>
          {step.manual ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                <textarea
                  className="min-h-14 rounded-md border bg-background p-2 text-xs"
                  placeholder="Actual result (what happened)"
                  value={actual}
                  onChange={(e) => setActual(e.target.value)}
                />
                <textarea
                  className="min-h-14 rounded-md border bg-background p-2 text-xs"
                  placeholder="Notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {VERDICTS.map((v) => (
                  <Button
                    key={v.status}
                    size="sm"
                    variant={v.cls ? 'default' : 'outline'}
                    className={v.cls}
                    onClick={() => void giveVerdict(index, v.status, actual, notes)}
                  >
                    <v.icon /> {v.label}
                  </Button>
                ))}
                <span className="mx-1 h-5 w-px bg-border" />
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void captureFor(index)}
                  title="Screenshot the preview and annotate it"
                >
                  <Camera /> Screenshot
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void attachFile(index)}>
                  <Paperclip /> Attach
                </Button>
              </div>
            </>
          ) : (
            <div className="flex gap-1.5">
              <Button size="sm" disabled={busy} onClick={() => void runStep(index)}>
                <Play /> Run step
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void runAutomated(index)}
              >
                Run until next manual step
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void giveVerdict(index, 'skipped', '', 'Skipped by tester')}
              >
                <SkipForward /> Skip
              </Button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export function ManualRunner() {
  const session = useManual((s) => s.session);
  const records = useManual((s) => s.records);
  if (!session)
    return (
      <p className="p-3 text-sm text-muted-foreground">
        No manual run in progress. Use "Run manually" on a test.
      </p>
    );
  const done = Object.keys(records).length;
  const counts = (st: Status) => Object.values(records).filter((r) => r.status === st).length;
  return (
    <div className="flex h-full flex-col" data-testid="manual-runner">
      <div className="flex items-center gap-2 border-b px-3 py-1.5 text-sm">
        <span className="font-medium">Manual run: {session.title}</span>
        <span className="font-mono text-[10px] text-muted-foreground">{session.testId}</span>
        <span className="text-xs text-muted-foreground">
          {done}/{session.steps.length} judged · {counts('passed')} passed · {counts('failed')}{' '}
          failed · {counts('blocked')} blocked
        </span>
        <div className="ml-auto flex gap-1">
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void captureFor(null)}
            title="Screenshot not tied to a step"
          >
            <Camera /> Screenshot
          </Button>
          <Button size="xs" variant="ghost" onClick={() => void finishManualRun(true)}>
            Abandon
          </Button>
          <Button
            size="xs"
            onClick={() => void finishManualRun(false)}
            title="Steps without a verdict count as skipped"
          >
            Finish run
          </Button>
        </div>
      </div>
      {session.preconditions && (
        <p className="border-b bg-amber-500/5 px-3 py-1.5 text-xs">
          Preconditions: {session.preconditions}
        </p>
      )}
      <ol className="min-h-0 flex-1 space-y-1.5 overflow-auto p-2">
        {session.steps.map((s) => (
          <StepCard key={s.index} index={s.index} />
        ))}
      </ol>
    </div>
  );
}
