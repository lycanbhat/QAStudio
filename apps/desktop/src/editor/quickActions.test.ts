import { expect, it } from 'vitest';
import { quickActions } from './quickActions';

const t = { by: 'testId', testId: 'x' } as const;

it('suggests actions by element kind', () => {
  expect(
    quickActions({ tag: 'button', role: 'button', text: 'Go' }, t).map((a) => a.label),
  ).toEqual(['Click', 'Assert visible', 'Assert text = "Go"', 'Hover', 'Click (right)']);
  const field = quickActions({ tag: 'input', role: 'textbox', value: 'ada' }, t);
  expect(field[0]).toEqual({ label: 'Fill', step: { action: 'fill', target: t, value: 'ada' } });
  expect(field.map((a) => a.label)).toContain('Assert value = "ada"');
  expect(quickActions({ tag: 'input', role: 'checkbox', checked: true }, t)[0]?.step.action).toBe(
    'uncheck',
  );
  expect(quickActions({ tag: 'select', role: 'combobox', value: 'India' }, t)[0]?.step).toEqual({
    action: 'selectOption',
    target: t,
    value: 'India',
  });
});
