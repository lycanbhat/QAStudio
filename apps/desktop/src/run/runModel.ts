/**
 * One view model for a run, fed either by live RunEvents or by a stored RunDetail.
 * Pure functions so they are easy to test.
 */
import type {
  RunDetail_Serialize as RunDetail,
  RunEvent_Serialize as RunEvent,
  RunTestInfo,
  Status,
  StepRecord_Serialize as StepRecord,
} from '@/ipc/bindings';

export type StepState = Status | 'pending';

export interface StepView {
  index: number;
  stepId: string;
  action: string;
  label: string;
  enabled: boolean;
  state: StepState;
  record: StepRecord | null;
}

export interface TestView {
  testResultId: string;
  /** 1 for the first try; retries count up. */
  attempt: number;
  testId: string;
  title: string;
  path: string;
  status: Status;
  durationMs: number | null;
  error: string | null;
  videoPath: string | null;
  tracePath: string | null;
  harPath: string | null;
  steps: StepView[];
}

export interface RunView {
  runId: string;
  name: string;
  status: Status;
  live: boolean;
  startedAt: number;
  durationMs: number | null;
  counts: { passed: number; failed: number; skipped: number };
  tests: TestView[];
  /** Test and step currently executing (live runs). */
  active: { testResultId: string; stepIndex: number | null } | null;
  /** Debugger: where the run is paused. */
  paused: { testResultId: string; stepIndex: number; reason: string } | null;
}

const testFromInfo = (t: RunTestInfo): TestView => ({
  testResultId: t.testResultId,
  attempt: 1,
  testId: t.testId,
  title: t.title,
  path: t.path,
  status: 'queued',
  durationMs: null,
  error: null,
  videoPath: null,
  tracePath: null,
  harPath: null,
  steps: t.steps.map((s) => ({ ...s, state: 'pending', record: null })),
});

function updateTest(run: RunView, id: string, fn: (t: TestView) => TestView): RunView {
  return { ...run, tests: run.tests.map((t) => (t.testResultId === id ? fn(t) : t)) };
}

/** Apply a live event. Events for other runs are ignored. */
export function applyRunEvent(run: RunView | null, e: RunEvent, now = Date.now()): RunView | null {
  if (e.type === 'runStarted') {
    return {
      runId: e.runId,
      name: e.name,
      status: 'running',
      live: true,
      startedAt: now,
      durationMs: null,
      counts: { passed: 0, failed: 0, skipped: 0 },
      tests: e.tests.map(testFromInfo),
      active: null,
      paused: null,
    };
  }
  if (!run || run.runId !== e.runId) return run;
  switch (e.type) {
    case 'testStarted':
      return {
        ...updateTest(run, e.testResultId, (t) => ({ ...t, status: 'running' })),
        active: { testResultId: e.testResultId, stepIndex: null },
      };
    case 'stepStarted':
      return {
        ...updateTest(run, e.testResultId, (t) => ({
          ...t,
          steps: t.steps.map((s) => (s.index === e.stepIndex ? { ...s, state: 'running' } : s)),
        })),
        active: { testResultId: e.testResultId, stepIndex: e.stepIndex },
      };
    case 'stepFinished':
      return updateTest(run, e.testResultId, (t) => ({
        ...t,
        steps: t.steps.map((s) =>
          s.index === e.step.stepIndex ? { ...s, state: e.step.status, record: e.step } : s,
        ),
      }));
    case 'testFinished': {
      const next = updateTest(run, e.testResultId, (t) => ({
        ...t,
        status: e.status,
        durationMs: e.durationMs,
        error: e.error,
        videoPath: e.videoPath ?? t.videoPath,
        tracePath: e.tracePath ?? t.tracePath,
        harPath: e.harPath ?? t.harPath,
      }));
      const c = { ...run.counts };
      if (e.status === 'passed') c.passed += 1;
      else if (e.status === 'failed' || e.status === 'error') c.failed += 1;
      else c.skipped += 1;
      return { ...next, counts: c };
    }
    case 'testRetrying':
      return updateTest(run, e.testResultId, (t) => ({
        ...t,
        testResultId: e.newTestResultId,
        attempt: e.attempt,
        status: 'running',
        error: null,
        durationMs: null,
        steps: t.steps.map((s) => ({ ...s, state: 'pending', record: null })),
      }));
    case 'paused':
      return {
        ...run,
        paused: { testResultId: e.testResultId, stepIndex: e.stepIndex, reason: e.reason },
      };
    case 'resumed':
      return { ...run, paused: null };
    case 'runFinished':
      return {
        ...run,
        status: e.status,
        live: false,
        durationMs: e.durationMs,
        counts: { passed: e.passed, failed: e.failed, skipped: e.skipped },
        active: null,
        paused: null,
      };
  }
}

/** Build a view from stored results (history). */
export function fromDetail(d: RunDetail): RunView {
  return {
    runId: d.run.id,
    name: d.run.name,
    status: d.run.status,
    live: false,
    startedAt: d.run.startedAt ?? 0,
    durationMs: d.run.durationMs,
    counts: { passed: d.run.passed, failed: d.run.failed, skipped: d.run.skipped },
    active: null,
    paused: null,
    tests: d.tests.map((t) => ({
      testResultId: t.id,
      attempt: t.attempt,
      testId: t.testId,
      title: t.title,
      path: t.testPath,
      status: t.status,
      durationMs: t.durationMs,
      error: t.errorMessage,
      videoPath: t.videoPath,
      tracePath: t.tracePath,
      harPath: t.harPath,
      steps: t.steps.map((s) => ({
        index: s.stepIndex,
        stepId: s.stepId,
        action: s.action,
        label: s.label,
        enabled: s.skipReason !== 'disabled',
        state: s.status,
        record: s,
      })),
    })),
  };
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(ms / 60_000);
  return `${m}m ${Math.round((ms % 60_000) / 1000)}s`;
}
