import { describe, expect, it } from 'vitest';
import type {
  RunEvent_Serialize as RunEvent,
  StepRecord_Serialize as StepRecord,
} from '@/ipc/bindings';
import { applyRunEvent, formatDuration, fromDetail, type RunView } from './runModel';

const started: RunEvent = {
  type: 'runStarted',
  runId: 'r1',
  name: 'Smoke',
  tests: [
    {
      testResultId: 't1',
      testId: 'TC-1',
      title: 'Login',
      path: 'tests/a.test.yaml',
      steps: [
        { index: 0, stepId: 'a', action: 'navigate', label: 'Navigate to /', enabled: true },
        { index: 1, stepId: 'b', action: 'click', label: 'Click x', enabled: true },
      ],
    },
  ],
};

const rec = (i: number, status: StepRecord['status']): StepRecord => ({
  stepIndex: i,
  stepId: i ? 'b' : 'a',
  action: 'click',
  label: 'x',
  status,
  startedAt: 0,
  durationMs: 5,
  errorKind: null,
  errorMessage: status === 'failed' ? 'boom' : null,
  expected: null,
  actual: null,
  skipReason: null,
  screenshotPath: null,
  domSnapshotPath: null,
  visualBaselinePath: null,
  visualActualPath: null,
  visualDiffPath: null,
  visualDiffPercent: null,
  healedWith: null,
  url: null,
  manual: false,
  actualResult: null,
  notes: null,
  attachments: [],
});

function play(events: RunEvent[]): RunView | null {
  return events.reduce<RunView | null>((v, e) => applyRunEvent(v, e, 1000), null);
}

describe('applyRunEvent', () => {
  it('tracks a run through to the end', () => {
    let v = play([
      started,
      { type: 'testStarted', runId: 'r1', testResultId: 't1', sessionId: 's1' },
    ]);
    expect(v?.tests[0]?.status).toBe('running');
    v = applyRunEvent(v, { type: 'stepStarted', runId: 'r1', testResultId: 't1', stepIndex: 0 });
    expect(v?.active).toEqual({ testResultId: 't1', stepIndex: 0 });
    expect(v?.tests[0]?.steps[0]?.state).toBe('running');
    v = applyRunEvent(v, {
      type: 'stepFinished',
      runId: 'r1',
      testResultId: 't1',
      step: rec(0, 'passed'),
    });
    v = applyRunEvent(v, {
      type: 'stepFinished',
      runId: 'r1',
      testResultId: 't1',
      step: rec(1, 'failed'),
    });
    expect(v?.tests[0]?.steps.map((s) => s.state)).toEqual(['passed', 'failed']);
    v = applyRunEvent(v, {
      type: 'testFinished',
      runId: 'r1',
      testResultId: 't1',
      status: 'failed',
      durationMs: 50,
      error: 'boom',
      videoPath: null,
      tracePath: null,
      harPath: null,
    });
    expect(v?.counts).toEqual({ passed: 0, failed: 1, skipped: 0 });
    v = applyRunEvent(v, {
      type: 'runFinished',
      runId: 'r1',
      status: 'failed',
      passed: 0,
      failed: 1,
      skipped: 0,
      durationMs: 60,
    });
    expect(v).toMatchObject({ status: 'failed', live: false, active: null, durationMs: 60 });
  });

  it('handles retries and debugger pauses', () => {
    let v = play([
      started,
      { type: 'testStarted', runId: 'r1', testResultId: 't1', sessionId: 's1' },
    ]);
    v = applyRunEvent(v, {
      type: 'stepFinished',
      runId: 'r1',
      testResultId: 't1',
      step: rec(0, 'failed'),
    });
    v = applyRunEvent(v, {
      type: 'paused',
      runId: 'r1',
      testResultId: 't1',
      stepIndex: 0,
      reason: 'failed',
    });
    expect(v?.paused).toEqual({ testResultId: 't1', stepIndex: 0, reason: 'failed' });
    v = applyRunEvent(v, { type: 'resumed', runId: 'r1' });
    expect(v?.paused).toBeNull();
    v = applyRunEvent(v, {
      type: 'testRetrying',
      runId: 'r1',
      testResultId: 't1',
      newTestResultId: 't1b',
      attempt: 2,
    });
    expect(v?.tests[0]).toMatchObject({ testResultId: 't1b', attempt: 2, status: 'running' });
    expect(v?.tests[0]?.steps.every((s) => s.state === 'pending')).toBe(true);
    v = applyRunEvent(v, { type: 'stepStarted', runId: 'r1', testResultId: 't1b', stepIndex: 1 });
    expect(v?.tests[0]?.steps[1]?.state).toBe('running');
  });

  it('ignores events from other runs', () => {
    const v = play([started]);
    expect(
      applyRunEvent(v, {
        type: 'testStarted',
        runId: 'other',
        testResultId: 't1',
        sessionId: null,
      }),
    ).toBe(v);
    expect(
      applyRunEvent(null, { type: 'stepStarted', runId: 'r1', testResultId: 't1', stepIndex: 0 }),
    ).toBeNull();
  });
});

describe('fromDetail', () => {
  it('maps stored results', () => {
    const v = fromDetail({
      run: {
        id: 'r1',
        name: 'x',
        status: 'passed',
        trigger: 'ui',
        kind: 'automated',
        browser: 'chromium',
        viewportWidth: 1,
        viewportHeight: 1,
        baseUrl: null,
        total: 1,
        passed: 1,
        failed: 0,
        skipped: 0,
        startedAt: 5,
        finishedAt: 9,
        durationMs: 4,
        createdBy: 'a',
        os: null,
        timeZone: null,
        browserVersion: null,
      },
      tests: [
        {
          id: 't1',
          ordinal: 0,
          testId: 'TC-1',
          testPath: 'p',
          title: 'T',
          status: 'passed',
          attempt: 1,
          startedAt: 5,
          durationMs: 3,
          errorMessage: null,
          artifactDir: null,
          videoPath: null,
          tracePath: null,
          harPath: null,
          steps: [rec(0, 'passed')],
          attachments: [],
        },
      ],
    });
    expect(v.tests[0]?.steps[0]).toMatchObject({ state: 'passed', label: 'x', enabled: true });
    expect(v.counts.passed).toBe(1);
  });
});

it('formats durations', () => {
  expect([
    formatDuration(12.4),
    formatDuration(1530),
    formatDuration(125_000),
    formatDuration(null),
  ]).toEqual(['12 ms', '1.5 s', '2m 5s', '']);
});
