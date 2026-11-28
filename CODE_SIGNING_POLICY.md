# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## What is signed

Only the Windows release builds of QA Studio published on [GitHub Releases](https://github.com/lycanbhat/QAStudio/releases): the application executable (`qa-studio.exe`) and the installer (`QA-Studio-Windows-x64-setup.exe`).

Every signed file is built by GitHub Actions ([`.github/workflows/windows-release.yml`](.github/workflows/windows-release.yml)) from the source code in this repository. Nothing built on a personal machine is signed. Each signing request is approved by hand before it is signed.

## Team roles

| Role                     | Members                                     |
| ------------------------ | ------------------------------------------- |
| Committers and reviewers | [Akshay Bhat](https://github.com/lycanbhat) |
| Approvers                | [Akshay Bhat](https://github.com/lycanbhat) |

All members use multi-factor authentication for GitHub and SignPath.

## Privacy

QA Studio does not send any information to other networked systems unless the user asks it to. Every network connection it makes is one the user requests:

- the websites and APIs the user opens or tests;
- downloading test browsers, when the user clicks **Download** (from Playwright's browser download servers);
- issue trackers (Jira, GitHub, Azure DevOps, Linear) and Slack or Microsoft Teams webhooks, only when the user configures them.

QA Studio has no telemetry, analytics or crash reporting. Test data, results and screenshots stay on the user's machine and in the user's own project folder.
