import type { Page, Request, Response } from 'playwright-core';
import type { ConsoleEntry, NetworkEntry, PageErrorEntry } from '@qastudio/protocol';
import type { Peer } from './peer.ts';
import type { MockRouter } from './mocks.ts';

const MAX_CONSOLE = 2000;
const MAX_ERRORS = 500;
const MAX_NETWORK = 1000;
const MAX_POST_BYTES = 64 * 1024;
const MAX_BODY_BYTES = 256 * 1024;

interface InFlight {
  id: string;
  startedAt: number;
}

function isTextual(mime: string | undefined): boolean {
  if (!mime) return true;
  const m = mime.toLowerCase();
  return (
    m.includes('json') ||
    m.includes('text/') ||
    m.includes('javascript') ||
    m.includes('ecmascript') ||
    m.includes('xml') ||
    m.includes('svg') ||
    m.includes('x-www-form-urlencoded')
  );
}

function truncate(s: string, max: number): { text: string; truncated: boolean } {
  if (s.length <= max) return { text: s, truncated: false };
  return { text: s.slice(0, max), truncated: true };
}

function pushCapped<T>(arr: T[], item: T, max: number): void {
  if (arr.length >= max) arr.shift();
  arr.push(item);
}

/** Captures browser console messages, uncaught page errors and network requests for a session. */
export class EvidenceCollector {
  private readonly sessionId: string;
  private readonly peer: Peer;
  private readonly mocks: MockRouter;
  private consoleEntries: ConsoleEntry[] = [];
  private errorEntries: PageErrorEntry[] = [];
  private networkEntries = new Map<string, NetworkEntry>();
  private inFlight = new WeakMap<Request, InFlight>();
  private pending = new Set<Promise<void>>();
  private nextReq = 1;

  constructor(sessionId: string, page: Page, peer: Peer, mocks: MockRouter) {
    this.sessionId = sessionId;
    this.peer = peer;
    this.mocks = mocks;

    page.on('console', (msg) => {
      const raw = msg.type();
      const level = raw === 'warning' ? 'warn' : raw;
      const loc = msg.location();
      const entry: ConsoleEntry = {
        level,
        text: msg.text(),
        ...(loc.url ? { url: loc.url } : {}),
        ...(loc.lineNumber !== undefined ? { line: loc.lineNumber } : {}),
        ...(loc.columnNumber !== undefined ? { column: loc.columnNumber } : {}),
        timestamp: Date.now(),
      };
      pushCapped(this.consoleEntries, entry, MAX_CONSOLE);
      this.peer.notify('page.console', { sessionId: this.sessionId, entry });
    });

    page.on('pageerror', (err) => {
      const entry: PageErrorEntry = {
        name: err.name || 'Error',
        message: err.message || String(err),
        ...(err.stack ? { stack: err.stack } : {}),
        timestamp: Date.now(),
      };
      pushCapped(this.errorEntries, entry, MAX_ERRORS);
      this.peer.notify('page.error', { sessionId: this.sessionId, entry });
    });

    page.on('request', (req) => this.onRequest(req));
    page.on('response', (res) => this.track(this.onResponse(res)));
    page.on('requestfailed', (req) => this.onFailed(req));
  }

  private track(p: Promise<void>): void {
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
  }

  private onRequest(req: Request): void {
    const id = `r${this.nextReq++}`;
    this.inFlight.set(req, { id, startedAt: performance.now() });
    const post = req.postData();
    const entry: NetworkEntry = {
      requestId: id,
      phase: 'request',
      method: req.method(),
      url: req.url(),
      resourceType: req.resourceType(),
      requestHeaders: req.headers(),
      ...(post !== null ? { postData: truncate(post, MAX_POST_BYTES).text } : {}),
      ...(this.mocks.isMocked(req) ? { mocked: true } : {}),
      timestamp: Date.now(),
    };
    if (this.networkEntries.size >= MAX_NETWORK) {
      const first = this.networkEntries.keys().next().value;
      if (first) this.networkEntries.delete(first);
    }
    this.networkEntries.set(id, entry);
    this.peer.notify('network.event', { sessionId: this.sessionId, entry });
  }

