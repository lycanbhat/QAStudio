import { useMemo, useState } from 'react';
import { save as saveDialog } from '@tauri-apps/plugin-dialog';
import { Download, History, Plus, Shield, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { commands, errorMessage } from '@/ipc';
import type {
  MockRuleDto_Serialize as MockRuleDto,
  NetworkRecord_Serialize as NetworkRecord,
} from '@/ipc/bindings';
import { emptyMockRule, useEvidence } from '@/evidence/store';
import { useApp } from '@/stores/app';
import { log } from '@/run/actions';
import { cn } from '@/lib/utils';

function formatBytes(b: number | null | undefined): string {
  if (b === null || b === undefined) return '—';
  if (b < 1024) return `${Math.round(b)} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

function shortName(url: string): string {
  try {
    const u = new URL(url);
    const tail =
      u.pathname === '/' ? u.host : (u.pathname.split('/').filter(Boolean).pop() ?? u.pathname);
    return `${tail}${u.search}`;
  } catch {
    return url;
  }
}

function prettyBody(body: string | null | undefined, mime: string | null | undefined): string {
  if (!body) return '';
  if (
    mime?.includes('json') ||
    body.trimStart().startsWith('{') ||
    body.trimStart().startsWith('[')
  ) {
    try {
      return JSON.stringify(JSON.parse(body), null, 2);
    } catch {
      return body;
    }
  }
  return body;
}

function statusClass(r: NetworkRecord): string {
  if (r.errorText) return 'text-red-600 dark:text-red-400';
  if (!r.status) return 'text-muted-foreground';
  if (r.status >= 400) return 'text-red-600 dark:text-red-400';
  if (r.status >= 300) return 'text-amber-600 dark:text-amber-400';
  return 'text-emerald-600 dark:text-emerald-400';
}

function HeadersTable({ headers }: { headers: Record<string, string> }) {
  const entries = Object.entries(headers).sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length) return <p className="text-muted-foreground">None</p>;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-[11px]">
      {entries.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}:</dt>
          <dd className="break-all">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function MocksDrawer({ onClose }: { onClose: () => void }) {
  const sessionMocks = useEvidence((s) => s.sessionMocks);
  const projectMocks = useEvidence((s) => s.projectMocks);
  const setSessionMocks = useEvidence((s) => s.setSessionMocks);
  const saveProjectMocks = useEvidence((s) => s.saveProjectMocks);
  const [scope, setScope] = useState<'session' | 'project'>('session');

  const rules = scope === 'session' ? sessionMocks : projectMocks;
  const update = (next: MockRuleDto[]) => {
    if (scope === 'session') void setSessionMocks(next);
    else void saveProjectMocks(next);
  };

  return (
    <div className="flex h-full w-96 shrink-0 flex-col border-l bg-muted/20 text-xs">
      <div className="flex items-center gap-1.5 border-b px-2 py-1">
        <Shield className="size-3.5 text-indigo-500" />
        <span className="font-medium">Route mocks</span>
        <div className="ml-auto flex gap-1">
          <Button
            size="xs"
            variant={scope === 'session' ? 'secondary' : 'ghost'}
            onClick={() => setScope('session')}
          >
            Session ({sessionMocks.length})
          </Button>
          <Button
            size="xs"
            variant={scope === 'project' ? 'secondary' : 'ghost'}
            onClick={() => setScope('project')}
          >
            Project ({projectMocks.length})
          </Button>
          <Button size="xs" variant="ghost" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-auto p-2">
        <p className="text-[11px] text-muted-foreground">
          {scope === 'session'
            ? 'Active in the preview and runs during this session.'
            : 'Saved in qastudio.yaml for everyone.'}
        </p>
        {rules.map((r, i) => (
          <div key={i} className="space-y-1.5 rounded border bg-background p-2">
            <div className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={r.enabled}
                onChange={(e) =>
                  update(rules.map((x, j) => (j === i ? { ...x, enabled: e.target.checked } : x)))
                }
                aria-label="Enable mock"
              />
              <select
                className="h-7 rounded border bg-background px-1 font-mono text-[11px]"
                value={r.method ?? ''}
                onChange={(e) =>
                  update(
                    rules.map((x, j) => (j === i ? { ...x, method: e.target.value || null } : x)),
                  )
                }
                aria-label="Method"
              >
                <option value="">ANY</option>
                {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
              <Input
                className="h-7 flex-1 font-mono text-[11px]"
                placeholder="**/api/users or /regex/"
                value={r.url}
                onChange={(e) =>
                  update(rules.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))
                }
              />
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Delete mock"
                onClick={() => update(rules.filter((_, j) => j !== i))}
              >
                <Trash2 />
              </Button>
            </div>
            <div className="flex items-center gap-1.5">
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={r.abort}
                  onChange={(e) =>
                    update(rules.map((x, j) => (j === i ? { ...x, abort: e.target.checked } : x)))
                  }
                />
                Abort
              </label>
              {!r.abort && (
                <>
                  <Input
                    className="h-7 w-16 font-mono text-[11px]"
                    type="number"
                    placeholder="200"
                    value={r.status ?? 200}
                    onChange={(e) =>
                      update(
                        rules.map((x, j) =>
                          j === i ? { ...x, status: Number(e.target.value) || 200 } : x,
                        ),
                      )
                    }
                    aria-label="Status"
                  />
                  <Input
                    className="h-7 flex-1 font-mono text-[11px]"
                    placeholder="application/json"
                    value={r.contentType ?? ''}
                    onChange={(e) =>
                      update(
                        rules.map((x, j) =>
                          j === i ? { ...x, contentType: e.target.value || null } : x,
                        ),
                      )
                    }
                    aria-label="Content type"
                  />
                </>
              )}
              <Input
                className="h-7 w-16 font-mono text-[11px]"
                type="number"
                placeholder="delay"
                title="Delay (ms)"
                value={r.delayMs ?? ''}
                onChange={(e) =>
                  update(
                    rules.map((x, j) =>
                      j === i
                        ? { ...x, delayMs: e.target.value ? Number(e.target.value) : null }
                        : x,
                    ),
                  )
                }
              />
            </div>
            {!r.abort && (
              <textarea
                className="min-h-14 w-full rounded border bg-background p-1.5 font-mono text-[11px]"
                placeholder='{"mocked": true}'
                value={r.body ?? ''}
                onChange={(e) =>
                  update(rules.map((x, j) => (j === i ? { ...x, body: e.target.value } : x)))
                }
              />
            )}
          </div>
        ))}
        <Button size="xs" variant="outline" onClick={() => update([...rules, emptyMockRule()])}>
          <Plus /> Add mock rule
        </Button>
      </div>
    </div>
  );
}

export function NetworkView() {
  const live = useEvidence((s) => s.network);
  const history = useEvidence((s) => s.history);
  const clearLive = useEvidence((s) => s.clearLive);
  const backToLive = useEvidence((s) => s.backToLive);
  const sessionMocks = useEvidence((s) => s.sessionMocks);
  const projectMocks = useEvidence((s) => s.projectMocks);
  const setSessionMocks = useEvidence((s) => s.setSessionMocks);
  const browser = useApp((s) => s.browser);

  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<string>('all');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'headers' | 'payload' | 'response' | 'timing'>(
    'headers',
  );
  const [showMocks, setShowMocks] = useState(false);

  const items = history ? history.data.network : live;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((r) => {
      if (
        errorsOnly &&
        !r.errorText &&
        (r.status === null || r.status === undefined || r.status < 400)
      )
        return false;
      if (kind === 'xhr' && !['fetch', 'xhr'].includes(r.resourceType)) return false;
      if (kind === 'doc' && r.resourceType !== 'document') return false;
      if (kind === 'assets' && !['script', 'stylesheet', 'font', 'image'].includes(r.resourceType))
        return false;
      if (q && !r.url.toLowerCase().includes(q) && !r.method.toLowerCase().includes(q))
        return false;
      return true;
    });
  }, [items, query, kind, errorsOnly]);

  const selected = filtered.find((x) => x.requestId === selectedId) ?? null;
  const maxDuration = useMemo(
    () => Math.max(1, ...filtered.map((x) => x.durationMs ?? 0)),
    [filtered],
  );
  const activeMocksCount =
    sessionMocks.filter((m) => m.enabled).length + projectMocks.filter((m) => m.enabled).length;

  const exportHar = async () => {
    try {
      const path = await saveDialog({
        defaultPath: 'network.har',
        filters: [{ name: 'HTTP Archive', extensions: ['har'] }],
      });
      if (!path) return;
      await commands.harExport(items, browser, path);
      log('info', `Exported HAR (${items.length} requests) to ${path}`);
    } catch (e) {
      log('error', `HAR export failed: ${errorMessage(e)}`);
    }
  };

  const mockFromRequest = (r: NetworkRecord) => {
    let url = r.url;
    try {
      const u = new URL(r.url);
      url = `**${u.pathname}${u.search}`;
    } catch {
      /* keep raw */
    }
    void setSessionMocks([
      ...sessionMocks,
      emptyMockRule({
        url,
        method: r.method,
        status: r.status ?? 200,
        contentType: r.mimeType ?? 'application/json',
        body: r.responseBody ?? '{}',
      }),
    ]);
    setShowMocks(true);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1.5 border-b px-2 py-1 text-xs">
        <Input
          className="h-7 max-w-xs text-xs"
          placeholder="Filter URL or method…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          className="h-7 rounded border bg-background px-1.5 text-xs"
          value={kind}
          onChange={(e) => setKind(e.target.value)}
          aria-label="Resource type"
        >
          <option value="all">All types</option>
          <option value="xhr">Fetch / XHR</option>
          <option value="doc">Document</option>
          <option value="assets">JS / CSS / Img</option>
        </select>
        <label className="flex items-center gap-1 text-[11px]">
          <input
            type="checkbox"
            checked={errorsOnly}
            onChange={(e) => setErrorsOnly(e.target.checked)}
          />
          Errors only
        </label>
        {history && (
          <Badge variant="secondary" className="gap-1 text-[10px]">
            <History className="size-3" /> {history.title}
            <button
              type="button"
              onClick={backToLive}
              className="ml-1 underline hover:no-underline"
            >
              Back to live
            </button>
          </Badge>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Button
            size="xs"
            variant={showMocks || activeMocksCount > 0 ? 'secondary' : 'outline'}
            onClick={() => setShowMocks((v) => !v)}
          >
            <Shield /> Mocks{activeMocksCount > 0 ? ` (${activeMocksCount})` : ''}
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={items.length === 0}
            onClick={() => void exportHar()}
          >
            <Download /> Export HAR
          </Button>
          {!history && (
            <Button variant="ghost" size="icon-xs" aria-label="Clear network" onClick={clearLive}>
              <Trash2 />
            </Button>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-auto">
          {filtered.length === 0 ? (
            <p className="p-3 text-xs text-muted-foreground">
              {items.length === 0
                ? 'Network requests from the preview and runs appear here.'
                : 'No requests match the filter.'}
            </p>
          ) : (
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-background text-left text-[11px] text-muted-foreground">
                <tr className="border-b">
                  <th className="w-16 py-1 pr-2 pl-3 font-normal">Method</th>
                  <th className="w-20 px-2 font-normal">Status</th>
                  <th className="px-2 font-normal">Name</th>
                  <th className="w-20 px-2 font-normal">Type</th>
                  <th className="w-20 px-2 text-right font-normal">Size</th>
                  <th className="w-32 px-2 pr-3 text-right font-normal">Time</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => (
                  <tr
                    key={r.requestId}
                    onClick={() => setSelectedId(r.requestId)}
                    className={cn(
                      'cursor-pointer border-b border-border/40 hover:bg-accent/50',
                      selectedId === r.requestId && 'bg-accent',
                    )}
                  >
                    <td className="py-1 pr-2 pl-3 font-mono text-[11px]">{r.method}</td>
                    <td className={cn('px-2 font-mono text-[11px]', statusClass(r))}>
                      {r.errorText ? 'ERR' : (r.status ?? '…')}
                      {r.mocked && (
                        <Badge variant="outline" className="ml-1 h-4 px-1 text-[9px]">
                          mock
                        </Badge>
                      )}
                    </td>
                    <td className="max-w-xs truncate px-2 font-mono text-[11px]" title={r.url}>
                      {shortName(r.url)}
                    </td>
                    <td className="px-2 text-[11px] text-muted-foreground">{r.resourceType}</td>
                    <td className="px-2 text-right text-[11px] text-muted-foreground tabular-nums">
                      {formatBytes(r.sizeBytes)}
                    </td>
                    <td className="px-2 pr-3 text-right text-[11px] text-muted-foreground tabular-nums">
                      <div className="flex items-center justify-end gap-1.5">
                        <div className="h-1.5 w-14 overflow-hidden rounded bg-muted">
                          <div
                            className="h-full bg-sky-500"
                            style={{
                              width: `${Math.min(100, Math.round(((r.durationMs ?? 0) / maxDuration) * 100))}%`,
                            }}
                          />
                        </div>
                        <span>
                          {r.durationMs !== null && r.durationMs !== undefined
                            ? `${Math.round(r.durationMs)} ms`
                            : '…'}
                        </span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {selected && (
          <div className="flex w-[42%] shrink-0 flex-col border-l text-xs">
            <div className="flex items-center gap-1 border-b px-2 py-1">
              {(['headers', 'payload', 'response', 'timing'] as const).map((t) => (
                <Button
                  key={t}
                  size="xs"
                  variant={detailTab === t ? 'secondary' : 'ghost'}
                  onClick={() => setDetailTab(t)}
                  className="capitalize"
                >
                  {t}
                </Button>
              ))}
              <Button
                size="xs"
                variant="outline"
                className="ml-auto"
                onClick={() => mockFromRequest(selected)}
              >
                <Shield /> Mock
              </Button>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-auto p-2.5">
              {detailTab === 'headers' && (
                <>
                  <div>
                    <p className="mb-1 font-medium">General</p>
                    <p className="font-mono text-[11px] break-all">
                      {selected.method} {selected.url}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Status: {selected.status ?? 'Pending'} {selected.statusText ?? ''}{' '}
                      {selected.errorText ? `· ${selected.errorText}` : ''}
                    </p>
                  </div>
                  <div>
                    <p className="mb-1 font-medium">Response headers</p>
                    <HeadersTable headers={selected.responseHeaders} />
                  </div>
                  <div>
                    <p className="mb-1 font-medium">Request headers</p>
                    <HeadersTable headers={selected.requestHeaders} />
                  </div>
                </>
              )}
              {detailTab === 'payload' && (
                <pre className="font-mono text-[11px] whitespace-pre-wrap break-all">
                  {selected.postData
                    ? prettyBody(selected.postData, selected.requestHeaders['content-type'])
                    : 'No request payload.'}
                </pre>
              )}
              {detailTab === 'response' && (
                <>
                  {selected.responseBodyTruncated && (
                    <p className="text-[11px] text-amber-600">Response body truncated at 256 KB.</p>
                  )}
                  <pre className="font-mono text-[11px] whitespace-pre-wrap break-all">
                    {selected.responseBody
                      ? prettyBody(selected.responseBody, selected.mimeType)
                      : 'No textual response body captured.'}
                  </pre>
                </>
              )}
              {detailTab === 'timing' && (
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px]">
                  <dt className="text-muted-foreground">Started</dt>
                  <dd>
                    {selected.timestamp ? new Date(selected.timestamp).toLocaleTimeString() : '—'}
                  </dd>
                  <dt className="text-muted-foreground">Duration</dt>
                  <dd>
                    {selected.durationMs !== null && selected.durationMs !== undefined
                      ? `${Math.round(selected.durationMs)} ms`
                      : '—'}
                  </dd>
                  <dt className="text-muted-foreground">Size</dt>
                  <dd>{formatBytes(selected.sizeBytes)}</dd>
                  <dt className="text-muted-foreground">MIME type</dt>
                  <dd>{selected.mimeType ?? '—'}</dd>
                </dl>
              )}
            </div>
          </div>
        )}

        {showMocks && <MocksDrawer onClose={() => setShowMocks(false)} />}
      </div>
    </div>
  );
}
