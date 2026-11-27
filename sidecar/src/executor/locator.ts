import type { Locator as PwLocator, Page } from 'playwright-core';
import type { Locator } from '@qastudio/protocol';

type Exactable = { exact?: boolean | undefined };
const exactOpt = (l: Exactable) => (l.exact ? { exact: true } : {});

/** Build a Playwright locator from the model. */
export function toPlaywright(page: Page, l: Locator): PwLocator {
  let loc: PwLocator;
  switch (l.by) {
    case 'role':
      loc = page.getByRole(l.role as Parameters<Page['getByRole']>[0], {
        ...(l.name !== undefined ? { name: l.name } : {}),
        ...exactOpt(l),
      });
      break;
    case 'text':
      loc = page.getByText(l.text, exactOpt(l));
      break;
    case 'label':
      loc = page.getByLabel(l.text, exactOpt(l));
      break;
    case 'placeholder':
      loc = page.getByPlaceholder(l.text, exactOpt(l));
      break;
    case 'altText':
      loc = page.getByAltText(l.text, exactOpt(l));
      break;
    case 'title':
      loc = page.getByTitle(l.text, exactOpt(l));
      break;
    case 'testId':
      loc = page.getByTestId(l.testId);
      break;
    case 'css':
      loc = page.locator(l.selector);
      break;
    case 'xpath':
      loc = page.locator(`xpath=${l.selector}`);
      break;
  }
  return l.nth !== undefined ? loc.nth(l.nth) : loc;
}

const q = (s: string) => JSON.stringify(s);

/** Short human-readable form, used in logs and error messages. */
export function describeLocator(l: Locator): string {
  let s: string;
  switch (l.by) {
    case 'role':
      s = l.name !== undefined ? `${l.role} ${q(l.name)}` : l.role;
      break;
    case 'testId':
      s = `testId ${q(l.testId)}`;
      break;
    case 'css':
    case 'xpath':
      s = `${l.by} ${l.selector}`;
      break;
    default:
      s = `${l.by} ${q(l.text)}`;
  }
  return l.nth !== undefined ? `${s} (#${l.nth})` : s;
}
