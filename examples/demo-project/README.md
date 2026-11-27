# Demo project

Sample QA Studio project that tests the bundled demo site (`demo-app/`).

- `qastudio.yaml`: project settings (base URL, default timeout, screenshots)
- `tests/**/*.test.yaml`: one test case per file; folders become suites
- `.qastudio/`: local run history and artifacts (git-ignored automatically)

Run the site with `pnpm demo`, open this folder in QA Studio, select tests and press **Run**.
`TC-0006` fails on purpose so you can see how failures are reported.
