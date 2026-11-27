/** JSON-RPC 2.0 envelopes. Standard, so they are not part of the generated schema. */
export type RpcId = number | string;

export interface RpcRequest<P = unknown> {
  jsonrpc: '2.0';
  id: RpcId;
  method: string;
  params?: P;
}
export interface RpcNotification<P = unknown> {
  jsonrpc: '2.0';
  method: string;
  params?: P;
}
export interface RpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}
export type RpcResponse<R = unknown> =
  | { jsonrpc: '2.0'; id: RpcId | null; result: R }
  | { jsonrpc: '2.0'; id: RpcId | null; error: RpcErrorObject };
