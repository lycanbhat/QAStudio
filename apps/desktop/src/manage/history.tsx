import { useEffect, useState } from 'react';
import { DiffEditor } from '@monaco-editor/react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { commands, errorMessage } from '@/ipc';
import type { Revision } from '@/ipc/bindings';
import '@/editor/monacoSetup';
import { useHistory } from './historyStore';

const WORKING = 'WORKING';

function label(r: Revision): string {
  return `${r.date.slice(0, 16).replace('T', ' ')} · ${r.author} · ${r.message}`;
}

/** Git history of a test file with a side-by-side diff of any two versions. */
export function HistoryDialog() {
  const testId = useHistory((s) => s.testId);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [left, setLeft] = useState<string>('');
  const [right, setRight] = useState<string>(WORKING);
  const [texts, setTexts] = useState<{ left: string; right: string }>({ left: '', right: '' });
  const [error, setError] = useState<string | null>(null);
  const dark = document.documentElement.classList.contains('dark');

  useEffect(() => {
    if (!testId) return;
    setError(null);
    void commands
      .testHistory(testId)
      .then((r) => {
        setRevisions(r);
        setRight(WORKING);
        setLeft(r[0]?.hash ?? WORKING);
        if (!r.length) setError('This file has no commits yet.');
      })
      .catch((e: unknown) => setError(errorMessage(e)));
  }, [testId]);

  useEffect(() => {
    if (!testId || !left) return;
    let cancelled = false;
    void Promise.all([commands.testFileAt(testId, left), commands.testFileAt(testId, right)])
      .then(([l, r]) => !cancelled && setTexts({ left: l, right: r }))
      .catch((e: unknown) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [testId, left, right]);

  const options = [
    { value: WORKING, text: 'Working copy (on disk)' },
    ...revisions.map((r) => ({ value: r.hash, text: label(r) })),
  ];
  const select = (value: string, onChange: (v: string) => void, aria: string) => (
    <select
      className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-xs"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={aria}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.text}
        </option>
      ))}
    </select>
  );

  return (
    <Dialog open={!!testId} onOpenChange={(o) => !o && useHistory.setState({ testId: null })}>
      <DialogContent className="max-w-6xl">
        <DialogTitle>History of {testId}</DialogTitle>
        <div className="flex items-center gap-2">
          {select(left, setLeft, 'Older version')}
          <span className="text-xs text-muted-foreground">→</span>
          {select(right, setRight, 'Newer version')}
        </div>
        {error && <p className="text-xs text-amber-600">{error}</p>}
        <div className="h-[60vh] overflow-hidden rounded border">
          <DiffEditor
            original={texts.left}
            modified={texts.right}
            language="yaml"
            theme={dark ? 'vs-dark' : 'vs'}
            options={{
              readOnly: true,
              renderSideBySide: true,
              minimap: { enabled: false },
              fontSize: 12,
              automaticLayout: true,
            }}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
