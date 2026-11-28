# Test file format (schema version 1)

QA Studio projects are plain folders, so they can live in Git:

```
my-project/
  qastudio.yaml              # project manifest
  tests/
    auth/                    # first folder level = suite
      login/                 # deeper levels = folders
        valid.test.yaml      # one test case per *.test.yaml file
  .qastudio/                 # local data: SQLite run history + artifacts (self-git-ignored)
```

The schema source of truth is `packages/protocol/src/model.ts`. It is emitted to `packages/protocol/schema/v1.json` (definitions `TestCase` and `ProjectManifest`), and the Rust loader uses types generated from it. **Unknown keys are rejected**, so typos such as `step:` instead of `steps:` are reported, not silently ignored.

## `qastudio.yaml`

```yaml
schemaVersion: 1
name: Demo project
baseUrl: http://127.0.0.1:4400 # relative `navigate` URLs resolve against this
defaults:
  timeoutMs: 5000 # per-step default
  screenshots: onFailure # never | onFailure | always
webServer: # optional: how to start the app under test (like Playwright's webServer)
  command: npm run dev # run through your shell in the project folder
  cwd: web # optional, relative to the project folder
  url: http://localhost:3000 # optional; defaults to baseUrl; "up" = accepts connections
  timeoutMs: 120000 # optional; how long to wait for the url
  env: { PORT: '3000' } # optional
variables: # project scope, shared with the team
  adminEmail: ada@example.com
environments: # chosen in the top bar
  - name: staging
    baseUrl: https://staging.example.com # replaces baseUrl for runs in this environment
    variables: { apiHost: api.staging.example.com }
    secrets: [password] # names only; values live in the OS keychain
plans: # saved execution plans (GUI & `qastudio run <plan>`)
  - id: smoke
    name: Smoke Suite
    tags: [smoke]
    env: staging
    browser: chromium
    workers: 2
    retries: 1
    scheduleCron: '0 9 * * 1-5'
    scheduleEnabled: false
notifications:
  desktop: true
  slackWebhook: https://hooks.slack.com/services/...
  onFailureOnly: true
tracker:
  kind: jira # jira | github | azureDevOps | linear
  url: https://company.atlassian.net
  projectKey: QA
  username: qa@company.com
  issueType: Bug
  secretName: issue_tracker_token
```

**Creating a project.** Use **New project** in the app (or open a folder without `qastudio.yaml`, which offers the same). Pick your app's folder, its URL and, optionally, its start command. QA Studio writes `qastudio.yaml` and an empty `tests/` folder there.

**Starting the app under test.** With `webServer` set, the **App** button in the top bar starts the command and opens the URL in the preview. The **Server** tab shows the command's output as a terminal would. Runs start it automatically when the URL isn't answering. If something already answers at the URL (for example, you started it in your own terminal), QA Studio uses that and starts nothing. Stopping it stops the whole process tree. On macOS and Linux the command runs through your login shell (`$SHELL -ilc`), so `npm`, `pnpm` and nvm work even when QA Studio was opened from the Dock. On Windows it runs through `cmd /C`. When the selected environment has a different `baseUrl`, the local server is not started.

## Test case

```yaml
schemaVersion: 1
id: TC-0001 # stable, project-unique (the first file wins if an id is duplicated)
title: Sign in with valid credentials
description: … # optional
preconditions: … # optional
priority: critical # low | medium | high | critical
tags: [smoke, auth]
type: automated # automated | manual | hybrid
requirements: [REQ-AUTH-1] # traceability
owner: … # optional; also createdBy/createdAt/updatedBy/updatedAt
steps:
  - id: sign-in # stable, unique within the test
    action: click
    target: { by: role, role: button, name: Sign in }
    fallbacks: # self-healing: tried if the target matches nothing
      - { by: css, selector: '#submit' }
    expected: The dashboard opens # human-readable expected result
    timeoutMs: 5000 # optional override
    screenshot: true # capture after this step
    enabled: true # false = skipped
```

### Locators (`target`, `fallbacks`, `assert.target`)

| `by`                                                   | Fields                    | Playwright equivalent       |
| ------------------------------------------------------ | ------------------------- | --------------------------- |
| `role`                                                 | `role`, `name?`, `exact?` | `getByRole(role, { name })` |
| `text` / `label` / `placeholder` / `altText` / `title` | `text`, `exact?`          | `getByText(…)` etc.         |
| `testId`                                               | `testId`                  | `getByTestId(…)`            |
| `css` / `xpath`                                        | `selector`                | `locator(…)`                |

Every locator also accepts `nth` (0-based), which picks one element when several match.

