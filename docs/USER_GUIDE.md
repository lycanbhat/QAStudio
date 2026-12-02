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
- **From Playwright .spec.ts or Gherkin .feature…** converts Playwright tests into QA Studio steps (anything it can't map becomes a raw step with a warning). Each Gherkin scenario becomes a manual test: Given/When lines are steps, a Then line is the expected result of the step before it, and Scenario Outline examples become data rows.

## 3. Write test cases

Every test case is one `*.test.yaml` file under `tests/`. The first folder level is the **suite**; deeper folders are sub-folders. You can write tests in three ways, and mix them freely.

### Option A: Record

1. Select a test in the tree, or select nothing to create a new test.
2. Click **Record** in the top bar.
3. Use the website in the preview panel: type in the address bar, click, fill forms, choose options.
4. Click **Stop recording**. Each action becomes a step, with a locator plus backup locators in case the page changes.
5. Click **Save** (⌘/Ctrl+S).

While recording:

- **Expected results are filled in for you**, from simple rules: a filled field ("Email" contains "ada@example.com"), a chosen option, a checked box, and the page that opens after a click or key press. Edit them like any other field, or turn this off in **Settings → General → Recording**.
- **iframes and shadow DOM work.** Actions inside an iframe (payment forms, embedded editors) record the iframe too: the step shows an **iframe** badge, and the editor shows the iframe's selector under **Target**. Elements inside web components (open shadow DOM) are found directly.
- To copy a test's steps into another tool, use **Copy steps** in the editor: as a numbered list, a table that pastes into Excel, Google Sheets or Jira, Markdown, or Gherkin.
- **Undo / Redo** in the editor (⌘/Ctrl+Z, ⇧⌘Z or Ctrl+Y) steps through your edits. Typing in a field undoes as one step.
- Under a step's target, **CSS / XPath** shows the element's selectors on the current page, and a general equivalent for Selenium, each with a copy button.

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

Run reports show where the run happened: browser and version, OS, screen size, start time and time zone, and each step's page URL and time.

### Export as code

The **Export** icon in the left panel (selected tests, or all) and **Export** in the editor write tests as Playwright (`.spec.ts`), Gherkin (`.feature`), Cypress (`.cy.js`, using Testing Library commands), Selenium Python (pytest) or Selenium Java (JUnit 5). Selenium code uses CSS or XPath equivalents of each locator and waits like Playwright does. XPath can't reach inside shadow DOM, so Selenium steps on web components may need a hand edit.

### TestRail

1. Open **Integrations** (the bug icon) and fill in **TestRail**: address, login email, API key (TestRail → My Settings → API Keys), project id, and the section for new test cases. The key is stored in your keychain.
2. Right-click tests or a folder → **Send to TestRail**. New cases get the steps and expected results, and the test keeps the case id (**TestRail case** in the editor). Sending again updates the case.
3. In **Runs**, click **TR** next to a run: QA Studio creates a TestRail run and posts each linked test's result, with the failed step, the environment and the failure screenshot.

### Test case documents (Word, PDF, Excel)

A document lists test cases step by step, with the test data and expected result of each step and, from a run, the actual result, status and a screenshot of every step. Use it to hand in test evidence, or for review and sign-off.

1. Open it from the editor (**Document**), the right-click menu of a test or folder, the **Export** icon in the left panel (selected tests, or all), or **DOC** next to a run in the **Runs** tab (every test in that run).
2. Choose where results come from: **each test's latest run**, or **steps only** (for review, or to fill in by hand).
3. Choose **Word**, **PDF**, **Excel** (a summary sheet, then a sheet per test) or **HTML**, and optionally a ZIP of the screenshots.
4. Adjust the **template**: document title, which columns appear and in what order, their headings, extra empty columns to fill in by hand (e.g. "Tester sign-off"), and whether to show test details and the run environment. The template is saved in `qastudio.yaml` under `document`, so the whole team shares it.

Screenshots come from the run. For one on every step, set **Run options → Step screenshots → Every step** before running (or `defaults.screenshots: always` in `qastudio.yaml`). PDF export uses the Chromium browser that QA Studio installs.

## 6. Quick reference

| I want to…                           | Do this                                            |
| ------------------------------------ | -------------------------------------------------- |
| Open a project                       | Left panel → **Open project…** → pick the folder   |
| Start a new project                  | Left panel → **New project…**                      |
| Import from a spreadsheet            | **Import** icon → **From CSV / Excel…**            |
| Create a test                        | **New** icon → **New test**, or click **Record**   |
| Add a step from the page             | Editor → **Add from page**                         |
| Save a test                          | **Save** or ⌘/Ctrl+S                               |
| Run selected tests                   | **Run** in the top bar                             |
| Debug one test                       | Editor → **Debug**                                 |
| Run in CI                            | `qastudio run <plan / test id / all>`              |
| Test case document (Word, PDF)       | Editor → **Document**, or **DOC** next to a run    |
| Copy steps into Excel or Jira        | Editor → **Copy steps**                            |
| Export as Gherkin, Cypress, Selenium | Editor → **Export**, or the **Export** icon        |
| Send cases / results to TestRail     | Right-click → **Send to TestRail**; **TR** in Runs |
| Pick up files edited outside the app | **Reload tests** in the left panel                 |
| Settings, theme, browsers            | Gear icon, or ⌘/Ctrl+,                             |
