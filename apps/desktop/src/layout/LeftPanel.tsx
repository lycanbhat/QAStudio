import {
  useEffect,
  useMemo,
  useState,
  type DragEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { isNotAProject } from '@/project/actions';
import { openNewProject } from '@/project/store';
import {
  AlertTriangle,
  Archive,
  ChevronRight,
  ClipboardCheck,
  Copy,
  FileDown,
  FilePlus,
  FileText,
  FileUp,
  Filter,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderTree,
  History,
  MoreHorizontal,
  Pencil,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
  Send,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/menu';
import { inTauri } from '@/ipc';
import type { Status } from '@/ipc/bindings';
import { focusTest, openProject, reloadProject, startRun } from '@/run/actions';
import { StatusIcon } from '@/run/StatusIcon';
import { useWorkspace } from '@/stores/workspace';
import {
  CODE_FORMATS,
  createTest,
  exportSpec,
  importSpec,
  type CodeFormat,
} from '@/editor/actions';
import {
  allTestIds,
  bulkUpdate,
  cloneTest,
  createFolder,
  deleteFolder,
  exportSheet,
  importSheet,
  moveTests,
  renameFolder,
  reorderFolder,
} from '@/manage/actions';
import { openTestDoc } from '@/manage/testDocStore';
import { sendCasesToTestRail } from '@/manage/testrail';
import { PANEL_EVENT, type PanelAction } from '@/lib/menu';
import { startManualRun } from '@/manual/actions';
import { openHistory } from '@/manage/historyStore';
import { cn } from '@/lib/utils';
import { BrandLogo } from '@/components/BrandLogo';
import { Credit } from '@/components/Credit';
import {
  activeFilterCount,
  buildTree,
  childOrder,
  type FolderNode,
  type TestNode,
  type TreeNode,
} from './tree';

const DRAG_TYPE = 'application/x-qas-tests';

async function pickProject() {
  const dir = await openDialog({ directory: true, title: 'Open QA Studio project' });
  if (typeof dir !== 'string') return;
  try {
    await openProject(dir);
  } catch (e) {
    // A plain folder (e.g. your app's repo): offer to make it a project.
    if (isNotAProject(e)) openNewProject(dir);
  }
}

/** Inline text prompt shown under the header (new test / folder, rename, tag…). */
interface Prompt {
  label: string;
  initial?: string;
  allowEmpty?: boolean;
  submit: (value: string) => void;
}

function draggedIds(e: DragEvent): string[] {
  try {
    return JSON.parse(e.dataTransfer.getData(DRAG_TYPE) || '[]') as string[];
  } catch {
    return [];
  }
}

const splitFolders = (v: string) =>
  v
    .split('/')
    .map((x) => x.trim())
    .filter(Boolean);

function TestRow({
  node,
  depth,
  parent,
  setPrompt,
}: {
  node: TestNode;
  depth: number;
  parent: FolderNode;
  setPrompt: (p: Prompt) => void;
}) {
  const e = node.entry;
  const selected = useWorkspace((s) => s.selected.includes(e.id));
  const focused = useWorkspace((s) => s.focused === e.id);
  const last = useWorkspace((s) => s.lastStatus[e.id]) as Status | undefined;
  const gitEnabled = useWorkspace((s) => s.project?.git ?? false);
  const [dropBefore, setDropBefore] = useState(false);

  const onClick = (ev: MouseEvent) => {
    const ws = useWorkspace.getState();
    if (ev.metaKey || ev.ctrlKey) {
      ws.toggle(e.id);
      return;
    }
    if (ev.shiftKey && ws.focused) {
      // Range select among siblings.
      const ids = parent.children
        .filter((c): c is TestNode => c.kind === 'test')
        .map((c) => c.entry.id);
      const a = ids.indexOf(ws.focused);
      const b = ids.indexOf(e.id);
      if (a >= 0 && b >= 0) {
        ws.select(ids.slice(Math.min(a, b), Math.max(a, b) + 1), ws.focused);
        return;
      }
    }
    void focusTest(e.id).then(
      (ok) => ok && useWorkspace.getState().select(e.error ? [] : [e.id], e.id),
    );
  };

  const onDragStart = (ev: DragEvent) => {
    const ws = useWorkspace.getState();
    const ids = ws.selected.includes(e.id) ? ws.selected : [e.id];
    ev.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids));
    ev.dataTransfer.effectAllowed = 'move';
  };

  const onDrop = (ev: DragEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
    setDropBefore(false);
    const ids = draggedIds(ev).filter((id) => id !== e.id);
    if (!ids.length) return;
    const tests = useWorkspace.getState().project?.tests ?? [];
    const moving = tests.filter((t) => ids.includes(t.id));
    if (!moving.every((t) => t.folders.join('/') === parent.path)) {
      void moveTests(ids, parent.folders);
      return;
    }
    // Same folder: reorder, inserting before this row.
    const files = moving.map((t) => t.path.slice(t.path.lastIndexOf('/') + 1));
    const order = childOrder(parent).filter((n) => !files.includes(n));
    order.splice(order.indexOf(node.file), 0, ...files);
    void reorderFolder(parent.folders, order);
  };

  return (
    <div
      onDragOver={(ev) => {
        if (ev.dataTransfer.types.includes(DRAG_TYPE)) {
          ev.preventDefault();
          setDropBefore(true);
        }
      }}
      onDragLeave={() => setDropBefore(false)}
      onDrop={onDrop}
      className={cn(
        'group/row relative',
        dropBefore &&
          'before:absolute before:inset-x-2 before:top-0 before:h-0.5 before:bg-sky-500',
      )}
    >
      <button
        type="button"
        draggable={!e.error}
        onDragStart={onDragStart}
        onClick={onClick}
        className={cn(
          'flex w-full items-center gap-1.5 rounded-md py-1 pr-7 text-left text-sm hover:bg-accent',
          selected && 'bg-accent',
          focused && 'ring-1 ring-ring/50',
          e.archived && 'opacity-60',
        )}
        style={{ paddingLeft: 8 + depth * 14 }}
        title={e.error ?? `${e.id} · ${e.path}`}
        data-testid={`tree-test-${e.id}`}
      >
        {e.error ? (
          <AlertTriangle className="size-3.5 shrink-0 text-amber-500" />
        ) : e.archived ? (
          <Archive className="size-3.5 shrink-0 text-muted-foreground" />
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
        {e.kind !== 'automated' && (
          <span className="text-[10px] text-muted-foreground uppercase">{e.kind}</span>
        )}
        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
          {e.error ? '' : e.id}
        </span>
      </button>
      {!e.error && (
        <Menu>
          <MenuTrigger asChild>
            <button
              type="button"
              className="absolute top-1 right-1 rounded p-0.5 opacity-0 group-hover/row:opacity-100 hover:bg-background data-[state=open]:opacity-100"
              aria-label={`Actions for ${e.title}`}
            >
              <MoreHorizontal className="size-3.5" />
            </button>
          </MenuTrigger>
          <MenuContent>
            <MenuItem
              disabled={e.archived}
              onSelect={() =>
                void focusTest(e.id).then((ok) => {
                  if (!ok) return;
                  useWorkspace.getState().select([e.id], e.id);
                  return startRun();
                })
              }
            >
              <Play /> Run
            </MenuItem>
            <MenuItem disabled={e.archived} onSelect={() => void startManualRun(e.id)}>
              <ClipboardCheck /> Run manually
            </MenuItem>
            <MenuItem onSelect={() => openTestDoc({ ids: [e.id] })}>
              <FileText /> Test case document…
            </MenuItem>
            <MenuItem onSelect={() => void sendCasesToTestRail([e.id])}>
              <Send /> Send to TestRail
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={() => void cloneTest(e.id)}>
              <Copy /> Clone
            </MenuItem>
            <MenuItem onSelect={() => void bulkUpdate([e.id], { archived: !e.archived })}>
              <Archive /> {e.archived ? 'Unarchive' : 'Archive'}
            </MenuItem>
            <MenuItem disabled={!gitEnabled} onSelect={() => void openHistory(e.id)}>
              <History /> History{gitEnabled ? '' : ' (needs Git)'}
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              onSelect={() =>
                setPrompt({
                  label: `Move ${e.id} to folder (e.g. auth/login; empty = tests/)`,
                  initial: e.folders.join('/'),
                  allowEmpty: true,
                  submit: (v) => void moveTests([e.id], splitFolders(v)),
                })
              }
            >
              <Folder /> Move to…
            </MenuItem>
          </MenuContent>
        </Menu>
      )}
    </div>
  );
}

function FolderRow({
  node,
  depth,
  setPrompt,
}: {
  node: FolderNode;
  depth: number;
  setPrompt: (p: Prompt) => void;
}) {
  const [open, setOpen] = useState(true);
  const [over, setOver] = useState(false);
  const allSelected = useWorkspace(
    (s) => node.testIds.length > 0 && node.testIds.every((id) => s.selected.includes(id)),
  );
  return (
    <div>
      <div
        className={cn(
          'group/row relative flex items-center rounded-md hover:bg-accent',
          allSelected && 'bg-accent/60',
          over && 'ring-2 ring-sky-500',
        )}
        style={{ paddingLeft: 2 + depth * 14 }}
        onDragOver={(ev) => {
          if (ev.dataTransfer.types.includes(DRAG_TYPE)) {
            ev.preventDefault();
            ev.stopPropagation();
            setOver(true);
          }
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          setOver(false);
          const ids = draggedIds(ev);
          if (ids.length) void moveTests(ids, node.folders);
        }}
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
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pr-7 text-left text-sm font-medium"
          onClick={() => useWorkspace.getState().select(node.testIds, null)}
          title={node.description ?? `Select ${node.testIds.length} test(s) in ${node.path}`}
        >
          {open ? (
            <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <Folder className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate">{node.name}</span>
          <span className="ml-auto text-[10px] text-muted-foreground">{node.testIds.length}</span>
        </button>
        <Menu>
          <MenuTrigger asChild>
            <button
              type="button"
              className="absolute top-1 right-1 rounded p-0.5 opacity-0 group-hover/row:opacity-100 hover:bg-background data-[state=open]:opacity-100"
              aria-label={`Actions for folder ${node.name}`}
            >
              <MoreHorizontal className="size-3.5" />
            </button>
          </MenuTrigger>
          <MenuContent>
            <MenuItem
              onSelect={() =>
                setPrompt({
                  label: `New test in ${node.path}`,
                  submit: (v) => void createTest(v, node.folders),
                })
              }
            >
              <FilePlus /> New test here
            </MenuItem>
            <MenuItem
              onSelect={() =>
                setPrompt({
                  label: `New folder in ${node.path}`,
                  submit: (v) => void createFolder(node.folders, v),
                })
              }
            >
              <FolderPlus /> New sub-folder
            </MenuItem>
            <MenuItem
              onSelect={() =>
                setPrompt({
                  label: `Rename ${node.path}`,
                  initial: node.name,
                  submit: (v) => void renameFolder(node.folders, v),
                })
              }
            >
              <Pencil /> Rename
            </MenuItem>
            <MenuItem
              disabled={node.children.length > 0}
              onSelect={() => void deleteFolder(node.folders)}
            >
              <Trash2 /> Delete{node.children.length > 0 ? ' (not empty)' : ''}
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              disabled={!node.testIds.length}
              onSelect={() => openTestDoc({ ids: node.testIds })}
            >
              <FileText /> Test case document…
            </MenuItem>
            <MenuItem
              disabled={!node.testIds.length}
              onSelect={() => void sendCasesToTestRail(node.testIds)}
            >
              <Send /> Send folder to TestRail
            </MenuItem>
            <MenuItem
              disabled={!node.testIds.length}
              onSelect={() => void exportSheet(node.testIds, 'xlsx')}
            >
              <FileDown /> Export folder to Excel
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
      {open && <Children parent={node} depth={depth + 1} setPrompt={setPrompt} />}
    </div>
  );
}

function Children({
  parent,
  depth,
  setPrompt,
}: {
  parent: FolderNode;
  depth: number;
  setPrompt: (p: Prompt) => void;
}) {
  return (
    <>
      {parent.children.map((n: TreeNode) =>
        n.kind === 'folder' ? (
          <FolderRow key={`f:${n.path}`} node={n} depth={depth} setPrompt={setPrompt} />
        ) : (
          <TestRow
            key={`t:${n.entry.path}`}
            node={n}
            depth={depth}
            parent={parent}
            setPrompt={setPrompt}
          />
        ),
      )}
    </>
  );
}

function Chip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'rounded-full border px-2 py-0.5 text-[11px]',
        active
          ? 'border-sky-500 bg-sky-500/15 text-sky-700 dark:text-sky-300'
          : 'text-muted-foreground hover:bg-accent',
      )}
    >
      {children}
    </button>
  );
}

