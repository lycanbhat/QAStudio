import { timingSafeEqual } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import { devices } from 'playwright-core';
import { ErrorCode, PROTOCOL_VERSION } from '@qastudio/protocol';
import { Dispatcher, RpcError } from './rpc.ts';
import { BrowserManager, SUPPORTED_BROWSERS } from './manager.ts';
import { PeerRef, type Peer } from './peer.ts';
import { Logger, errMessage } from './logger.ts';
import { executeStep } from './executor/execute.ts';
import { countLocator, inspectAt, selectorsOf, suggestAt } from './authoring.ts';
import { printPdf } from './pdf.ts';
import { importSpec } from './spec/import.ts';
import { toCypress, toGherkin, toSeleniumJava, toSeleniumPython, toSpec } from '@qastudio/codegen';
import type { ParamsOf } from '@qastudio/protocol';
import { importGherkin } from './spec/gherkin.ts';
import { sendApiRequest } from './api.ts';
import { scanA11y } from './a11y.ts';
import { measurePerf, runLighthouse } from './perf.ts';
import { captureResponsive } from './responsive.ts';
import { PLAYWRIGHT_VERSION, SIDECAR_VERSION } from './version.ts';

export const TOKEN_HEADER = 'x-qastudio-token';

export interface ServerOptions {
  token: string;
  host?: string;
  port?: number;
  /** Called after a `system.shutdown` response has been sent. */
  onShutdown?: () => void;
}

export interface SidecarServer {
  port: number;
  manager: BrowserManager;
  close(): Promise<void>;
}

const major = (v: string) => v.split('.')[0];

function tokenMatches(expected: string, got: string | string[] | undefined): boolean {
  if (typeof got !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}

function wsPeer(ws: WebSocket): Peer {
  return {
    notify: (method, params) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ jsonrpc: '2.0', method, params }));
    },
    sendBinary: (data) => {
      if (ws.readyState === ws.OPEN) ws.send(data, { binary: true });
    },
    bufferedAmount: () => ws.bufferedAmount,
  };
}

