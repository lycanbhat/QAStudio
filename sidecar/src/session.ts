import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  devices,
  errors,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type CDPSession,
  type Page,
} from 'playwright-core';
import {
  ErrorCode,
  type MockRule,
  type ParamsOf,
  type ResultOf,
  type Viewport,
} from '@qastudio/protocol';
import { RpcError } from './rpc.ts';
import {
  CdpScreencast,
  PreviewScreencast,
  type Screencast,
  type ScreencastOptions,
} from './screencast.ts';
import { Recorder, installPageScript } from './authoring.ts';
import { InputQueue } from './input.ts';
import { MockRouter } from './mocks.ts';
import { EvidenceCollector } from './evidence.ts';
import type { Peer } from './peer.ts';
import { errMessage, type Logger } from './logger.ts';

interface NavigationHistory {
  currentIndex: number;
  entries: unknown[];
}

type Emulation = NonNullable<ParamsOf<'session.create'>['emulation']>;

/** Chromium network presets (download/upload in bytes per second, latency in ms). */
const THROTTLING = {
  fast3g: {
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  },
  slow3g: {
    latency: 400,
    downloadThroughput: (400 * 1024) / 8,
    uploadThroughput: (400 * 1024) / 8,
  },
} as const;

function navError(e: unknown): RpcError {
  if (e instanceof errors.TimeoutError) return new RpcError(ErrorCode.Timeout, e.message);
  return new RpcError(ErrorCode.NavigationFailed, errMessage(e));
}

/** Context options for a viewport plus optional device preset and overrides. */
export function contextOptions(
  viewport: Viewport,
  deviceScaleFactor: number | undefined,
  emulation: Emulation | undefined,
  browserType: 'chromium' | 'firefox' | 'webkit',
): BrowserContextOptions {
  let opts: BrowserContextOptions = { viewport, deviceScaleFactor: deviceScaleFactor ?? 1 };
  if (emulation?.device) {
    const preset = devices[emulation.device];
    if (!preset)
      throw new RpcError(ErrorCode.InvalidParams, `Unknown device "${emulation.device}"`);
    const { defaultBrowserType: _ignored, ...rest } = preset;
    opts = { ...rest };
    // Firefox has no mobile emulation.
    if (browserType === 'firefox') {
      delete opts.isMobile;
      delete opts.hasTouch;
    }
  }
  if (emulation?.locale) opts.locale = emulation.locale;
  if (emulation?.timezoneId) opts.timezoneId = emulation.timezoneId;
  if (emulation?.colorScheme) opts.colorScheme = emulation.colorScheme;
  if (emulation?.geolocation) {
    opts.geolocation = emulation.geolocation;
    opts.permissions = ['geolocation'];
  }
  if (emulation?.throttling === 'offline') opts.offline = true;
  return opts;
}

/** One browser context + page, with its screencast and input queue (CDP on Chromium). */
export class Session {
  readonly id: string;
  readonly browserId: string;
  readonly context: BrowserContext;
  readonly page: Page;
  /** Chromium only; Firefox / WebKit run without CDP (preview mode). */
  readonly cdp: CDPSession | null;
  readonly input: InputQueue;
  readonly recorder: Recorder;
  readonly mocks: MockRouter;
  readonly evidence: EvidenceCollector;
  private screencast: Screencast | null = null;
  private readonly peer: Peer;
  private readonly log: Logger;
  private closed = false;
  private tracing = false;

  private constructor(
    ids: { id: string; browserId: string },
    parts: { context: BrowserContext; page: Page; cdp: CDPSession | null },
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
    this.mocks = new MockRouter(parts.context);
    this.evidence = new EvidenceCollector(ids.id, parts.page, peer, this.mocks);
  }

  static async create(
    ids: { id: string; browserId: string },
    browser: Browser,
    opts: {
      viewport: Viewport;
      deviceScaleFactor?: number;
      emulation?: Emulation;
      recordVideoDir?: string;
      storageStatePath?: string;
      mocks?: MockRule[];
    },
    peer: Peer,
    log: Logger,
  ): Promise<Session> {
    const type = browser.browserType().name() as 'chromium' | 'firefox' | 'webkit';
    const ctxOpts = contextOptions(opts.viewport, opts.deviceScaleFactor, opts.emulation, type);
    if (opts.recordVideoDir) {
      await mkdir(opts.recordVideoDir, { recursive: true });
      ctxOpts.recordVideo = { dir: opts.recordVideoDir, size: opts.viewport };
    }
    if (opts.storageStatePath) {
      ctxOpts.storageState = opts.storageStatePath;
    }
    const context = await browser.newContext(ctxOpts);
    // Install before the first page exists so every document gets it.
    let session: Session | null = null;
    await installPageScript(context, (_page, payload) => session?.recorder.onPayload(payload), log);
    const page = await context.newPage();
    const cdp = type === 'chromium' ? await context.newCDPSession(page) : null;
    const s = new Session(ids, { context, page, cdp }, peer, log);
    session = s;
    if (opts.mocks?.length) {
      await s.mocks.setMocks(opts.mocks);
    }
    await s.wireEvents();
    const throttle = opts.emulation?.throttling;
    if (throttle === 'fast3g' || throttle === 'slow3g') {
      if (cdp) {
        await cdp.send('Network.enable');
        await cdp.send('Network.emulateNetworkConditions', {
          offline: false,
          ...THROTTLING[throttle],
        });
      } else {
        log.warn(
          `Network throttling is only available in Chromium-based browsers (ignored for ${type})`,
        );
      }
    }
    return s;
  }

