/**
 * QA Studio host <-> sidecar protocol: the single source of truth.
 *
 * - Every schema here is emitted to `schema/v1.json` by `scripts/gen-schema.ts`.
 * - Rust types are generated from that JSON file (crates/qa-protocol).
 * - Shared schemas carry an `$id`; the emitter hoists them into `definitions` and
 *   replaces each use with a `$ref`, so Rust gets one named type instead of copies.
 *
 * Versioning: bump MINOR for additive changes (new optional fields, new methods),
 * MAJOR for anything breaking. `system.hello` rejects a MAJOR mismatch.
 */
import { Type, type Static } from '@sinclair/typebox';
import { Obj, StringEnum } from './schemaUtil.ts';
import {
  A11yImpact,
  ApiRequest,
  Box,
  ElementInfo,
  ImportedTest,
  Locator,
  LocatorSuggestion,
  MockRule,
  Step,
  StepAction,
  StepContext,
  StepResult,
  TestCase,
} from './model.ts';

export const PROTOCOL_VERSION = '1.7';

const Empty = () => Obj({});

// ---------------------------------------------------------------- shared types

export const BrowserName = StringEnum(['chromium', 'chrome', 'msedge', 'firefox', 'webkit'], {
  $id: 'BrowserName',
});
export const Viewport = Obj(
  { width: Type.Integer({ minimum: 1 }), height: Type.Integer({ minimum: 1 }) },
  { $id: 'Viewport', description: 'Viewport size in CSS pixels.' },
);

export const ScreencastMode = StringEnum(['cdp', 'preview'], {
  $id: 'ScreencastMode',
  description: '`cdp` = Chromium Page.startScreencast; `preview` = periodic screenshots.',
});
export const WaitUntil = StringEnum(['commit', 'domcontentloaded', 'load', 'networkidle'], {
  $id: 'WaitUntil',
});
export const LoadState = StringEnum(['loading', 'domcontentloaded', 'load'], { $id: 'LoadState' });
export const MouseEventType = StringEnum(['move', 'down', 'up', 'wheel'], {
  $id: 'MouseEventType',
});
export const MouseButton = StringEnum(['none', 'left', 'middle', 'right', 'back', 'forward'], {
  $id: 'MouseButton',
});
export const KeyEventType = StringEnum(['down', 'up'], { $id: 'KeyEventType' });
export const LogLevel = StringEnum(['debug', 'info', 'warn', 'error'], { $id: 'LogLevel' });

/** Modifier bitmask, CDP convention: Alt=1, Ctrl=2, Meta=4, Shift=8. */
export const Modifiers = Type.Integer({
  minimum: 0,
  maximum: 15,
  description: 'Alt=1 Ctrl=2 Meta=4 Shift=8',
});
export const MODIFIER = { Alt: 1, Ctrl: 2, Meta: 4, Shift: 8 } as const;

const Id = (description: string) => Type.String({ description });
const SessionId = Id('Session id from session.create');
const TimeoutMs = Type.Optional(Type.Integer({ minimum: 0, description: 'Override timeout (ms)' }));

/** Header of a binary screencast frame message (see frame.ts for the wire layout). */
export const FrameHeader = Obj(
  {
    streamId: Type.String(),
    sessionId: Type.String(),
    seq: Type.Integer({ minimum: 0, description: 'Monotonic per stream' }),
    timestamp: Type.Number({ description: 'Capture time, ms since epoch' }),
    mode: ScreencastMode,
    deviceWidth: Type.Number({ description: 'Viewport width in CSS px that the image covers' }),
    deviceHeight: Type.Number({ description: 'Viewport height in CSS px that the image covers' }),
    pageScaleFactor: Type.Number(),
    offsetTop: Type.Number(),
    scrollOffsetX: Type.Number(),
    scrollOffsetY: Type.Number(),
  },
  { $id: 'FrameHeader' },
);

export const Throttling = StringEnum(['none', 'fast3g', 'slow3g', 'offline'], {
  $id: 'Throttling',
});

