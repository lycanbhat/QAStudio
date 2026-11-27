import { expect, it } from 'vitest';
import { parse } from 'yaml';
import type { TestCase } from '@qastudio/protocol';
import { testToYaml } from './yamlText';

it('writes keys in reading order and round-trips', () => {
  const t = {
    steps: [{ target: { role: 'button', by: 'role', name: 'Go' }, action: 'click', id: 's1' }],
    title: 'T',
    id: 'TC-1',
    schemaVersion: 1,
    tags: ['a'],
  } as unknown as TestCase;
  const y = testToYaml(t);
  expect(
    y.startsWith(
      'schemaVersion: 1\nid: TC-1\ntitle: T\ntags:\n  - a\nsteps:\n  - id: s1\n    action: click\n    target:\n      by: role\n      role: button\n      name: Go\n',
    ),
  ).toBe(true);
  expect(parse(y)).toEqual(t);
});
