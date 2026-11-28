# QA Studio user guide

This guide covers the everyday workflow: open a project, write test cases and run them. For the full YAML reference, see [TEST_FORMAT.md](TEST_FORMAT.md).

## 1. Start the app

Requirements: Node ≥ 24, pnpm and Rust (stable). On macOS you also need the Xcode command-line tools.

```sh
pnpm install
pnpm --filter @qastudio/sidecar install-browsers   # first time only
pnpm dev                                           # starts the demo site and the desktop app
```

The window has four areas:

| Area                | What it's for                                                              |
| ------------------- | -------------------------------------------------------------------------- |
| **Top bar**         | Environment, browser, device, **Run**, **Record**, plans, settings         |
| **Left panel**      | The project's test tree: create, import, search, select and organise tests |
| **Preview (right)** | A live browser you can click and type in; tests run here so you can watch  |
| **Bottom panel**    | Steps, Code, Runs, Dashboard, Console, Network, Errors, API, A11y and more |

## 2. Open or create a project

A QA Studio project is just a folder. It needs a `qastudio.yaml` file at its root and a `tests/` folder:

```
my-project/
  qastudio.yaml
  tests/
    auth/
      login.test.yaml
```

### Try the demo first

In the left panel, click **Open demo project**. The app opens a copy of the demo project, so you can't break the original. Start the demo website with `pnpm demo` (`pnpm dev` already does this). The demo tests run against it at `http://127.0.0.1:4400`.

### Open an existing project

Click **Open project…** in the left panel (or the folder icon at the top of the panel), then pick the project folder. You pick the folder itself, not a file inside it.

### Create a new project

Click **New project…** in the left panel and fill in:

- **Folder:** usually your app's own repository. An empty folder also works. QA Studio adds `qastudio.yaml` and a `tests/` folder to it.
- **App URL:** where your app runs, for example `http://localhost:3000`. Relative URLs in tests start from here.
- **Start command (optional):** for example `npm run dev`. QA Studio runs it in the project folder and shows its output in the **Server** tab. Before each run it starts the app and waits until the URL answers. Leave it empty if you start the app yourself.

If you pick a folder with **Open project…** that has no `qastudio.yaml`, the app offers to create the project there. You can change these settings later from the **Server** tab (**Edit**).

Put the folder in Git if you want to share tests with your team. The app keeps run history and screenshots in `.qastudio/` inside the project. That folder ignores itself, so it never gets committed.

### Import tests you already have

With a project open, click the **Import** icon (arrow up) in the left panel:

- **From CSV / Excel…** imports test cases from a spreadsheet. Common column names from other tools are recognised (Title/Name/Summary, Section/Suite, Steps, Expected Result, Priority, Tags…). New rows become manual tests; rows whose ID already exists update that test.
- **From Playwright .spec.ts…** converts Playwright tests into QA Studio steps. Anything it can't map becomes a raw step with a warning.

## 3. Write test cases

Every test case is one `*.test.yaml` file under `tests/`. The first folder level is the **suite**; deeper folders are sub-folders. You can write tests in three ways, and mix them freely.

### Option A: Record

1. Select a test in the tree, or select nothing to create a new test.
2. Click **Record** in the top bar.
3. Use the website in the preview panel: type in the address bar, click, fill forms, choose options.
4. Click **Stop recording**. Each action becomes a step, with a locator plus backup locators in case the page changes.
5. Click **Save** (⌘/Ctrl+S).

### Option B: The visual editor

