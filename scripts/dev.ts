/**
 * `pnpm dev`: serve the demo app on :4400 and run the desktop app in dev mode.
 */
import { spawn } from 'node:child_process';
import { startDemoServer } from '../demo-app/server.ts';

const demo = await startDemoServer(4400).catch((e: unknown) => {
  console.warn(
    `demo app not started (${e instanceof Error ? e.message : String(e)}); is port 4400 in use?`,
  );
  return null;
});
if (demo) console.log(`demo app at ${demo.url}`);

const tauri = spawn('pnpm', ['--filter', '@qastudio/desktop', 'tauri', 'dev'], {
  stdio: 'inherit',
});
const stop = () => {
  tauri.kill('SIGTERM');
  demo?.server.close();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
tauri.on('exit', (code) => {
  demo?.server.close();
  process.exit(code ?? 0);
});