/** Browser-context emulation. `device` applies a Playwright preset first; other fields override it. */
export const Emulation = Obj(
  {
    device: Type.Optional(Type.String({ description: 'Playwright device name, e.g. "iPhone 15"' })),
    locale: Type.Optional(Type.String()),
    timezoneId: Type.Optional(Type.String()),
    geolocation: Type.Optional(Obj({ latitude: Type.Number(), longitude: Type.Number() })),
    colorScheme: Type.Optional(StringEnum(['light', 'dark'])),
    throttling: Type.Optional(Throttling),
  },
  { $id: 'Emulation' },
);

export const DeviceInfo = Obj(
  {
    name: Type.String(),
    width: Type.Integer({ minimum: 1 }),
    height: Type.Integer({ minimum: 1 }),
    deviceScaleFactor: Type.Number(),
    isMobile: Type.Boolean(),
    browser: BrowserName,
  },
  { $id: 'DeviceInfo' },
);

export const ConsoleEntry = Obj(
  {
    level: Type.String(),
    text: Type.String(),
    url: Type.Optional(Type.String()),
    line: Type.Optional(Type.Integer({ minimum: 0 })),
    column: Type.Optional(Type.Integer({ minimum: 0 })),
    timestamp: Type.Number({ description: 'ms since epoch' }),
  },
  { $id: 'ConsoleEntry' },
);

export const PageErrorEntry = Obj(
  {
    name: Type.String(),
    message: Type.String(),
    stack: Type.Optional(Type.String()),
    timestamp: Type.Number({ description: 'ms since epoch' }),
  },
  { $id: 'PageErrorEntry' },
);

export const NetworkPhase = StringEnum(['request', 'response', 'failed'], { $id: 'NetworkPhase' });

export const NetworkEntry = Obj(
  {
    requestId: Type.String(),
    phase: NetworkPhase,
    method: Type.String(),
    url: Type.String(),
    resourceType: Type.String(),
    status: Type.Optional(Type.Integer()),
    statusText: Type.Optional(Type.String()),
    requestHeaders: Type.Optional(Type.Record(Type.String(), Type.String())),
    responseHeaders: Type.Optional(Type.Record(Type.String(), Type.String())),
    postData: Type.Optional(Type.String()),
    responseBody: Type.Optional(Type.String()),
    responseBodyTruncated: Type.Optional(Type.Boolean()),
    mimeType: Type.Optional(Type.String()),
    durationMs: Type.Optional(Type.Number()),
    sizeBytes: Type.Optional(Type.Integer({ minimum: 0 })),
    errorText: Type.Optional(Type.String()),
    mocked: Type.Optional(Type.Boolean()),
    timestamp: Type.Number({ description: 'ms since epoch' }),
  },
  { $id: 'NetworkEntry' },
);

export const ApiResponse = Obj(
  {
    url: Type.String(),
    status: Type.Integer(),
    statusText: Type.String(),
    headers: Type.Record(Type.String(), Type.String()),
    body: Type.String(),
    durationMs: Type.Number(),
    sizeBytes: Type.Integer({ minimum: 0 }),
  },
  { $id: 'ApiResponse' },
);

export const A11yNode = Obj(
  {
    html: Type.String(),
    target: Type.Array(Type.String()),
    failureSummary: Type.Optional(Type.String()),
    box: Type.Optional(Box),
  },
  { $id: 'A11yNode' },
);

export const A11yViolation = Obj(
  {
    id: Type.String(),
    impact: A11yImpact,
    description: Type.String(),
    help: Type.String(),
    helpUrl: Type.String(),
    tags: Type.Array(Type.String()),
    nodes: Type.Array(A11yNode),
  },
  { $id: 'A11yViolation' },
);

export const A11yResult = Obj(
  {
    url: Type.String(),
    title: Type.String(),
    passesCount: Type.Integer({ minimum: 0 }),
    incompleteCount: Type.Integer({ minimum: 0 }),
    violations: Type.Array(A11yViolation),
    timestamp: Type.Number(),
  },
  { $id: 'A11yResult' },
);

