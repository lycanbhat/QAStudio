/**
 * The real check for export: generate a spec for the whole demo project, run it
 * with Playwright Test against the demo site, and compare outcomes with QA Studio's.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { TestCase } from '@qastudio/protocol';
import { startDemoServer } from '@qastudio/demo-app';
import { toSpec } from '../src/index.ts';

const here = new URL('.', import.meta.url).pathname;
let demo: { server: Server; url: string };
let dir: string;

function walk(d: string): string[] {
  return readdirSync(d).flatMap((f) => {
    const p = join(d, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.test.yaml') ? [p] : [];
  });
}

/** Only files Git knows about, so local experiments in the sample don't change results. */
function tracked(dir: string): (p: string) => boolean {
  const r = spawnSync('git', ['-C', dir, 'ls-files', '-z', '.'], { encoding: 'utf8' });
  if (r.status !== 0) return () => true;
  const set = new Set(
    r.stdout
      .split('\0')
      .filter(Boolean)
      .map((f) => join(dir, f)),
  );
  return (p) => set.has(p);
}

beforeAll(async () => {
  demo = await startDemoServer();
  dir = mkdtempSync(join(here, '.tmp-'));
});
afterAll(() => {
  demo.server.close();
  rmSync(dir, { recursive: true, force: true });
});

it('exported spec runs green except the intentional failure', { timeout: 120_000 }, async () => {
  const dir0 = join(here, '../../../examples/demo-project/tests');
  const isTracked = tracked(dir0);
  const tests = walk(dir0)
    .filter(isTracked)
    .sort()
    .map((f) => parse(readFileSync(f, 'utf8')) as TestCase);
  writeFileSync(join(dir, 'demo.spec.ts'), toSpec(tests, { baseUrl: demo.url }));
  writeFileSync(
    join(dir, 'playwright.config.mjs'),
    `export default { testDir: '.', reporter: [['json', { outputFile: 'report.json' }]], use: { headless: true }, workers: 2 };\n`,
  );
  const bin = join(here, '../node_modules/.bin/playwright');
  // Async on purpose: the demo server lives in this process and must keep serving.
  const r = await new Promise<{ stdout: string; stderr: string }>((resolve) => {
    const child = spawn(bin, ['test', '-c', join(dir, 'playwright.config.mjs')], {
      cwd: dir,
      env: { ...process.env, CI: '1' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('close', () => resolve({ stdout, stderr }));
  });
  const report = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')) as {
    stats: { expected: number; unexpected: number; skipped: number };
    errors: unknown[];
  };
  expect(report.errors, r.stdout + r.stderr).toEqual([]);
  // TC-0006 fails on purpose, the manual test is test.fixme (skipped), TC-0010 runs per row.
  expect(report.stats).toMatchObject({ expected: 9, unexpected: 1, skipped: 1 }); // + hybrid (manual steps are comments)
});
