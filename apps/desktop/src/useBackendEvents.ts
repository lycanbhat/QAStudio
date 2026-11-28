import { useEffect } from 'react';
import { commands, events, inTauri } from '@/ipc';
import { useApp } from '@/stores/app';
import { useWorkspace } from '@/stores/workspace';
import { refreshRuns, restoreProject } from '@/run/actions';
import { useEditor } from '@/editor/store';
import { stopRecording } from '@/editor/actions';
import { usePicker } from '@/editor/picker';
import { useEvidence } from '@/evidence/store';
import type { Step } from '@qastudio/protocol';
import { appendServerLine, useWebServer } from '@/project/store';

let didInitialRestore = false;

/** Subscribe the store to backend events for the app's lifetime. */
export function useBackendEvents(): void {
  useEffect(() => {
    if (!inTauri()) return;
    const s = useApp.getState();
    const unlisteners = [
      events.webServerEvent.listen((e) => {
        useWebServer.setState({ state: e.payload.state });
        if (e.payload.line !== null) appendServerLine(e.payload.line);
      }),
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
      events.previewOpenedEvent.listen((e) =>
        s.patchPreview({ status: 'open', message: null, browserVersion: e.payload.browserVersion }),
      ),
      events.stepHighlightEvent.listen((e) =>
        useWorkspace.getState().setHighlight({
          stepIndex: e.payload.stepIndex,
          action: e.payload.action,
          rect: {
            x: e.payload.rect.x ?? 0,
            y: e.payload.rect.y ?? 0,
            width: e.payload.rect.width ?? 0,
            height: e.payload.rect.height ?? 0,
          },
          state: 'active',
        }),
      ),
      events.runProgressEvent.listen((e) => {
        const ws = useWorkspace.getState();
        ws.onRunEvent(e.payload);
        if (e.payload.type === 'runStarted') {
          useEvidence.getState().clearLive();
          useEvidence.getState().backToLive();
        }
        if (e.payload.type === 'runFinished') {
          void refreshRuns();
          const { passed, failed, skipped } = e.payload;
          s.addLog({
            level: failed ? 'warn' : 'info',
            message: `Run ${e.payload.status}: ${passed} passed, ${failed} failed, ${skipped} skipped`,
            timestamp: Date.now(),
            source: 'runner',
          });
          // Keep the last highlight visible briefly, then clear it.
          window.setTimeout(() => useWorkspace.getState().setHighlight(null), 1500);
        }
      }),
      events.planNotificationEvent.listen((e) => {
        s.addLog({
          level: e.payload.passed ? 'info' : 'warn',
          message: `${e.payload.title}: ${e.payload.body}`,
          timestamp: Date.now(),
          source: 'notify',
        });
        if (typeof Notification !== 'undefined') {
          if (Notification.permission === 'granted') {
            new Notification(e.payload.title, { body: e.payload.body });
          } else if (Notification.permission === 'default') {
            void Notification.requestPermission().then((perm) => {
              if (perm === 'granted') new Notification(e.payload.title, { body: e.payload.body });
            });
          }
        }
      }),
      events.recorderStepEvent.listen((e) => {
        const ed = useEditor.getState();
        if (!ed.recording) return;
        ed.applyRecorded(
          JSON.parse(e.payload.stepJson) as Step,
          e.payload.replaceCount,
          useWorkspace.getState().project?.baseUrl,
        );
      }),
      events.pageConsoleEvent.listen((e) => useEvidence.getState().onConsole(e.payload)),
      events.pageErrorEvent.listen((e) => useEvidence.getState().onError(e.payload)),
      events.networkItemEvent.listen((e) => useEvidence.getState().onNetwork(e.payload)),
      events.previewClosedEvent.listen(() => {
        usePicker.getState().cancel();
        if (useEditor.getState().recording) void stopRecording();
      }),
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
    if (!didInitialRestore) {
      didInitialRestore = true;
      void restoreProject();
    }
    return () => unlisteners.forEach((p) => void p.then((u) => u()));
  }, []);
}
