import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { TooltipProvider } from '@/components/ui/tooltip';
import { TopBar } from '@/layout/TopBar';
import { LeftPanel } from '@/layout/LeftPanel';
import { BottomPanel } from '@/bottom/BottomPanel';
import { PreviewPanel } from '@/preview/PreviewPanel';
import { lazy, Suspense, useEffect } from 'react';
import { useBackendEvents } from './useBackendEvents';
import { HistoryDialog } from '@/manage/history';
import { VariablesDialog } from '@/vars/VariablesDialog';
import { ProjectDialog } from '@/project/ProjectDialog';
import { DomSnapshotDialog } from '@/evidence/DomSnapshotDialog';
import { VisualDiffDialog } from '@/evidence/VisualDiffDialog';
import { ResponsiveDialog } from '@/evidence/ResponsiveDialog';
import { BugReportDialog } from '@/evidence/BugReportDialog';
import { PlansDialog } from '@/manage/PlansDialog';
import { autoRun, focusTest, startRun } from '@/run/actions';
import { useEditor } from '@/editor/store';
import { useApp } from '@/stores/app';
import { useWorkspace, type BottomTab } from '@/stores/workspace';
import { useSettings } from '@/stores/settings';
import { startManualRun } from '@/manual/actions';
import { usePicker } from '@/editor/picker';
import { saveDraft } from '@/editor/actions';

const Annotator = lazy(() =>
  import('@/annotate/Annotator').then((m) => ({ default: m.Annotator })),
);
const TraceViewer = lazy(() =>
  import('@/evidence/TraceViewer').then((m) => ({ default: m.TraceViewer })),
);
const VideoPlayerDialog = lazy(() =>
  import('@/evidence/VideoPlayerDialog').then((m) => ({ default: m.VideoPlayerDialog })),
);
const SettingsDialog = lazy(() =>
  import('@/manage/SettingsDialog').then((m) => ({ default: m.SettingsDialog })),
);

/** ⌘/Ctrl+Enter runs the selection, ⌘/Ctrl+S saves the test, Esc cancels picking. */
function useRunShortcut() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && usePicker.getState().purpose) {
        e.preventDefault();
        usePicker.getState().cancel();
        return;
      }
      if (e.key.toLowerCase() === 's' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        void saveDraft();
        return;
      }
      if (e.key === ',' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        useSettings.getState().openSettings();
        return;
      }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        const ws = useWorkspace.getState();
        if (!ws.runActive && ws.selected.length > 0) {
          e.preventDefault();
          void startRun();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** Dev/smoke-test hook: VITE_QASTUDIO_AUTO_FOCUS=<testId>[:<stepIndex>][:code] opens a test in the editor. */
function useAutoFocus() {
  const ready = useApp((s) => s.sidecar?.state === 'ready');
  const hasProject = useWorkspace((s) => s.project !== null);
  useEffect(() => {
    const spec = import.meta.env.VITE_QASTUDIO_AUTO_FOCUS as string | undefined;
    if (!spec || !ready || !hasProject || sessionStorage.getItem('qas-auto-focus')) return;
    sessionStorage.setItem('qas-auto-focus', '1');
    const [id = '', step, tab] = spec.split(':');
    useWorkspace.getState().select([id], id);
    void focusTest(id).then(() => {
      if (step) useEditor.getState().select(Number(step));
      useWorkspace.getState().setBottomTab((tab || 'steps') as BottomTab);
      const manual = import.meta.env.VITE_QASTUDIO_AUTO_MANUAL as string | undefined;
      if (manual) void startManualRun(manual);
    });
  }, [ready, hasProject]);
}

function useAutoRun() {
  const ready = useApp((s) => s.sidecar?.state === 'ready');
  useEffect(() => {
    const target = import.meta.env.VITE_QASTUDIO_AUTO_RUN as string | undefined;
    if (!target || !ready || sessionStorage.getItem('qas-auto-run')) return;
    sessionStorage.setItem('qas-auto-run', '1');
    void autoRun(target);
  }, [ready]);
}

/** Debounced crash-safe autosave for valid test edits. */
function useAutosave() {
  const autosave = useSettings((s) => s.autosave);
  const testId = useEditor((s) => s.testId);
  const dirty = useEditor((s) => s.dirty);
  const errorsLen = useEditor((s) => s.errors.length);
  const saving = useEditor((s) => s.saving);
  const draft = useEditor((s) => s.draft);

  useEffect(() => {
    if (!autosave || !testId || !dirty || errorsLen > 0 || saving || !draft) return;
    const t = window.setTimeout(() => {
      void saveDraft();
    }, 2500);
    return () => window.clearTimeout(t);
  }, [autosave, testId, dirty, errorsLen, saving, draft]);
}

export function App() {
  useBackendEvents();
  useRunShortcut();
  useAutosave();
  useAutoRun();
  useAutoFocus();
  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
        <TopBar />
        <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1" id="main">
          <ResizablePanel defaultSize="22" minSize="14" maxSize="40" id="left">
            <LeftPanel />
          </ResizablePanel>
          <ResizableHandle />
          <ResizablePanel id="right">
            <ResizablePanelGroup orientation="vertical" id="right-split">
              <ResizablePanel defaultSize="58" minSize="30" id="preview">
                <PreviewPanel />
              </ResizablePanel>
              <ResizableHandle />
              <ResizablePanel defaultSize="42" minSize="12" id="bottom">
                <BottomPanel />
              </ResizablePanel>
            </ResizablePanelGroup>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
      <HistoryDialog />
      <VariablesDialog />
      <ProjectDialog />
      <DomSnapshotDialog />
      <VisualDiffDialog />
      <ResponsiveDialog />
      <BugReportDialog />
      <PlansDialog />
      <Suspense fallback={null}>
        <Annotator />
        <TraceViewer />
        <VideoPlayerDialog />
        <SettingsDialog />
      </Suspense>
    </TooltipProvider>
  );
}
