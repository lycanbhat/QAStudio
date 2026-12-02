/** HTML -> PDF with headless Chromium (used for test case documents). */
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { chromium } from 'playwright-core';

export async function printPdf(html: string, path: string, landscape: boolean): Promise<void> {
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (e) {
    throw new Error(
      `PDF export needs Chromium. Install it in Settings → Browsers, then try again. (${String(e).split('\n')[0]})`,
      { cause: e },
    );
  }
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load', timeout: 60_000 });
    await mkdir(dirname(path), { recursive: true });
    await page.pdf({
      path,
      format: 'A4',
      landscape,
      printBackground: true,
      margin: { top: '14mm', bottom: '16mm', left: '12mm', right: '12mm' },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate:
        '<div style="font:9px sans-serif;color:#888;width:100%;text-align:center"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
  } finally {
    await browser.close();
  }
}
