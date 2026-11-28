import { request as pwRequest, type APIRequestContext } from 'playwright-core';
import type { ApiRequest, ApiResponse } from '@qastudio/protocol';

export function resolveApiUrl(url: string, baseUrl?: string): string {
  try {
    return new URL(url, baseUrl).href;
  } catch {
    return url;
  }
}

/** Simple JSON path lookup supporting `$.a.b[0].c` or `a.b.0.c`. */
export function extractJsonPath(rawBody: string, path: string): unknown {
  let root: unknown;
  try {
    root = JSON.parse(rawBody);
  } catch {
    return undefined;
  }
  const clean = path.trim().replace(/^\$\.?/, '');
  if (!clean) return root;
  const parts = clean
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean);
  let cur: unknown = root;
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(part);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else if (typeof cur === 'object') {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cur;
}

export async function sendApiRequest(opts: {
  requestContext?: APIRequestContext;
  url: string;
  baseUrl?: string;
  request: ApiRequest;
  timeoutMs?: number;
}): Promise<ApiResponse> {
  const fullUrl = resolveApiUrl(opts.url, opts.baseUrl);
  const headers: Record<string, string> = { ...(opts.request.headers ?? {}) };
  const auth = opts.request.auth;
  if (auth && auth.type !== 'none') {
    if (auth.type === 'bearer' && auth.token) {
      headers.authorization = `Bearer ${auth.token}`;
    } else if (auth.type === 'basic') {
      const token = Buffer.from(`${auth.username ?? ''}:${auth.password ?? ''}`).toString('base64');
      headers.authorization = `Basic ${token}`;
    } else if (auth.type === 'apiKey' && auth.token) {
      headers[auth.headerName?.trim() || 'x-api-key'] = auth.token;
    }
  }

  const ownCtx = !opts.requestContext;
  const ctx = opts.requestContext ?? (await pwRequest.newContext());
  const started = performance.now();
  try {
    const res = await ctx.fetch(fullUrl, {
      method: opts.request.method,
      headers,
      ...(opts.request.body !== undefined && !['GET', 'HEAD'].includes(opts.request.method)
        ? { data: opts.request.body }
        : {}),
      ...(opts.timeoutMs !== undefined ? { timeout: opts.timeoutMs } : {}),
    });
    const body = await res.text();
    const durationMs = Math.round(performance.now() - started);
    return {
      url: res.url(),
      status: res.status(),
      statusText: res.statusText(),
      headers: res.headers(),
      body,
      durationMs,
      sizeBytes: Buffer.byteLength(body, 'utf8'),
    };
  } finally {
    if (ownCtx) await ctx.dispose().catch(() => undefined);
  }
}
