# Host ⇄ sidecar protocol (v1.6)

- **Source of truth:** `packages/protocol/src/schema.ts` (TypeBox).
- **Generated:** `packages/protocol/schema/v1.json`, then the Rust types in `crates/qa-protocol`. A Rust unit test fails if the Rust method table drifts from the schema.

## Transport

- **Connection:** a WebSocket on `127.0.0.1`, ephemeral port, header `x-qastudio-token: <token>`. A wrong token gets HTTP 401; a second client gets 409.
- **Text messages:** JSON-RPC 2.0. Requests go host → sidecar. Notifications go in both directions.
- **Binary messages:** screencast frames, sidecar → host only.
- **First call:** `system.hello`. Every other request fails with `InvalidRequest` until it succeeds.

## Versioning

`MAJOR.MINOR`. A MINOR bump is additive (new optional fields or new methods). A MAJOR bump is breaking. `system.hello` rejects a MAJOR mismatch with `ProtocolMismatch`.

## Requests (host → sidecar)

| Method                                           | Params                                                                                                                                      | Result                                                                                                           |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `system.hello`                                   | `protocolVersion`, `client{name,version}`                                                                                                   | `protocolVersion`, `sidecarVersion`, `playwrightVersion`, `nodeVersion`, `capabilities{browsers[],screencast[]}` |
| `system.ping`                                    | –                                                                                                                                           | `uptimeMs`, `sessions`                                                                                           |
| `system.shutdown`                                | –                                                                                                                                           | `{}`, then the sidecar closes browsers and exits                                                                 |
| `browser.launch`                                 | `browser` (chromium\|chrome\|msedge\|firefox\|webkit), `headless?` (default true)                                                           | `browserId`, `version`                                                                                           |
| `browser.close`                                  | `browserId`                                                                                                                                 | `{}`                                                                                                             |
| `session.create`                                 | `browserId`, `viewport{width,height}`, `deviceScaleFactor?`, `emulation?` _(1.4)_, `recordVideoDir?`, `storageStatePath?`, `mocks?` _(1.5)_ | `sessionId` (one context + one page)                                                                             |
| `session.close`                                  | `sessionId`                                                                                                                                 | `videoPath?` _(1.5)_                                                                                             |
| `session.traceStart` _(1.5)_                     | `sessionId`, `screenshots?`, `snapshots?`                                                                                                   | `{}`                                                                                                             |
| `session.traceStop` _(1.5)_                      | `sessionId`, `path`                                                                                                                         | `path`                                                                                                           |
| `session.storageState` _(1.5)_                   | `sessionId`, `path`                                                                                                                         | `path`                                                                                                           |
| `session.videoPath` _(1.5)_                      | `sessionId`                                                                                                                                 | `path?`                                                                                                          |
| `session.setMocks` _(1.5)_                       | `sessionId`, `mocks[]`                                                                                                                      | `{}`                                                                                                             |
| `session.domSnapshot` _(1.5)_                    | `sessionId`, `path`                                                                                                                         | `path`                                                                                                           |
| `session.collectEvidence` _(1.5)_                | `sessionId`, `clear?`                                                                                                                       | `console[]`, `errors[]`, `network[]`                                                                             |
| `page.navigate`                                  | `sessionId`, `url`, `waitUntil?`, `timeoutMs?`                                                                                              | `url`, `status?`                                                                                                 |
| `page.reload` / `page.goBack` / `page.goForward` | `sessionId`, `timeoutMs?`                                                                                                                   | `url`                                                                                                            |
| `page.setViewport`                               | `sessionId`, `viewport`                                                                                                                     | `{}`                                                                                                             |
| `screencast.start`                               | `sessionId`, `quality?` (1–100), `maxWidth?`, `maxHeight?`                                                                                  | `streamId`, `mode` (cdp\|preview). Calling it again restarts with the same `streamId`.                           |
| `screencast.stop`                                | `streamId`                                                                                                                                  | `{}`                                                                                                             |

