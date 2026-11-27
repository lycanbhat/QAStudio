import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { TooltipProvider } from '@/components/ui/tooltip';
import { TopBar } from '@/layout/TopBar';
import { LeftPanel } from '@/layout/LeftPanel';
import { BottomPanel } from '@/bottom/BottomPanel';
import { PreviewPanel } from '@/preview/PreviewPanel';
import { useEffect } from 'react';
import { useBackendEvents } from './useBackendEvents';
import { autoRun, startRun } from '@/run/actions';
import { useApp } from '@/stores/app';
import { useWorkspace } from '@/stores/workspace';

/** ⌘/Ctrl+Enter runs the selection. */
function useRunShortcut() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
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
              <ResizablePanel defaultSize="70" minSize="30" id="preview">
                <PreviewPanel />
              </ResizablePanel>
              <ResizableHandle />
              <ResizablePanel defaultSize="30" minSize="12" id="bottom">
                <BottomPanel />
              </ResizablePanel>
            </ResizablePanelGroup>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
    </TooltipProvider>
  );
}
