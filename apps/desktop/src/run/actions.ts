/** UI-side workspace actions: call the backend and update the stores. */
import { commands, errorMessage } from '@/ipc';
import { useApp } from '@/stores/app';
import { useWorkspace } from '@/stores/workspace';
import { fromDetail } from './runModel';
import { useEditor } from '@/editor/store';
import { useManual } from '@/manual/store';
import { loadTest, saveDraft, stopRecording } from '@/editor/actions';

const log = (level: 'info' | 'warn' | 'error', message: string) =>
  useApp.getState().addLog({ level, message, timestamp: Date.now(), source: 'app' });

export async function openProject(path: string | 'demo'): Promise<void> {
  try {
    const p = path === 'demo' ? await commands.projectOpenDemo() : await commands.projectOpen(path);
    useWorkspace.getState().setProject(p);
    log('info', `Opened project ${p.name} (${p.tests.length} tests)`);
    void refreshRuns();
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

export async function startRun(): Promise<void> {
  if (useEditor.getState().recording) return;
  if (useManual.getState().session) {
    log('warn', 'Finish or abandon the manual run first');
    return;
  }
  // Run what is on screen: save a valid draft first.
  if (useEditor.getState().dirty && !(await saveDraft())) return;
  const { selected } = useWorkspace.getState();
  const { browser, viewport, patchPreview } = useApp.getState();
  try {
    await commands.runStart({ testIds: selected, browser, viewport, name: null });
  } catch (e) {
    const msg = errorMessage(e);
    log('error', `Run failed to start: ${msg}`);
    patchPreview({ message: msg });
  }
}

export function stopRun(): void {
  void commands.runStop();
}

export async function refreshRuns(): Promise<void> {
  const runs = await commands.runsList(50).catch(() => null);
  if (runs) useWorkspace.getState().setRuns(runs);
}

export async function openRun(runId: string): Promise<void> {
  try {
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
