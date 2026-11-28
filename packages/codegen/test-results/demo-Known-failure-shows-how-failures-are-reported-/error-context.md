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
- strong: '3'
```

# Test source

```ts
  1  | import { test, expect } from '@playwright/test';
  2  |
  3  | test.use({ baseURL: 'http://127.0.0.1:58682' });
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
  52 | test('Login page branding (hybrid)', { tag: ['@visual'] }, async ({ page }) => {
  53 |   // TC-0009 · tags: visual · requirements: REQ-AUTH-1
  54 |   await page.goto('/login.html');
  55 |   // Look at the sign-in card
  56 |   // Manual: Look at the sign-in card (expected: Card is centred, labels are readable, the button is indigo)
  57 |   await page.getByLabel('Email').fill('ada@example.com');
  58 |   await page.getByLabel('Password').fill('lovelace');
  59 |   await page.getByRole('button', { name: 'Sign in' }).click();
  60 |   // Check the dashboard greeting
  61 |   // Manual: Check the dashboard greeting (expected: "Welcome, Ada" is shown in a large heading)
  62 | });
  63 |
  64 | test.fixme('Brand colours look right', { tag: ['@manual', '@visual'] }, async ({ page }) => {
  65 |   // TC-0007 · tags: manual, visual
  66 |   // Open the home page
  67 |   // Manual: Open the home page (expected: The header is indigo with white text)
  68 |   // Look at the primary buttons
  69 |   // Manual: Look at the primary buttons (expected: Buttons use the same indigo as the header)
  70 | });
  71 |
  72 | test('Delete an item through the confirmation dialog', { tag: ['@modals', '@smoke'] }, async ({ page }) => {
  73 |   // TC-0005 · tags: modals, smoke
  74 |   await page.goto('/modal.html');
  75 |   await page.getByRole('button', { name: 'Delete' }).nth(1).click();
  76 |   await expect(page.getByRole('dialog')).toBeVisible();
  77 |   await page.locator('#ok').click();
  78 |   await expect(page.getByRole('status')).toContainText('Beta deleted');
  79 |   await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(2);
  80 |   await page.getByRole('button', { name: 'Load data' }).click();
  81 |   await expect(page.getByTestId('loaded')).toHaveText('Loaded 42 records');
  82 | });
  83 |
  84 | test('Users table filters and sorts', { tag: ['@tables'] }, async ({ page }) => {
  85 |   // TC-0004 · tags: tables
  86 |   await page.goto('/table.html');
  87 |   await page.getByPlaceholder('Filter by name or role').fill('engineer');
  88 |   await expect(page.getByTestId('row-count')).toHaveText('Showing 3 of 10');
  89 |   await expect(page.locator('tbody tr')).toHaveCount(3);
  90 |   await page.getByRole('columnheader', { name: 'Age' }).click();
  91 |   await expect(page.getByRole('columnheader', { name: 'Age' })).toHaveAttribute('aria-sort', 'ascending');
  92 |   await expect(page.locator('tbody tr').nth(0)).toContainText('Ada Lovelace');
  93 | });
  94 |
```