Actions on a target are strict: if the locator matches several elements, the step fails with `ambiguous`.

### Variables and data

Any string in a step (value, locator text, assertion value, description…) can use `{{name}}`. Write `\{{` for a literal `{{`. Values are looked up in these layers, later ones winning:

1. **This machine:** global variables from the Variables dialog (stored in the app's config folder, never in the project).
2. **Project:** `variables:` in `qastudio.yaml`.
3. **Environment:** the selected environment's `variables` and `secrets`. Secret values come from the OS keychain (service `dev.qastudio.app`) and are shown as `••••••` in step labels, results and logs.
4. **Test:** the test's own `variables:`.
5. **Data row:** the columns of the current row in a data-driven run.
6. **Captured:** values set during the run by `setVariable`, or by `evaluate` with `options.variable`.

**Generators** create fresh values each time they are used: `{{$uuid}}`, `{{$now}}` (ISO time), `{{$today}}` (YYYY-MM-DD), `{{$timestamp}}` (ms), and `{{$fake.name}}`, `firstName`, `lastName`, `email`, `phone`, `number`, `word`, `city`, `zip`, `company`, `date`, `futureDate`.

A step that uses a variable which is not defined fails with `invalidStep` and names the missing variables.

```yaml
variables:
  loginPage: /login.html
data: # run once per row; one result per row, titled "<title> [#1 email=…]"
  file: data/users.csv # CSV (header row), XLSX (first sheet) or JSON (list of objects), inside the project
  # or inline:
  # rows:
  #   - { email: ada@example.com, password: wrong }
steps:
  - id: open
    action: navigate
    value: '{{loginPage}}'
  - id: login
    action: runTest # sub-flow: TC-0100's steps are inlined here
    value: TC-0100
```

**Sub-flows.** `runTest` inlines another test's steps when the run starts. They share the caller's variables, their ids become `<caller step id>.<step id>`, and their labels are prefixed with the sub-flow's title. Nesting goes up to 5 levels; cycles are rejected.

### Actions

| Action                                        | Needs                                   | Notes                                                                                             |
| --------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `navigate`                                    | `value` (URL)                           | Relative URLs use `baseUrl`. `options.loadState` sets what to wait for.                           |
| `goBack` / `goForward` / `reload`             | –                                       |                                                                                                   |
| `click` / `dblclick` / `rightClick` / `hover` | `target`                                | `options.button`, `clickCount`, `modifiers`, `force`                                              |
| `fill`                                        | `target`, `value`                       | Replaces the field's content.                                                                     |
| `type`                                        | `target`, `value`                       | Types key by key (`options.delayMs`).                                                             |
| `press`                                       | `value` (e.g. `Enter`, `Control+A`)     | With a `target`, the key goes to that element; otherwise to the page.                             |
| `selectOption`                                | `target`, `value`                       | Matches by option value or label.                                                                 |
| `check` / `uncheck`                           | `target`                                |                                                                                                   |
| `scroll`                                      | `target`, or `value` `"dx,dy"`          |                                                                                                   |
| `wait`                                        | `value` (ms)                            |                                                                                                   |
| `waitFor`                                     | `target`                                | `options.state`: attached \| detached \| visible \| hidden                                        |
| `waitForUrl`                                  | `value`                                 | Substring match, or a regex written as `/…/flags`.                                                |
| `waitForLoadState`                            | –                                       | `options.loadState`                                                                               |
| `evaluate`                                    | `value` (JS expression)                 | The result is recorded as the step output; `options.variable` also stores it.                     |
| `setVariable`                                 | `options.variable`, `value` or `target` | Stores `value`, or the target element's value / text, in the variable.                            |
| `runTest`                                     | `value` (test id)                       | Sub-flow, see above.                                                                              |
| `callApi`                                     | `value` (URL), `options.api`            | Sends an HTTP request using session cookies (`method`, `headers`, `body`, `auth`, `extract`).     |
| `a11yScan`                                    | optional `value` (CSS selector)         | Runs an `axe-core` audit; `options.a11yImpact` sets minimum failing severity (default `serious`). |
| `perfCheck`                                   | `options.perfBudget`                    | Measures Core Web Vitals and enforces optional `lcpMs`/`cls`/`ttfbMs`/`loadMs` budgets.           |
| `assert`                                      | `assert`                                | See below. Any other action can also carry an `assert`, which runs after the action.              |
| `manual`                                      | –                                       | Skipped in automated runs. Executed by hand in the manual runner (Phase 4).                       |

### Assertions

```yaml
assert:
  type: textContains # see the list below
  target: { … } # defaults to the step target
  value: Welcome
  attribute: aria-sort # for attribute* types
  count: 3 # for count
  not: false # negate
  ignoreCase: false
  timeoutMs: 5000 # assertions retry until they pass or time out
```

Types:

- **State:** `visible`, `hidden`, `enabled`, `disabled`, `checked`, `unchecked`, `editable`, `focused`
- **Text:** `textEquals`, `textContains`, `textMatches` (regex). Whitespace is normalised before comparing.
- **Value and attributes:** `valueEquals`, `attributeEquals`, `attributeContains`
- **Count:** `count`
- **Page:** `urlEquals` (relative URLs resolve against `baseUrl`), `urlContains`, `urlMatches`, `titleEquals`, `titleContains`
- **Visual regression:** `screenshotMatch` (`baseline`, `threshold` %, `ignoreRegions` `[{x,y,width,height}]`, `fullPage`; baselines live in `baselines/<name>.png`)
- **API:** `apiStatus`, `apiBodyContains`, `apiJsonPath` (`attribute` is the JSON path, e.g. `$.user.id`)

A failed assertion records `expected` and `actual`, for example `text equals "5"` / `"3"`.

## Results

Every run is stored in `.qastudio/qastudio.db` (SQLite):

- **`runs`:** one row per run, with status, counts, browser, viewport, `created_by` and timings.
- **`test_results`:** one row per test in the run, including `video_path`, `trace_path` and `har_path`.
- **`step_results`:** one row per step, with status, error kind/message, expected/actual, screenshot path, `dom_snapshot_path`, the healed fallback index, and the URL after the step.
- **`console_logs`, `page_errors`, `network_requests`:** per-test-result evidence captured during execution (secrets masked).

Artifacts are written under `.qastudio/artifacts/<run-id>/<NN>-<test-id>/`: screenshots (`<NNN>-<step-id>.png`), failure DOM snapshots (`dom-<NNN>-<step-id>.html`), Playwright traces (`trace.zip`), videos (`.webm`), and HTTP archives (`network.har`). Named `storageState` auth profiles live under `.qastudio/auth/<name>.json`.

## Auth state & network mocks

- **Auth state (`useAuth`, `saveAuth`):** a test with `saveAuth: admin` writes the browser context's `storageState` to `.qastudio/auth/admin.json` when it passes; another test with `useAuth: admin` starts its browser context from that file.
- **Mocks (`mocks:`):** both `qastudio.yaml` (project-wide) and individual test files accept a `mocks:` array (`url`, optional `method`, `status`, `headers`, `contentType`, `body`, `delayMs`, `abort`, `enabled`). `url` supports glob patterns (`**/api/*`), `/regex/flags`, or substrings.

**Status values:**

- **Runs:** `running`, `passed`, `failed`, `skipped`, `stopped`, `interrupted` (the app exited mid-run).
- **Tests:** add `error` (the browser or engine failed, not the test).
- **Steps:** `passed`, `failed`, `skipped` (disabled, manual, or after an earlier failure), `stopped`.

## Spreadsheets (CSV / Excel)

- **Export layout:** one row per step, with the test's own columns filled on its first row only. Columns: ID, Title, Folder, Type, Priority, Tags, Requirements, Owner, Description, Preconditions, Archived, then one column per custom field, then Step, Action, Step Description, Expected Result.
- **Import headers:** the same layout is accepted, plus common names from other tools: _Name/Summary/Test Case_, _Section/Suite/Path_, _Severity_, _Labels_, _References_, _Steps/Action_, _Expected Results_, and so on.
- **Matching ids:** if an id already exists, the import updates that test's metadata. Steps are replaced only for manual tests.
- **New tests:** everything else becomes a new manual test whose steps are `manual` steps.

## Editing in the app

- **Saving:** the visual editor and the YAML code view both save through the Rust core. It validates the test, refuses the save if the file changed on disk since it was opened, writes atomically, and sets `updatedBy`/`updatedAt`.
- **Key order:** saved files use a fixed key order (`id` and `title` first, `steps` last; within a step: `id`, `action`, `description`, `target`, …).
- **Comments** in a YAML file are not preserved when the app saves it. The same goes for `qastudio.yaml` when variables or environments are saved from the Variables dialog.
- **Export to `.spec.ts`:** sub-flows are inlined, data rows become a `for` loop with one test per row, and `{{name}}` becomes a template literal reading a `vars` object (project and test variables, the row, then `process.env` for environment values and secrets). Importing such a spec does not turn them back into variables.

## Versioning

`schemaVersion` is checked on load; files newer than the app supports are rejected with a clear error. A breaking change bumps the version and adds a migration in `crates/qa-core/src/project.rs`.
