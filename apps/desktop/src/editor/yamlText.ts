/** YAML text for a test with keys in reading order (matches the Rust serializer). */
import { stringify } from 'yaml';
import type { TestCase } from '@qastudio/protocol';

const TEST_KEYS = [
  'schemaVersion',
  'id',
  'title',
  'description',
  'preconditions',
  'priority',
  'type',
  'tags',
  'requirements',
  'owner',
  'archived',
  'variables',
  'data',
  'useAuth',
  'saveAuth',
  'mocks',
  'custom',
  'createdBy',
  'createdAt',
  'updatedBy',
  'updatedAt',
  'steps',
];
const STEP_KEYS = [
  'id',
  'action',
  'description',
  'target',
  'fallbacks',
  'value',
  'assert',
  'expected',
  'options',
  'timeoutMs',
  'screenshot',
  'enabled',
];
const LOCATOR_KEYS = ['by', 'role', 'name', 'text', 'testId', 'selector', 'exact', 'nth'];
const ASSERT_KEYS = [
  'type',
  'target',
  'value',
  'attribute',
  'count',
  'baseline',
  'threshold',
  'ignoreRegions',
  'fullPage',
  'not',
  'ignoreCase',
  'timeoutMs',
];

function order<T extends object>(o: T, keys: string[]): T {
  const rank = (k: string) => {
    const i = keys.indexOf(k);
    return i < 0 ? keys.length : i;
  };
  return Object.fromEntries(
    Object.entries(o)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)),
  ) as T;
}

export function testToYaml(t: TestCase): string {
  const loc = (l: object | undefined) => (l ? order(l, LOCATOR_KEYS) : undefined);
  const steps = t.steps.map((s) =>
    order(
      {
        ...s,
        target: loc(s.target),
        fallbacks: s.fallbacks?.map((f) => loc(f)),
        assert: s.assert
          ? order({ ...s.assert, target: loc(s.assert.target) }, ASSERT_KEYS)
          : undefined,
      },
      STEP_KEYS,
    ),
  );
  return stringify(order({ ...t, steps }, TEST_KEYS), { lineWidth: 0 });
}
