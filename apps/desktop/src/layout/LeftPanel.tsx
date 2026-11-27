import { useMemo, useState, type MouseEvent } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import {
  AlertTriangle,
  ChevronRight,
  FileDown,
  FilePlus,
  FileUp,
  FileText,
  Folder,
  FolderOpen,
  FolderTree,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { inTauri } from '@/ipc';
import type { Status } from '@/ipc/bindings';
import { focusTest, openProject, reloadProject } from '@/run/actions';
import { StatusIcon } from '@/run/StatusIcon';
import { useWorkspace } from '@/stores/workspace';
import { cn } from '@/lib/utils';
import { buildTree, type FolderNode, type TestNode, type TreeNode } from './tree';
import { createTest, exportSpec, importSpec } from '@/editor/actions';

async function pickProject() {
  const dir = await openDialog({ directory: true, title: 'Open QA Studio project' });
  if (typeof dir === 'string') await openProject(dir).catch(() => undefined);
}

function TestRow({ node, depth }: { node: TestNode; depth: number }) {
  const e = node.entry;
  const selected = useWorkspace((s) => s.selected.includes(e.id));
  const focused = useWorkspace((s) => s.focused === e.id);
  const last = useWorkspace((s) => s.lastStatus[e.id]) as Status | undefined;

  const onClick = (ev: MouseEvent) => {
    const ws = useWorkspace.getState();
    if (ev.metaKey || ev.ctrlKey) {
      ws.toggle(e.id);
      return;
    }
    ws.select(e.error ? [] : [e.id], e.id);
    if (!e.error) void focusTest(e.id);
  };

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-sm hover:bg-accent',
        selected && 'bg-accent',
        focused && 'ring-1 ring-ring/50',
      )}
      style={{ paddingLeft: 8 + depth * 14 }}
      title={e.error ?? `${e.id} · ${e.path}`}
      data-testid={`tree-test-${e.id}`}
    >
      {e.error ? (
        <AlertTriangle className="size-3.5 shrink-0 text-amber-500" />
      ) : last ? (
        <StatusIcon status={last} />
      ) : (
        <FileText className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      <span
        className={cn('min-w-0 flex-1 truncate', e.error && 'text-muted-foreground line-through')}
      >
        {e.title}
      </span>
      {e.kind === 'manual' && (
        <span className="text-[10px] text-muted-foreground uppercase">manual</span>
      )}
      <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
        {e.error ? '' : e.id}
      </span>
    </button>
  );
}