export async function startServer(opts: ServerOptions): Promise<SidecarServer> {
  const startedAt = Date.now();
  const peer = new PeerRef();
  const log = new Logger(peer);
  const manager = new BrowserManager(peer, log);
  let client: WebSocket | null = null;

  const wss = new WebSocketServer({
    host: opts.host ?? '127.0.0.1',
    port: opts.port ?? 0,
    maxPayload: 16 * 1024 * 1024,
    verifyClient: (info, cb) => {
      if (!tokenMatches(opts.token, info.req.headers[TOKEN_HEADER]))
        return cb(false, 401, 'Unauthorized');
      if (client) return cb(false, 409, 'A host is already connected');
      cb(true);
    },
  });
  await new Promise<void>((resolve, reject) => {
    wss.once('listening', resolve);
    wss.once('error', reject);
  });

  wss.on('connection', (ws) => {
    client = ws;
    peer.current = wsPeer(ws);
    let helloDone = false;

    const dispatcher = new Dispatcher({
      gate: (method) =>
        helloDone || method === 'system.hello'
          ? null
          : new RpcError(ErrorCode.InvalidRequest, 'Call system.hello first'),
      onNotificationError: (method, message) => log.warn(`notification ${method}: ${message}`),
      notifications: {
        'input.mouse': (p) => manager.trySession(p.sessionId)?.input.mouse(p),
        'input.key': (p) => manager.trySession(p.sessionId)?.input.key(p),
        'input.insertText': (p) => manager.trySession(p.sessionId)?.input.insertText(p.text),
      },
      requests: {
        'system.hello': (p) => {
          if (major(p.protocolVersion) !== major(PROTOCOL_VERSION)) {
            throw new RpcError(
              ErrorCode.ProtocolMismatch,
              `Host speaks protocol ${p.protocolVersion}, sidecar speaks ${PROTOCOL_VERSION}`,
            );
          }
          helloDone = true;
          log.info(
            `host connected: ${p.client.name} ${p.client.version} (protocol ${p.protocolVersion})`,
          );
          return {
            protocolVersion: PROTOCOL_VERSION,
            sidecarVersion: SIDECAR_VERSION,
            playwrightVersion: PLAYWRIGHT_VERSION,
            nodeVersion: process.versions.node,
            capabilities: { browsers: SUPPORTED_BROWSERS, screencast: ['cdp', 'preview'] },
          };
        },
        'system.ping': () => ({ uptimeMs: Date.now() - startedAt, sessions: manager.sessionCount }),
        'system.devices': () => ({
          devices: Object.entries(devices).map(([name, d]) => ({
            name,
            width: d.viewport.width,
            height: d.viewport.height,
            deviceScaleFactor: d.deviceScaleFactor,
            isMobile: d.isMobile,
            browser: d.defaultBrowserType,
          })),
        }),
        'system.shutdown': () => {
          setImmediate(() => opts.onShutdown?.());
          return {};
        },
        'browser.launch': (p) => manager.launch(p),
        'browser.close': async (p) => (await manager.closeBrowser(p.browserId), {}),
        'session.create': (p) => manager.createSession(p),
        'session.info': async (p) => {
          const s = manager.session(p.sessionId);
          const browser = s.context.browser();
          return {
            browser: browser?.browserType().name() ?? 'unknown',
            browserVersion: browser?.version() ?? '',
            userAgent: await s.page.evaluate(() => navigator.userAgent).catch(() => ''),
          };
        },
        'session.close': async (p) => {
          const videoPath = await manager.closeSession(p.sessionId);
          return videoPath ? { videoPath } : {};
        },
        'session.traceStart': async (p) => (
          await manager.session(p.sessionId).traceStart({
            ...(p.screenshots !== undefined ? { screenshots: p.screenshots } : {}),
            ...(p.snapshots !== undefined ? { snapshots: p.snapshots } : {}),
          }),
          {}
        ),
        'session.traceStop': async (p) => ({
          path: await manager.session(p.sessionId).traceStop(p.path),
        }),
        'session.storageState': async (p) => ({
          path: await manager.session(p.sessionId).storageState(p.path),
        }),
        'session.videoPath': async (p) => {
          const path = await manager.session(p.sessionId).videoPath();
          return path ? { path } : {};
        },
        'session.setMocks': async (p) => (
          await manager.session(p.sessionId).mocks.setMocks(p.mocks),
          {}
        ),
        'session.domSnapshot': async (p) => ({
          path: await manager.session(p.sessionId).domSnapshot(p.path),
        }),
        'session.collectEvidence': (p) =>
          manager.session(p.sessionId).evidence.collect(p.clear ?? false),
        'page.navigate': (p) => manager.session(p.sessionId).navigate(p),
        'page.reload': (p) => manager.session(p.sessionId).history('reload', p.timeoutMs),
        'page.goBack': (p) => manager.session(p.sessionId).history('back', p.timeoutMs),
        'page.goForward': (p) => manager.session(p.sessionId).history('forward', p.timeoutMs),
        'page.setViewport': async (p) => (
          await manager.session(p.sessionId).setViewport(p.viewport),
          {}
        ),
        'page.screenshot': async (p) => {
          const page = manager.session(p.sessionId).page;
          await mkdir(dirname(p.path), { recursive: true });
          const buf = await page.screenshot({ path: p.path, fullPage: p.fullPage ?? false });
          // PNG IHDR: width/height are big-endian u32 at bytes 16..24.
          return { path: p.path, width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
        },
        'screencast.start': (p) => manager.startScreencast(p),
        'screencast.stop': async (p) => (await manager.stopScreencast(p.streamId), {}),
        'locator.suggest': (p) => suggestAt(manager.session(p.sessionId).page, p.x, p.y),
        'locator.inspect': (p) => inspectAt(manager.session(p.sessionId).page, p.x, p.y),
        'locator.count': (p) => countLocator(manager.session(p.sessionId).page, p.locator, p.frame),
        'locator.selectors': (p) =>
          selectorsOf(manager.session(p.sessionId).page, p.locator, p.frame),
        'recorder.start': (p) => (
          manager.session(p.sessionId).recorder.start({
            expectedResults: p.expectedResults ?? true,
          }),
          {}
        ),
        'recorder.stop': (p) => (manager.session(p.sessionId).recorder.stop(), {}),
        'doc.pdf': async (p) => (await printPdf(p.html, p.path, p.landscape ?? false), {}),
        'spec.export': (p) => ({ code: exportCode(p) }),
        'spec.import': (p) =>
          p.fileName?.toLowerCase().endsWith('.feature')
            ? importGherkin(p.source)
            : importSpec(p.source, p.fileName),
        'api.request': (p) =>
          sendApiRequest({
            ...(p.sessionId
              ? { requestContext: manager.session(p.sessionId).context.request }
              : {}),
            url: p.url,
            ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}),
            request: p.request,
            ...(p.timeoutMs !== undefined ? { timeoutMs: p.timeoutMs } : {}),
          }),
        'a11y.scan': (p) => scanA11y(manager.session(p.sessionId).page, p.selector),
        'perf.measure': (p) => measurePerf(manager.session(p.sessionId).page),
        'perf.lighthouse': (p) => runLighthouse(p.url),
        'responsive.capture': async (p) => ({
          shots: await captureResponsive(manager.session(p.sessionId), p.viewports, p.fullPage),
        }),
        'step.execute': (p) => {
          const session = manager.session(p.sessionId);
          return executeStep({
            page: session.page,
            stepIndex: p.stepIndex,
            step: p.step,
            context: p.context,
            onHighlight: (box) =>
              peer.notify('step.highlight', {
                sessionId: p.sessionId,
                stepId: p.step.id,
                stepIndex: p.stepIndex,
                action: p.step.action,
                box,
              }),
          });
        },
      },
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) return log.warn('ignoring unexpected binary message from host');
      const text = Array.isArray(data)
        ? Buffer.concat(data).toString('utf8')
        : data.toString('utf8');
      dispatcher
        .handle(text)
        .then((res) => {
          if (res && ws.readyState === ws.OPEN) ws.send(JSON.stringify(res));
        })
        .catch((e: unknown) => log.error(`dispatch failed: ${errMessage(e)}`));
    });
    ws.on('close', () => {
      if (client !== ws) return;
      client = null;
      peer.current = null;
      log.info('host disconnected; closing all browsers');
      void manager.closeAll();
    });
  });

  return {
    port: (wss.address() as AddressInfo).port,
    manager,
    close: async () => {
      await manager.closeAll();
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}

/** Code for `spec.export` in the requested format. */
function exportCode(p: ParamsOf<'spec.export'>): string {
  const name = p.name ?? 'QA Studio tests';
  switch (p.format ?? 'playwright') {
    case 'gherkin':
      return toGherkin(p.tests, name);
    case 'cypress':
      return toCypress(p.tests, { baseUrl: p.baseUrl }, name);
    case 'selenium-python':
      return toSeleniumPython(p.tests, { baseUrl: p.baseUrl });
    case 'selenium-java': {
      const cls = name.replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) =>
        (c ?? '').toUpperCase(),
      );
      return toSeleniumJava(p.tests, {
        baseUrl: p.baseUrl,
        className: /^[A-Za-z]/.test(cls) ? cls.charAt(0).toUpperCase() + cls.slice(1) : `Qa${cls}`,
      });
    }
    default:
      return toSpec(p.tests, { baseUrl: p.baseUrl });
  }
}
