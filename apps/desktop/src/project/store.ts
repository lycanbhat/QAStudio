import { create } from 'zustand';
import type { WebServerState } from '@/ipc/bindings';

interface ProjectDialogStore {
  /** `create`: new project in a folder; `edit`: settings of the open project. */
  mode: 'create' | 'edit' | null;
  /** Folder to create the project in (prefilled when opening a plain folder). */
  path: string | null;
}
export const useProjectDialog = create<ProjectDialogStore>(() => ({ mode: null, path: null }));

export function openNewProject(path: string | null = null): void {
  useProjectDialog.setState({ mode: 'create', path });
}
export function openProjectSettings(): void {
  useProjectDialog.setState({ mode: 'edit', path: null });
}

interface WebServerStore {
  state: WebServerState;
  url: string | null;
  log: string[];
  busy: boolean;
}
export const useWebServer = create<WebServerStore>(() => ({
  state: 'stopped',
  url: null,
  log: [],
  busy: false,
}));

const MAX_LINES = 2000;
export function appendServerLine(line: string): void {
  useWebServer.setState((s) => ({
    log: s.log.length >= MAX_LINES ? [...s.log.slice(-MAX_LINES + 1), line] : [...s.log, line],
  }));
}

export const SERVER_STATE: Record<WebServerState, { label: string; dot: string }> = {
  stopped: { label: 'Stopped', dot: 'text-muted-foreground' },
  starting: { label: 'Starting…', dot: 'text-sky-500 animate-pulse' },
  running: { label: 'Running', dot: 'text-emerald-500' },
  external: { label: 'Already running (started outside QA Studio)', dot: 'text-emerald-500' },
  failed: { label: 'Failed', dot: 'text-red-500' },
};