const toggle = (list: string[], v: string) =>
  list.includes(v) ? list.filter((x) => x !== v) : [...list, v];

function FilterPanel() {
  const filters = useWorkspace((s) => s.filters);
  const setFilters = useWorkspace((s) => s.setFilters);
  const tests = useWorkspace((s) => s.project?.tests);
  const tags = useMemo(() => [...new Set((tests ?? []).flatMap((t) => t.tags))].sort(), [tests]);
  const owners = useMemo(
    () => [...new Set((tests ?? []).map((t) => t.owner).filter((o): o is string => !!o))].sort(),
    [tests],
  );
  const n = activeFilterCount(filters);
  const group = (
    label: string,
    values: string[],
    selected: string[],
    key: 'priorities' | 'kinds' | 'statuses' | 'tags',
    show = (v: string) => v,
  ) => (
    <div>
      <p className="mb-1 text-[11px] text-muted-foreground">{label}</p>
      <div className="flex max-h-24 flex-wrap gap-1 overflow-auto">
        {values.map((v) => (
          <Chip
            key={v}
            active={selected.includes(v)}
            onClick={() => setFilters({ [key]: toggle(selected, v) })}
          >
            {show(v)}
          </Chip>
        ))}
      </div>
    </div>
  );
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant={n ? 'secondary' : 'ghost'}
          size="icon-sm"
          aria-label="Filters"
          className="relative"
        >
          <Filter />
          {n > 0 && (
            <span className="absolute -top-1 -right-1 rounded-full bg-sky-600 px-1 text-[9px] text-white">
              {n}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="space-y-3">
        {group(
          'Priority',
          ['critical', 'high', 'medium', 'low', 'none'],
          filters.priorities,
          'priorities',
        )}
        {group('Type', ['automated', 'hybrid', 'manual'], filters.kinds, 'kinds')}
        {group(
          'Last result (this session)',
          ['passed', 'failed', 'blocked', 'skipped', 'notRun'],
          filters.statuses,
          'statuses',
          (v) => (v === 'notRun' ? 'not run' : v),
        )}
        {tags.length > 0 &&
          group('Tags (all must match)', tags, filters.tags, 'tags', (v) => `#${v}`)}
        {owners.length > 0 && (
          <div>
            <p className="mb-1 text-[11px] text-muted-foreground">Owner</p>
            <div className="flex flex-wrap gap-1">
              {owners.map((o) => (
                <Chip
                  key={o}
                  active={filters.owner === o}
                  onClick={() => setFilters({ owner: filters.owner === o ? null : o })}
                >
                  {o}
                </Chip>
              ))}
            </div>
          </div>
        )}
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={filters.showArchived}
            onChange={(e) => setFilters({ showArchived: e.target.checked })}
          />{' '}
          Show archived tests
        </label>
        {n > 0 && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() =>
              setFilters({
                tags: [],
                priorities: [],
                kinds: [],
                owner: null,
                statuses: [],
                showArchived: false,
              })
            }
          >
            Clear filters
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}

function BulkBar({ setPrompt }: { setPrompt: (p: Prompt) => void }) {
  const selected = useWorkspace((s) => s.selected);
  const tests = useWorkspace((s) => s.project?.tests);
  if (selected.length < 2) return null;
  const chosen = (tests ?? []).filter((t) => selected.includes(t.id));
  const tags = [...new Set(chosen.flatMap((t) => t.tags))].sort();
  const allArchived = chosen.every((t) => t.archived);
  return (
    <div
      className="flex items-center gap-1 border-t bg-sky-500/5 px-2 py-1.5 text-xs"
      data-testid="bulk-bar"
    >
      <span className="font-medium">{selected.length} selected</span>
      <Menu>
        <MenuTrigger asChild>
          <Button size="xs" variant="outline" className="ml-auto">
            Edit…
          </Button>
        </MenuTrigger>
        <MenuContent align="end">
          <MenuLabel>Priority</MenuLabel>
          {['critical', 'high', 'medium', 'low'].map((p) => (
            <MenuItem key={p} onSelect={() => void bulkUpdate(selected, { priority: p })}>
              Set {p}
            </MenuItem>
          ))}
          <MenuItem onSelect={() => void bulkUpdate(selected, { priority: '' })}>
            Clear priority
          </MenuItem>
          <MenuSeparator />
          <MenuLabel>Type</MenuLabel>
          {['automated', 'hybrid', 'manual'].map((k) => (
            <MenuItem key={k} onSelect={() => void bulkUpdate(selected, { kind: k })}>
              Set {k}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem
            onSelect={() =>
              setPrompt({
                label: `Add tags to ${selected.length} tests (comma separated)`,
                submit: (v) =>
                  void bulkUpdate(selected, { addTags: v.split(',').map((x) => x.trim()) }),
              })
            }
          >
            Add tags…
          </MenuItem>
          {tags.map((t) => (
            <MenuItem key={t} onSelect={() => void bulkUpdate(selected, { removeTags: [t] })}>
              Remove #{t}
            </MenuItem>
          ))}
          <MenuItem
            onSelect={() =>
              setPrompt({
                label: `Owner for ${selected.length} tests (empty clears)`,
                allowEmpty: true,
                submit: (v) => void bulkUpdate(selected, { owner: v }),
              })
            }
          >
            Set owner…
          </MenuItem>
          <MenuItem
            onSelect={() =>
              setPrompt({
                label: `Move ${selected.length} tests to folder (empty = tests/)`,
                allowEmpty: true,
                submit: (v) => void moveTests(selected, splitFolders(v)),
              })
            }
          >
            Move to folder…
          </MenuItem>
          <MenuItem onSelect={() => void bulkUpdate(selected, { archived: !allArchived })}>
            {allArchived ? 'Unarchive' : 'Archive'}
          </MenuItem>
          <MenuSeparator />
          <MenuItem onSelect={() => openTestDoc({ ids: selected })}>Test case document…</MenuItem>
          <MenuItem onSelect={() => void sendCasesToTestRail(selected)}>Send to TestRail</MenuItem>
          <MenuItem onSelect={() => void exportSheet(selected, 'xlsx')}>Export to Excel</MenuItem>
          <MenuItem onSelect={() => void exportSheet(selected, 'csv')}>Export to CSV</MenuItem>
          <MenuSeparator />
          <MenuLabel>Export as code</MenuLabel>
          {(Object.keys(CODE_FORMATS) as CodeFormat[]).map((f) => (
            <MenuItem key={f} onSelect={() => void exportSpec(selected, 'tests', f)}>
              {CODE_FORMATS[f].label}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="Clear selection"
        onClick={() => useWorkspace.getState().select([], null)}
      >
        <X />
      </Button>
    </div>
  );
}

function Hint({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function LeftPanel() {
  const project = useWorkspace((s) => s.project);
  const filters = useWorkspace((s) => s.filters);
  const setQuery = useWorkspace((s) => s.setQuery);
  const selectedCount = useWorkspace((s) => s.selected.length);
  const lastStatus = useWorkspace((s) => s.lastStatus);
  const focused = useWorkspace((s) => s.focused);
  const tree = useMemo(
    () => (project ? buildTree(project.tests, filters, project.folders, lastStatus) : null),
    [project, filters, lastStatus],
  );
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [value, setValue] = useState('');
  const focusedFolders = project?.tests.find((t) => t.id === focused)?.folders ?? [];
  const ask = (p: Prompt) => {
    setValue(p.initial ?? '');
    setPrompt(p);
  };
  const exportIds = () => {
    const sel = useWorkspace.getState().selected;
    return sel.length ? sel : allTestIds();
  };
  // Menu bar items that need this panel (prompts, the search box).
  useEffect(() => {
    const onMenu = (e: Event) => {
      const action = (e as CustomEvent<PanelAction>).detail;
      if (action === 'open_project') return void pickProject();
      if (!useWorkspace.getState().project) return;
      const folders =
        useWorkspace.getState().project?.tests.find((t) => t.id === useWorkspace.getState().focused)
          ?.folders ?? [];
      if (action === 'new_test') {
        ask({
          label: `New test${folders.length ? ` in ${folders.join('/')}` : ''}`,
          submit: (v) => void createTest(v, folders),
        });
      } else if (action === 'new_folder') {
        ask({ label: 'New folder (under tests/)', submit: (v) => void createFolder([], v) });
      } else if (action === 'find') {
        const input = document.getElementById('tree-search') as HTMLInputElement | null;
        input?.focus();
        input?.select();
      }
    };
    window.addEventListener(PANEL_EVENT, onMenu);
    return () => window.removeEventListener(PANEL_EVENT, onMenu);
  });

  return (
    <aside className="flex h-full flex-col">
      <div className="flex items-center gap-0.5 px-3 pt-2.5 pb-2">
        <h2 className="min-w-0 flex-1 truncate text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {project ? project.name : 'Tests'}
        </h2>
        {project && (
          <>
            <Menu>
              <Hint label="New test or folder">
                <MenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label="New">
                    <FilePlus />
                  </Button>
                </MenuTrigger>
              </Hint>
              <MenuContent>
                <MenuItem
                  onSelect={() =>
                    ask({
                      label: `New test${focusedFolders.length ? ` in ${focusedFolders.join('/')}` : ''}`,
                      submit: (v) => void createTest(v, focusedFolders),
                    })
                  }
                >
                  <FilePlus /> New test
                </MenuItem>
                <MenuItem
                  onSelect={() =>
                    ask({
                      label: 'New folder (under tests/)',
                      submit: (v) => void createFolder([], v),
                    })
                  }
                >
                  <FolderPlus /> New folder
                </MenuItem>
              </MenuContent>
            </Menu>
            <Menu>
              <Hint label="Import tests">
                <MenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label="Import">
                    <FileUp />
                  </Button>
                </MenuTrigger>
              </Hint>
              <MenuContent>
                <MenuItem onSelect={() => void importSheet(focusedFolders)}>
                  From CSV / Excel…
                </MenuItem>
                <MenuItem onSelect={() => void importSpec()}>
                  From Playwright .spec.ts or Gherkin .feature…
                </MenuItem>
              </MenuContent>
            </Menu>
            <Menu>
              <Hint label={selectedCount ? `Export ${selectedCount} selected` : 'Export all tests'}>
                <MenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label="Export">
                    <FileDown />
                  </Button>
                </MenuTrigger>
              </Hint>
              <MenuContent>
                <MenuLabel>{selectedCount ? `${selectedCount} selected` : 'All tests'}</MenuLabel>
                <MenuItem onSelect={() => openTestDoc({ ids: exportIds() })}>
                  Test case document (Word, PDF)…
                </MenuItem>
                <MenuSeparator />
                <MenuItem onSelect={() => void exportSheet(exportIds(), 'xlsx')}>
                  To Excel (.xlsx)…
                </MenuItem>
                <MenuItem onSelect={() => void exportSheet(exportIds(), 'csv')}>To CSV…</MenuItem>
                <MenuSeparator />
                <MenuLabel>As code</MenuLabel>
                {(Object.keys(CODE_FORMATS) as CodeFormat[]).map((f) => (
                  <MenuItem
                    key={f}
                    onSelect={() =>
                      void exportSpec(
                        exportIds(),
                        project.name.replace(/[^\w-]+/g, '-').toLowerCase(),
                        f,
                      )
                    }
                  >
                    {CODE_FORMATS[f].label}…
                  </MenuItem>
                ))}
              </MenuContent>
            </Menu>
            <Hint label="Reload test files from disk">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Reload tests"
                onClick={() => void reloadProject()}
              >
                <RefreshCw />
              </Button>
            </Hint>
          </>
        )}
        <Hint label="New project…">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="New project"
            disabled={!inTauri()}
            onClick={() => openNewProject()}
          >
            <FolderPlus />
          </Button>
        </Hint>
        <Hint label="Open project folder…">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Open project"
            disabled={!inTauri()}
            onClick={() => void pickProject()}
          >
            <FolderOpen />
          </Button>
        </Hint>
      </div>

      {project ? (
        <>
          {prompt && (
            <form
              className="space-y-1 px-3 pb-2"
              onSubmit={(e) => {
                e.preventDefault();
                const v = value.trim();
                if (v || prompt.allowEmpty) prompt.submit(v);
                setPrompt(null);
              }}
            >
              <p className="text-[11px] text-muted-foreground">{prompt.label}</p>
              <div className="flex gap-1">
                <Input
                  autoFocus
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  onKeyDown={(e) => e.key === 'Escape' && setPrompt(null)}
                  className="h-8 text-xs"
                  aria-label={prompt.label}
                />
                <Button type="submit" size="sm">
                  OK
                </Button>
              </div>
            </form>
          )}
          <div className="flex items-center gap-1 px-3 pb-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={filters.query}
                onChange={(e) => setQuery(e.target.value)}
                id="tree-search"
                placeholder="Search title, id, tag, requirement"
                className="h-8 pl-8 text-xs"
                aria-label="Search tests"
              />
            </div>
            <FilterPanel />
          </div>
          <div
            className="min-h-0 flex-1 overflow-auto px-1.5 pb-8"
            role="tree"
            aria-label="Tests"
            onDragOver={(ev) => {
              if (ev.dataTransfer.types.includes(DRAG_TYPE)) ev.preventDefault();
            }}
            onDrop={(ev) => {
              // Dropped on empty space: move to the tests/ root.
              ev.preventDefault();
              const ids = draggedIds(ev);
              const tests = useWorkspace.getState().project?.tests ?? [];
              if (ids.length && tests.some((t) => ids.includes(t.id) && t.folders.length > 0))
                void moveTests(ids, []);
            }}
          >
            {tree && tree.children.length > 0 ? (
              <Children parent={tree} depth={0} setPrompt={ask} />
            ) : (
              <p className="p-4 text-center text-xs text-muted-foreground">
                {project.tests.length === 0
                  ? 'No *.test.yaml files under tests/'
                  : 'No tests match'}
              </p>
            )}
          </div>
          <BulkBar setPrompt={ask} />
          <div className="border-t px-3 py-1.5 text-[11px] text-muted-foreground">
            {project.tests.filter((t) => !t.archived).length} tests · {selectedCount} selected ·
            drag to move · ⌘/Ctrl/Shift-click to select
          </div>
        </>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-muted-foreground">
          <FolderTree className="size-8 opacity-50" />
          <p className="text-sm">No project open</p>
          <div className="flex flex-col gap-2">
            <Button size="sm" disabled={!inTauri()} onClick={() => openNewProject()}>
              <FolderPlus /> New project…
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!inTauri()}
              onClick={() => void pickProject()}
            >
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
      <div
        className="flex items-center justify-between gap-2 border-t px-3 py-1.5 text-[10px]"
        data-testid="credit"
      >
        <BrandLogo size="sm" />
        <Credit />
      </div>
    </aside>
  );
}