| `locator.suggest` _(1.2)_ | `sessionId`, `x`, `y` (viewport CSS px) | `element?` (`ElementInfo`), `suggestions[]` (`locator`, `count`, `score`, `validated`), best first |
| `locator.inspect` _(1.2)_ | `sessionId`, `x`, `y` | `element?`, `best?`. A cheap hover probe with no validation. |
| `locator.count` _(1.2)_ | `sessionId`, `locator` | `count`, `boxes[]` (up to 20) |
| `recorder.start` / `recorder.stop` _(1.2)_ | `sessionId` | `{}` |
| `spec.export` _(1.2)_ | `tests[]` (`TestCase`), `baseUrl?` | `code` (a Playwright Test file) |
| `spec.import` _(1.2)_ | `source`, `fileName?` | `tests[]` (`title`, `steps`), `warnings[]` |
| `api.request` _(1.6)_ | `sessionId?`, `url`, `baseUrl?`, `request` (`ApiRequest`), `timeoutMs?` | `url`, `status`, `statusText`, `headers`, `body`, `durationMs`, `sizeBytes` |
| `a11y.scan` _(1.6)_ | `sessionId`, `selector?` | `url`, `title`, `passesCount`, `incompleteCount`, `violations[]`, `timestamp` |
| `perf.measure` _(1.6)_ | `sessionId` | `url`, `ttfbMs?`, `fcpMs?`, `lcpMs?`, `cls?`, `inpMs?`, `domContentLoadedMs?`, `loadMs?`, `transferBytes?`, `resourceCount`, `timestamp` |
| `perf.lighthouse` _(1.6)_ | `url` | `available`, `reason?`, `performance?`, `accessibility?`, `bestPractices?`, `seo?` |
| `responsive.capture` _(1.6)_ | `sessionId`, `viewports[]`, `fullPage?` | `shots[]` (`name`, `width`, `height`, `dataUrl`) |

**`step.execute` notes.** A failing step is a _successful_ call: the failure is in `result.status`/`result.error`. JSON-RPC errors are only for problems such as an unknown session. `error.kind` is one of `timeout`, `notFound`, `ambiguous`, `assertion`, `navigation`, `script`, `invalidStep` or `internal`. The sidecar writes screenshots into `context.artifactDir`, which the host chooses.

**Browsers.** `chromium`, `chrome` and `msedge` stream over CDP (`mode: cdp`). Since 1.4, `firefox` and `webkit` are supported in _preview mode_: there is no CDP, so the screencast is a series of JPEG screenshots (about every 150 ms, unchanged frames skipped) and input goes through Playwright's mouse and keyboard. `system.hello` reports `screencast: ["cdp", "preview"]`.

**Emulation** _(1.4)_. `session.create` takes `emulation?`:

- `device`: a Playwright device name from `system.devices` (viewport, user agent, scale factor, touch). On Firefox, `isMobile` and `hasTouch` are dropped.
- `locale` (e.g. `de-DE`), `timezoneId` (IANA, e.g. `Asia/Kolkata`), `geolocation{latitude,longitude}` (grants the permission), `colorScheme` (`light`\|`dark`).
- `throttling`: `none`, `fast3g`, `slow3g` (Chromium only, through CDP `Network.emulateNetworkConditions`; ignored with a warning elsewhere) or `offline` (all browsers).

| Method                   | Params | Result                                                                              |
| ------------------------ | ------ | ----------------------------------------------------------------------------------- |
| `system.devices` _(1.4)_ | –      | `devices[]` (`name`, `width`, `height`, `deviceScaleFactor`, `isMobile`, `browser`) |

