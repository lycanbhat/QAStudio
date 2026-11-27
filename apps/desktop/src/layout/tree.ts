/** Build the suite/folder/test tree from flat project entries. */
import type { TestEntry_Serialize as TestEntry } from '@/ipc/bindings';

export interface FolderNode {
  kind: 'folder';
  name: string;
  /** Slash-joined folder path, unique key. */
  path: string;
  children: TreeNode[];
  /** Runnable tests anywhere below this folder. */
  testIds: string[];
}
export interface TestNode {
  kind: 'test';
  entry: TestEntry;
}
export type TreeNode = FolderNode | TestNode;

export function matches(e: TestEntry, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [e.title, e.id, e.path, ...e.tags].some((s) => s.toLowerCase().includes(q));
}

export function buildTree(entries: TestEntry[], query = ''): FolderNode {
  const root: FolderNode = { kind: 'folder', name: '', path: '', children: [], testIds: [] };
  for (const e of entries) {
    if (!matches(e, query)) continue;
    let node = root;
    const chain: FolderNode[] = [root];
    for (const name of e.folders) {
      const path = node.path ? `${node.path}/${name}` : name;
      let child = node.children.find(
        (c): c is FolderNode => c.kind === 'folder' && c.name === name,
      );
      if (!child) {
        child = { kind: 'folder', name, path, children: [], testIds: [] };
        node.children.push(child);
      }
      node = child;
      chain.push(node);
    }
    node.children.push({ kind: 'test', entry: e });
    if (!e.error) for (const f of chain) f.testIds.push(e.id);
  }
  const sort = (f: FolderNode) => {
    f.children.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      const an = a.kind === 'folder' ? a.name : a.entry.path;
      const bn = b.kind === 'folder' ? b.name : b.entry.path;
      return an.localeCompare(bn);
    });
    f.children.forEach((c) => c.kind === 'folder' && sort(c));
  };
  sort(root);
  return root;
}
