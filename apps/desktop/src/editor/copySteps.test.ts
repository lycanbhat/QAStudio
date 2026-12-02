import { describe, expect, it } from 'vitest';
import type { TestCase } from '@qastudio/protocol';
import { copySteps } from './copySteps';

const tc = {
  schemaVersion: 1,
  id: 'TC-0001',
  title: 'Sign in | works',
  steps: [
    { id: 'a', action: 'navigate', value: '/login' },
    { id: 'b', action: 'fill', target: { by: 'label', text: 'Email' }, value: 'ada@example.com' },
    { id: 'c', action: 'fill', target: { by: 'label', text: 'Password' }, value: 'secret!' },
    {
      id: 'd',
      action: 'assert',
      target: { by: 'role', role: 'heading' },
      assert: { type: 'textEquals', value: 'Welcome' },
    },
    { id: 'e', action: 'manual', description: 'Check the logo\nlooks right', expected: 'Indigo' },
    { id: 'f', action: 'click', enabled: false, target: { by: 'text', text: 'Off' } },
  ],
} as TestCase;

describe('copySteps', () => {
  it('copies numbered text with data and expected results, hiding secrets', () => {
    const t = copySteps(tc, 'text');
    expect(t).toContain('TC-0001 · Sign in | works');
    expect(t).toContain('2. Fill field "Email" with "ada@example.com" [data: ada@example.com]');
    expect(t).toContain('[data: ••••••]');
    expect(t).not.toContain('secret!');
    expect(t).toContain('   Expected: heading text equals "Welcome"');
    expect(t).toContain('5. Check the logo looks right');
    expect(t).not.toContain('Off');
  });

  it('copies a tab-separated table and a Markdown table', () => {
    const rows = copySteps(tc, 'table').split('\n');
    expect(rows[0]).toBe('#\tStep\tTest data\tExpected result');
    expect(rows).toHaveLength(6);
    expect(rows[5]).toBe('5\tCheck the logo looks right\t\tIndigo');
    const md = copySteps(tc, 'markdown');
    expect(md).toContain('**TC-0001 · Sign in \\| works**');
    expect(md).toContain('| 1 | Navigate to /login |  |  |');
  });
});