function FolderRow({ node, depth }: { node: FolderNode; depth: number }) {
  const [open, setOpen] = useState(true);
  const allSelected = useWorkspace(
    (s) => node.testIds.length > 0 && node.testIds.every((id) => s.selected.includes(id)),
  );
  return (
    <div>
      <div
        className={cn(
          'flex items-center rounded-md hover:bg-accent',
          allSelected && 'bg-accent/60',
        )}
        style={{ paddingLeft: 2 + depth * 14 }}
      >
        <button
          type="button"
          className="p-1"
          aria-label={open ? 'Collapse' : 'Expand'}
          onClick={() => setOpen(!open)}
        >
          <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
        </button>
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pr-2 text-left text-sm font-medium"
          onClick={() => useWorkspace.getState().select(node.testIds, null)}
          title={`Select ${node.testIds.length} test(s) in ${node.path}`}
        >
          {open ? (
            <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <Folder className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate">{node.name}</span>
          <span className="ml-auto text-[10px] text-muted-foreground">{node.testIds.length}</span>
        </button>
      </div>
      {open && <Children nodes={node.children} depth={depth + 1} />}
    </div>
  );
}

function Children({ nodes, depth }: { nodes: TreeNode[]; depth: number }) {
  return (
    <>
      {nodes.map((n) =>
        n.kind === 'folder' ? (
          <FolderRow key={`f:${n.path}`} node={n} depth={depth} />
        ) : (
          <TestRow key={`t:${n.entry.path}`} node={n} depth={depth} />
        ),
      )}
    </>
  );
}

export function LeftPanel() {
  const project = useWorkspace((s) => s.project);
  const query = useWorkspace((s) => s.query);
  const setQuery = useWorkspace((s) => s.setQuery);
  const selectedCount = useWorkspace((s) => s.selected.length);
  const tree = useMemo(() => (project ? buildTree(project.tests, query) : null), [project, query]);
  const [naming, setNaming] = useState(false);
  const [newTitle, setNewTitle] = useState('');

  return (
    <aside className="flex h-full flex-col">
      <div className="flex items-center gap-1 px-3 pt-2.5 pb-2">
        <h2 className="min-w-0 flex-1 truncate text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {project ? project.name : 'Tests'}
        </h2>
        {project && (
          <>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="New test"
                  onClick={() => setNaming(true)}
                >
                  <FilePlus />
                </Button>
              </TooltipTrigger>
              <TooltipContent>New test (in the selected test&apos;s folder)</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Import Playwright test"
                  onClick={() => void importSpec()}
                >
                  <FileUp />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Import a Playwright .spec.ts</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Export selected tests"
                  disabled={selectedCount === 0}
                  onClick={() =>
                    void exportSpec(
                      useWorkspace.getState().selected,
                      project.name.replace(/[^\w-]+/g, '-').toLowerCase(),
                    )
                  }
                >
                  <FileDown />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Export selected tests as a Playwright .spec.ts</TooltipContent>
            </Tooltip>
          </>
        )}
        {project && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Reload tests"
                onClick={() => void reloadProject()}
              >
                <RefreshCw />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Reload test files from disk</TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Open project"
              disabled={!inTauri()}
              onClick={() => void pickProject()}
            >
              <FolderOpen />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Open project folder…</TooltipContent>
        </Tooltip>
      </div>

      {project ? (
        <>
          {naming && (
            <form
              className="flex gap-1 px-3 pb-2"
              onSubmit={(e) => {
                e.preventDefault();
                const title = newTitle.trim();
                if (title) void createTest(title);
                setNaming(false);
                setNewTitle('');
              }}
            >
              <Input
                autoFocus
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setNaming(false)}
                placeholder="New test title"
                className="h-8 text-xs"
                aria-label="New test title"
              />
              <Button type="submit" size="sm" disabled={!newTitle.trim()}>
                Create
              </Button>
            </form>
          )}
          <div className="relative px-3 pb-2">
            <Search className="pointer-events-none absolute top-1/2 left-5.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by title, id or tag"
              className="h-8 pl-8 text-xs"
              aria-label="Search tests"
            />
          </div>
          <div className="min-h-0 flex-1 overflow-auto px-1.5 pb-2" role="tree" aria-label="Tests">
            {tree && tree.children.length > 0 ? (
              <Children nodes={tree.children} depth={0} />
            ) : (
              <p className="p-4 text-center text-xs text-muted-foreground">
                {project.tests.length === 0
                  ? 'No *.test.yaml files under tests/'
                  : 'No tests match'}
              </p>
            )}
          </div>
          <div className="border-t px-3 py-1.5 text-[11px] text-muted-foreground">
            {project.tests.length} tests · {selectedCount} selected · ⌘/Ctrl-click to multi-select
          </div>
        </>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-muted-foreground">
          <FolderTree className="size-8 opacity-50" />
          <p className="text-sm">No project open</p>
          <div className="flex flex-col gap-2">
            <Button size="sm" disabled={!inTauri()} onClick={() => void pickProject()}>
              <FolderOpen /> Open project…
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!inTauri()}
              onClick={() => void openProject('demo').catch(() => undefined)}
            >
              <Sparkles /> Open demo project
            </Button>
          </div>
        </div>
      )}
    </aside>
  );
}