1. In the left panel, click the **New** icon (page with a plus), choose **New test** and type a title. The test is created in the folder of the test you have selected.
2. The editor opens. Fill in details such as priority, tags and requirements.
3. Add steps:
   - **Add step** adds a step of the chosen action (navigate, click, fill, assert…).
   - **Add from page** lets you click an element in the preview, then pick what to do with it (click, fill, check that it's visible…). The app suggests the best locator and shows how many elements it matches.
4. Drag steps to reorder them. Use the step buttons to duplicate, delete or disable a step.
5. Click **Save**.

### Option C: Write YAML

Create a file such as `tests/auth/login.test.yaml` in any editor, then click **Reload tests** (circular arrow) in the left panel. You can also edit the YAML of an open test in the bottom panel's **Code** tab.

```yaml
schemaVersion: 1
id: TC-0001 # unique in the project
title: Sign in with valid credentials
priority: high # low | medium | high | critical
tags: [smoke, auth]
type: automated # automated | manual | hybrid
steps:
  - id: open
    action: navigate
    value: /login.html # relative to baseUrl
  - id: email
    action: fill
    target: { by: label, text: Email }
    value: ada@example.com
  - id: password
    action: fill
    target: { by: label, text: Password }
    value: lovelace
  - id: submit
    action: click
    target: { by: role, role: button, name: Sign in }
  - id: welcome
    action: assert
    target: { by: role, role: heading }
    assert: { type: textContains, value: Welcome }
```

Things worth knowing:

- **Locators** say how to find an element: `role`, `label`, `text`, `placeholder`, `testId`, `css`, `xpath` and more. Prefer `role`, `label` and `testId`; they survive design changes better than CSS.
- **Assertions** check the page: `visible`, `textContains`, `valueEquals`, `urlContains`, `count`, `screenshotMatch` and others.
- **Variables:** write `{{name}}` anywhere in a step. Define values in the test (`variables:`), in `qastudio.yaml`, or per environment in the **Variables and environments** dialog in the top bar. Passwords and tokens go in as **secrets**; they are stored in the OS keychain and shown as `••••••`.
- **Data-driven tests:** add `data:` with inline `rows:` or a CSV, Excel or JSON file. The test runs once per row.
- **Reusable flows:** a `runTest` step with another test's id runs that test's steps inline, which is handy for a shared login.
- **Manual tests:** set `type: manual` and write steps with `action: manual`, plus `description` and `expected`. Use `hybrid` to mix manual and automated steps.

The full list of actions, locators and assertions is in [TEST_FORMAT.md](TEST_FORMAT.md). Unknown keys are rejected, so a typo shows up as an error on the test in the tree instead of being ignored.

### Organise tests

- **New folder:** **New** icon → **New folder**.
- **Move:** drag tests onto a folder, or use **⋯ → Move to…** on a test.
- **Select several tests:** ⌘/Ctrl-click or Shift-click. A bar appears for bulk changes (priority, type, tags, owner, archive, export).
- **Find tests:** the search box matches title, id, tag and requirement. The filter icon narrows by priority, type, owner and status.

## 4. Run tests

### From the app

1. Choose where to run in the top bar:
   - **Environment:** which base URL and variables to use (optional).
   - **Browser:** Chromium, Chrome, Edge, Firefox or WebKit.
   - **Device:** viewport size and emulation.
2. Choose what to run:
   - **One test:** click it in the tree, or use **⋯ → Run** on the test.
   - **Several tests:** ⌘/Ctrl-click or Shift-click them.
   - **A whole suite or folder:** click the folder name to select every test inside it.
3. Click **Run** in the top bar. It reads **Run 5** when five tests are selected.
4. Watch the test run in the preview. The current element is highlighted, and the **Steps** tab shows each step pass or fail as it happens.
5. Click **Stop** (the square) to stop a run.

The **Run options** button next to Run sets parallel workers, retries for failed tests, and when to keep videos, traces and DOM snapshots. Runs with more than one worker happen in headless browsers, not in the preview.

### Debug a test

In the editor, click **Debug** to run the test step by step:

- Click a step's breakpoint dot to pause there.
- Use **Run from here** on a step to skip everything before it.
- While paused, use **Step** in the top bar to run one step, or fix a failed step in the editor and retry it.

### Run manual tests

Click **Run manually** (in the editor, or **⋯ → Run manually** in the tree). For each step, follow the instructions, then mark it **passed**, **failed**, **blocked** or **skipped**. You can add the actual result, notes and annotated screenshots.

### Saved plans and schedules

Open **Test plans and schedules** in the top bar to save a set of tests (by id, folder or tag) together with its environment, browser, workers and retries. A plan can run on a cron schedule while the app is open, and can send desktop, Slack or Teams notifications.

### From the command line (CI)

The `qastudio` CLI runs tests headlessly:

```sh
qastudio run all --project ./my-project
qastudio run smoke --env staging --browser firefox --workers 4 --retries 1 \
  --junit results.xml --html report.html
qastudio run TC-0001                       # a single test by id
qastudio report <run-id> --pdf report.pdf  # report on an earlier run
```

The target can be `all`, a plan id or name, or a test id. `--project` defaults to the current directory.

## 5. Read results

| Bottom panel tab               | What it shows                                                       |
| ------------------------------ | ------------------------------------------------------------------- |
| **Steps**                      | Each step's status, error, expected vs actual value, and screenshot |
| **Runs**                       | Run history. Open an old run, or export it as JUnit, HTML or PDF    |
| **Dashboard**                  | Pass-rate trend, flaky tests, slowest tests                         |
| **Coverage**                   | Which requirements and tags have tests                              |
| **Console / Network / Errors** | Browser logs, requests and page errors captured during the test     |
| **API / A11y / Perf**          | API calls, accessibility scans and performance measurements         |

When a step fails, you can open its screenshot, DOM snapshot, trace or video, approve a new visual baseline, or click **Report bug** to file it in Jira, GitHub, Azure DevOps or Linear. Set up the tracker under **Bug reporting integrations** in the top bar.

## 6. Quick reference

| I want to…                           | Do this                                                   |
| ------------------------------------ | --------------------------------------------------------- |
| Open a project                       | Left panel → **Open project…** → pick the folder          |
| Start a new project                  | Create `qastudio.yaml` and `tests/` by hand, then open it |
| Import from a spreadsheet            | **Import** icon → **From CSV / Excel…**                   |
| Create a test                        | **New** icon → **New test**, or click **Record**          |
| Add a step from the page             | Editor → **Add from page**                                |
| Save a test                          | **Save** or ⌘/Ctrl+S                                      |
| Run selected tests                   | **Run** in the top bar                                    |
| Debug one test                       | Editor → **Debug**                                        |
| Run in CI                            | `qastudio run <plan / test id / all>`                     |
| Pick up files edited outside the app | **Reload tests** in the left panel                        |
| Settings, theme, browsers            | Gear icon, or ⌘/Ctrl+,                                    |
