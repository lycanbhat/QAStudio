import type { SidecarNotificationMethod, SidecarNotificationParams } from '@qastudio/protocol';

/** The connected host, as seen by sidecar modules. */
export interface Peer {
  notify<M extends SidecarNotificationMethod>(
    method: M,
    params: SidecarNotificationParams<M>,
  ): void;
  sendBinary(data: Uint8Array): void;
  /** Bytes queued on the socket but not yet sent (backpressure signal). */
  bufferedAmount(): number;
}

/** Forwards to the current peer, or drops messages while none is connected. */
export class PeerRef implements Peer {
  current: Peer | null = null;
  notify<M extends SidecarNotificationMethod>(
    method: M,
    params: SidecarNotificationParams<M>,
  ): void {
    this.current?.notify(method, params);
  }
  sendBinary(data: Uint8Array): void {
    this.current?.sendBinary(data);
  }
  bufferedAmount(): number {
    return this.current?.bufferedAmount() ?? Number.POSITIVE_INFINITY;
  }
}
