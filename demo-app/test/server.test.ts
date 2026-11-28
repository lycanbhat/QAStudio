import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { startDemoServer } from '../server.ts';

const entry = fileURLToPath(new URL('../server.ts', import.meta.url));

describe('demo server', () => {
  it('rejects (instead of crashing) when the port is taken', async () => {
    const first = await startDemoServer(0);
    const port = Number(new URL(first.url).port);
    try {
      await expect(startDemoServer(port)).rejects.toMatchObject({ code: 'EADDRINUSE' });
    } finally {
      first.server.close();
    }
  });

  it('exits when its parent closes stdin (QASTUDIO_WATCH_STDIN=1)', async () => {
    const child = spawn(process.execPath, [entry, '0'], {
      env: { ...process.env, QASTUDIO_WATCH_STDIN: '1' },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    // Wait until it is listening.
    await new Promise<void>((resolve) => child.stdout.once('data', () => resolve()));
    const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
    child.stdin.end(); // what the OS does when QA Studio exits, however it exits
    const code = await Promise.race([
      exited,
      new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 5000)),
    ]);
    if (code === 'timeout') child.kill();
    expect(code).toBe(0);
  });
});
