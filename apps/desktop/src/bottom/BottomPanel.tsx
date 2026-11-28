import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useWorkspace, type BottomTab } from '@/stores/workspace';
import { LogView } from './LogView';
import { RunsView } from './RunsView';
import { StepsView } from './StepsView';
import { CodeView } from '@/editor/CodeView';
import { CoverageView } from './CoverageView';

const PLACEHOLDERS: { value: BottomTab; label: string; text: string }[] = [
  { value: 'console', label: 'Console', text: 'Browser console output (Phase 6).' },
  { value: 'network', label: 'Network', text: 'Requests, timings and payloads (Phase 6).' },
  { value: 'errors', label: 'Errors', text: 'JavaScript errors from the page (Phase 6).' },
  { value: 'data', label: 'Data', text: 'Test data and variables (Phase 5).' },
];

export function BottomPanel() {
  const tab = useWorkspace((s) => s.bottomTab);
  const setTab = useWorkspace((s) => s.setBottomTab);
  return (
    <Tabs
      value={tab}
      onValueChange={(v) => setTab(v as BottomTab)}
      className="flex h-full flex-col gap-0"
    >
      <TabsList variant="line" className="h-9 w-full justify-start rounded-none border-b px-2">
        <TabsTrigger value="steps" className="flex-none text-xs">
          Steps
        </TabsTrigger>
        <TabsTrigger value="code" className="flex-none text-xs">
          Code
        </TabsTrigger>
        <TabsTrigger value="coverage" className="flex-none text-xs">
          Coverage
        </TabsTrigger>
        <TabsTrigger value="runs" className="flex-none text-xs">
          Runs
        </TabsTrigger>
        {PLACEHOLDERS.map((p) => (
          <TabsTrigger key={p.value} value={p.value} className="flex-none text-xs">
            {p.label}
          </TabsTrigger>
        ))}
        <TabsTrigger value="log" className="flex-none text-xs">
          Engine log
        </TabsTrigger>
      </TabsList>
      <TabsContent value="steps" className="min-h-0 flex-1">
        <StepsView />
      </TabsContent>
      <TabsContent value="code" className="min-h-0 flex-1">
        <CodeView />
      </TabsContent>
      <TabsContent value="coverage" className="min-h-0 flex-1">
        <CoverageView />
      </TabsContent>
      <TabsContent value="runs" className="min-h-0 flex-1">
        <RunsView />
      </TabsContent>
      {PLACEHOLDERS.map((p) => (
        <TabsContent key={p.value} value={p.value} className="p-3 text-sm text-muted-foreground">
          {p.text}
        </TabsContent>
      ))}
      <TabsContent value="log" className="min-h-0 flex-1">
        <LogView />
      </TabsContent>
    </Tabs>
  );
}
