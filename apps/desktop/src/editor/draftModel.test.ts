import { describe, expect, it } from 'vitest';
import type { Step, TestCase } from '@qastudio/protocol';
import {
  applyRecorded,
  moveItem,
  newStepId,
  relativize,
  same,
  targetFromSuggestions,
  tidy,
  validate,
} from './draftModel';

const tc = (steps: Step[] = []): TestCase => ({ schemaVersion: 1, id: 'TC-1', title: 'T', steps });
const click = (id: string): Step => ({
  id,
  action: 'click',
  target: { by: 'css', selector: `#${id}` },
});

describe('draft model', () => {
  it('compares and tidies', () => {
    expect(same({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(same({ a: [1, 2] }, { a: [1, 3] })).toBe(false);
    expect(tidy({ a: '', b: [], c: { d: undefined }, steps: [], e: 'x', f: { g: 1 } })).toEqual({
      steps: [],
      e: 'x',
      f: { g: 1 },
    });
  });

  it('validates schema, duplicate step ids and empty titles', () => {
    expect(validate(tc([click('a')]))).toEqual([]);
    expect(validate(tc([click('a'), click('a')]))).toEqual(['Steps 1 and 2 share the id "a"']);
    expect(validate({ ...tc(), title: ' ' })).toContain('Title is required');
    const bad = validate({ ...tc(), steps: [{ id: 'x', action: 'clik' } as unknown as Step] });
    expect(bad.length).toBeGreaterThan(0);
  });

  it('generates ids and moves steps', () => {
    expect(newStepId(tc([click('s1'), click('s3')]))).toBe('s4');
    expect(newStepId(tc([click('s2'), click('s3')]))).toBe('s4');
    expect(moveItem([1, 2, 3, 4], 0, 2)).toEqual([2, 3, 1, 4]);
    expect(moveItem([1, 2, 3], 2, 0)).toEqual([3, 1, 2]);
  });

  it('relativizes URLs under the base URL only', () => {
    expect(relativize('http://h:1/login.html?x=1', 'http://h:1')).toBe('/login.html?x=1');
    expect(relativize('http://h:1/app/a', 'http://h:1/app/')).toBe('/a');
    expect(relativize('http://other/a', 'http://h:1')).toBe('http://other/a');
    expect(relativize('http://h:1/a', null)).toBe('http://h:1/a');
  });

  it('applies recorded steps with replacement of recorded steps only', () => {
    let t = tc([click('s1')]);
    let ids: string[] = [];
    ({ test: t, recordedIds: ids } = applyRecorded(
      t,
      { id: 'r', action: 'navigate', value: 'http://h/login' },
      0,
      ids,
      'http://h',
    ));
    expect(t.steps[1]).toEqual({ id: 's2', action: 'navigate', value: '/login' });
    ({ test: t, recordedIds: ids } = applyRecorded(
      t,
      { id: 'r', action: 'fill', value: 'a', target: { by: 'label', text: 'E' } },
      0,
      ids,
    ));
    ({ test: t } = applyRecorded(
      t,
      { id: 'r', action: 'fill', value: 'ab', target: { by: 'label', text: 'E' } },
      1,
      ids,
    ));
    expect(t.steps.map((s) => s.value)).toEqual([undefined, '/login', 'ab']);
    // Never replaces steps that were not recorded in this session.
    ({ test: t } = applyRecorded(tc([click('s1')]), click('x'), 3, []));
    expect(t.steps.map((s) => s.id)).toEqual(['s1', 's2']);
  });

  it('picks fallbacks of other kinds', () => {
    const a = { by: 'role', role: 'button', name: 'Go' } as const;
    const b = { by: 'role', role: 'button', name: 'Go', exact: true } as const;
    const c = { by: 'testId', testId: 'go' } as const;
    const d = { by: 'css', selector: '#go' } as const;
    const e = { by: 'css', selector: 'button', nth: 2 } as const;
    expect(targetFromSuggestions([c, a, b, d, e], a)).toEqual({ target: a, fallbacks: [c, d] });
    expect(targetFromSuggestions([a], a)).toEqual({ target: a });
  });
});