export const PerfMetrics = Obj(
  {
    url: Type.String(),
    ttfbMs: Type.Optional(Type.Number()),
    fcpMs: Type.Optional(Type.Number()),
    lcpMs: Type.Optional(Type.Number()),
    cls: Type.Optional(Type.Number()),
    inpMs: Type.Optional(Type.Number()),
    domContentLoadedMs: Type.Optional(Type.Number()),
    loadMs: Type.Optional(Type.Number()),
    transferBytes: Type.Optional(Type.Integer({ minimum: 0 })),
    resourceCount: Type.Integer({ minimum: 0 }),
    timestamp: Type.Number(),
  },
  { $id: 'PerfMetrics' },
);

export const LighthouseResult = Obj(
  {
    available: Type.Boolean(),
    reason: Type.Optional(Type.String()),
    performance: Type.Optional(Type.Number()),
    accessibility: Type.Optional(Type.Number()),
    bestPractices: Type.Optional(Type.Number()),
    seo: Type.Optional(Type.Number()),
  },
  { $id: 'LighthouseResult' },
);

export const ResponsiveViewport = Obj(
  {
    name: Type.String(),
    width: Type.Integer({ minimum: 1 }),
    height: Type.Integer({ minimum: 1 }),
  },
  { $id: 'ResponsiveViewport' },
);

export const ResponsiveShot = Obj(
  {
    name: Type.String(),
    width: Type.Integer({ minimum: 1 }),
    height: Type.Integer({ minimum: 1 }),
    dataUrl: Type.String(),
  },
  { $id: 'ResponsiveShot' },
);

// ---------------------------------------------------------------- requests