  private async onResponse(res: Response): Promise<void> {
    const req = res.request();
    const meta = this.inFlight.get(req);
    if (!meta) return;
    const prev = this.networkEntries.get(meta.id);
    const durationMs = Math.round(performance.now() - meta.startedAt);
    const headers = await res.allHeaders().catch(() => res.headers());
    const mimeType = headers['content-type']?.split(';')[0]?.trim();
    let responseBody: string | undefined;
    let responseBodyTruncated = false;
    let sizeBytes: number | undefined;

    if (isTextual(mimeType)) {
      const text = await Promise.race([
        res.text().catch(() => undefined),
        new Promise<undefined>((r) => setTimeout(() => r(undefined), 300)),
      ]);
      if (text !== undefined) {
        sizeBytes = Buffer.byteLength(text, 'utf8');
        const t = truncate(text, MAX_BODY_BYTES);
        responseBody = t.text;
        responseBodyTruncated = t.truncated;
      }
    }
    if (sizeBytes === undefined) {
      const cl = Number(headers['content-length']);
      if (Number.isFinite(cl) && cl >= 0) sizeBytes = cl;
      else {
        const sizes = await req.sizes().catch(() => undefined);
        if (sizes && sizes.responseBodySize >= 0) sizeBytes = sizes.responseBodySize;
      }
    }

    const entry: NetworkEntry = {
      requestId: meta.id,
      phase: 'response',
      method: req.method(),
      url: req.url(),
      resourceType: req.resourceType(),
      status: res.status(),
      statusText: res.statusText(),
      ...(prev?.requestHeaders ? { requestHeaders: prev.requestHeaders } : {}),
      responseHeaders: headers,
      ...(prev?.postData !== undefined ? { postData: prev.postData } : {}),
      ...(responseBody !== undefined ? { responseBody } : {}),
      ...(responseBodyTruncated ? { responseBodyTruncated: true } : {}),
      ...(mimeType ? { mimeType } : {}),
      durationMs,
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      ...((prev?.mocked ?? this.mocks.isMocked(req)) ? { mocked: true } : {}),
      timestamp: prev?.timestamp ?? Date.now(),
    };
    this.networkEntries.set(meta.id, entry);
    this.peer.notify('network.event', { sessionId: this.sessionId, entry });
  }

  private onFailed(req: Request): void {
    const meta = this.inFlight.get(req);
    if (!meta) return;
    const prev = this.networkEntries.get(meta.id);
    const entry: NetworkEntry = {
      requestId: meta.id,
      phase: 'failed',
      method: req.method(),
      url: req.url(),
      resourceType: req.resourceType(),
      ...(prev?.requestHeaders ? { requestHeaders: prev.requestHeaders } : {}),
      ...(prev?.postData !== undefined ? { postData: prev.postData } : {}),
      durationMs: Math.round(performance.now() - meta.startedAt),
      errorText: req.failure()?.errorText ?? 'Request failed',
      ...(this.mocks.isMocked(req) ? { mocked: true } : {}),
      timestamp: prev?.timestamp ?? Date.now(),
    };
    this.networkEntries.set(meta.id, entry);
    this.peer.notify('network.event', { sessionId: this.sessionId, entry });
  }

  async collect(clear = false): Promise<{
    console: ConsoleEntry[];
    errors: PageErrorEntry[];
    network: NetworkEntry[];
  }> {
    if (this.pending.size > 0) {
      await Promise.race([
        Promise.allSettled([...this.pending]),
        new Promise((r) => setTimeout(r, 500)),
      ]);
    }
    const out = {
      console: [...this.consoleEntries],
      errors: [...this.errorEntries],
      network: [...this.networkEntries.values()],
    };
    if (clear) {
      this.consoleEntries = [];
      this.errorEntries = [];
      this.networkEntries.clear();
    }
    return out;
  }
}
