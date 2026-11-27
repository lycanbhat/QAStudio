import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { TooltipProvider } from '@/components/ui/tooltip';
import { TopBar } from '@/layout/TopBar';
import { LeftPanel } from '@/layout/LeftPanel';
import { BottomPanel } from '@/bottom/BottomPanel';
import { PreviewPanel } from '@/preview/PreviewPanel';
import { useBackendEvents } from './useBackendEvents';

export function App() {
  useBackendEvents();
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
