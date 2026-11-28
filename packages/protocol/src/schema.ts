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
  Box,
  ElementInfo,
  ImportedTest,
  Locator,
  LocatorSuggestion,
  Step,
  StepAction,
  StepContext,
  StepResult,
  TestCase,
} from './model.ts';

export const PROTOCOL_VERSION = '1.4';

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
    }),
    result: Obj({ sessionId: Type.String() }),
  },
  'session.close': { params: Obj({ sessionId: SessionId }), result: Empty() },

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
    params: Obj({ sessionId: SessionId, locator: Locator }),
    result: Obj({
      count: Type.Integer({ minimum: 0 }),
      boxes: Type.Array(Box, { description: 'Up to 20' }),
    }),
  },
  'recorder.start': { params: Obj({ sessionId: SessionId }), result: Empty() },
  'recorder.stop': { params: Obj({ sessionId: SessionId }), result: Empty() },
  /** Generate a Playwright `.spec.ts` file. */
  'spec.export': {
    params: Obj({ tests: Type.Array(TestCase), baseUrl: Type.Optional(Type.String()) }),
    result: Obj({ code: Type.String() }),
  },
  /** Best-effort conversion of a `.spec.ts` file into tests. */
  'spec.import': {
    params: Obj({ source: Type.String(), fileName: Type.Optional(Type.String()) }),
    result: Obj({ tests: Type.Array(ImportedTest), warnings: Type.Array(Type.String()) }),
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
