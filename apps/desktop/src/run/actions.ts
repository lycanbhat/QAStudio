/** UI-side workspace actions: call the backend and update the stores. */
import { commands, errorMessage } from '@/ipc';
import { useApp } from '@/stores/app';
import { useWorkspace } from '@/stores/workspace';
import { fromDetail } from './runModel';
import { useEditor } from '@/editor/store';
import { useManual } from '@/manual/store';
import { useDebug } from '@/debug/store';
import { refreshWebServer } from '@/project/actions';
import { useEvidence } from '@/evidence/store';
import type { DebugCommand } from '@/ipc/bindings';
import { loadTest, saveDraft, stopRecording } from '@/editor/actions';

export const log = (level: 'info' | 'warn' | 'error', message: string) =>
  useApp.getState().addLog({ level, message, timestamp: Date.now(), source: 'app' });

export async function openProject(path: string | 'demo'): Promise<void> {
  try {
    const p = path === 'demo' ? await commands.projectOpenDemo() : await commands.projectOpen(path);
    useWorkspace.getState().setProject(p);
    log('info', `Opened project ${p.name} (${p.tests.length} tests)`);
    void refreshRuns();
    void refreshVars();
    void refreshWebServer();
    void useEvidence.getState().refreshMeta();
  } catch (e) {
    log('error', `Could not open project: ${errorMessage(e)}`);
    throw e;
  }
}

export async function restoreProject(): Promise<void> {
  const p = await commands.projectRestore().catch(() => null);
  if (p) {
    useWorkspace.getState().setProject(p);
    void refreshRuns();
    void refreshVars();
    void refreshWebServer();
    void useEvidence.getState().refreshMeta();
  }
}

export async function reloadProject(): Promise<void> {
  try {
    const p = await commands.projectReload();
    const ws = useWorkspace.getState();
    useWorkspace.setState({
      project: p,
      selected: ws.selected.filter((id) => p.tests.some((t) => t.id === id)),
    });
    if (ws.focused) await focusTest(ws.focused);
  } catch (e) {
    log('error', `Reload failed: ${errorMessage(e)}`);
  }
}

/**
 * Show a test in the editor. A valid unsaved draft is saved first (tests are
 * plain files under version control); an invalid one keeps the editor where it is.
 */
export async function focusTest(id: string): Promise<boolean> {
  const ed = useEditor.getState();
  if (ed.testId && ed.testId !== id && ed.dirty) {
    if (ed.recording) await stopRecording();
    if (!(await saveDraft())) {
      log('warn', 'Fix the current test before switching (or Revert it)');
      return false;
    }
  }
  await loadTest(id);
  return true;
}

interface RunMode {
  /** Debug a single test in the preview: breakpoints, pause on failure. */
  debug?: { testId: string; startAt?: number };
}

export async function startRun(mode: RunMode = {}): Promise<void> {
  if (useEditor.getState().recording) return;
  if (useManual.getState().session) {
    log('warn', 'Finish or abandon the manual run first');
    return;
  }
  // Run what is on screen: save a valid draft first.
  if (useEditor.getState().dirty && !(await saveDraft())) return;
  const testIds = mode.debug ? [mode.debug.testId] : useWorkspace.getState().selected;
  const { browser, viewport, patchPreview, environment, emulation, runOptions } = useApp.getState();
  const debug = mode.debug
    ? {
        breakpoints: useDebug.getState().breakpoints[mode.debug.testId] ?? [],
        pauseOnFailure: true,
        startAt: mode.debug.startAt ?? null,
      }
    : null;
  useWorkspace.setState({ debugging: !!debug });
  try {
    await commands.runStart({
      testIds,
      browser,
      viewport,
      name: null,
      environment,
      emulation,
      workers: debug ? 1 : runOptions.workers,
      retries: debug ? 0 : runOptions.retries,
      background: debug ? false : runOptions.background,
      debug,
      video: runOptions.video,
      trace: runOptions.trace,
      screenshots: runOptions.screenshots === 'project' ? null : runOptions.screenshots,
      domSnapshotOnFailure: runOptions.domSnapshotOnFailure,
      mocks: useEvidence.getState().sessionMocks,
    });
  } catch (e) {
    const msg = errorMessage(e);
    log('error', `Run failed to start: ${msg}`);
    patchPreview({ message: msg });
  }
}

export function stopRun(): void {
  void commands.runStop();
}

/** Send a debugger command to the running test. */
export function debugCommand(command: DebugCommand): void {
  void commands.runDebug(command);
}

/** Retry the paused step, using the editor's version of it when that test is open. */
export function retryPausedStep(): void {
  const run = useWorkspace.getState().run;
  const p = run?.paused;
  const test = run?.tests.find((t) => t.testResultId === p?.testResultId);
  const stepId = test?.steps.find((s) => s.index === p?.stepIndex)?.stepId;
  const ed = useEditor.getState();
  const edited =
    ed.testId === test?.testId ? ed.draft?.steps.find((s) => s.id === stepId) : undefined;
  if (edited && ed.dirty)
    log('info', `Retrying step ${(p?.stepIndex ?? 0) + 1} with your edits (not saved yet)`);
  debugCommand({ type: 'retry', stepJson: edited ? JSON.stringify(edited) : null });
}

/** Reload environments/variables for the open project. */
export async function refreshVars(): Promise<void> {
  const v = await commands.variablesInfo().catch(() => null);
  useWorkspace.setState({ vars: v });
  const env = useApp.getState().environment;
  if (env && v && !v.environments.some((e) => e.name === env))
    useApp.getState().setEnvironment(null);
}

export async function refreshRuns(): Promise<void> {
  const runs = await commands.runsList(50).catch(() => null);
  if (runs) useWorkspace.getState().setRuns(runs);
}

export async function openRun(runId: string): Promise<void> {
  try {
    useEvidence.getState().backToLive();
    useWorkspace.getState().showRun(fromDetail(await commands.runDetail(runId)));
  } catch (e) {
    log('error', errorMessage(e));
  }
}

/**
 * Dev/smoke-test hook: VITE_QASTUDIO_AUTO_RUN=demo|<project path> opens the project
 * and runs all of its tests once the engine is ready.
 */
export async function autoRun(target: string): Promise<void> {
  await openProject(target === 'demo' ? 'demo' : target);
  const ws = useWorkspace.getState();
  const ids = (ws.project?.tests ?? []).filter((t) => !t.error).map((t) => t.id);
  ws.select(ids, null);
  await startRun();
}