  get mode(): 'cdp' | 'preview' {
    return this.cdp ? 'cdp' : 'preview';
  }

  private async wireEvents(): Promise<void> {
    const sessionId = this.id;
    if (this.cdp) {
      const cdp = this.cdp;
      await cdp.send('Page.enable');
      const tree = await cdp.send('Page.getFrameTree');
      const mainFrameId = tree.frameTree.frame.id;
      cdp.on('Page.frameStartedLoading', (e) => {
        if (e.frameId === mainFrameId)
          this.peer.notify('page.loadState', { sessionId, state: 'loading' });
      });
    } else {
      this.page.on('request', (r) => {
        if (r.isNavigationRequest() && r.frame() === this.page.mainFrame()) {
          this.peer.notify('page.loadState', { sessionId, state: 'loading' });
        }
      });
    }
    this.page.on('framenavigated', (f) => {
      if (f !== this.page.mainFrame()) return;
      void this.emitNavigated();
      if (this.recorder.active) this.recorder.pageNavigated(f.url());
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

  private async history_(): Promise<{ canGoBack: boolean; canGoForward: boolean }> {
    if (this.cdp) {
      const h = (await this.cdp.send('Page.getNavigationHistory')) as NavigationHistory;
      return { canGoBack: h.currentIndex > 0, canGoForward: h.currentIndex < h.entries.length - 1 };
    }
    // Without CDP only the length is known: forward is unknown, assume no.
    const length = await this.page.evaluate(() => history.length).catch(() => 1);
    return { canGoBack: length > 1, canGoForward: false };
  }

  private async emitNavigated(): Promise<void> {
    try {
      const [title, h] = await Promise.all([this.page.title(), this.history_()]);
      this.peer.notify('page.navigated', { sessionId: this.id, url: this.page.url(), title, ...h });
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

  async startScreencast(
    streamId: string,
    opts: ScreencastOptions,
  ): Promise<{ streamId: string; mode: 'cdp' | 'preview' }> {
    this.screencast ??= this.cdp
      ? new CdpScreencast(streamId, this.id, this.cdp, this.peer, this.log)
      : new PreviewScreencast(streamId, this.id, this.page, this.peer, this.log);
    await this.screencast.start(opts);
    return { streamId: this.screencast.streamId, mode: this.mode };
  }

  get streamId(): string | null {
    return this.screencast?.streamId ?? null;
  }

  async stopScreencast(): Promise<void> {
    await this.screencast?.stop();
    this.screencast = null;
  }

  async traceStart(opts: { screenshots?: boolean; snapshots?: boolean }): Promise<void> {
    if (this.tracing) {
      await this.context.tracing.stop().catch(() => undefined);
    }
    this.tracing = true;
    await this.context.tracing.start({
      screenshots: opts.screenshots ?? true,
      snapshots: opts.snapshots ?? true,
    });
  }

  async traceStop(path: string): Promise<string> {
    await mkdir(dirname(path), { recursive: true });
    if (this.tracing) {
      this.tracing = false;
      await this.context.tracing.stop({ path });
    }
    return path;
  }

  async storageState(path: string): Promise<string> {
    await mkdir(dirname(path), { recursive: true });
    await this.context.storageState({ path });
    return path;
  }

  async videoPath(): Promise<string | undefined> {
    const v = this.page.video();
    if (!v) return undefined;
    return await v.path().catch(() => undefined);
  }

  async domSnapshot(path: string): Promise<string> {
    await mkdir(dirname(path), { recursive: true });
    const html = await this.page.content();
    await writeFile(path, html, 'utf8');
    return path;
  }

  async close(): Promise<string | undefined> {
    if (this.closed) return undefined;
    this.closed = true;
    const video = await this.videoPath();
    if (this.tracing) {
      this.tracing = false;
      await this.context.tracing.stop().catch(() => undefined);
    }
    await this.stopScreencast().catch(() => undefined);
    await this.context.close().catch(() => undefined);
    return video;
  }
}