**Step actions added in 1.4.** `setVariable` stores `value` (or, with a `target`, the element's value or text) in `options.variable`, returning it as `result.output`; `evaluate` with `options.variable` does the same with the script's result. The host keeps the variables: the sidecar only sees steps with `{{…}}` already substituted. `runTest` is expanded by the host and is rejected with `invalidStep` if it reaches the sidecar.

## Notifications (host → sidecar)

| Method             | Params                                                                                                                                        |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `input.mouse`      | `sessionId`, `type` (move\|down\|up\|wheel), `x`, `y` (page CSS px), `button?`, `buttons?`, `clickCount?`, `modifiers?`, `deltaX?`, `deltaY?` |
| `input.key`        | `sessionId`, `type` (down\|up), `key` (DOM `key`), `code?`, `modifiers?`                                                                      |
| `input.insertText` | `sessionId`, `text`                                                                                                                           |

- `modifiers` is a bitmask: Alt=1, Ctrl=2, Meta=4, Shift=8.
- Invalid notifications are dropped and logged, because there is no response to carry an error.

## Notifications (sidecar → host)

| Method                         | Params                                                                                        |
| ------------------------------ | --------------------------------------------------------------------------------------------- |
| `page.navigated`               | `sessionId`, `url`, `title`, `canGoBack`, `canGoForward`. May repeat once the title is known. |
| `page.loadState`               | `sessionId`, `state` (loading\|domcontentloaded\|load)                                        |
| `page.crashed` / `page.closed` | `sessionId`                                                                                   |
| `page.console` _(1.5)_         | `sessionId`, `entry` (`level`, `text`, `url?`, `line?`, `column?`, `timestamp`)               |
| `page.error` _(1.5)_           | `sessionId`, `entry` (`name`, `message`, `stack?`, `timestamp`)                               |
| `network.event` _(1.5)_        | `sessionId`, `entry` (`requestId`, `phase`, `method`, `url`, `status?`, `durationMs?`, …)     |
| `browser.disconnected`         | `browserId`                                                                                   |
| `log`                          | `level`, `message`, `timestamp` (ms since epoch), `source?`                                   |

## Binary frames

```
[u32 big-endian N][N bytes UTF-8 JSON FrameHeader][JPEG bytes]
```

`FrameHeader` fields: `streamId`, `sessionId`, `seq` (increases per stream), `timestamp` (capture time, ms since epoch), `mode`, `deviceWidth`, `deviceHeight` (the viewport CSS size the image covers), `pageScaleFactor`, `offsetTop`, `scrollOffsetX`, `scrollOffsetY`.

## Error codes

| Code                                       | Name                                                                                   |
| ------------------------------------------ | -------------------------------------------------------------------------------------- |
| -32700 / -32600 / -32601 / -32602 / -32603 | Standard JSON-RPC (parse, invalid request, method not found, invalid params, internal) |
| -32001                                     | ProtocolMismatch                                                                       |
| -32002                                     | BrowserNotFound                                                                        |
| -32003                                     | SessionNotFound                                                                        |
| -32004                                     | StreamNotFound                                                                         |
| -32005                                     | BrowserLaunchFailed                                                                    |
| -32006                                     | NavigationFailed                                                                       |
| -32007                                     | Timeout                                                                                |
| -32008                                     | Unsupported                                                                            |

## Changelog

- **1.6:** specialized testing: `api.request`, `a11y.scan`, `perf.measure`, `perf.lighthouse`, `responsive.capture`; test model actions `callApi`, `a11yScan`, `perfCheck`; assertions `screenshotMatch` (with `baseline`, `threshold`, `ignoreRegions`, `fullPage`), `apiStatus`, `apiBodyContains`, `apiJsonPath`; `StepResult.visualBaselinePath` / `visualActualPath` / `visualDiffPath` / `visualDiffPercent`; `StepContext.baselineDir`.
- **1.5:** evidence, route mocking and signed-in state: `session.traceStart`/`traceStop`, `session.storageState`, `session.videoPath`, `session.setMocks`, `session.domSnapshot`, `session.collectEvidence`; `session.create` video/storageState/mocks; `session.close.videoPath`; `page.console`, `page.error`, `network.event`; `StepResult.domSnapshotPath` and `StepContext.domSnapshotOnFailure`; `MockRule`, `useAuth`, `saveAuth` and `mocks`.
- **1.4:** Firefox and WebKit (preview mode), `session.create.emulation`, `system.devices`. Test model: `setVariable` and `runTest` actions, `options.variable`, test `variables` and `data` (`DataSource`). Manifest: `variables` and `environments`.
- **1.3:** added `page.screenshot`. Test model: `archived` and `custom`. Manifest: `customFields` and `requirements`. Plus `FolderMeta` (`_folder.yaml`).
- **1.2:** added the authoring methods (`locator.*`, `recorder.*`, `spec.*`), the `recorder.step` event and the `playwright` step action.
- **1.1:** added `step.execute`, `step.highlight` and the test model definitions (`TestCase`, `Step`, `Locator`, `Assertion`, `ProjectManifest`, `StepResult`).
- **1.0:** Phase 1: browsers, sessions, navigation, screencast and input.

## Changing the protocol

1. Edit `packages/protocol/src/schema.ts`. Bump `PROTOCOL_VERSION` when the change calls for it, and update `PROTOCOL_VERSION` in `crates/qa-protocol` to match.
2. Run `pnpm gen:protocol`.
3. Update the method table in `crates/qa-protocol/src/lib.rs`. The `method_table_matches_schema` test enforces this.
4. Update this document.
