/** Minimal protocol client for end-to-end tests (mirrors what the Rust core does). */
import WebSocket from 'ws';
import {
  PROTOCOL_VERSION,
  decodeFrame,
  type DecodedFrame,
  type ParamsOf,
  type RequestMethod,
  type ResultOf,
  type RpcErrorObject,
} from '@qastudio/protocol';

export class RpcFailure extends Error {
  readonly code: number;
  constructor(e: RpcErrorObject) {
    super(e.message);
    this.code = e.code;
  }
}

export interface Note {
  method: string;
  params: Record<string, unknown>;
}

export class TestClient {
  readonly notes: Note[] = [];
  readonly frames: DecodedFrame[] = [];
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  private waiters: Array<() => void> = [];
  private readonly ws: WebSocket;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        this.frames.push(decodeFrame(new Uint8Array(data as Buffer)));
      } else {
        const msg = JSON.parse(String(data)) as {
          id?: number;
          method?: string;
          params?: Record<string, unknown>;
          result?: unknown;
          error?: RpcErrorObject;
        };
        if (msg.id !== undefined) {
          const p = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) p?.reject(new RpcFailure(msg.error));
          else p?.resolve(msg.result);
        } else if (msg.method) {
          this.notes.push({ method: msg.method, params: msg.params ?? {} });
        }
      }
      const w = this.waiters;
      this.waiters = [];
      w.forEach((f) => f());
    });
  }

  static connect(port: number, token: string | null): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, {
      headers: token ? { 'x-qastudio-token': token } : {},
    });
    return new Promise((resolve, reject) => {
      ws.once('open', () => resolve(new TestClient(ws)));
      ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
      ws.once('error', reject);
    });
  }

  call<M extends RequestMethod>(method: M, params: ParamsOf<M>): Promise<ResultOf<M>> {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    return new Promise((resolve, reject) =>
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject }),
    );
  }

  notify(method: string, params: unknown): void {
    this.ws.send(JSON.stringify({ jsonrpc: '2.0', method, params }));
  }

  hello(): Promise<ResultOf<'system.hello'>> {
    return this.call('system.hello', {
      protocolVersion: PROTOCOL_VERSION,
      client: { name: 'test', version: '0' },
    });
  }

  /** Wait until `pred` returns a truthy value (re-checked on every incoming message). */
  async waitFor<T>(
    pred: () => T | undefined | null | false,
    timeoutMs = 10_000,
    label = 'condition',
  ): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const v = pred();
      if (v) return v;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`timed out waiting for ${label}`);
      await new Promise<void>((r) => {
        const t = setTimeout(r, Math.min(left, 100));
        this.waiters.push(() => {
          clearTimeout(t);
          r();
        });
      });
    }
  }

  close(): void {
    this.ws.close();
  }
}
