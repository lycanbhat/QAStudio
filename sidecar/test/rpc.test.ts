import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@qastudio/protocol';
import {
  Dispatcher,
  RpcError,
  type NotificationHandlers,
  type RequestHandlers,
} from '../src/rpc.ts';

function make(overrides: Partial<RequestHandlers> = {}, gate?: (m: string) => RpcError | null) {
  const notified = vi.fn();
  const notifErrors = vi.fn();
  const requests = {
    'system.ping': () => ({ uptimeMs: 1, sessions: 0 }),
    ...overrides,
  } as unknown as RequestHandlers;
  const notifications = {
    'input.mouse': notified,
    'input.key': notified,
    'input.insertText': notified,
  } as unknown as NotificationHandlers;
  const d = new Dispatcher({
    requests,
    notifications,
    onNotificationError: notifErrors,
    ...(gate ? { gate } : {}),
  });
  return { d, notified, notifErrors };
}

const req = (method: string, params?: unknown, id: number | string = 1) =>
  JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });

describe('Dispatcher', () => {
  it('dispatches a valid request', async () => {
    const { d } = make();
    expect(await d.handle(req('system.ping', {}))).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { uptimeMs: 1, sessions: 0 },
    });
  });

  it('defaults missing params to {}', async () => {
    const { d } = make();
    expect(await d.handle(req('system.ping'))).toMatchObject({ result: { uptimeMs: 1 } });
  });

  it('reports parse errors, bad envelopes and unknown methods', async () => {
    const { d } = make();
    expect(await d.handle('{')).toMatchObject({ id: null, error: { code: ErrorCode.ParseError } });
    expect(await d.handle('[]')).toMatchObject({ error: { code: ErrorCode.InvalidRequest } });
    expect(await d.handle(JSON.stringify({ id: 1, method: 'x' }))).toMatchObject({
      id: 1,
      error: { code: ErrorCode.InvalidRequest },
    });
    expect(await d.handle(req('nope.nope', {}))).toMatchObject({
      error: { code: ErrorCode.MethodNotFound },
    });
  });

  it('validates params against the schema', async () => {
    const { d } = make();
    const res = await d.handle(req('system.ping', { extra: true }));
    expect(res).toMatchObject({ error: { code: ErrorCode.InvalidParams } });
    const res2 = await d.handle(req('page.navigate', { sessionId: 's1' }));
    expect(res2).toMatchObject({ error: { code: ErrorCode.InvalidParams } });
  });

  it('maps thrown RpcError and generic errors', async () => {
    const { d } = make({
      'system.ping': () => {
        throw new RpcError(ErrorCode.SessionNotFound, 'gone', { id: 's9' });
      },
      'system.shutdown': () => {
        throw new Error('boom');
      },
    });
    expect(await d.handle(req('system.ping', {}))).toEqual({
      jsonrpc: '2.0',
      id: 1,
      error: { code: ErrorCode.SessionNotFound, message: 'gone', data: { id: 's9' } },
    });
    expect(await d.handle(req('system.shutdown', {}, 'x'))).toMatchObject({
      id: 'x',
      error: { code: ErrorCode.Internal, message: 'boom' },
    });
  });

  it('applies the gate to requests and notifications', async () => {
    const { d, notified, notifErrors } = make({}, (m) =>
      m === 'system.hello' ? null : new RpcError(ErrorCode.InvalidRequest, 'hello first'),
    );
    expect(await d.handle(req('system.ping', {}))).toMatchObject({
      error: { message: 'hello first' },
    });
    await d.handle(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'input.insertText',
        params: { sessionId: 's', text: 'a' },
      }),
    );
    expect(notified).not.toHaveBeenCalled();
    expect(notifErrors).toHaveBeenCalled();
  });

  it('handles notifications without a response', async () => {
    const { d, notified, notifErrors } = make();
    const ok = { sessionId: 's1', type: 'move', x: 1, y: 2 };
    expect(
      await d.handle(JSON.stringify({ jsonrpc: '2.0', method: 'input.mouse', params: ok })),
    ).toBeNull();
    expect(notified).toHaveBeenCalledWith(ok);
    expect(
      await d.handle(JSON.stringify({ jsonrpc: '2.0', method: 'input.mouse', params: { x: 1 } })),
    ).toBeNull();
    expect(notifErrors).toHaveBeenCalledWith(
      'input.mouse',
      expect.stringContaining('invalid params'),
    );
  });
});
