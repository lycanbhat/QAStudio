import type { LogLevel } from '@qastudio/protocol';
import type { Peer } from './peer.ts';

/** Logs to stderr (stdout is reserved for the ready handshake) and forwards to the host. */
export class Logger {
  private readonly peer: Peer | null;
  private readonly source: string;
  constructor(peer: Peer | null, source = 'sidecar') {
    this.peer = peer;
    this.source = source;
  }
  child(source: string): Logger {
    return new Logger(this.peer, source);
  }
  log(level: LogLevel, message: string): void {
    process.stderr.write(
      `[${new Date().toISOString()}] ${level.toUpperCase()} ${this.source}: ${message}\n`,
    );
    this.peer?.notify('log', { level, message, timestamp: Date.now(), source: this.source });
  }
  debug(m: string): void {
    this.log('debug', m);
  }
  info(m: string): void {
    this.log('info', m);
  }
  warn(m: string): void {
    this.log('warn', m);
  }
  error(m: string): void {
    this.log('error', m);
  }
}

export const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
