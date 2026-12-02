import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestCase } from '@qastudio/protocol';
import { useEditor } from './store';

const doc: TestCase = {
  schemaVersion: 1,
  id: 'TC-1',
  title: 'T',
  steps: [{ id: 'a', action: 'navigate', value: '/' }],
};

describe('editor undo/redo', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useEditor.getState().load({
      entry: { id: 'TC-1', path: 'tests/t.test.yaml' },
      documentJson: JSON.stringify(doc),
      revision: 'r',
    } as never);
  });

  it('undoes and redoes step changes; typing in a burst is one step', () => {
    const ed = () => useEditor.getState();
    ed().insertStep({ action: 'click', target: { by: 'text', text: 'Go' } });
    expect(ed().draft?.steps).toHaveLength(2);
    vi.advanceTimersByTime(2000);
    for (const t of ['H', 'He', 'Hel', 'Hello']) {
      ed().edit((d) => {
        d.title = t;
      });
      vi.advanceTimersByTime(100);
    }
    expect(ed().draft?.title).toBe('Hello');
    ed().undo();
    expect(ed().draft?.title).toBe('T'); // the whole burst
    expect(ed().draft?.steps).toHaveLength(2);
    ed().undo();
    expect(ed().draft?.steps).toHaveLength(1);
    expect(ed().dirty).toBe(false);
    ed().undo(); // nothing left
    expect(ed().draft?.steps).toHaveLength(1);
    ed().redo();
    ed().redo();
    expect(ed().draft?.title).toBe('Hello');
    expect(ed().future).toHaveLength(0);
    ed().undo();
    ed().removeStep(1); // a new edit clears redo
    expect(ed().future).toHaveLength(0);
  });
});
