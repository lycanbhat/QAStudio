/** Test-management actions: call the backend, refresh the project, log the outcome. */
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { commands, errorMessage } from '@/ipc';
import type { BulkPatch, ProjectInfo_Serialize as ProjectInfo } from '@/ipc/bindings';
import { useApp } from '@/stores/app';
import { useWorkspace } from '@/stores/workspace';
import { useEditor } from '@/editor/store';
import { loadTest, saveDraft } from '@/editor/actions';

const log = (level: 'info' | 'warn' | 'error', message: string) =>
  useApp.getState().addLog({ level, message, timestamp: Date.now(), source: 'project' });

/** Apply a refreshed project without losing selection of tests that still exist. */
function applyProject(p: ProjectInfo): void {
  const ws = useWorkspace.getState();
  const ids = new Set(p.tests.map((t) => t.id));
  useWorkspace.setState({
    project: p,
    selected: ws.selected.filter((id) => ids.has(id)),
    focused: ws.focused && ids.has(ws.focused) ? ws.focused : null,
  });
}

async function guarded(what: string, fn: () => Promise<ProjectInfo>): Promise<boolean> {
  // Edits are made on files: keep the open draft safe first.
  if (useEditor.getState().dirty && !(await saveDraft())) {
    log('warn', `${what}: save or revert the open test first`);
    return false;
  }
  try {
    applyProject(await fn());
    const id = useEditor.getState().testId;
    if (id) await loadTest(id).catch(() => undefined);
    return true;
  } catch (e) {
    log('error', `${what} failed: ${errorMessage(e)}`);
    return false;
  }
}

export const createFolder = (parent: string[], name: string) =>
  guarded('New folder', () => commands.folderCreate(parent, name));
export const renameFolder = (folders: string[], name: string) =>
  guarded('Rename folder', () => commands.folderRename(folders, name));
export const deleteFolder = (folders: string[]) =>
  guarded('Delete folder', () => commands.folderDelete(folders));
export const reorderFolder = (folders: string[], order: string[]) =>
  guarded('Reorder', () => commands.folderReorder(folders, order));
export const moveTests = (ids: string[], folders: string[]) =>
  guarded('Move', () => commands.testsMove(ids, folders));

export async function bulkUpdate(ids: string[], patch: Partial<BulkPatch>): Promise<boolean> {
  const full: BulkPatch = {
    priority: null,
    kind: null,
    owner: null,
    addTags: [],
    removeTags: [],
    archived: null,
    setCustom: {},
    clearCustom: [],
    ...patch,
  };
  const ok = await guarded('Bulk edit', () => commands.testsBulkUpdate(ids, full));
  if (ok) log('info', `Updated ${ids.length} test(s)`);
  return ok;
}

export async function cloneTest(id: string): Promise<void> {
  if (useEditor.getState().dirty && !(await saveDraft())) return;
  try {
    const newId = await commands.testClone(id);
    applyProject(await commands.projectReload());
    useWorkspace.getState().select([newId], newId);
    await loadTest(newId);
    log('info', `Cloned ${id} as ${newId}`);
  } catch (e) {
    log('error', `Clone failed: ${errorMessage(e)}`);
  }
}

export async function exportSheet(ids: string[], kind: 'csv' | 'xlsx'): Promise<void> {
  if (!ids.length) return;
  const name =
    useWorkspace
      .getState()
      .project?.name.replace(/[^\w-]+/g, '-')
      .toLowerCase() ?? 'tests';
  const path = await saveDialog({
    title: kind === 'csv' ? 'Export to CSV' : 'Export to Excel',
    defaultPath: `${name}.${kind}`,
    filters: [{ name: kind === 'csv' ? 'CSV' : 'Excel', extensions: [kind] }],
  });
  if (!path) return;
  try {
    await commands.sheetExport(ids, path);
    log('info', `Exported ${ids.length} test(s) to ${path}`);
  } catch (e) {
    log('error', `Export failed: ${errorMessage(e)}`);
  }
}

export async function importSheet(folders: string[]): Promise<void> {
  const path = await openDialog({
    title: 'Import test cases from CSV or Excel',
    filters: [{ name: 'Spreadsheet', extensions: ['csv', 'xlsx', 'xls', 'ods'] }],
  });
  if (typeof path !== 'string') return;
  try {
    const r = await commands.sheetImport(path, folders.length ? folders : ['imported']);
    applyProject(r.project);
    log(
      'info',
      `Imported from ${path}: ${r.report.created.length} created, ${r.report.updated.length} updated`,
    );
    for (const w of r.report.warnings) log('warn', w);
    const ids = [...r.report.created, ...r.report.updated];
    if (ids.length) useWorkspace.getState().select(ids, null);
  } catch (e) {
    log('error', `Import failed: ${errorMessage(e)}`);
  }
}

/** All runnable test ids in the project (for "export all"). */
export function allTestIds(): string[] {
  return (useWorkspace.getState().project?.tests ?? []).filter((t) => !t.error).map((t) => t.id);
}
