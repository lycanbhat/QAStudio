import { TypeCompiler, type TypeCheck } from '@sinclair/typebox/compiler';
import type { TSchema } from '@sinclair/typebox';
import {
  ErrorCode,
  HostNotifications,
  Requests,
  type HostNotificationMethod,
  type HostNotificationParams,
  type ParamsOf,
  type RequestMethod,
  type ResultOf,
  type RpcId,
  type RpcResponse,
} from '@qastudio/protocol';

export class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

export type RequestHandlers = {
  [M in RequestMethod]: (params: ParamsOf<M>) => Promise<ResultOf<M>> | ResultOf<M>;
};
export type NotificationHandlers = {
  [M in HostNotificationMethod]: (params: HostNotificationParams<M>) => void;
};

const requestChecks = new Map<string, TypeCheck<TSchema>>(
  Object.entries(Requests).map(([m, s]) => [m, TypeCompiler.Compile(s.params as TSchema)]),
);
const notificationChecks = new Map<string, TypeCheck<TSchema>>(
  Object.entries(HostNotifications).map(([m, s]) => [m, TypeCompiler.Compile(s.params as TSchema)]),
);

function describeErrors(check: TypeCheck<TSchema>, value: unknown): string {
  return [...check.Errors(value)]
    .slice(0, 3)
    .map((e) => `${e.path || '/'}: ${e.message}`)
    .join('; ');
}

const errorResponse = (
  id: RpcId | null,
  code: number,
  message: string,
  data?: unknown,
): RpcResponse => ({
  jsonrpc: '2.0',
  id,
  error: data === undefined ? { code, message } : { code, message, data },
});

export interface DispatcherOptions {
  requests: RequestHandlers;
  notifications: NotificationHandlers;
  /** Called for problems with notifications (they have no response to carry an error). */
  onNotificationError: (method: string, message: string) => void;
  /** Return an error to reject a request before dispatch (e.g. "hello first"). */
  gate?: (method: string) => RpcError | null;
}

/** Validates and dispatches JSON-RPC messages. Returns the response to send, or null. */
export class Dispatcher {
  private readonly opts: DispatcherOptions;
  constructor(opts: DispatcherOptions) {
    this.opts = opts;
  }

  async handle(text: string): Promise<RpcResponse | null> {
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return errorResponse(null, ErrorCode.ParseError, 'Parse error');
    }
    if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) {
      return errorResponse(null, ErrorCode.InvalidRequest, 'Expected a JSON-RPC object');
    }
    const { jsonrpc, id, method, params = {} } = msg as Record<string, unknown>;
    const hasId = typeof id === 'number' || typeof id === 'string';
    if (jsonrpc !== '2.0' || typeof method !== 'string') {
      return errorResponse(
        hasId ? id : null,
        ErrorCode.InvalidRequest,
        'Invalid JSON-RPC envelope',
      );
    }

    if (!hasId) {
      this.handleNotification(method, params);
      return null;
    }

    const check = requestChecks.get(method);
    if (!check) return errorResponse(id, ErrorCode.MethodNotFound, `Unknown method ${method}`);
    const gated = this.opts.gate?.(method);
    if (gated) return errorResponse(id, gated.code, gated.message, gated.data);
    if (!check.Check(params)) {
      return errorResponse(
        id,
        ErrorCode.InvalidParams,
        `Invalid params: ${describeErrors(check, params)}`,
      );
    }
    try {
      const handler = this.opts.requests[method as RequestMethod] as (p: unknown) => unknown;
      const result = await handler(params);
      return { jsonrpc: '2.0', id, result };
    } catch (err) {
      if (err instanceof RpcError) return errorResponse(id, err.code, err.message, err.data);
      return errorResponse(
        id,
        ErrorCode.Internal,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  private handleNotification(method: string, params: unknown): void {
    const check = notificationChecks.get(method);
    if (!check) return this.opts.onNotificationError(method, 'unknown notification');
    if (this.opts.gate?.(method))
      return this.opts.onNotificationError(method, 'rejected before hello');
    if (!check.Check(params)) {
      return this.opts.onNotificationError(
        method,
        `invalid params: ${describeErrors(check, params)}`,
      );
    }
    try {
      (this.opts.notifications[method as HostNotificationMethod] as (p: unknown) => void)(params);
    } catch (err) {
      this.opts.onNotificationError(method, err instanceof Error ? err.message : String(err));
    }
  }
}
