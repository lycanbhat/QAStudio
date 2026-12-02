import { useEffect, useState } from 'react';
import { Copy } from 'lucide-react';
import type { Locator } from '@qastudio/protocol';
import { toCss, toXPath } from '@qastudio/codegen';
import { Button } from '@/components/ui/button';
import { commands } from '@/ipc';
import { useApp } from '@/stores/app';

interface Live {
  key: string;
  count: number;
  css?: string;
  xpath?: string;
}

/** The step target as CSS and XPath: from the live page, and as a general equivalent. */
export function SelectorsInfo({ locator, frame }: { locator: Locator; frame?: string[] }) {
  const [open, setOpen] = useState(false);
  const previewOpen = useApp((s) => s.preview.status === 'open');
  const key = open && previewOpen ? JSON.stringify([locator, frame ?? []]) : '';
  const [live, setLive] = useState<Live | null>(null);

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const t = window.setTimeout(() => {
      void commands
        .locatorSelectors(JSON.stringify(locator), frame?.length ? frame : null)
        .then((json) => {
          if (!cancelled) setLive({ key, ...(JSON.parse(json) as Omit<Live, 'key'>) });
        })
        .catch(() => !cancelled && setLive({ key, count: 0 }));
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [key, locator, frame]);

  const current = live && live.key === key ? live : null;
  const css = toCss(locator);
  const xpath = toXPath(locator);
  const row = (label: string, value: string | null | undefined, note?: string) => (
    <div className="flex items-start gap-1.5">
      <span className="w-14 shrink-0 pt-0.5 text-muted-foreground">{label}</span>
      {value ? (
        <>
          <code className="min-w-0 flex-1 rounded bg-background px-1.5 py-0.5 font-mono text-[11px] break-all">
            {value}
          </code>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`Copy ${label}`}
            onClick={() => void navigator.clipboard.writeText(value)}
          >
            <Copy />
          </Button>
        </>
      ) : (
        <span className="text-muted-foreground">{note ?? 'Not expressible'}</span>
      )}
    </div>
  );

  return (
    <details
      className="mt-1.5 text-xs"
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
      data-testid="selectors-info"
    >
      <summary className="cursor-pointer text-muted-foreground">CSS / XPath</summary>
      <div className="mt-1.5 space-y-2">
        {previewOpen && (
          <div className="space-y-1">
            <div className="font-medium">
              On this page
              {current && (
                <span className="ml-1 font-normal text-muted-foreground">
                  (
                  {current.count === 0
                    ? 'no match'
                    : `${current.count} match${current.count > 1 ? 'es, first shown' : ''}`}
                  )
                </span>
              )}
            </div>
            {row('CSS', current?.css, current ? 'No match on this page' : 'Looking…')}
            {row('XPath', current?.xpath, current ? 'No match on this page' : 'Looking…')}
          </div>
        )}
        <div className="space-y-1">
          <div className="font-medium">
            Equivalent{' '}
            <span className="font-normal text-muted-foreground">
              (works on any page, e.g. in Selenium)
            </span>
          </div>
          {row('CSS', css, 'CSS cannot match text or accessible names')}
          {row('XPath', xpath)}
          {frame?.length ? (
            <div className="text-muted-foreground">
              Inside iframe {frame.join(' › ')}: switch to it first.
            </div>
          ) : null}
        </div>
      </div>
    </details>
  );
}
