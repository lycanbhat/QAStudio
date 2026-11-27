# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: demo.spec.ts >> Known failure (shows how failures are reported)
- Location: demo.spec.ts:27:1

# Error details

```
Error: expect(locator).toHaveText(expected) failed

Locator:  getByTestId('unread')
Expected: "5"
Received: "3"
Timeout:  1500ms

Call log:
  - Expect "toHaveText" getByTestId('unread') with timeout 1500ms
  - waiting for getByTestId('unread')
    11 × locator resolved to <strong data-testid="unread">3</strong>
       - unexpected value "3"

```

```yaml
- strong: "3"
```

# Test source

```ts
  1  | import { test, expect } from '@playwright/test';
  2  | 
  3  | test.use({ baseURL: 'http://127.0.0.1:56443' });
  4  | 
  5  | test('Wrong password shows an error', { tag: ['@auth', '@negative'] }, async ({ page }) => {
  6  |   // TC-0002 · tags: auth, negative · requirements: REQ-AUTH-2
  7  |   await page.goto('/login.html');
  8  |   await page.getByLabel('Email').fill('ada@example.com');
  9  |   await page.getByLabel('Password').fill('not-the-password');
  10 |   await page.getByLabel('Password').press('Enter');
  11 |   await expect(page.getByRole('alert')).toContainText('invalid', { ignoreCase: true });
  12 |   await expect(page).toHaveURL(/\/login\.html/);
  13 | });
  14 | 
  15 | test('Sign in with valid credentials', { tag: ['@smoke', '@auth'] }, async ({ page }) => {
  16 |   // TC-0001 · tags: smoke, auth · requirements: REQ-AUTH-1
  17 |   await page.goto('/login.html');
  18 |   await expect(page.getByRole('button', { name: 'Sign in' })).toBeDisabled();
  19 |   await page.getByLabel('Email').fill('ada@example.com');
  20 |   await page.getByLabel('Password').fill('lovelace');
  21 |   // fallbacks: page.locator('#submit')
  22 |   await page.getByRole('button', { name: 'Sign in' }).click();
  23 |   await page.waitForURL(/\/dashboard\.html/);
  24 |   await expect(page.getByRole('heading')).toHaveText('Welcome, Ada');
  25 | });
  26 | 
  27 | test('Known failure (shows how failures are reported)', { tag: ['@demo-failure'] }, async ({ page }) => {
  28 |   // TC-0006 · tags: demo-failure
  29 |   await page.goto('/login.html');
  30 |   await page.getByLabel('Email').fill('ada@example.com');
  31 |   await page.getByLabel('Password').fill('lovelace');
  32 |   await page.getByRole('button', { name: 'Sign in' }).click();
> 33 |   await expect(page.getByTestId('unread')).toHaveText('5', { timeout: 1500 });
     |                                            ^ Error: expect(locator).toHaveText(expected) failed
  34 |   await page.getByRole('button', { name: 'Log out' }).click();
  35 | });
  36 | 
  37 | test('Contact form validates and submits', { tag: ['@forms', '@regression'] }, async ({ page }) => {
  38 |   // TC-0003 · tags: forms, regression · requirements: REQ-CONTACT-1
  39 |   await page.goto('/form.html');
  40 |   await page.getByRole('button', { name: 'Send' }).click();
  41 |   await expect(page.getByRole('alert')).toContainText('Please provide');
  42 |   await page.getByLabel('Full name').fill('Grace Hopper');
  43 |   await page.getByLabel('Email').pressSequentially('grace@example.com');
  44 |   await page.getByLabel('Country').selectOption('India');
  45 |   await page.getByLabel('Pro').check();
  46 |   await page.getByLabel('I accept the terms').check();
  47 |   await page.getByRole('button', { name: 'Send' }).click();
  48 |   await expect(page.getByTestId('summary-country')).toHaveText('India');
  49 |   await expect(page.getByTestId('summary-plan')).toHaveText('pro');
  50 | });
  51 | 
  52 | test.fixme('Brand colours look right', { tag: ['@manual', '@visual'] }, async ({ page }) => {
  53 |   // TC-0007 · tags: manual, visual
  54 |   // Open the home page
  55 |   // Manual: Open the home page (expected: The header is indigo with white text)
  56 |   // Look at the primary buttons
  57 |   // Manual: Look at the primary buttons (expected: Buttons use the same indigo as the header)
  58 | });
  59 | 
  60 | test('Delete an item through the confirmation dialog', { tag: ['@modals', '@smoke'] }, async ({ page }) => {
  61 |   // TC-0005 · tags: modals, smoke
  62 |   await page.goto('/modal.html');
  63 |   await page.getByRole('button', { name: 'Delete' }).nth(1).click();
  64 |   await expect(page.getByRole('dialog')).toBeVisible();
  65 |   await page.locator('#ok').click();
  66 |   await expect(page.getByRole('status')).toContainText('Beta deleted');
  67 |   await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(2);
  68 |   await page.getByRole('button', { name: 'Load data' }).click();
  69 |   await expect(page.getByTestId('loaded')).toHaveText('Loaded 42 records');
  70 | });
  71 | 
  72 | test('Users table filters and sorts', { tag: ['@tables'] }, async ({ page }) => {
  73 |   // TC-0004 · tags: tables
  74 |   await page.goto('/table.html');
  75 |   await page.getByPlaceholder('Filter by name or role').fill('engineer');
  76 |   await expect(page.getByTestId('row-count')).toHaveText('Showing 3 of 10');
  77 |   await expect(page.locator('tbody tr')).toHaveCount(3);
  78 |   await page.getByRole('columnheader', { name: 'Age' }).click();
  79 |   await expect(page.getByRole('columnheader', { name: 'Age' })).toHaveAttribute('aria-sort', 'ascending');
  80 |   await expect(page.locator('tbody tr').nth(0)).toContainText('Ada Lovelace');
  81 | });
  82 | 
```