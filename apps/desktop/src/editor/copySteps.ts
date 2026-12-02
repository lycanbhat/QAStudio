/** A test's steps as plain text, a spreadsheet table or Markdown, for pasting elsewhere. */
import type { Step, TestCase } from '@qastudio/protocol';
import { describeAssertion, stepLabel, stepsAsGherkin } from '@qastudio/codegen';

export type CopyFormat = 'text' | 'table' | 'markdown' | 'gherkin';

const SECRET = /password|secret|token/i;
const DATA_ACTIONS = new Set(['fill', 'type', 'selectOption', 'press']);

interface Row {
  n: number;
  step: string;
  data: string;
  expected: string;
}

function rows(tc: TestCase): Row[] {
  return tc.steps
    .filter((s) => s.enabled !== false)
    .map((s: Step, i) => {
      const secret = s.target ? SECRET.test(JSON.stringify(s.target)) : false;
      const value = DATA_ACTIONS.has(s.action) ? (s.value ?? '') : '';
      return {
        n: i + 1,
        step: s.action === 'manual' ? (s.description ?? stepLabel(s)) : stepLabel(s),
        data: secret && value ? '••••••' : value,
        expected:
          s.expected?.trim() || (s.assert ? describeAssertion(s.assert, s.target) : '') || '',
      };
    });
}

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ' ').trim();

export function copySteps(tc: TestCase, format: CopyFormat): string {
  const r = rows(tc);
  switch (format) {
    case 'text': {
      const lines = [`${tc.id} · ${tc.title}`, ''];
      for (const x of r) {
        lines.push(`${x.n}. ${oneLine(x.step)}${x.data ? ` [data: ${oneLine(x.data)}]` : ''}`);
        if (x.expected) lines.push(`   Expected: ${oneLine(x.expected)}`);
      }
      return lines.join('\n');
    }
    case 'table': {
      // Tab-separated: pastes into Excel, Google Sheets and Jira tables as cells.
      const cell = (s: string) => oneLine(s).replace(/\t/g, ' ');
      return [
        ['#', 'Step', 'Test data', 'Expected result'].join('\t'),
        ...r.map((x) => [String(x.n), cell(x.step), cell(x.data), cell(x.expected)].join('\t')),
      ].join('\n');
    }
    case 'gherkin':
      return stepsAsGherkin(tc);
    case 'markdown': {
      const cell = (s: string) => oneLine(s).replace(/\|/g, '\\|');
      return [
        `**${tc.id} · ${cell(tc.title)}**`,
        '',
        '| # | Step | Test data | Expected result |',
        '| --- | --- | --- | --- |',
        ...r.map((x) => `| ${x.n} | ${cell(x.step)} | ${cell(x.data)} | ${cell(x.expected)} |`),
      ].join('\n');
    }
  }
}
