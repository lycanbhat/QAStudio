import { lazy, Suspense } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useWorkspace, type BottomTab } from '@/stores/workspace';
import { useEvidence } from '@/evidence/store';
import { LogView } from './LogView';
import { RunsView } from './RunsView';
import { StepsView } from './StepsView';
import { ConsoleView } from './ConsoleView';
import { NetworkView } from './NetworkView';
import { ErrorsView } from './ErrorsView';
import { CoverageView } from './CoverageView';
import { ApiView } from './ApiView';
import { A11yView } from './A11yView';
import { PerfView } from './PerfView';
import { ServerView } from '@/project/ServerView';
import { SERVER_STATE, useWebServer } from '@/project/store';
import { Circle } from 'lucide-react';
import { cn } from '@/lib/utils';

const CodeView = lazy(() => import('@/editor/CodeView').then((m) => ({ default: m.CodeView })));
const DashboardView = lazy(() =>
  import('./DashboardView').then((m) => ({ default: m.DashboardView })),
);

export function BottomPanel() {
  const tab = useWorkspace((s) => s.bottomTab);
  const setTab = useWorkspace((s) => s.setBottomTab);
  const consoleCount = useEvidence((s) =>
    s.history ? s.history.data.console.length : s.console.length,
  );
  const networkCount = useEvidence((s) =>
    s.history ? s.history.data.network.length : s.network.length,
  );
  const serverState = useWebServer((s) => s.state);
  const errorCount = useEvidence((s) =>
    s.history ? s.history.data.errors.length : s.errors.length,
  );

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
        <TabsTrigger value="dashboard" className="flex-none text-xs">
          Dashboard
        </TabsTrigger>
        <TabsTrigger value="console" className="flex-none text-xs">
          Console{consoleCount > 0 ? ` (${consoleCount})` : ''}
        </TabsTrigger>
        <TabsTrigger value="network" className="flex-none text-xs">
          Network{networkCount > 0 ? ` (${networkCount})` : ''}
        </TabsTrigger>
        <TabsTrigger value="errors" className="flex-none text-xs">
          Errors
          {errorCount > 0 && (
            <span className="ml-1 rounded-full bg-red-600 px-1.5 text-[10px] text-white">
              {errorCount}
            </span>
          )}
        </TabsTrigger>
        <TabsTrigger value="api" className="flex-none text-xs">
          API
        </TabsTrigger>
        <TabsTrigger value="a11y" className="flex-none text-xs">
          Accessibility
        </TabsTrigger>
        <TabsTrigger value="perf" className="flex-none text-xs">
          Performance
        </TabsTrigger>
        <TabsTrigger value="server" className="flex-none text-xs">
          <Circle className={cn('size-2 fill-current', SERVER_STATE[serverState].dot)} /> Server
        </TabsTrigger>
        <TabsTrigger value="log" className="flex-none text-xs">
          Engine log
        </TabsTrigger>
      </TabsList>
      <TabsContent value="steps" className="min-h-0 flex-1">
        <StepsView />
      </TabsContent>
      <TabsContent value="code" className="min-h-0 flex-1">
        <Suspense fallback={<p className="p-3 text-xs text-muted-foreground">Loading editor…</p>}>
          <CodeView />
        </Suspense>
      </TabsContent>
      <TabsContent value="coverage" className="min-h-0 flex-1">
        <CoverageView />
      </TabsContent>
      <TabsContent value="runs" className="min-h-0 flex-1">
        <RunsView />
      </TabsContent>
      <TabsContent value="dashboard" className="min-h-0 flex-1">
        <Suspense
          fallback={<p className="p-3 text-xs text-muted-foreground">Loading dashboard…</p>}
        >
          <DashboardView />
        </Suspense>
      </TabsContent>
      <TabsContent value="console" className="min-h-0 flex-1">
        <ConsoleView />
      </TabsContent>
      <TabsContent value="network" className="min-h-0 flex-1">
        <NetworkView />
      </TabsContent>
      <TabsContent value="errors" className="min-h-0 flex-1">
        <ErrorsView />
      </TabsContent>
      <TabsContent value="api" className="min-h-0 flex-1">
        <ApiView />
      </TabsContent>
      <TabsContent value="a11y" className="min-h-0 flex-1">
        <A11yView />
      </TabsContent>
      <TabsContent value="perf" className="min-h-0 flex-1">
        <PerfView />
      </TabsContent>
      <TabsContent value="server" className="min-h-0 flex-1">
        <ServerView />
      </TabsContent>
      <TabsContent value="log" className="min-h-0 flex-1">
        <LogView />
      </TabsContent>
    </Tabs>
  );
}
