# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: demo.spec.ts >> Known failure (shows how failures are reported)
- Location: demo.spec.ts:47:1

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
  1   | import { test, expect } from '@playwright/test';
  2   |
  3   | test.use({ baseURL: 'http://127.0.0.1:62004' });
  4   |
  5   | test('Wrong password shows an error', { tag: ['@auth', '@negative'] }, async ({ page }) => {
  6   |   // TC-0002 · tags: auth, negative · requirements: REQ-AUTH-2
  7   |   await page.goto('/login.html');
  8   |   await page.getByLabel('Email').fill('ada@example.com');
  9   |   await page.getByLabel('Password').fill('not-the-password');
  10  |   await page.getByLabel('Password').press('Enter');
  11  |   await expect(page.getByRole('alert')).toContainText('invalid', { ignoreCase: true });
  12  |   await expect(page).toHaveURL(/\/login\.html/);
  13  | });
  14  |
  15  | for (const [i, row] of [
  16  |   { email: 'ada@example.com', password: 'not-the-password' },
  17  |   { email: 'nobody@example.com', password: 'lovelace' },
  18  | ].entries()) {
  19  |   test(`Wrong credentials are rejected (data-driven) #${i + 1}`, { tag: ['@auth', '@negative', '@data-driven'] }, async ({ page }) => {
  20  |     // TC-0010 · tags: auth, negative, data-driven · requirements: REQ-AUTH-2
  21  |     const vars: Record<string, string> = { ...(process.env as Record<string, string>), ...{ loginPage: '/login.html' }, ...row };
  22  |     await page.goto(`${vars.loginPage}`);
  23  |     await page.getByLabel('Email').fill(`${vars.email}`);
  24  |     await page.getByLabel('Password').fill(`${vars.password}`);
  25  |     await page.getByLabel('Password').press('Enter');
  26  |     await expect(page.getByRole('alert')).toContainText('invalid', { ignoreCase: true });
  27  |     // Keep the error text for the next check
  28  |     vars.message = await page.getByRole('alert').evaluate((el) => ('value' in el ? String((el as HTMLInputElement).value) : (el.textContent ?? '').trim()));
  29  |     await expect(page.getByRole('alert')).toHaveText(`${vars.message}`);
  30  |     await expect(page.getByLabel('Email')).toHaveValue(`${vars.email}`);
  31  |     await expect(page).toHaveURL(new RegExp(`${vars.loginPage}`.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')));
  32  |   });
  33  | }
  34  |
  35  | test('Sign in with valid credentials', { tag: ['@smoke', '@auth'] }, async ({ page }) => {
  36  |   // TC-0001 · tags: smoke, auth · requirements: REQ-AUTH-1
  37  |   await page.goto('/login.html');
  38  |   await expect(page.getByRole('button', { name: 'Sign in' })).toBeDisabled();
  39  |   await page.getByLabel('Email').fill('ada@example.com');
  40  |   await page.getByLabel('Password').fill('lovelace');
  41  |   // fallbacks: page.locator('#submit')
  42  |   await page.getByRole('button', { name: 'Sign in' }).click();
  43  |   await page.waitForURL(/\/dashboard\.html/);
  44  |   await expect(page.getByRole('heading')).toHaveText('Welcome, Ada');
  45  | });
  46  |
  47  | test('Known failure (shows how failures are reported)', { tag: ['@demo-failure'] }, async ({ page }) => {
  48  |   // TC-0006 · tags: demo-failure
  49  |   await page.goto('/login.html');
  50  |   await page.getByLabel('Email').fill('ada@example.com');
  51  |   await page.getByLabel('Password').fill('lovelace');
  52  |   await page.getByRole('button', { name: 'Sign in' }).click();
> 53  |   await expect(page.getByTestId('unread')).toHaveText('5', { timeout: 1500 });
      |                                            ^ Error: expect(locator).toHaveText(expected) failed
  54  |   await page.getByRole('button', { name: 'Log out' }).click();
  55  | });
  56  |
  57  | test('Contact form validates and submits', { tag: ['@forms', '@regression'] }, async ({ page }) => {
  58  |   // TC-0003 · tags: forms, regression · requirements: REQ-CONTACT-1
  59  |   await page.goto('/form.html');
  60  |   await page.getByRole('button', { name: 'Send' }).click();
  61  |   await expect(page.getByRole('alert')).toContainText('Please provide');
  62  |   await page.getByLabel('Full name').fill('Grace Hopper');
  63  |   await page.getByLabel('Email').pressSequentially('grace@example.com');
  64  |   await page.getByLabel('Country').selectOption('India');
  65  |   await page.getByLabel('Pro').check();
  66  |   await page.getByLabel('I accept the terms').check();
  67  |   await page.getByRole('button', { name: 'Send' }).click();
  68  |   await expect(page.getByTestId('summary-country')).toHaveText('India');
  69  |   await expect(page.getByTestId('summary-plan')).toHaveText('pro');
  70  | });
  71  |
  72  | test('Login page branding (hybrid)', { tag: ['@visual'] }, async ({ page }) => {
  73  |   // TC-0009 · tags: visual · requirements: REQ-AUTH-1
  74  |   await page.goto('/login.html');
  75  |   // Look at the sign-in card
  76  |   // Manual: Look at the sign-in card (expected: Card is centred, labels are readable, the button is indigo)
  77  |   await page.getByLabel('Email').fill('ada@example.com');
  78  |   await page.getByLabel('Password').fill('lovelace');
  79  |   await page.getByRole('button', { name: 'Sign in' }).click();
  80  |   // Check the dashboard greeting
  81  |   // Manual: Check the dashboard greeting (expected: "Welcome, Ada" is shown in a large heading)
  82  | });
  83  |
  84  | test.fixme('Brand colours look right', { tag: ['@manual', '@visual'] }, async ({ page }) => {
  85  |   // TC-0007 · tags: manual, visual
  86  |   // Open the home page
  87  |   // Manual: Open the home page (expected: The header is indigo with white text)
  88  |   // Look at the primary buttons
  89  |   // Manual: Look at the primary buttons (expected: Buttons use the same indigo as the header)
  90  | });
  91  |
  92  | test('Delete an item through the confirmation dialog', { tag: ['@modals', '@smoke'] }, async ({ page }) => {
  93  |   // TC-0005 · tags: modals, smoke
  94  |   await page.goto('/modal.html');
  95  |   await page.getByRole('button', { name: 'Delete' }).nth(1).click();
  96  |   await expect(page.getByRole('dialog')).toBeVisible();
  97  |   await page.locator('#ok').click();
  98  |   await expect(page.getByRole('status')).toContainText('Beta deleted');
  99  |   await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(2);
  100 |   await page.getByRole('button', { name: 'Load data' }).click();
  101 |   await expect(page.getByTestId('loaded')).toHaveText('Loaded 42 records');
  102 | });
  103 |
  104 | test('Users table filters and sorts', { tag: ['@tables'] }, async ({ page }) => {
  105 |   // TC-0004 · tags: tables
  106 |   await page.goto('/table.html');
  107 |   await page.getByPlaceholder('Filter by name or role').fill('engineer');
  108 |   await expect(page.getByTestId('row-count')).toHaveText('Showing 3 of 10');
  109 |   await expect(page.locator('tbody tr')).toHaveCount(3);
  110 |   await page.getByRole('columnheader', { name: 'Age' }).click();
  111 |   await expect(page.getByRole('columnheader', { name: 'Age' })).toHaveAttribute('aria-sort', 'ascending');
  112 |   await expect(page.locator('tbody tr').nth(0)).toContainText('Ada Lovelace');
  113 | });
  114 |
```
