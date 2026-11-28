import { commands, errorMessage } from '@/ipc';
import { log, openProject } from '@/run/actions';
import { useApp } from '@/stores/app';
import { useWorkspace } from '@/stores/workspace';
import { useWebServer } from './store';

/** True when the error says the folder has no qastudio.yaml yet. */
export function isNotAProject(e: unknown): boolean {
  return /is not a QA Studio project/i.test(errorMessage(e));
}

export async function createProject(
  path: string,
  name: string,
  baseUrl: string | null,
  command: string | null,
): Promise<void> {
  const p = await commands.projectCreate(path, name, baseUrl, command);
  log('info', `Created project ${p.name} in ${p.root}`);
  await openProject(p.root);
}

export async function saveProjectSettings(
  name: string,
  baseUrl: string | null,
  command: string | null,
): Promise<void> {
  const p = await commands.projectSettingsSave(name, baseUrl, command);
  useWorkspace.getState().setProject(p);
  log('info', 'Saved project settings');
}

export async function refreshWebServer(): Promise<void> {
  const s = await commands.webServerStatus().catch(() => null);
  if (s) useWebServer.setState({ state: s.state, url: s.url, log: s.log });
}

/** Open (or navigate) the live preview at a URL. */
export async function showInPreview(url: string): Promise<void> {
  const app = useApp.getState();
  try {
    if (app.preview.status === 'open') {
      await commands.previewNavigate(url);
    } else {
      app.patchPreview({ status: 'opening', url, message: null });
      const info = await commands.previewOpen({
        url,
        browser: app.browser,
        viewport: app.viewport,
        headed: false,
        emulation: app.emulation,
      });
      useApp.getState().patchPreview({ status: 'open', browserVersion: info.browserVersion, url });
    }
  } catch (e) {
    useApp.getState().patchPreview({ status: 'error', message: errorMessage(e) });
  }
}

/** Start the project's app (its start command), then show it in the preview. */
export async function startWebServer(): Promise<void> {
  useWebServer.setState({ busy: true });
  useWorkspace.getState().setBottomTab('server');
  try {
    const s = await commands.webServerStart();
    useWebServer.setState({ state: s.state, url: s.url });
    if (s.url) await showInPreview(s.url);
  } catch (e) {
    log('error', `Could not start the app: ${errorMessage(e)}`);
  } finally {
    useWebServer.setState({ busy: false });
  }
}

export async function stopWebServer(): Promise<void> {
  useWebServer.setState({ busy: true });
  try {
    const s = await commands.webServerStop();
    useWebServer.setState({ state: s.state, url: s.url });
  } finally {
    useWebServer.setState({ busy: false });
  }
}
