/**
 * Sidecar entry point. Spawned by the Rust core.
 *
 * Environment:
 *   QASTUDIO_TOKEN        required; the host must send it in the x-qastudio-token header
 *   QASTUDIO_PORT         optional; default 0 (ephemeral)
 *   QASTUDIO_WATCH_STDIN  default "1"; exit when stdin closes (parent died)
 *
 * stdout carries exactly one line, the ready handshake: {"ready":true,"port":N,...}.
 * All logging goes to stderr.
 */
import { PROTOCOL_VERSION } from '@qastudio/protocol';
import { startServer } from './server.ts';
import { errMessage } from './logger.ts';

const token = process.env.QASTUDIO_TOKEN;
if (!token) {
  process.stderr.write('QASTUDIO_TOKEN is required\n');
  process.exit(2);
}

let shuttingDown = false;
async function shutdown(code: number): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  const force = setTimeout(() => process.exit(code), 5000);
  force.unref();
  try {
    await server.close();
  } catch (e) {
    process.stderr.write(`shutdown error: ${errMessage(e)}\n`);
  }
  process.exit(code);
}

const server = await startServer({
  token,
  port: Number(process.env.QASTUDIO_PORT ?? 0),
  onShutdown: () => void shutdown(0),
});

process.stdout.write(
  JSON.stringify({
    ready: true,
    port: server.port,
    pid: process.pid,
    protocolVersion: PROTOCOL_VERSION,
  }) + '\n',
);

if (process.env.QASTUDIO_WATCH_STDIN !== '0') {
  process.stdin.on('end', () => void shutdown(0));
  process.stdin.on('close', () => void shutdown(0));
  process.stdin.resume();
}
process.on('SIGTERM', () => void shutdown(0));
process.on('SIGINT', () => void shutdown(0));
process.on('unhandledRejection', (e) =>
  process.stderr.write(`unhandled rejection: ${errMessage(e)}\n`),
);
