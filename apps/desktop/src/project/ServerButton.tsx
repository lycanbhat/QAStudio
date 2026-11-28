import { Circle, Loader2, Play, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useWorkspace } from '@/stores/workspace';
import { cn } from '@/lib/utils';
import { startWebServer, stopWebServer } from './actions';
import { openProjectSettings, SERVER_STATE, useWebServer } from './store';

/** Top-bar control for the app under test: start / stop it, or set its command. */
export function ServerButton() {
  const project = useWorkspace((s) => s.project);
  const state = useWebServer((s) => s.state);
  const busy = useWebServer((s) => s.busy);
  if (!project) return null;
  const command = project.webServerCommand;
  const showTab = () => useWorkspace.getState().setBottomTab('server');

  let label: string;
  let onClick: () => void;
  let icon;
  if (!command) {
    label = 'Set how to start your app';
    onClick = openProjectSettings;
    icon = <Play />;
  } else if (state === 'starting' || busy) {
    label = 'Starting your app… (output in the Server tab)';
    onClick = showTab;
    icon = <Loader2 className="animate-spin" />;
  } else if (state === 'running') {
    label = `Stop your app (${command})`;
    onClick = () => void stopWebServer();
    icon = <Square />;
  } else if (state === 'external') {
    label = 'Your app is already running (started outside QA Studio)';
    onClick = showTab;
    icon = <Circle className="fill-current text-emerald-500" />;
  } else {
    label = `Start your app: ${command}`;
    onClick = () => void startWebServer();
    icon = <Play />;
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="gap-1.5 text-xs"
          onClick={onClick}
          data-testid="server-button"
        >
          <Circle className={cn('size-2 fill-current', SERVER_STATE[state].dot)} />
          {icon}
          App
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
