# Publishing QA Studio on the Microsoft Store

**Live listing:** <https://apps.microsoft.com/detail/9NDQKZ0K5Q7R> (Store ID `9NDQKZ0K5Q7R`).

For a new version: bump the version, push a `v*` tag, download the **QA-Studio-msix-for-store**
artifact from the **Microsoft Store package (MSIX)** workflow, and upload it in a new submission.

The Store signs the app for us, so Store installs are not blocked by SmartScreen or Smart App
Control. Registration is free for individual developers.

## 1. Create the developer account (once)

1. Go to <https://developer.microsoft.com/en-us/store/register> and sign up as an **individual**
   with a personal Microsoft account. Identity verification can take a few days.
2. In [Partner Center](https://partner.microsoft.com/dashboard/apps-and-games/overview) → **Apps and
   games** → **New product** → **MSIX or PWA app**, reserve the name **QA Studio**.

## 2. Give CI the app's identity (once)

In Partner Center → QA Studio → **Product management** → **Product identity**, copy three values
into the GitHub repository → **Settings** → **Secrets and variables** → **Actions** →
**Variables**:

| Partner Center field                    | GitHub variable               |
| --------------------------------------- | ----------------------------- |
| Package/Identity/Name                   | `MSIX_IDENTITY_NAME`          |
| Package/Identity/Publisher              | `MSIX_PUBLISHER`              |
| Package/Properties/PublisherDisplayName | `MSIX_PUBLISHER_DISPLAY_NAME` |

## 3. Build the package

Run **Actions** → **Microsoft Store package (MSIX)** → **Run workflow** (it also runs on every `v*`
tag). When it finishes, download the **QA-Studio-msix-for-store** artifact. It contains
`QA-Studio-<version>-x64.msix`.

The **QA-Studio-msix-test** artifact is the same app, signed with a throwaway certificate so you can
try it before submitting:

1. Unzip it. Double-click `QA-Studio-test-certificate.cer` → **Install Certificate** → **Local
   Machine** → **Place all certificates in the following store** → **Trusted People**.
2. Double-click the `.msix` and click **Install**.
3. Afterwards, uninstall the test app and remove the certificate (`certlm.msc` → Trusted People).

## 4. Submit

In Partner Center → QA Studio → **Start your submission**:

- **Pricing and availability:** Free; all markets.
- **Properties:** category **Developer tools**. Privacy policy URL:
  `https://lycanbhat.github.io/QAStudio/privacy/`. Website: `https://lycanbhat.github.io/QAStudio/`.
  Support contact: `https://github.com/lycanbhat/QAStudio/issues`.
- **Age ratings:** answer the questionnaire. QA Studio has no user-generated content shared with
  others, no purchases and no chat, so it rates for everyone.
- **Packages:** upload the `.msix` from step 3.
- **Store listings:** use the text below and the screenshots.
- **Submission options → Restricted capabilities:** QA Studio declares `runFullTrust`. Justification:

  > QA Studio is a desktop (Win32) test automation app packaged as MSIX. It needs full trust to start
  > its bundled Node.js runtime and the browsers it drives for testing (Chromium, Firefox, WebKit), to
  > read and write test projects in folders the user chooses, and to start the user's own local web
  > app for testing.

Certification usually takes one to three business days.

## Store listing text

**Product name:** QA Studio

**Short description**

> Record, run and debug web tests without writing code. Free and open source, with Playwright
> underneath.

**Description**

> QA Studio is a desktop app for testing web applications. Record tests by using your app in a live
> browser, edit the steps in a visual editor, and watch every test run, step by step. No code needed.
>
> Everything a QA team needs is in one window:
>
> • Record clicks, typing and navigation into steps with stable locators and automatic backups
> • Edit steps visually, or as readable YAML files that live in your own Git repository
> • Run on Chromium, Chrome, Edge, Firefox and WebKit, with phone, tablet and network emulation
> • Mix manual and automated steps, with Pass/Fail/Blocked results, notes and annotated screenshots
> • Debug with breakpoints, step-by-step runs and retrying a single fixed step
> • See why a test failed: screenshots, video, a trace viewer, network, console and page errors
> • Check APIs, accessibility (axe-core), Web Vitals performance and visual changes
> • Organise test cases with folders, tags, priorities and requirement coverage
> • Save plans, schedule them, and get Slack or Teams alerts
> • File bugs in Jira, GitHub, Azure DevOps or Linear with the steps already written
> • Export tests to Playwright code, and run them in CI with the qastudio command line
>
> QA Studio runs entirely on your computer: no account, no cloud, no telemetry. It is free and open
> source under the MIT license.

**What's new in this version**

> First release on the Microsoft Store.

**Product features** (one per line)

> No-code test recorder with a live browser preview
> Visual step editor, with tests stored as readable YAML
> Chromium, Chrome, Edge, Firefox and WebKit, plus device emulation
> Manual and hybrid (manual + automated) test runs
> Step-through debugger with retry of a single step
> Screenshots, video, traces, network and console for every failure
> API, accessibility, performance and visual regression checks
> Test case management with tags, priorities and requirement coverage
> Scheduled test plans with Slack and Teams notifications
> One-click bug reports to Jira, GitHub, Azure DevOps and Linear
> Export to Playwright and run in CI from the command line

**Search terms** (up to 7)

> test automation, QA, Playwright, web testing, test recorder, regression testing, test management

**Copyright and trademark info:** © 2026 Akshay Bhat

**Additional license terms:** MIT License — https://github.com/lycanbhat/QAStudio/blob/main/LICENSE

## Screenshots and Store logos

Ready-made images are in [`packaging/store-listing/`](../packaging/store-listing/):

- `screenshots/` — five 2816×1584 (16:9) PNGs, captured from the app with the sample project:
  a live run, run results, the visual editor, the YAML/Playwright code view and the dashboard.
- `logos/` — 9:16 poster art (1440×2160), 1:1 box art (2160×2160) and the 300, 150 and 71 px
  tile icons.

To retake screenshots on Windows, install the test package (step 3), press **Win + Shift + S** →
**Window mode**, click the QA Studio window, then paste into Paint and save as PNG.
