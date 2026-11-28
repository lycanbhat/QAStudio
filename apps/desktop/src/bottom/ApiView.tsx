import { useState } from 'react';
import { Plus, Send } from 'lucide-react';
import type { ApiAuth, Step } from '@qastudio/protocol';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { commands, errorMessage } from '@/ipc';
import type { ApiResponseDto } from '@/ipc/bindings';
import { useApp } from '@/stores/app';
import { useWorkspace } from '@/stores/workspace';
import { useEditor } from '@/editor/store';
import { createTest } from '@/editor/actions';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
type AuthType = 'none' | 'bearer' | 'basic' | 'apiKey';

function parseHeadersText(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function prettyBody(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export function ApiView() {
  const ready = useApp((s) => s.sidecar?.state === 'ready');
  const previewOpen = useApp((s) => s.preview.status === 'open');
  const hasProject = useWorkspace((s) => s.project !== null);
  const [method, setMethod] = useState<string>('GET');
  const [url, setUrl] = useState('/api/health');
  const [authType, setAuthType] = useState<AuthType>('none');
  const [token, setToken] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [headerName, setHeaderName] = useState('x-api-key');
  const [headersText, setHeadersText] = useState('');
  const [body, setBody] = useState('');
  const [usePreviewCookies, setUsePreviewCookies] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<ApiResponseDto | null>(null);
  const [respTab, setRespTab] = useState<'body' | 'headers'>('body');

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await commands.apiSend({
        url,
        method,
        headers: parseHeadersText(headersText),
        body: ['GET', 'HEAD'].includes(method) || !body ? null : body,
        auth:
          authType === 'none'
            ? null
            : {
                authType,
                token: token || null,
                username: username || null,
                password: password || null,
                headerName: headerName || null,
              },
        usePreviewCookies: previewOpen && usePreviewCookies,
      });
      setResponse(r);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const addAsStep = async () => {
    let ed = useEditor.getState();
    if (!ed.draft) {
      const id = await createTest('API Test');
      if (!id) return;
      ed = useEditor.getState();
    }
    const hdrs = parseHeadersText(headersText);
    const auth: ApiAuth | undefined =
      authType === 'none'
        ? undefined
        : {
            type: authType,
            ...(token ? { token } : {}),
            ...(username ? { username } : {}),
            ...(password ? { password } : {}),
            ...(authType === 'apiKey' && headerName ? { headerName } : {}),
          };
    const step: Step = {
      id: `api-${Date.now().toString(36).slice(-4)}`,
      action: 'callApi',
      value: url,
      options: {
        api: {
          method: method as NonNullable<NonNullable<Step['options']>['api']>['method'],
          ...(Object.keys(hdrs).length ? { headers: hdrs } : {}),
          ...(body && !['GET', 'HEAD'].includes(method) ? { body } : {}),
          ...(auth ? { auth } : {}),
        },
      },
      ...(response
        ? { assert: { type: 'apiStatus', value: String(response.status) } }
        : { assert: { type: 'apiStatus', value: '200' } }),
    };
    ed.insertStep(step);
    useWorkspace.getState().setBottomTab('steps');
  };

  return (
    <div className="flex h-full flex-col gap-2 overflow-auto p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <select
          className="h-8 rounded-md border bg-background px-2 font-mono text-xs"
          value={method}
          onChange={(e) => setMethod(e.target.value)}
        >
          {METHODS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <Input
          className="h-8 min-w-64 flex-1 font-mono text-xs"
          placeholder="https://... or /api/endpoint"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && ready && !busy) void send();
          }}
        />
        <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
          <input
            type="checkbox"
            checked={usePreviewCookies}
            disabled={!previewOpen}
            onChange={(e) => setUsePreviewCookies(e.target.checked)}
          />
          Preview cookies
        </label>
        <Button size="sm" disabled={!ready || busy || !url.trim()} onClick={() => void send()}>
          <Send /> {busy ? 'Sending…' : 'Send'}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!hasProject || !url.trim()}
          onClick={() => void addAsStep()}
        >
          <Plus /> Add as step
        </Button>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <label className="block">
          <span className="mb-1 block text-[11px] text-muted-foreground">Auth</span>
          <div className="space-y-1.5">
            <select
              className="h-8 w-full rounded-md border bg-background px-2 text-xs"
              value={authType}
              onChange={(e) => setAuthType(e.target.value as AuthType)}
            >
              <option value="none">None</option>
              <option value="bearer">Bearer token</option>
              <option value="basic">Basic auth</option>
              <option value="apiKey">API key header</option>
            </select>
            {authType === 'bearer' && (
              <Input
                className="h-7 font-mono text-xs"
                placeholder="Token (supports {{var}})"
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            )}
            {authType === 'basic' && (
              <div className="flex gap-1">
                <Input
                  className="h-7 font-mono text-xs"
                  placeholder="Username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
                <Input
                  className="h-7 font-mono text-xs"
                  type="password"
                  placeholder="Password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
            )}
            {authType === 'apiKey' && (
              <div className="flex gap-1">
                <Input
                  className="h-7 w-28 font-mono text-xs"
                  placeholder="Header"
                  value={headerName}
                  onChange={(e) => setHeaderName(e.target.value)}
                />
                <Input
                  className="h-7 flex-1 font-mono text-xs"
                  placeholder="Key value"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                />
              </div>
            )}
          </div>
        </label>

        <label className="block">
          <span className="mb-1 block text-[11px] text-muted-foreground">
            Headers (Key: Value per line)
          </span>
          <textarea
            className="h-20 w-full rounded-md border bg-background p-2 font-mono text-[11px]"
            placeholder="content-type: application/json"
            value={headersText}
            onChange={(e) => setHeadersText(e.target.value)}
            spellCheck={false}
          />
        </label>

        <label className="block">
          <span className="mb-1 block text-[11px] text-muted-foreground">Request body</span>
          <textarea
            className="h-20 w-full rounded-md border bg-background p-2 font-mono text-[11px]"
            placeholder='{"name": "example"}'
            disabled={['GET', 'HEAD'].includes(method)}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            spellCheck={false}
          />
        </label>
      </div>

      {error && (
        <p className="rounded-md border border-red-500/30 bg-red-500/10 p-2 text-red-600">
          {error}
        </p>
      )}

      {response && (
        <div className="flex min-h-0 flex-1 flex-col rounded-md border">
          <div className="flex items-center gap-2 border-b bg-muted/40 px-3 py-1.5">
            <Badge
              variant="outline"
              className={
                response.status >= 200 && response.status < 300
                  ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                  : response.status >= 400
                    ? 'border-red-500/40 text-red-700 dark:text-red-300'
                    : ''
              }
            >
              {response.status} {response.statusText}
            </Badge>
            <span className="text-muted-foreground">{Math.round(response.durationMs ?? 0)} ms</span>
            <span className="text-muted-foreground">{response.sizeBytes ?? 0} B</span>
            <span className="truncate font-mono text-[11px] text-muted-foreground">
              {response.url}
            </span>
            <div className="ml-auto flex gap-1">
              <Button
                size="xs"
                variant={respTab === 'body' ? 'secondary' : 'ghost'}
                onClick={() => setRespTab('body')}
              >
                Body
              </Button>
              <Button
                size="xs"
                variant={respTab === 'headers' ? 'secondary' : 'ghost'}
                onClick={() => setRespTab('headers')}
              >
                Headers ({Object.keys(response.headers).length})
              </Button>
            </div>
          </div>
          {respTab === 'body' ? (
            <pre className="min-h-0 flex-1 overflow-auto p-2.5 font-mono text-[11px]">
              {prettyBody(response.body)}
            </pre>
          ) : (
            <div className="min-h-0 flex-1 overflow-auto p-2.5 font-mono text-[11px]">
              {(Object.entries(response.headers) as [string, string][]).map(([k, v]) => (
                <div
                  key={k}
                  className="grid grid-cols-[180px_1fr] gap-2 border-b py-1 last:border-0"
                >
                  <span className="text-muted-foreground">{k}</span>
                  <span className="break-all">{v}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
