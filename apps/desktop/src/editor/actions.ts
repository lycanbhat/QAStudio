/** Editor actions that talk to the backend. */
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import type { Step } from '@qastudio/protocol';
import { commands, errorMessage } from '@/ipc';
import { useApp } from '@/stores/app';
import { useWorkspace } from '@/stores/workspace';
import { useEvidence } from '@/evidence/store';
import { reloadProject } from '@/run/actions';
import { tidy } from './draftModel';
import { clearRecovery, useEditor } from './store';

const log = (level: 'info' | 'warn' | 'error', message: string) =>
  useApp.getState().addLog({ level, message, timestamp: Date.now(), source: 'editor' });

export async function loadTest(id: string): Promise<void> {
  try {
    const d = await commands.testGet(id);
    useEditor.getState().load(d);
  } catch (e) {
    useEditor.getState().clear();
    log('warn', errorMessage(e));
  }
}

/** Save the draft. Returns false if there was nothing valid to save or saving failed. */
export async function saveDraft(): Promise<boolean> {
  const ed = useEditor.getState();
  if (!ed.draft || !ed.testId) return false;
  if (ed.errors.length) {
    log('warn', `Cannot save: ${ed.errors[0]}`);
    return false;
  }
  if (!ed.dirty) return true;
  ed.setSaving(true);
  try {
    const d = await commands.testSave(ed.testId, JSON.stringify(tidy(ed.draft)), ed.revision);
    clearRecovery(ed.testId);
    useEditor.getState().load(d);
    await reloadProject();
    useWorkspace.getState().select([d.entry.id], d.entry.id);
    return true;
  } catch (e) {
    log('error', `Save failed: ${errorMessage(e)}`);
    return false;
  } finally {
    useEditor.getState().setSaving(false);
  }
}

export async function revertDraft(): Promise<void> {
  const id = useEditor.getState().testId;
  clearRecovery(id);
  if (id) await loadTest(id);
}

/** Folder of the focused/selected test, for "new test" and imports. */
function currentFolders(): string[] {
  const ws = useWorkspace.getState();
  const id = ws.focused ?? ws.selected[0];
  return ws.project?.tests.find((t) => t.id === id)?.folders ?? [];
}

export async function createTest(
  title: string,
  folders = currentFolders(),
): Promise<string | null> {
  try {
    const entry = await commands.testCreate(folders, title);
    await reloadProject();
    useWorkspace.getState().select([entry.id], entry.id);
    await loadTest(entry.id);
    return entry.id;
  } catch (e) {
    log('error', `Could not create test: ${errorMessage(e)}`);
    return null;
  }
}

export async function exportSpec(testIds: string[], suggestedName: string): Promise<void> {
  if (!testIds.length) return;
  if (useEditor.getState().dirty) await saveDraft();
  const path = await saveDialog({
    title: 'Export Playwright test',
    defaultPath: `${suggestedName}.spec.ts`,
    filters: [{ name: 'Playwright test', extensions: ['ts'] }],
  });
  if (!path) return;
  try {
    await commands.specExport(testIds, path);
    log('info', `Exported ${testIds.length} test(s) to ${path}`);
  } catch (e) {
    log('error', `Export failed: ${errorMessage(e)}`);
  }
}

export async function importSpec(): Promise<void> {
  const path = await openDialog({
    title: 'Import Playwright test',
    filters: [{ name: 'Playwright test', extensions: ['ts', 'js', 'mjs'] }],
  });
  if (typeof path !== 'string') return;
  try {
    const r = await commands.specImport(
      path,
      currentFolders().length ? currentFolders() : ['imported'],
    );
    await reloadProject();
    log('info', `Imported ${r.created.length} test(s) from ${path}`);
    for (const w of r.warnings) log('warn', w);
    const first = r.created[0];
    if (first) {
      useWorkspace.getState().select(
        r.created.map((c) => c.id),
        first.id,
      );
      await loadTest(first.id);
    }
  } catch (e) {
    log('error', `Import failed: ${errorMessage(e)}`);
  }
}

// ---------------------------------------------------------------- recorder

export async function startRecording(): Promise<void> {
  const ws = useWorkspace.getState();
  const app = useApp.getState();
  if (!ws.project || ws.runActive) return;
  let ed = useEditor.getState();
  if (!ed.draft) {
    const id = await createTest(
      `Recorded ${new Date().toLocaleString()}`,
      currentFolders().length ? currentFolders() : ['recorded'],
    );
    if (!id) return;
    ed = useEditor.getState();
  }
  const baseUrl = ws.project.baseUrl;
  try {
    if (app.preview.status !== 'open') {
      const url = baseUrl ?? 'about:blank';
      const info = await commands.previewOpen({
        url,
        browser: app.browser,
        viewport: app.viewport,
        headed: false,
        emulation: app.emulation,
        authProfile: useEvidence.getState().activeAuth,
      });
      useApp.getState().patchPreview({ status: 'open', browserVersion: info.browserVersion, url });
    }
    // Start from a known page.
    if (ed.draft && ed.draft.steps.length === 0) {
      const url = useApp.getState().preview.url || baseUrl || '';
      if (url && url !== 'about:blank') {
        ed.applyRecorded({ id: 'start', action: 'navigate', value: url } as Step, 0, baseUrl);
      }
    }
    await commands.recorderStart();
    useEditor.getState().setRecording(true);
    useWorkspace.getState().setBottomTab('steps');
    log('info', 'Recording: interact with the preview. Use the picker to add assertions.');
  } catch (e) {
    log('error', `Could not start recording: ${errorMessage(e)}`);
  }
}

export async function stopRecording(): Promise<void> {
  await commands.recorderStop().catch(() => undefined);
  useEditor.getState().setRecording(false);
}
