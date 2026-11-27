/** UI-side workspace actions: call the backend and update the stores. */
import { commands, errorMessage } from '@/ipc';
import type { TestCase } from '@qastudio/protocol';
import { useApp } from '@/stores/app';
import { useWorkspace } from '@/stores/workspace';
import { fromDetail } from './runModel';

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

export async function focusTest(id: string): Promise<void> {
  try {
    const d = await commands.testGet(id);
    useWorkspace
      .getState()
      .setTestDetail({ ...d, document: JSON.parse(d.documentJson) as TestCase });
  } catch (e) {
    useWorkspace.getState().setTestDetail(null);
    log('warn', errorMessage(e));
  }
}

export async function startRun(): Promise<void> {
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
