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
```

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

### Actions

| Action                                        | Needs                               | Notes                                                                                |
| --------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------ |
| `navigate`                                    | `value` (URL)                       | Relative URLs use `baseUrl`. `options.loadState` sets what to wait for.              |
| `goBack` / `goForward` / `reload`             | –                                   |                                                                                      |
| `click` / `dblclick` / `rightClick` / `hover` | `target`                            | `options.button`, `clickCount`, `modifiers`, `force`                                 |
| `fill`                                        | `target`, `value`                   | Replaces the field's content.                                                        |
| `type`                                        | `target`, `value`                   | Types key by key (`options.delayMs`).                                                |
| `press`                                       | `value` (e.g. `Enter`, `Control+A`) | With a `target`, the key goes to that element; otherwise to the page.                |
| `selectOption`                                | `target`, `value`                   | Matches by option value or label.                                                    |
| `check` / `uncheck`                           | `target`                            |                                                                                      |
| `scroll`                                      | `target`, or `value` `"dx,dy"`      |                                                                                      |
| `wait`                                        | `value` (ms)                        |                                                                                      |
| `waitFor`                                     | `target`                            | `options.state`: attached \| detached \| visible \| hidden                           |
| `waitForUrl`                                  | `value`                             | Substring match, or a regex written as `/…/flags`.                                   |
| `waitForLoadState`                            | –                                   | `options.loadState`                                                                  |
| `evaluate`                                    | `value` (JS expression)             | The result is recorded as the step output.                                           |
| `assert`                                      | `assert`                            | See below. Any other action can also carry an `assert`, which runs after the action. |
| `manual`                                      | –                                   | Skipped in automated runs. Executed by hand in the manual runner (Phase 4).          |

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

A failed assertion records `expected` and `actual`, for example `text equals "5"` / `"3"`.

## Results

Every run is stored in `.qastudio/qastudio.db` (SQLite):

- **`runs`:** one row per run, with status, counts, browser, viewport, `created_by` and timings.
- **`test_results`:** one row per test in the run.
- **`step_results`:** one row per step, with status, error kind/message, expected/actual, screenshot path, the healed fallback index, and the URL after the step.

Screenshots are written to `.qastudio/artifacts/<run-id>/<NN>-<test-id>/<NNN>-<step-id>.png`.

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
- **Comments** in a YAML file are not preserved when the app saves it.

## Versioning

`schemaVersion` is checked on load; files newer than the app supports are rejected with a clear error. A breaking change bumps the version and adds a migration in `crates/qa-core/src/project.rs`.