export const Requests = {
  'system.hello': {
    params: Obj({
      protocolVersion: Type.String(),
      client: Obj({ name: Type.String(), version: Type.String() }),
    }),
    result: Obj({
      protocolVersion: Type.String(),
      sidecarVersion: Type.String(),
      playwrightVersion: Type.String(),
      nodeVersion: Type.String(),
      capabilities: Obj({
        browsers: Type.Array(BrowserName),
        screencast: Type.Array(ScreencastMode),
      }),
    }),
  },
  'system.ping': {
    params: Empty(),
    result: Obj({ uptimeMs: Type.Integer({ minimum: 0 }), sessions: Type.Integer({ minimum: 0 }) }),
  },
  'system.shutdown': { params: Empty(), result: Empty() },
  /** Device presets known to Playwright (for the device selector). */
  'system.devices': { params: Empty(), result: Obj({ devices: Type.Array(DeviceInfo) }) },

  'browser.launch': {
    params: Obj({ browser: BrowserName, headless: Type.Optional(Type.Boolean()) }),
    result: Obj({ browserId: Type.String(), version: Type.String() }),
  },
  'browser.close': { params: Obj({ browserId: Id('Browser id') }), result: Empty() },

  'session.create': {
    params: Obj({
      browserId: Id('Browser id'),
      viewport: Viewport,
      deviceScaleFactor: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
      emulation: Type.Optional(Emulation),
      recordVideoDir: Type.Optional(Type.String({ description: 'Dir for Playwright .webm video' })),
      storageStatePath: Type.Optional(
        Type.String({ description: 'Path to storageState JSON to load into the context' }),
      ),
      mocks: Type.Optional(Type.Array(MockRule)),
    }),
    result: Obj({ sessionId: Type.String() }),
  },
  /** Browser details for reports (name, version, user agent). */
  'session.info': {
    params: Obj({ sessionId: SessionId }),
    result: Obj({
      browser: Type.String(),
      browserVersion: Type.String(),
      userAgent: Type.String(),
    }),
  },
  'session.close': {
    params: Obj({ sessionId: SessionId }),
    result: Obj({ videoPath: Type.Optional(Type.String()) }),
  },
  'session.traceStart': {
    params: Obj({
      sessionId: SessionId,
      screenshots: Type.Optional(Type.Boolean()),
      snapshots: Type.Optional(Type.Boolean()),
    }),
    result: Empty(),
  },
  'session.traceStop': {
    params: Obj({ sessionId: SessionId, path: Type.String() }),
    result: Obj({ path: Type.String() }),
  },
  'session.storageState': {
    params: Obj({ sessionId: SessionId, path: Type.String() }),
    result: Obj({ path: Type.String() }),
  },
  'session.videoPath': {
    params: Obj({ sessionId: SessionId }),
    result: Obj({ path: Type.Optional(Type.String()) }),
  },
  'session.setMocks': {
    params: Obj({ sessionId: SessionId, mocks: Type.Array(MockRule) }),
    result: Empty(),
  },
  'session.domSnapshot': {
    params: Obj({ sessionId: SessionId, path: Type.String() }),
    result: Obj({ path: Type.String() }),
  },
  'session.collectEvidence': {
    params: Obj({ sessionId: SessionId, clear: Type.Optional(Type.Boolean()) }),
    result: Obj({
      console: Type.Array(ConsoleEntry),
      errors: Type.Array(PageErrorEntry),
      network: Type.Array(NetworkEntry),
    }),
  },

  'page.navigate': {
    params: Obj({
      sessionId: SessionId,
      url: Type.String(),
      waitUntil: Type.Optional(WaitUntil),
      timeoutMs: TimeoutMs,
    }),
    result: Obj({ url: Type.String(), status: Type.Optional(Type.Integer()) }),
  },
  'page.reload': {
    params: Obj({ sessionId: SessionId, timeoutMs: TimeoutMs }),
    result: Obj({ url: Type.String() }),
  },
  'page.goBack': {
    params: Obj({ sessionId: SessionId, timeoutMs: TimeoutMs }),
    result: Obj({ url: Type.String() }),
  },
  'page.goForward': {
    params: Obj({ sessionId: SessionId, timeoutMs: TimeoutMs }),
    result: Obj({ url: Type.String() }),
  },
  'page.setViewport': {
    params: Obj({ sessionId: SessionId, viewport: Viewport }),
    result: Empty(),
  },
  /** Save a PNG screenshot of the page to `path` (chosen by the host). */
  'page.screenshot': {
    params: Obj({
      sessionId: SessionId,
      path: Type.String(),
      fullPage: Type.Optional(Type.Boolean()),
    }),
    result: Obj({
      path: Type.String(),
      width: Type.Integer({ minimum: 0 }),
      height: Type.Integer({ minimum: 0 }),
    }),
  },

  'screencast.start': {
    params: Obj({
      sessionId: SessionId,
      quality: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
      maxWidth: Type.Optional(Type.Integer({ minimum: 1 })),
      maxHeight: Type.Optional(Type.Integer({ minimum: 1 })),
    }),
    result: Obj({ streamId: Type.String(), mode: ScreencastMode }),
  },
  'screencast.stop': { params: Obj({ streamId: Id('Stream id') }), result: Empty() },

  /** Execute one test step. A failing step is a *successful* call with status=failed. */
  'step.execute': {
    params: Obj({
      sessionId: SessionId,
      stepIndex: Type.Integer({ minimum: 0 }),
      step: Step,
      context: StepContext,
    }),
    result: StepResult,
  },

  /** Element at a viewport point, with ranked locator suggestions validated on the live page. */
  'locator.suggest': {
    params: Obj({ sessionId: SessionId, x: Type.Number(), y: Type.Number() }),
    result: Obj({
      element: Type.Optional(ElementInfo),
      suggestions: Type.Array(LocatorSuggestion),
    }),
  },
  /** Cheap hover probe for the element picker (no validation). */
  'locator.inspect': {
    params: Obj({ sessionId: SessionId, x: Type.Number(), y: Type.Number() }),
    result: Obj({ element: Type.Optional(ElementInfo), best: Type.Optional(Locator) }),
  },
  /** Live match count and boxes for a locator (locator editor, overlay). */
  'locator.count': {
    params: Obj({
      sessionId: SessionId,
      locator: Locator,
      frame: Type.Optional(
        Type.Array(Type.String(), { description: 'iframe selectors, top page first' }),
      ),
    }),
    result: Obj({
      count: Type.Integer({ minimum: 0 }),
      boxes: Type.Array(Box, { description: 'Up to 20' }),
    }),
  },
  /** Unique CSS and XPath selectors of the first element a locator matches. */
  'locator.selectors': {
    params: Obj({
      sessionId: SessionId,
      locator: Locator,
      frame: Type.Optional(Type.Array(Type.String())),
    }),
    result: Obj({
      count: Type.Integer({ minimum: 0 }),
      css: Type.Optional(Type.String()),
      xpath: Type.Optional(Type.String()),
    }),
  },
  'recorder.start': {
    params: Obj({
      sessionId: SessionId,
      expectedResults: Type.Optional(
        Type.Boolean({
          description: 'Fill in an expected result for recorded steps (default true)',
        }),
      ),
    }),
    result: Empty(),
  },
  'recorder.stop': { params: Obj({ sessionId: SessionId }), result: Empty() },
  /** Print an HTML document to PDF with headless Chromium (test case documents). */
  'doc.pdf': {
    params: Obj({
      html: Type.String({ description: 'Complete HTML document; images inline as data: URIs' }),
      path: Type.String({ description: 'Where to write the PDF' }),
      landscape: Type.Optional(Type.Boolean()),
    }),
    result: Empty(),
  },
  /** Generate a Playwright `.spec.ts` file. */
  'spec.export': {
    params: Obj({
      tests: Type.Array(TestCase),
      baseUrl: Type.Optional(Type.String()),
      format: Type.Optional(
        StringEnum(['playwright', 'gherkin', 'cypress', 'selenium-python', 'selenium-java'], {
          description: 'Default playwright',
        }),
      ),
      name: Type.Optional(Type.String({ description: 'Feature / class name' })),
    }),
    result: Obj({ code: Type.String() }),
  },
  /** Best-effort conversion of a `.spec.ts` file into tests. */
  'spec.import': {
    params: Obj({ source: Type.String(), fileName: Type.Optional(Type.String()) }),
    result: Obj({ tests: Type.Array(ImportedTest), warnings: Type.Array(Type.String()) }),
  },
  /** Execute an HTTP API request (uses session cookies when `sessionId` is set). */
  'api.request': {
    params: Obj({
      sessionId: Type.Optional(SessionId),
      url: Type.String(),
      baseUrl: Type.Optional(Type.String()),
      request: ApiRequest,
      timeoutMs: TimeoutMs,
    }),
    result: ApiResponse,
  },
  /** Run an axe-core accessibility scan on the session's current page. */
  'a11y.scan': {
    params: Obj({ sessionId: SessionId, selector: Type.Optional(Type.String()) }),
    result: A11yResult,
  },
  /** Measure navigation timings and Core Web Vitals on the session's current page. */
  'perf.measure': {
    params: Obj({ sessionId: SessionId }),
    result: PerfMetrics,
  },
  /** Optional Lighthouse CLI audit (returns available=false if lighthouse is not installed). */
  'perf.lighthouse': {
    params: Obj({ url: Type.String() }),
    result: LighthouseResult,
  },
  /** Capture the current page across multiple viewports side by side. */
  'responsive.capture': {
    params: Obj({
      sessionId: SessionId,
      viewports: Type.Array(ResponsiveViewport),
      fullPage: Type.Optional(Type.Boolean()),
    }),
    result: Obj({ shots: Type.Array(ResponsiveShot) }),
  },
} as const;

