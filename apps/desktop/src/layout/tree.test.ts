import { describe, expect, it } from 'vitest';
import type { TestEntry_Serialize as TestEntry } from '@/ipc/bindings';
import { NO_FILTERS, buildTree, childOrder, coverage, findFolder, type FolderNode } from './tree';

const e = (id: string, folders: string[], extra: Partial<TestEntry> = {}): TestEntry => ({
  id,
  title: `Test ${id}`,
  path: `tests/${[...folders, id.toLowerCase()].join('/')}.test.yaml`,
  folders,
  tags: [],
  priority: null,
  kind: 'automated',
  stepCount: 1,
  requirements: [],
  owner: null,
  archived: false,
  custom: {},
  error: null,
  ...extra,
});

const names = (n: FolderNode) =>
  n.children.map((c) => (c.kind === 'folder' ? `F:${c.name}` : c.entry.id));

describe('buildTree', () => {
  const entries = [
    e('b', ['auth']),
    e('a', ['auth', 'login'], { tags: ['smoke'], priority: 'high', owner: 'ada' }),
    e('c', []),
    e('bad', ['auth'], { error: 'broken' }),
    e('old', ['auth'], { archived: true }),
  ];

  it('nests folders, respects _folder.yaml order and shows empty folders', () => {
    const root = buildTree(entries, NO_FILTERS, [
      { folders: [], description: null, order: ['c.test.yaml'] },
      { folders: ['auth'], description: 'Sign-in', order: ['b.test.yaml', 'login'] },
      { folders: ['empty'], description: null, order: [] },
    ]);
    expect(names(root)).toEqual(['c', 'F:auth', 'F:empty']);
    const auth = root.children[1] as FolderNode;
    expect(auth.description).toBe('Sign-in');
    expect(names(auth)).toEqual(['b', 'F:login', 'bad']);
    expect(auth.testIds.sort()).toEqual(['a', 'b']);
    expect(childOrder(auth)).toEqual(['b.test.yaml', 'login', 'bad.test.yaml']);
    expect(findFolder(root, ['auth', 'login'])?.path).toBe('auth/login');
    expect(findFolder(root, ['nope'])).toBeNull();
  });

  it('filters and hides archived unless asked', () => {
    expect(buildTree(entries, 'SMOKE').testIds).toEqual(['a']);
    expect(buildTree(entries, { ...NO_FILTERS, priorities: ['high'] }).testIds).toEqual(['a']);
    expect(buildTree(entries, { ...NO_FILTERS, owner: 'ada' }).testIds).toEqual(['a']);
    expect(
      buildTree(entries, { ...NO_FILTERS, statuses: ['failed'] }, [], { b: 'failed' }).testIds,
    ).toEqual(['b']);
    expect(
      buildTree(entries, { ...NO_FILTERS, statuses: ['notRun'] }, [], {
        b: 'failed',
      }).testIds.sort(),
    ).toEqual(['a', 'c']);
    const withArchived = buildTree(entries, { ...NO_FILTERS, showArchived: true });
    const auth = withArchived.children.find((c) => c.kind === 'folder') as FolderNode;
    expect(names(auth)).toContain('old');
    expect(withArchived.testIds).not.toContain('old'); // shown, never runnable
    expect(
      buildTree(entries, 'zzz', [{ folders: ['empty'], description: null, order: [] }]).children,
    ).toEqual([]);
  });
});

it('computes requirement coverage', () => {
  const rows = coverage(
    [
      e('a', [], { requirements: ['REQ-2', 'REQ-10'] }),
      e('b', [], { requirements: ['REQ-2'] }),
      e('z', [], { requirements: ['REQ-9'], archived: true }),
    ],
    [
      { id: 'REQ-1', title: 'Login' },
      { id: 'REQ-2', title: null },
    ],
    { a: 'passed', b: 'failed' },
  );
  expect(rows.map((r) => [r.id, r.state, r.tests.length])).toEqual([
    ['REQ-1', 'uncovered', 0],
    ['REQ-2', 'failing', 2],
    ['REQ-10', 'passing', 1],
  ]);
});
