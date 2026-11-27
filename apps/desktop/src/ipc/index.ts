export { commands, events } from './bindings';
export type * from './bindings';
export { subscribeFrames } from './frames';

/** False when the UI runs in a plain browser (e.g. `pnpm dev:web`). */
export const inTauri = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export function errorMessage(e: unknown): string {
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object' && 'message' in e)
    return String((e as { message: unknown }).message);
  return String(e);
}