// ---------------------------------------------------------------- notifications

/** Fire-and-forget messages host -> sidecar. */
export const HostNotifications = {
  'input.mouse': {
    params: Obj({
      sessionId: SessionId,
      type: MouseEventType,
      x: Type.Number({ description: 'CSS px in page viewport' }),
      y: Type.Number({ description: 'CSS px in page viewport' }),
      button: Type.Optional(MouseButton),
      buttons: Type.Optional(
        Type.Integer({ minimum: 0, description: 'Pressed buttons bitmask (DOM)' }),
      ),
      clickCount: Type.Optional(Type.Integer({ minimum: 0 })),
      modifiers: Type.Optional(Modifiers),
      deltaX: Type.Optional(Type.Number()),
      deltaY: Type.Optional(Type.Number()),
    }),
  },
  'input.key': {
    params: Obj({
      sessionId: SessionId,
      type: KeyEventType,
      key: Type.String({ description: 'DOM KeyboardEvent.key' }),
      code: Type.Optional(Type.String({ description: 'DOM KeyboardEvent.code' })),
      modifiers: Type.Optional(Modifiers),
    }),
  },
  'input.insertText': { params: Obj({ sessionId: SessionId, text: Type.String() }) },
} as const;

/** Events sidecar -> host. */
export const SidecarNotifications = {
  'page.navigated': {
    params: Obj(
      {
        sessionId: Type.String(),
        url: Type.String(),
        title: Type.String(),
        canGoBack: Type.Boolean(),
        canGoForward: Type.Boolean(),
      },
      'Main frame navigated. May repeat once the title is known.',
    ),
  },
  'page.loadState': { params: Obj({ sessionId: Type.String(), state: LoadState }) },
  'page.crashed': { params: Obj({ sessionId: Type.String() }) },
  'page.closed': { params: Obj({ sessionId: Type.String() }) },
  'page.console': { params: Obj({ sessionId: Type.String(), entry: ConsoleEntry }) },
  'page.error': { params: Obj({ sessionId: Type.String(), entry: PageErrorEntry }) },
  'network.event': { params: Obj({ sessionId: Type.String(), entry: NetworkEntry }) },
  'browser.disconnected': { params: Obj({ browserId: Type.String() }) },
  /** A user action captured by the recorder, as a step (without a stable id). */
  'recorder.step': {
    params: Obj({
      sessionId: Type.String(),
      step: Step,
      replaceCount: Type.Integer({
        minimum: 0,
        description:
          'Remove this many previously recorded steps first (typing coalescing, dblclick)',
      }),
    }),
  },
  /** The executor located the step target; draw it in the overlay. */
  'step.highlight': {
    params: Obj({
      sessionId: Type.String(),
      stepId: Type.String(),
      stepIndex: Type.Integer({ minimum: 0 }),
      action: StepAction,
      box: Box,
    }),
  },
  log: {
    params: Obj({
      level: LogLevel,
      message: Type.String(),
      timestamp: Type.Number({ description: 'ms since epoch' }),
      source: Type.Optional(Type.String()),
    }),
  },
} as const;

