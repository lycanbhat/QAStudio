import { chromium, firefox, webkit, type Browser } from 'playwright-core';
import { ErrorCode, type BrowserName, type ParamsOf, type ResultOf } from '@qastudio/protocol';
import { RpcError } from './rpc.ts';
import { Session } from './session.ts';
import type { Peer } from './peer.ts';
import { errMessage, type Logger } from './logger.ts';

/** Chromium-based browsers stream over CDP; Firefox and WebKit use preview mode. */
export const SUPPORTED_BROWSERS: BrowserName[] = [
  'chromium',
  'chrome',
  'msedge',
  'firefox',
  'webkit',
];
const CHANNEL: Partial<Record<BrowserName, string>> = { chrome: 'chrome', msedge: 'msedge' };

interface BrowserEntry {
  browser: Browser;
  name: BrowserName;
}

/** Owns every browser and session in the sidecar process. */
export class BrowserManager {
  private readonly browsers = new Map<string, BrowserEntry>();
  private readonly sessions = new Map<string, Session>();
  private readonly peer: Peer;
  private readonly log: Logger;
  private nextId = 1;

  constructor(peer: Peer, log: Logger) {
    this.peer = peer;
    this.log = log;
  }

  get sessionCount(): number {
    return this.sessions.size;
  }

  private id(prefix: string): string {
    return `${prefix}${this.nextId++}`;
  }

  async launch(p: ParamsOf<'browser.launch'>): Promise<ResultOf<'browser.launch'>> {
    if (!SUPPORTED_BROWSERS.includes(p.browser)) {
      throw new RpcError(ErrorCode.Unsupported, `Browser ${p.browser} is not supported yet`);
    }
    let browser: Browser;
    try {
      const channel = CHANNEL[p.browser];
      const type = p.browser === 'firefox' ? firefox : p.browser === 'webkit' ? webkit : chromium;
      browser = await type.launch({
        headless: p.headless ?? true,
        ...(channel ? { channel } : {}),
      });
    } catch (e) {
      throw new RpcError(ErrorCode.BrowserLaunchFailed, errMessage(e));
    }
    const browserId = this.id('b');
    this.browsers.set(browserId, { browser, name: p.browser });
    browser.on('disconnected', () => {
      if (!this.browsers.delete(browserId)) return;
      for (const [id, s] of this.sessions) if (s.browserId === browserId) this.sessions.delete(id);
      this.peer.notify('browser.disconnected', { browserId });
    });
    this.log.info(`launched ${p.browser} ${browser.version()} as ${browserId}`);
    return { browserId, version: browser.version() };
  }

  async closeBrowser(browserId: string): Promise<void> {
    const entry = this.browsers.get(browserId);
    if (!entry) throw new RpcError(ErrorCode.BrowserNotFound, `No browser ${browserId}`);
    for (const [id, s] of this.sessions) {
      if (s.browserId === browserId) {
        this.sessions.delete(id);
        await s.close();
      }
    }
    this.browsers.delete(browserId);
    await entry.browser.close();
  }

  async createSession(p: ParamsOf<'session.create'>): Promise<ResultOf<'session.create'>> {
    const entry = this.browsers.get(p.browserId);
    if (!entry) throw new RpcError(ErrorCode.BrowserNotFound, `No browser ${p.browserId}`);
    const sessionId = this.id('s');
    const session = await Session.create(
      { id: sessionId, browserId: p.browserId },
      entry.browser,
      {
        viewport: p.viewport,
        ...(p.deviceScaleFactor !== undefined ? { deviceScaleFactor: p.deviceScaleFactor } : {}),
        ...(p.emulation ? { emulation: p.emulation } : {}),
        ...(p.recordVideoDir ? { recordVideoDir: p.recordVideoDir } : {}),
        ...(p.storageStatePath ? { storageStatePath: p.storageStatePath } : {}),
        ...(p.mocks ? { mocks: p.mocks } : {}),
      },
      this.peer,
      this.log.child(sessionId),
    );
    this.sessions.set(sessionId, session);
    return { sessionId };
  }

  session(sessionId: string): Session {
    const s = this.sessions.get(sessionId);
    if (!s) throw new RpcError(ErrorCode.SessionNotFound, `No session ${sessionId}`);
    return s;
  }

  /** Like session(), but for notifications: returns null instead of throwing. */
  trySession(sessionId: string): Session | null {
    return this.sessions.get(sessionId) ?? null;
  }

  async closeSession(sessionId: string): Promise<string | undefined> {
    const s = this.session(sessionId);
    this.sessions.delete(sessionId);
    return await s.close();
  }

  async startScreencast(p: ParamsOf<'screencast.start'>): Promise<ResultOf<'screencast.start'>> {
    const s = this.session(p.sessionId);
    return s.startScreencast(s.streamId ?? this.id('st'), {
      ...(p.quality !== undefined ? { quality: p.quality } : {}),
      ...(p.maxWidth !== undefined ? { maxWidth: p.maxWidth } : {}),
      ...(p.maxHeight !== undefined ? { maxHeight: p.maxHeight } : {}),
    });
  }

  async stopScreencast(streamId: string): Promise<void> {
    for (const s of this.sessions.values()) {
      if (s.streamId === streamId) return s.stopScreencast();
    }
    throw new RpcError(ErrorCode.StreamNotFound, `No stream ${streamId}`);
  }

  async closeAll(): Promise<void> {
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.allSettled(sessions.map((s) => s.close()));
    const browsers = [...this.browsers.values()];
    this.browsers.clear();
    await Promise.allSettled(browsers.map((b) => b.browser.close()));
  }
}
