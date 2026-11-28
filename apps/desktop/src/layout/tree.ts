/** Build the suite/folder/test tree from flat project entries. */
import type {
  FolderEntry_Serialize as FolderEntry,
  Status,
  TestEntry_Serialize as TestEntry,
} from '@/ipc/bindings';

export interface FolderNode {
  kind: 'folder';
  name: string;
  /** Folder names from tests/ down to this folder. */
  folders: string[];
  /** Slash-joined path, unique key. */
  path: string;
  description: string | null;
  children: TreeNode[];
  /** Runnable (non-archived, valid) tests anywhere below this folder. */
  testIds: string[];
}
export interface TestNode {
  kind: 'test';
  entry: TestEntry;
  /** File name, used for ordering. */
  file: string;
}
export type TreeNode = FolderNode | TestNode;

export interface TreeFilters {
  query: string;
  tags: string[];
  priorities: string[];
  kinds: string[];
  owner: string | null;
  statuses: string[];
  showArchived: boolean;
}

export const NO_FILTERS: TreeFilters = {
  query: '',
  tags: [],
  priorities: [],
  kinds: [],
  owner: null,
  statuses: [],
  showArchived: false,
};

export function activeFilterCount(f: TreeFilters): number {
  return (
    f.tags.length +
    f.priorities.length +
    f.kinds.length +
    (f.owner ? 1 : 0) +
    f.statuses.length +
    (f.showArchived ? 1 : 0)
  );
}

export function matches(
  e: TestEntry,
  f: TreeFilters,
  lastStatus: Record<string, Status> = {},
): boolean {
  if (e.archived && !f.showArchived) return false;
  const q = f.query.trim().toLowerCase();
  if (
    q &&
    ![e.title, e.id, e.path, ...e.tags, ...e.requirements, e.owner ?? ''].some((s) =>
      s.toLowerCase().includes(q),
    )
  )
    return false;
  if (f.tags.length && !f.tags.every((t) => e.tags.includes(t))) return false;
  if (f.priorities.length && !f.priorities.includes(e.priority ?? 'none')) return false;
  if (f.kinds.length && !f.kinds.includes(e.kind)) return false;
  if (f.owner && e.owner !== f.owner) return false;
  if (f.statuses.length && !f.statuses.includes(lastStatus[e.id] ?? 'notRun')) return false;
  return true;
}

const fileOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export function buildTree(
  entries: TestEntry[],
  filters: TreeFilters | string = NO_FILTERS,
  folders: FolderEntry[] = [],
  lastStatus: Record<string, Status> = {},
): FolderNode {
  const f: TreeFilters = typeof filters === 'string' ? { ...NO_FILTERS, query: filters } : filters;
  const filtering = f.query.trim() !== '' || activeFilterCount(f) > (f.showArchived ? 1 : 0);
  const root: FolderNode = {
    kind: 'folder',
    name: '',
    folders: [],
    path: '',
    description: null,
    children: [],
    testIds: [],
  };
  const byPath = new Map<string, FolderNode>([['', root]]);
  const ensure = (names: string[]): FolderNode[] => {
    const chain = [root];
    let node = root;
    for (let i = 0; i < names.length; i++) {
      const path = names.slice(0, i + 1).join('/');
      let child = byPath.get(path);
      if (!child) {
        child = {
          kind: 'folder',
          name: names[i] ?? '',
          folders: names.slice(0, i + 1),
          path,
          description: null,
          children: [],
          testIds: [],
        };
        byPath.set(path, child);
        node.children.push(child);
      }
      node = child;
      chain.push(node);
    }
    return chain;
  };
  // Empty folders are shown too, but not while filtering.
  if (!filtering) for (const fe of folders) ensure(fe.folders);
  for (const fe of folders) {
    const node = byPath.get(fe.folders.join('/'));
    if (node) node.description = fe.description;
  }
  for (const e of entries) {
    if (!matches(e, f, lastStatus)) continue;
    const chain = ensure(e.folders);
    chain[chain.length - 1]?.children.push({ kind: 'test', entry: e, file: fileOf(e.path) });
    if (!e.error && !e.archived) for (const n of chain) n.testIds.push(e.id);
  }
  const orderOf = new Map(folders.map((fe) => [fe.folders.join('/'), fe.order]));
  const sort = (node: FolderNode) => {
    const order = orderOf.get(node.path) ?? [];
    const key = (c: TreeNode) => (c.kind === 'folder' ? c.name : c.file);
    const rank = (c: TreeNode) => {
      const i = order.indexOf(key(c));
      return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    node.children.sort((a, b) => {
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra - rb;
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      return key(a).localeCompare(key(b));
    });
    node.children.forEach((c) => c.kind === 'folder' && sort(c));
  };
  sort(root);
  return root;
}

/** Child names of a folder in display order (for writing `_folder.yaml`). */
export function childOrder(node: FolderNode): string[] {
  return node.children.map((c) => (c.kind === 'folder' ? c.name : c.file));
}

export function findFolder(root: FolderNode, folders: string[]): FolderNode | null {
  let node: FolderNode | undefined = root;
  for (const name of folders) {
    node = node?.children.find((c): c is FolderNode => c.kind === 'folder' && c.name === name);
    if (!node) return null;
  }
  return node ?? null;
}

export interface CoverageRow {
  id: string;
  title: string | null;
  tests: { id: string; title: string; status: Status | null }[];
  /** covered = has tests; status summary from the latest runs in this session. */
  state: 'uncovered' | 'notRun' | 'passing' | 'failing';
}

/** Requirements from the manifest plus every id referenced by a test. */
export function coverage(
  entries: TestEntry[],
  declared: { id: string; title: string | null }[],
  lastStatus: Record<string, Status>,
): CoverageRow[] {
  const rows = new Map<string, CoverageRow>();
  for (const r of declared)
    rows.set(r.id, { id: r.id, title: r.title, tests: [], state: 'uncovered' });
  for (const e of entries) {
    if (e.archived || e.error) continue;
    for (const req of e.requirements) {
      const row = rows.get(req) ?? { id: req, title: null, tests: [], state: 'uncovered' as const };
      row.tests.push({ id: e.id, title: e.title, status: lastStatus[e.id] ?? null });
      rows.set(req, row);
    }
  }
  for (const row of rows.values()) {
    if (!row.tests.length) row.state = 'uncovered';
    else if (
      row.tests.some((t) => t.status === 'failed' || t.status === 'error' || t.status === 'blocked')
    )
      row.state = 'failing';
    else if (row.tests.every((t) => t.status === 'passed')) row.state = 'passing';
    else row.state = 'notRun';
  }
  return [...rows.values()].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
}