// ---------------------------------------------------------------- errors

export const ErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  Internal: -32603,
  ProtocolMismatch: -32001,
  BrowserNotFound: -32002,
  SessionNotFound: -32003,
  StreamNotFound: -32004,
  BrowserLaunchFailed: -32005,
  NavigationFailed: -32006,
  Timeout: -32007,
  Unsupported: -32008,
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

// ---------------------------------------------------------------- static types

export type RequestMethod = keyof typeof Requests;
export type ParamsOf<M extends RequestMethod> = Static<(typeof Requests)[M]['params']>;
export type ResultOf<M extends RequestMethod> = Static<(typeof Requests)[M]['result']>;
export type HostNotificationMethod = keyof typeof HostNotifications;
export type HostNotificationParams<M extends HostNotificationMethod> = Static<
  (typeof HostNotifications)[M]['params']
>;
export type SidecarNotificationMethod = keyof typeof SidecarNotifications;
export type SidecarNotificationParams<M extends SidecarNotificationMethod> = Static<
  (typeof SidecarNotifications)[M]['params']
>;

export type FrameHeader = Static<typeof FrameHeader>;
export type Viewport = Static<typeof Viewport>;
export type BrowserName = Static<typeof BrowserName>;
export type ScreencastMode = Static<typeof ScreencastMode>;
export type MouseButton = Static<typeof MouseButton>;
export type LogLevel = Static<typeof LogLevel>;
export type ConsoleEntry = Static<typeof ConsoleEntry>;
export type PageErrorEntry = Static<typeof PageErrorEntry>;
export type NetworkPhase = Static<typeof NetworkPhase>;
export type NetworkEntry = Static<typeof NetworkEntry>;
export type ApiResponse = Static<typeof ApiResponse>;
export type A11yNode = Static<typeof A11yNode>;
export type A11yViolation = Static<typeof A11yViolation>;
export type A11yResult = Static<typeof A11yResult>;
export type PerfMetrics = Static<typeof PerfMetrics>;
export type LighthouseResult = Static<typeof LighthouseResult>;
export type ResponsiveViewport = Static<typeof ResponsiveViewport>;
export type ResponsiveShot = Static<typeof ResponsiveShot>;
