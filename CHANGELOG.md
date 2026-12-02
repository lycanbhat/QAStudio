# Changelog

## 1.2.0 — 2 December 2026

### New

- **Test case documents.** Export test cases as Word, PDF, Excel or HTML, with each step's test data, expected result and, from a run, the actual result, status and a screenshot. A ZIP of the screenshots is optional. Open it from the editor (**Document**), the right-click menu of a test or folder, the **Export** menu, or **DOC** next to a run.
- **Document templates.** Choose the title, columns, order and headings, add empty columns to fill in by hand, and show or hide test details and the run environment. The template is saved in `qastudio.yaml`, so the team shares it.
- **Recording inside iframes and shadow DOM.** Clicks and typing inside iframes (payment forms, embedded editors) are recorded, run and exported. Elements inside web components are found directly.
- **Expected results while recording.** Recorded steps get an expected result from simple rules, such as `"Email" contains "ada@example.com"` or the page that opens after a click. Turn this off in Settings → General → Recording.
- **Export as Gherkin, Cypress and Selenium.** Alongside Playwright: Gherkin (`.feature`), Cypress (`.cy.js`), Selenium Python (pytest) and Selenium Java (JUnit 5).
- **Import Gherkin `.feature` files.** Each scenario becomes a manual test, with Then lines as expected results and Scenario Outline examples as data rows.
- **TestRail.** Send test cases (steps and expected results) to TestRail, and send a run's results to a new TestRail run with failure screenshots.
- **CSS / XPath for every step.** See and copy the element's selectors on the current page, and a general equivalent for Selenium.
- **Undo and redo** in the test editor (⌘/Ctrl+Z, ⇧⌘Z).
- **Copy steps** as a numbered list, a table for Excel, Sheets or Jira, Markdown or Gherkin.
- **Run environment in reports.** Browser version, OS, screen size, start time and time zone, and each step's page URL and time.
- **Step screenshots run option:** project default, never, on failure, or every step.
- **macOS menu bar** with File, Edit, Test, Run, View, Tools, Window and Help menus and keyboard shortcuts. The toolbar now sits in the title bar.
- A new **Frames** page in the demo app, and a sample test for iframes and shadow DOM.

### Changed

- The QA Studio logo moved from the toolbar to the bottom of the left panel.
- New icon for Variables & environments.

## 1.0.0 — 1 December 2026

First release: no-code recorder, live browser preview, visual step editor, manual and hybrid runs, test case management, step-through debugger, evidence for every failure (video, trace, network, console), API, accessibility, performance and visual checks, Playwright export and the `qastudio` command line. macOS, Windows (including the Microsoft Store) and Linux.
