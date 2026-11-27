import { FolderTree, Search } from 'lucide-react';
import { Input } from '@/components/ui/input';

export function LeftPanel() {
  return (
    <aside className="flex h-full flex-col">
      <div className="flex items-center justify-between px-3 pt-3 pb-2">
        <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Tests
        </h2>
      </div>
      <div className="relative px-3 pb-2">
        <Search className="pointer-events-none absolute top-1/2 left-5.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          disabled
          placeholder="Search tests"
          className="h-8 pl-8 text-xs"
          aria-label="Search tests"
        />
      </div>
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground">
        <FolderTree className="size-8 opacity-50" />
        <p className="text-sm">No project open</p>
        <p className="text-xs">Suites, folders and test cases appear here from Phase 2.</p>
      </div>
    </aside>
  );
}
