import { useEffect, useRef } from 'react';
import { Circle, ExternalLink, Play, Settings2, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useWorkspace } from '@/stores/workspace';
import { cn } from '@/lib/utils';
import { showInPreview, startWebServer, stopWebServer } from './actions';
import { openProjectSettings, SERVER_STATE, useWebServer } from './store';

/** Server tab: start/stop the app under test and see its terminal output. */
export function ServerView() {
  const project = useWorkspace((s) => s.project);
  const { state, url, log, busy } = useWebServer();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [log.length]);

  if (!project) return <p className="p-3 text-sm text-muted-foreground">Open a project first.</p>;
  const command = project.webServerCommand;
  const up = state === 'running' || state === 'external';
  const target = url ?? project.baseUrl;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-1.5 text-xs">
        <Circle className={cn('size-2.5 fill-current', SERVER_STATE[state].dot)} />
        <span className="font-medium">{SERVER_STATE[state].label}</span>
        {command ? (
          <code className="truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
            {command}
          </code>
        ) : (
          <span className="text-muted-foreground">No start command set</span>
        )}
        {target && (
          <span className="truncate font-mono text-[11px] text-muted-foreground">→ {target}</span>
        )}
        <div className="ml-auto flex gap-1">
          {command && !up && (
            <Button
              size="xs"
              disabled={busy || state === 'starting'}
              onClick={() => void startWebServer()}
            >
              <Play /> Start app
            </Button>
          )}
          {state === 'running' || state === 'starting' ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void stopWebServer()}
            >
              <Square /> Stop
            </Button>
          ) : null}
          {up && target && (
            <Button size="xs" variant="outline" onClick={() => void showInPreview(target)}>
              <ExternalLink /> Open in preview
            </Button>
          )}
          <Button size="xs" variant="ghost" onClick={openProjectSettings}>
            <Settings2 /> {command ? 'Edit' : 'Set start command'}
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-muted/30 p-2 font-mono text-[11px] leading-4 whitespace-pre-wrap">
        {log.length === 0 ? (
          <p className="font-sans text-xs text-muted-foreground">
            {command
              ? 'Start the app to see its output here, as in a terminal.'
              : 'Set a start command (e.g. npm run dev) and QA Studio will run your app for you, or start it yourself in a terminal and open its URL in the preview.'}
          </p>
        ) : (
          log.map((l, i) => <div key={i}>{l || ' '}</div>)
        )}
        <div ref={end} />
      </div>
    </div>
  );
}
