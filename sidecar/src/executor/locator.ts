import type { FrameLocator, Locator as PwLocator, Page } from 'playwright-core';
import type { Locator } from '@qastudio/protocol';

type Exactable = { exact?: boolean | undefined };
const exactOpt = (l: Exactable) => (l.exact ? { exact: true } : {});

/** Where locators are searched: the page, or an iframe inside it. */
type Root = Page | FrameLocator;

/** The page, or the iframe reached through `frame` (selectors from the top page down). */
export function frameRoot(page: Page, frame?: readonly string[]): Root {
  let root: Root = page;
  for (const sel of frame ?? []) root = root.frameLocator(sel);
  return root;
}

/** Build a Playwright locator from the model, inside `frame` when given. */
export function toPlaywright(page: Page, l: Locator, frame?: readonly string[]): PwLocator {
  const root = frameRoot(page, frame);
  let loc: PwLocator;
  switch (l.by) {
    case 'role':
      loc = root.getByRole(l.role as Parameters<Page['getByRole']>[0], {
        ...(l.name !== undefined ? { name: l.name } : {}),
        ...exactOpt(l),
      });
      break;
    case 'text':
      loc = root.getByText(l.text, exactOpt(l));
      break;
    case 'label':
      loc = root.getByLabel(l.text, exactOpt(l));
      break;
    case 'placeholder':
      loc = root.getByPlaceholder(l.text, exactOpt(l));
      break;
    case 'altText':
      loc = root.getByAltText(l.text, exactOpt(l));
      break;
    case 'title':
      loc = root.getByTitle(l.text, exactOpt(l));
      break;
    case 'testId':
      loc = root.getByTestId(l.testId);
      break;
    case 'css':
      loc = root.locator(l.selector);
      break;
    case 'xpath':
      loc = root.locator(`xpath=${l.selector}`);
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

/** `describeLocator`, plus the iframe it is in. */
export function describeIn(l: Locator, frame?: readonly string[]): string {
  const s = describeLocator(l);
  return frame?.length ? `${s} in frame ${frame.join(' > ')}` : s;
}
