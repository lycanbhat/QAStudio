import {
  errors,
  type Browser,
  type BrowserContext,
  type CDPSession,
  type Page,
} from 'playwright-core';
import { ErrorCode, type ParamsOf, type ResultOf, type Viewport } from '@qastudio/protocol';
import { RpcError } from './rpc.ts';
import { CdpScreencast, type ScreencastOptions } from './screencast.ts';
import { Recorder, installPageScript } from './authoring.ts';
import { InputQueue } from './input.ts';
import type { Peer } from './peer.ts';
import { errMessage, type Logger } from './logger.ts';

interface NavigationHistory {
  currentIndex: number;
  entries: unknown[];
}

function navError(e: unknown): RpcError {
  if (e instanceof errors.TimeoutError) return new RpcError(ErrorCode.Timeout, e.message);
  return new RpcError(ErrorCode.NavigationFailed, errMessage(e));
}

/** One browser context + page, with its CDP session, screencast and input queue. */
export class Session {
  readonly id: string;
  readonly browserId: string;
  readonly context: BrowserContext;
  readonly page: Page;
  readonly cdp: CDPSession;
  readonly input: InputQueue;
  readonly recorder: Recorder;
  private screencast: CdpScreencast | null = null;
  private readonly peer: Peer;
  private readonly log: Logger;
  private closed = false;

  private constructor(
    ids: { id: string; browserId: string },
    parts: { context: BrowserContext; page: Page; cdp: CDPSession },
    peer: Peer,
    log: Logger,
  ) {
    this.id = ids.id;
    this.browserId = ids.browserId;
    this.context = parts.context;
    this.page = parts.page;
    this.cdp = parts.cdp;
    this.peer = peer;
    this.log = log;
    this.input = new InputQueue(this.cdp, this.page, log);
    this.recorder = new Recorder(ids.id, peer, log);
  }

  static async create(
    ids: { id: string; browserId: string },
    browser: Browser,
    opts: { viewport: Viewport; deviceScaleFactor?: number },
    peer: Peer,
    log: Logger,
  ): Promise<Session> {
    const context = await browser.newContext({
      viewport: opts.viewport,
      deviceScaleFactor: opts.deviceScaleFactor ?? 1,
    });
    // Install before the first page exists so every document gets it.
    let session: Session | null = null;
    await installPageScript(context, (_page, payload) => session?.recorder.onPayload(payload));
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const s = new Session(ids, { context, page, cdp }, peer, log);
    session = s;
    await s.wireEvents();
    return s;
  }

  private async wireEvents(): Promise<void> {
    const sessionId = this.id;
    await this.cdp.send('Page.enable');
    const tree = await this.cdp.send('Page.getFrameTree');
    const mainFrameId = tree.frameTree.frame.id;

    this.cdp.on('Page.frameStartedLoading', (e) => {
      if (e.frameId === mainFrameId)
        this.peer.notify('page.loadState', { sessionId, state: 'loading' });
    });
    this.page.on('framenavigated', (f) => {
      if (f === this.page.mainFrame()) void this.emitNavigated();
    });
    this.page.on('domcontentloaded', () =>
      this.peer.notify('page.loadState', { sessionId, state: 'domcontentloaded' }),
    );
    this.page.on('load', () => {
      this.peer.notify('page.loadState', { sessionId, state: 'load' });
      void this.emitNavigated();
    });
    this.page.on('crash', () => this.peer.notify('page.crashed', { sessionId }));
    this.page.on('close', () => {
      if (!this.closed) this.peer.notify('page.closed', { sessionId });
    });
    this.page.on('popup', (p) =>
      this.log.warn(`page opened a popup (${p.url()}); only the main tab is previewed for now`),
    );
  }

  private async emitNavigated(): Promise<void> {
    try {
      const [title, history] = await Promise.all([
        this.page.title(),
        this.cdp.send('Page.getNavigationHistory') as Promise<NavigationHistory>,
      ]);
      this.peer.notify('page.navigated', {
        sessionId: this.id,
        url: this.page.url(),
        title,
        canGoBack: history.currentIndex > 0,
        canGoForward: history.currentIndex < history.entries.length - 1,
      });
    } catch (e) {
      // Common during rapid navigations; the next event will carry fresh state.
      this.log.debug(`navigated event skipped: ${errMessage(e)}`);
    }
  }

  async navigate(p: ParamsOf<'page.navigate'>): Promise<ResultOf<'page.navigate'>> {
    if (this.recorder.active) this.recorder.navigation('navigate', p.url);
    try {
      const res = await this.page.goto(p.url, {
        waitUntil: p.waitUntil ?? 'load',
        ...(p.timeoutMs !== undefined ? { timeout: p.timeoutMs } : {}),
      });
      return res ? { url: this.page.url(), status: res.status() } : { url: this.page.url() };
    } catch (e) {
      throw navError(e);
    }
  }

  async history(kind: 'reload' | 'back' | 'forward', timeoutMs?: number): Promise<{ url: string }> {
    const opts = timeoutMs !== undefined ? { timeout: timeoutMs } : {};
    if (this.recorder.active)
      this.recorder.navigation(
        kind === 'back' ? 'goBack' : kind === 'forward' ? 'goForward' : 'reload',
      );
    try {
      if (kind === 'reload') await this.page.reload(opts);
      else if (kind === 'back') await this.page.goBack(opts);
      else await this.page.goForward(opts);
      return { url: this.page.url() };
    } catch (e) {
      throw navError(e);
    }
  }

  async setViewport(v: Viewport): Promise<void> {
    await this.page.setViewportSize(v);
    await this.screencast?.restart();
  }

  async startScreencast(streamId: string, opts: ScreencastOptions): Promise<string> {
    this.screencast ??= new CdpScreencast(streamId, this.id, this.cdp, this.peer, this.log);
    await this.screencast.start(opts);
    return this.screencast.streamId;
  }

  get streamId(): string | null {
    return this.screencast?.streamId ?? null;
  }

  async stopScreencast(): Promise<void> {
    await this.screencast?.stop();
    this.screencast = null;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.stopScreencast().catch(() => undefined);
    await this.context.close().catch(() => undefined);
  }
}
