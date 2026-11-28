/** Manual / hybrid execution: talk to the backend and keep the manual store in sync. */
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { commands, errorMessage } from '@/ipc';
import type { Status } from '@/ipc/bindings';
import { useApp } from '@/stores/app';
import { useWorkspace } from '@/stores/workspace';
import { useEvidence } from '@/evidence/store';
import { useEditor } from '@/editor/store';
import { stopRecording } from '@/editor/actions';
import { focusTest, openRun, refreshRuns } from '@/run/actions';
import { annotate } from '@/annotate/store';
import { nextOpen, useManual } from './store';

const log = (level: 'info' | 'warn' | 'error', message: string) =>
  useApp.getState().addLog({ level, message, timestamp: Date.now(), source: 'manual' });

async function ensurePreview(): Promise<boolean> {
  const app = useApp.getState();
  if (app.preview.status === 'open') return true;
  const url = useWorkspace.getState().project?.baseUrl ?? 'about:blank';
  try {
    const info = await commands.previewOpen({
      url,
      browser: app.browser,
      viewport: app.viewport,
      headed: false,
      emulation: app.emulation,
      authProfile: useEvidence.getState().activeAuth,
    });
    useApp.getState().patchPreview({ status: 'open', browserVersion: info.browserVersion, url });
    return true;
  } catch (e) {
    log('error', `Could not open the preview: ${errorMessage(e)}`);
    return false;
  }
}

export async function startManualRun(testId: string): Promise<void> {
  const ws = useWorkspace.getState();
  if (ws.runActive) return log('warn', 'Wait for the current run to finish');
  if (useManual.getState().session)
    return log('warn', 'Finish or abandon the current manual run first');
  if (useEditor.getState().recording) await stopRecording();
  if (!(await focusTest(testId))) return;
  useWorkspace.getState().select([testId], testId);
  const app = useApp.getState();
  try {
    const session = await commands.manualStart(testId, app.browser, app.viewport, app.environment);
    useManual.getState().set({ session, records: {}, busy: null, current: 0, attachments: {} });
    useWorkspace.getState().setStepsMode('manual');
    useWorkspace.getState().setBottomTab('steps');
    if (session.steps.some((s) => !s.manual)) await ensurePreview();
    log('info', `Manual run of ${testId} started`);
  } catch (e) {
    log('error', `Could not start the manual run: ${errorMessage(e)}`);
  }
}

export async function giveVerdict(
  index: number,
  status: Status,
  actualResult: string,
  notes: string,
): Promise<void> {
  try {
    const r = await commands.manualVerdict(index, {
      status,
      actualResult: actualResult || null,
      notes: notes || null,
    });
    const m = useManual.getState();
    m.record(r);
    const steps = m.session?.steps ?? [];
    const next = nextOpen(steps, useManual.getState().records, index + 1);
    m.set({ current: next < 0 ? index : next });
  } catch (e) {
    log('error', errorMessage(e));
  }
}

/** Execute one automated step in the preview. */
export async function runStep(index: number): Promise<boolean> {
  if (!(await ensurePreview())) return false;
  useManual.getState().set({ busy: index });
  try {
    const r = await commands.manualExecute(index);
    useManual.getState().record(r);
    return r.status === 'passed' || r.status === 'skipped';
  } catch (e) {
    log('error', errorMessage(e));
    return false;
  } finally {
    useManual.getState().set({ busy: null });
  }
}

/** Run automated steps from `from` until a manual step, a failure or the end. */
export async function runAutomated(from: number): Promise<void> {
  const steps = useManual.getState().session?.steps ?? [];
  for (let i = from; i < steps.length; i++) {
    const s = steps[i];
    if (!s || s.manual) {
      useManual.getState().set({ current: i });
      return;
    }
    if (useManual.getState().records[i]) continue;
    useManual.getState().set({ current: i });
    if (!(await runStep(i))) return;
  }
}

export async function captureFor(index: number | null): Promise<void> {
  if (!(await ensurePreview())) return;
  try {
    const path = await commands.screenshotCapture(false);
    const title = index === null ? 'Annotate screenshot' : `Step ${index + 1}: annotate screenshot`;
    const saved = await annotate(path, title, index);
    if (saved) useManual.getState().attach(index ?? -1, saved);
    if (saved) log('info', `Screenshot saved: ${saved}`);
  } catch (e) {
    log('error', `Screenshot failed: ${errorMessage(e)}`);
  }
}

export async function attachFile(index: number): Promise<void> {
  const file = await openDialog({
    title: 'Attach a file',
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
  });
  if (typeof file !== 'string') return;
  try {
    useManual.getState().attach(index, await commands.manualAttachFile(index, file));
  } catch (e) {
    log('error', `Attach failed: ${errorMessage(e)}`);
  }
}

export async function finishManualRun(abandon: boolean): Promise<void> {
  const m = useManual.getState();
  if (!m.session) return;
  const runId = m.session.runId;
  const testId = m.session.testId;
  try {
    const status = await commands.manualFinish(abandon);
    m.set({ session: null, records: {}, busy: null, current: 0, attachments: {} });
    useWorkspace.setState((s) => ({ lastStatus: { ...s.lastStatus, [testId]: status } }));
    log(
      status === 'passed' ? 'info' : 'warn',
      `Manual run ${abandon ? 'abandoned' : 'finished'}: ${status}`,
    );
    await refreshRuns();
    await openRun(runId);
  } catch (e) {
    log('error', errorMessage(e));
  }
}
