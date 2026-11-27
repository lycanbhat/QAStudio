import { describe, expect, it } from 'vitest';
import type { TestEntry_Serialize as TestEntry } from '@/ipc/bindings';
import { buildTree, type FolderNode } from './tree';

const e = (id: string, folders: string[], extra: Partial<TestEntry> = {}): TestEntry => ({
  id,
  title: `Test ${id}`,
  path: `tests/${[...folders, id].join('/')}.test.yaml`,
  folders,
  tags: [],
  priority: null,
  kind: 'automated',
  stepCount: 1,
  error: null,
  ...extra,
});

describe('buildTree', () => {
  const entries = [
    e('b', ['auth']),
    e('a', ['auth', 'login'], { tags: ['smoke'] }),
    e('c', []),
    e('bad', ['auth'], { error: 'broken' }),
  ];

  it('nests folders before tests and collects runnable ids', () => {
    const root = buildTree(entries);
    expect(root.children.map((c) => (c.kind === 'folder' ? `F:${c.name}` : c.entry.id))).toEqual([
      'F:auth',
      'c',
    ]);
    const auth = root.children[0] as FolderNode;
    expect(auth.children.map((c) => (c.kind === 'folder' ? `F:${c.name}` : c.entry.id))).toEqual([
      'F:login',
      'b',
      'bad',
    ]);
    expect(auth.testIds.sort()).toEqual(['a', 'b']);
    expect(root.testIds.sort()).toEqual(['a', 'b', 'c']);
    expect((auth.children[0] as FolderNode).path).toBe('auth/login');
  });

  it('filters by title, id or tag and prunes empty folders', () => {
    const root = buildTree(entries, 'SMOKE');
    expect(root.testIds).toEqual(['a']);
    expect(root.children).toHaveLength(1);
    expect(buildTree(entries, 'zzz').children).toEqual([]);
  });
});
