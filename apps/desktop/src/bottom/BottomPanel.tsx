import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LogView } from './LogView';

const PLACEHOLDERS = [
  {
    value: 'steps',
    label: 'Steps',
    text: 'The live step log appears here when tests run (Phase 2).',
  },
  { value: 'console', label: 'Console', text: 'Browser console output (Phase 6).' },
  { value: 'network', label: 'Network', text: 'Requests, timings and payloads (Phase 6).' },
  { value: 'errors', label: 'Errors', text: 'JavaScript errors from the page (Phase 6).' },
  { value: 'data', label: 'Data', text: 'Test data and variables (Phase 5).' },
];

export function BottomPanel() {
  return (
    <Tabs defaultValue="log" className="flex h-full flex-col gap-0">
      <TabsList variant="line" className="h-9 w-full justify-start rounded-none border-b px-2">
        {PLACEHOLDERS.map((p) => (
          <TabsTrigger key={p.value} value={p.value} className="flex-none text-xs">
            {p.label}
          </TabsTrigger>
        ))}
        <TabsTrigger value="log" className="flex-none text-xs">
          Engine log
        </TabsTrigger>
      </TabsList>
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
