import { useEffect, useMemo, useRef, useState } from 'react';
import Editor, { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker';
import { parse } from 'yaml';
import type { TestCase } from '@qastudio/protocol';
import { toSpec } from '@qastudio/codegen';
import { Button } from '@/components/ui/button';
import { useWorkspace } from '@/stores/workspace';
import { validate } from './draftModel';
import { useEditor } from './store';
import { testToYaml } from './yamlText';

// Bundle Monaco locally (the default loader fetches from a CDN, which the CSP blocks).
self.MonacoEnvironment = {
  getWorker: (_id: string, label: string) =>
    label === 'typescript' || label === 'javascript' ? new TsWorker() : new EditorWorker(),
};
loader.config({ monaco });

function useDark(): boolean {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  useEffect(() => {
    const obs = new MutationObserver(() =>
      setDark(document.documentElement.classList.contains('dark')),
    );
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

const OPTIONS = {
  minimap: { enabled: false },
  fontSize: 12,
  scrollBeyondLastLine: false,
  automaticLayout: true,
  tabSize: 2,
  renderValidationDecorations: 'off' as const,
};

function YamlEditor({ draft, dark }: { draft: TestCase; dark: boolean }) {
  const generated = useMemo(() => testToYaml(draft), [draft]);
  const [text, setText] = useState(generated);
  const [error, setError] = useState<string | null>(null);
  const focused = useRef(false);
  // Follow form edits unless the user is typing here.
  useEffect(() => {
    if (!focused.current) {
      setText(generated);
      setError(null);
    }
  }, [generated]);

  const onChange = (v: string | undefined) => {
    const value = v ?? '';
    setText(value);
    try {
      const doc = parse(value) as TestCase;
      const problems = validate(doc);
      if (problems.length) {
        setError(problems[0] ?? 'Invalid test');
        return;
      }
      setError(null);
      useEditor.getState().replaceDraft(doc);
    } catch (e) {
      setError(e instanceof Error ? (e.message.split('\n')[0] ?? 'Invalid YAML') : 'Invalid YAML');
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1">
        <Editor
          language="yaml"
          theme={dark ? 'vs-dark' : 'vs'}
          value={text}
          onChange={onChange}
          onMount={(ed) => {
            ed.onDidFocusEditorText(() => (focused.current = true));
            ed.onDidBlurEditorText(() => (focused.current = false));
          }}
          options={OPTIONS}
        />
      </div>
      <div
        className={
          error
            ? 'border-t bg-red-500/5 px-3 py-1 text-xs text-red-600'
            : 'border-t px-3 py-1 text-[11px] text-muted-foreground'
        }
      >
        {error ?? 'Edits here update the steps immediately. Comments are not kept when saving.'}
      </div>
    </div>
  );
}

export function CodeView() {
  const draft = useEditor((s) => s.draft);
  const baseUrl = useWorkspace((s) => s.project?.baseUrl ?? undefined);
  const [mode, setMode] = useState<'yaml' | 'playwright'>('yaml');
  const dark = useDark();
  const spec = useMemo(() => {
    if (!draft) return '';
    try {
      return toSpec([draft], { baseUrl });
    } catch (e) {
      return `// Could not generate code: ${e instanceof Error ? e.message : String(e)}`;
    }
  }, [draft, baseUrl]);

  if (!draft)
    return <p className="p-3 text-sm text-muted-foreground">Select a test to see its code.</p>;
  return (
    <div className="relative flex h-full flex-col">
      <div className="flex items-center gap-1 border-b px-2 py-1">
        <Button
          size="xs"
          variant={mode === 'yaml' ? 'secondary' : 'ghost'}
          onClick={() => setMode('yaml')}
        >
          Test file (YAML)
        </Button>
        <Button
          size="xs"
          variant={mode === 'playwright' ? 'secondary' : 'ghost'}
          onClick={() => setMode('playwright')}
        >
          Playwright
        </Button>
        {mode === 'playwright' && (
          <span className="ml-2 text-[11px] text-muted-foreground">
            Generated from the steps (read-only). Use .spec.ts export to save it.
          </span>
        )}
      </div>
      <div className="min-h-0 flex-1">
        {mode === 'yaml' ? (
          <YamlEditor draft={draft} dark={dark} />
        ) : (
          <Editor
            language="typescript"
            theme={dark ? 'vs-dark' : 'vs'}
            value={spec}
            options={{ ...OPTIONS, readOnly: true }}
          />
        )}
      </div>
    </div>
  );
}
