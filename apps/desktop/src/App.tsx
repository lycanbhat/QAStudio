import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { TooltipProvider } from '@/components/ui/tooltip';
import { TopBar } from '@/layout/TopBar';
import { LeftPanel } from '@/layout/LeftPanel';
import { BottomPanel } from '@/bottom/BottomPanel';
import { PreviewPanel } from '@/preview/PreviewPanel';
import { useEffect } from 'react';
import { useBackendEvents } from './useBackendEvents';
import { Annotator } from '@/annotate/Annotator';
import { HistoryDialog } from '@/manage/history';
import { VariablesDialog } from '@/vars/VariablesDialog';
import { autoRun, focusTest, startRun } from '@/run/actions';
import { useEditor } from '@/editor/store';
import { useApp } from '@/stores/app';
import { useWorkspace, type BottomTab } from '@/stores/workspace';
import { startManualRun } from '@/manual/actions';
import { usePicker } from '@/editor/picker';
import { saveDraft } from '@/editor/actions';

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

export function App() {
  useBackendEvents();
  useRunShortcut();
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
      <Annotator />
      <HistoryDialog />
      <VariablesDialog />
    </TooltipProvider>
  );
}
