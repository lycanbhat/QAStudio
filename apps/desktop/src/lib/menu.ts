/** Actions for the macOS menu bar (src-tauri/src/menu.rs sends the item ids). */
import { openUrl } from '@tauri-apps/plugin-opener';
import { useEditor } from '@/editor/store';
import {
  exportSpec,
  importSpec,
  revertDraft,
  saveDraft,
  startRecording,
  stopRecording,
  type CodeFormat,
} from '@/editor/actions';
import { copySteps, type CopyFormat } from '@/editor/copySteps';
import { usePicker } from '@/editor/picker';
import { useEvidence } from '@/evidence/store';
import { allTestIds, cloneTest, exportSheet, importSheet } from '@/manage/actions';
import { openHistory } from '@/manage/historyStore';
import { openTestDoc } from '@/manage/testDocStore';
import { sendCasesToTestRail } from '@/manage/testrail';
import { startManualRun } from '@/manual/actions';
import { openNewProject, openProjectSettings, useWebServer } from '@/project/store';
import { startWebServer, stopWebServer } from '@/project/actions';
import { log, openProject, reloadProject, startRun, stopRun } from '@/run/actions';
import { useSettings, type ThemeMode } from '@/stores/settings';
import { useWorkspace, type BottomTab } from '@/stores/workspace';
import { openVariables } from '@/vars/store';
import { openAuthorSite } from './credit';

const SITE = 'https://lycanbhat.github.io/QAStudio/';
const REPO = 'https://github.com/lycanbhat/QAStudio';

/** Menu actions that live inside a component (the test tree's prompts and search box). */
export type PanelAction = 'new_test' | 'new_folder' | 'open_project' | 'find';
export const PANEL_EVENT = 'qas:panel';
const panel = (a: PanelAction) => window.dispatchEvent(new CustomEvent(PANEL_EVENT, { detail: a }));

/** Selected tests, else the open one, else all. */
function targetIds(): string[] {
  const ws = useWorkspace.getState();
  if (ws.selected.length) return ws.selected;
  const open = useEditor.getState().testId;
  return open ? [open] : allTestIds();
}

const openTest = () => useEditor.getState().testId;
const base = () =>
  (useWorkspace.getState().project?.name ?? 'tests').replace(/[^\w-]+/g, '-').toLowerCase();

function copy(f: CopyFormat) {
  const draft = useEditor.getState().draft;
  if (!draft) return log('warn', 'Open a test to copy its steps');
  void navigator.clipboard
    .writeText(copySteps(draft, f))
    .then(() => log('info', `Copied ${draft.steps.length} steps (${f})`));
}

function exportCode(f: CodeFormat) {
  void exportSpec(targetIds(), base(), f);
}

const ACTIONS: Record<string, () => unknown> = {
  about: () => useSettings.getState().openSettings('about'),
  settings: () => useSettings.getState().openSettings(),
  // File
  new_test: () => panel('new_test'),
  new_folder: () => panel('new_folder'),
  new_project: () => openNewProject(),
  open_project: () => panel('open_project'),
  open_demo: () => openProject('demo'),
  project_settings: () => openProjectSettings(),
  import_sheet: () => importSheet([]),
  import_code: () => importSpec(),
  export_doc: () => openTestDoc({ ids: targetIds() }),
  export_xlsx: () => exportSheet(targetIds(), 'xlsx'),
  export_csv: () => exportSheet(targetIds(), 'csv'),
  export_playwright: () => exportCode('playwright'),
  export_gherkin: () => exportCode('gherkin'),
  export_cypress: () => exportCode('cypress'),
  export_selenium_python: () => exportCode('selenium-python'),
  export_selenium_java: () => exportCode('selenium-java'),
  save: () => saveDraft(),
  revert: () => revertDraft(),
  // Edit
  undo_step: () => useEditor.getState().undo(),
  redo_step: () => useEditor.getState().redo(),
  find: () => panel('find'),
  // Test
  record: () => (useEditor.getState().recording ? stopRecording() : startRecording()),
  add_from_page: () => usePicker.getState().start({ kind: 'add' }),
  debug_test: () => {
    const id = openTest();
    return id ? startRun({ debug: { testId: id } }) : log('warn', 'Open a test to debug it');
  },
  run_manual: () => {
    const id = openTest();
    return id ? startManualRun(id) : log('warn', 'Open a test to run it manually');
  },
  copy_text: () => copy('text'),
  copy_table: () => copy('table'),
  copy_markdown: () => copy('markdown'),
  copy_gherkin: () => copy('gherkin'),
  doc_test: () => openTestDoc({ ids: targetIds() }),
  testrail_cases: () => sendCasesToTestRail(targetIds()),
  clone_test: () => {
    const id = openTest();
    return id ? cloneTest(id) : undefined;
  },
  history: () => {
    const id = openTest();
    if (id) openHistory(id);
  },
  // Run
  run_selected: () => startRun(),
  run_all: () => {
    useWorkspace.getState().select(allTestIds(), null);
    return startRun();
  },
  stop_run: () => stopRun(),
  plans: () => useEvidence.getState().openPlans(true),
  responsive: () => useEvidence.getState().openResponsive(true),
  start_app: () =>
    useWebServer.getState().state === 'stopped' ? startWebServer() : stopWebServer(),
  // View
  reload_tests: () => reloadProject(),
  // Tools
  variables: () => openVariables(),
  integrations: () => useEvidence.getState().openIntegrations(true),
  browsers: () => useSettings.getState().openSettings('browsers'),
  diagnostics: () => useSettings.getState().openSettings('diagnostics'),
  // Help
  help_docs: () => openUrl(`${SITE}docs/`),
  help_shortcuts: () => useSettings.getState().openSettings('shortcuts'),
  help_issue: () => openUrl(`${REPO}/issues/new/choose`),
  help_discussions: () => openUrl(`${REPO}/discussions`),
  help_website: () => openUrl(SITE),
  help_author: () => openAuthorSite(),
};

const TABS: Record<string, BottomTab> = {
  tab_steps: 'steps',
  tab_code: 'code',
  tab_runs: 'runs',
  tab_dashboard: 'dashboard',
  tab_console: 'console',
  tab_network: 'network',
  tab_errors: 'errors',
  tab_log: 'log',
};

/** Run the action for a menu item id. */
export function runMenuAction(id: string): void {
  const tab = TABS[id];
  if (tab) return useWorkspace.getState().setBottomTab(tab);
  if (id.startsWith('theme_')) {
    return useSettings.getState().setTheme(id.slice(6) as ThemeMode);
  }
  const action = ACTIONS[id];
  if (!action) return;
  try {
    const r = action();
    if (r instanceof Promise) r.catch((e: unknown) => log('error', String(e)));
  } catch (e) {
    log('error', String(e));
  }
}
