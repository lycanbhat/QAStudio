/**
 * `.feature` files -> manual tests. Each Scenario becomes a test whose steps are the
 * Given/When/And lines; a Then line becomes the expected result of the step before it.
 * Background steps are added to every scenario; Scenario Outline examples become data
 * rows, with `<name>` turned into `{{name}}`.
 */
import type { ImportedTest, Step } from '@qastudio/protocol';

const STEP = /^(Given|When|Then|And|But|\*)\s+(.*)$/;
const vars = (s: string) => s.replace(/<([\w .-]+)>/g, (_, n: string) => `{{${n.trim()}}}`);

interface Draft {
  title: string;
  tags: string[];
  description: string[];
  steps: Step[];
  rows: Record<string, string>[];
  header: string[] | null;
  outline: boolean;
}

export function importGherkin(source: string): { tests: ImportedTest[]; warnings: string[] } {
  const tests: ImportedTest[] = [];
  const warnings: string[] = [];
  let featureTags: string[] = [];
  let pendingTags: string[] = [];
  const background: Step[] = [];
  let inBackground = false;
  let cur: Draft | null = null;
  let lastKeyword: 'Given' | 'When' | 'Then' = 'Given';
  let n = 0;
  let docString: string[] | null = null;

  const target = (): Step[] => (inBackground ? background : (cur?.steps ?? []));
  const finish = () => {
    if (!cur) return;
    if (!cur.steps.length) warnings.push(`"${cur.title}" has no steps`);
    tests.push({
      title: cur.title,
      steps: [...background.map((s) => ({ ...s, id: `${s.id}-${tests.length}` })), ...cur.steps],
      tags: [...new Set([...featureTags, ...cur.tags])],
      ...(cur.description.length ? { description: cur.description.join('\n') } : {}),
      type: 'manual',
      ...(cur.rows.length ? { rows: cur.rows } : {}),
    });
    cur = null;
  };

  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (docString) {
      if (line === '"""' || line === '```') {
        const steps = target();
        const last = steps.at(-1);
        if (last) last.description = `${last.description ?? ''}\n${docString.join('\n')}`;
        docString = null;
      } else docString.push(line);
      continue;
    }
    if (!line || line.startsWith('#')) continue;
    if (line === '"""' || line === '```') {
      docString = [];
      continue;
    }
    if (line.startsWith('@')) {
      pendingTags.push(
        ...line
          .split(/\s+/)
          .filter((t) => t.startsWith('@'))
          .map((t) => t.slice(1)),
      );
      continue;
    }
    const kw =
      /^(Feature|Rule|Background|Scenario Outline|Scenario Template|Scenario|Example|Examples|Scenarios):\s*(.*)$/.exec(
        line,
      );
    if (kw) {
      const [, word, rest = ''] = kw;
      if (word === 'Feature') {
        featureTags = pendingTags;
      } else if (word === 'Background') {
        finish();
        inBackground = true;
      } else if (word === 'Examples' || word === 'Scenarios') {
        if (cur) cur.header = null;
      } else if (word !== 'Rule') {
        finish();
        inBackground = false;
        lastKeyword = 'Given';
        cur = {
          title: rest.trim() || `Scenario ${++n}`,
          tags: pendingTags,
          description: [],
          steps: [],
          rows: [],
          header: null,
          outline: word !== 'Scenario' && word !== 'Example',
        };
      }
      pendingTags = [];
      continue;
    }
    if (line.startsWith('|')) {
      const cells = line
        .replace(/^\||\|$/g, '')
        .split(/(?<!\\)\|/)
        .map((c) => c.trim().replace(/\\\|/g, '|'));
      if (cur?.outline) {
        if (!cur.header) cur.header = cells;
        else cur.rows.push(Object.fromEntries(cur.header.map((h, i) => [h, cells[i] ?? ''])));
      } else {
        // A data table under a step: keep it in the step text.
        const last = target().at(-1);
        if (last) last.description = `${last.description ?? ''}\n| ${cells.join(' | ')} |`;
      }
      continue;
    }
    const m = STEP.exec(line);
    if (m && (cur || inBackground)) {
      const [, word = 'And', text = ''] = m;
      const keyword = word === 'And' || word === 'But' || word === '*' ? lastKeyword : word;
      lastKeyword = keyword as typeof lastKeyword;
      const steps = target();
      const prev = steps.at(-1);
      const content = vars(text.trim());
      if (keyword === 'Then' && prev && !prev.expected) {
        prev.expected = content;
      } else if (keyword === 'Then') {
        steps.push({
          id: `g${steps.length + 1}`,
          action: 'manual',
          description: 'Check',
          expected: content,
        });
      } else {
        steps.push({
          id: `g${steps.length + 1}`,
          action: 'manual',
          description: `${keyword} ${content}`,
        });
      }
      continue;
    }
    if (cur && !cur.steps.length) cur.description.push(line);
  }
  finish();
  if (!tests.length) warnings.push('No scenarios found');
  return { tests, warnings };
}
