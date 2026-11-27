import { useEffect } from 'react';
import { commands, events, inTauri } from '@/ipc';
import { useApp } from '@/stores/app';

/** Subscribe the store to backend events for the app's lifetime. */
export function useBackendEvents(): void {
  useEffect(() => {
    if (!inTauri()) return;
    const s = useApp.getState();
    const unlisteners = [
      events.sidecarStatusEvent.listen((e) => {
        s.setSidecar(e.payload);
        if (e.payload.state === 'ready' && e.payload.restarts > 0) {
          s.addLog({
            level: 'info',
            message: `Engine restarted (${e.payload.restarts})`,
            timestamp: Date.now(),
            source: 'app',
          });
        }
        if (e.payload.message && e.payload.state !== 'ready') {
          s.addLog({
            level: 'warn',
            message: e.payload.message,
            timestamp: Date.now(),
            source: 'app',
          });
        }
      }),
      events.sidecarLogEvent.listen((e) =>
        s.addLog({
          level: e.payload.level,
          message: e.payload.message,
          timestamp: e.payload.timestamp ?? Date.now(),
          source: e.payload.source ?? null,
        }),
      ),
      events.previewNavigatedEvent.listen((e) =>
        s.patchPreview({
          url: e.payload.url,
          title: e.payload.title,
          canGoBack: e.payload.canGoBack,
          canGoForward: e.payload.canGoForward,
        }),
      ),
      events.previewLoadEvent.listen((e) =>
        s.patchPreview({ loading: e.payload.phase !== 'load' }),
      ),
      events.previewClosedEvent.listen((e) =>
        s.patchPreview({
          status: 'closed',
          loading: false,
          message: e.payload.reason,
          canGoBack: false,
          canGoForward: false,
        }),
      ),
    ];
    void commands.sidecarStatus().then((st) => useApp.getState().setSidecar(st as never));
    return () => unlisteners.forEach((p) => void p.then((u) => u()));
  }, []);
}
