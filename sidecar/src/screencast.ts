import type { CDPSession } from 'playwright-core';
import { encodeFrame, type FrameHeader } from '@qastudio/protocol';
import type { Peer } from './peer.ts';
import { errMessage, type Logger } from './logger.ts';

/** Stop sending once this many bytes are queued on the socket. */
export const HIGH_WATER_BYTES = 2 * 1024 * 1024;
const DRAIN_POLL_MS = 8;

export interface ScreencastOptions {
  quality?: number;
  maxWidth?: number;
  maxHeight?: number;
}

interface ScreencastFrameEvent {
  data: string;
  sessionId: number;
  metadata: {
    offsetTop: number;
    pageScaleFactor: number;
    deviceWidth: number;
    deviceHeight: number;
    scrollOffsetX: number;
    scrollOffsetY: number;
    timestamp?: number;
  };
}

/**
 * Chromium screencast over CDP with backpressure.
 *
 * Chrome sends the next frame only after the previous one is acked. We hold the
 * newest frame while the socket is congested and ack only once it has been sent,
 * so a slow consumer gets fewer frames rather than stale queued ones, and the last
 * frame of a static page is never lost.
 */
export class CdpScreencast {
  readonly streamId: string;
  private readonly sessionId: string;
  private readonly cdp: CDPSession;
  private readonly peer: Peer;
  private readonly log: Logger;
  private seq = 0;
  private running = false;
  private opts: ScreencastOptions = {};
  private pending: ScreencastFrameEvent | null = null;
  private drainTimer: NodeJS.Timeout | null = null;
  private readonly onFrame = (evt: ScreencastFrameEvent) => {
    if (!this.running) return;
    this.pending = evt;
    this.flush();
  };

  constructor(streamId: string, sessionId: string, cdp: CDPSession, peer: Peer, log: Logger) {
    this.streamId = streamId;
    this.sessionId = sessionId;
    this.cdp = cdp;
    this.peer = peer;
    this.log = log;
    cdp.on('Page.screencastFrame', this.onFrame);
  }

  /** (Re)start with new options. Restarting keeps the stream id. */
  async start(opts: ScreencastOptions): Promise<void> {
    this.opts = opts;
    if (this.running) await this.cdp.send('Page.stopScreencast').catch(() => undefined);
    this.running = true;
    await this.cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: opts.quality ?? 70,
      ...(opts.maxWidth ? { maxWidth: opts.maxWidth } : {}),
      ...(opts.maxHeight ? { maxHeight: opts.maxHeight } : {}),
      everyNthFrame: 1,
    });
  }

  /**
   * Restart with the current options. Chrome stops emitting screencast frames after
   * a device-metrics (viewport) change until the screencast is restarted.
   */
  async restart(): Promise<void> {
    if (this.running) await this.start(this.opts);
  }

  async stop(): Promise<void> {
    this.running = false;
    this.pending = null;
    if (this.drainTimer) clearTimeout(this.drainTimer);
    this.drainTimer = null;
    this.cdp.off('Page.screencastFrame', this.onFrame);
    await this.cdp.send('Page.stopScreencast').catch(() => undefined);
  }

  private flush(): void {
    const evt = this.pending;
    if (!evt || !this.running) return;
    if (this.peer.bufferedAmount() > HIGH_WATER_BYTES) {
      this.drainTimer ??= setTimeout(() => {
        this.drainTimer = null;
        this.flush();
      }, DRAIN_POLL_MS);
      return;
    }
    this.pending = null;
    const m = evt.metadata;
    const header: FrameHeader = {
      streamId: this.streamId,
      sessionId: this.sessionId,
      seq: this.seq++,
      timestamp: m.timestamp ? m.timestamp * 1000 : Date.now(),
      mode: 'cdp',
      deviceWidth: m.deviceWidth,
      deviceHeight: m.deviceHeight,
      pageScaleFactor: m.pageScaleFactor,
      offsetTop: m.offsetTop,
      scrollOffsetX: m.scrollOffsetX,
      scrollOffsetY: m.scrollOffsetY,
    };
    this.peer.sendBinary(encodeFrame(header, Buffer.from(evt.data, 'base64')));
    this.cdp
      .send('Page.screencastFrameAck', { sessionId: evt.sessionId })
      .catch((e: unknown) => this.log.debug(`frame ack failed: ${errMessage(e)}`));
  }
}
