import { useEffect } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { save as saveDialog } from '@tauri-apps/plugin-dialog';
import { Button } from '@/components/ui/button';
import { commands, errorMessage } from '@/ipc';
import { log, openRun, refreshRuns } from '@/run/actions';
import { formatDuration } from '@/run/runModel';
import { StatusIcon } from '@/run/StatusIcon';
import { useWorkspace } from '@/stores/workspace';
import { cn } from '@/lib/utils';
import { openTestDoc } from '@/manage/testDocStore';
import { sendRunToTestRail } from '@/manage/testrail';

export function RunsView() {
  const runs = useWorkspace((s) => s.runs);
  const project = useWorkspace((s) => s.project);
  const shown = useWorkspace((s) => s.run?.runId);

  useEffect(() => {
    if (project) void refreshRuns();
  }, [project]);

  if (!project)
    return (
      <p className="p-3 text-sm text-muted-foreground">Open a project to see its run history.</p>
    );
  return (
    <div className="relative h-full overflow-auto">
      <Button
        variant="ghost"
        size="icon-sm"
        className="absolute top-1 right-3 z-10"
        aria-label="Refresh runs"
        onClick={() => void refreshRuns()}
      >
        <RefreshCw />
      </Button>
      {runs.length === 0 ? (
        <p className="p-3 text-sm text-muted-foreground">No runs yet.</p>
      ) : (
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-background text-left text-muted-foreground">
            <tr>
              <th className="py-1.5 pr-2 pl-3 font-normal">Run</th>
              <th className="px-2 font-normal">Results</th>
              <th className="px-2 font-normal">Browser</th>
              <th className="px-2 font-normal">Started</th>
              <th className="px-2 text-right font-normal">Duration</th>
              <th className="px-2 pr-10 text-right font-normal">Reports</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr
                key={r.id}
                onClick={() => void openRun(r.id)}
                className={cn(
                  'cursor-pointer border-t hover:bg-accent/50',
                  shown === r.id && 'bg-accent',
                )}
              >
                <td className="py-1.5 pr-2 pl-3">
                  <span className="flex items-center gap-2">
                    <StatusIcon status={r.status} />
                    <span className="truncate">{r.name}</span>
                  </span>
                </td>
                <td className="px-2 whitespace-nowrap">
                  <span className="text-emerald-600 dark:text-emerald-400">{r.passed}✓</span>{' '}
                  <span
                    className={
                      r.failed ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'
                    }
                  >
                    {r.failed}✗
                  </span>{' '}
                  <span className="text-muted-foreground">{r.skipped} skipped</span>
                </td>
                <td
                  className="px-2 text-muted-foreground"
                  title={[
                    `${r.browser}${r.browserVersion ? ` ${r.browserVersion}` : ''}`,
                    r.os,
                    r.timeZone,
                  ]
                    .filter(Boolean)
                    .join('\n')}
                >
                  {r.browser}
                  {r.browserVersion ? ` ${r.browserVersion.split('.')[0]}` : ''} {r.viewportWidth}×
                  {r.viewportHeight}
                </td>
                <td className="px-2 whitespace-nowrap text-muted-foreground">
                  {r.startedAt ? new Date(r.startedAt).toLocaleString() : ''}
                </td>
                <td className="px-2 text-right text-muted-foreground tabular-nums">
                  {formatDuration(r.durationMs)}
                </td>
                <td
                  className="px-2 pr-10 text-right whitespace-nowrap"
                  onClick={(e) => e.stopPropagation()}
                >
                  <Button
                    size="xs"
                    variant="ghost"
                    className="h-6 px-1.5 text-[10px]"
                    title="Test case document (Word, PDF, Excel) with every step's result"
                    onClick={() => openTestDoc({ ids: [], runId: r.id, runName: r.name })}
                  >
                    DOC
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    className="h-6 px-1.5 text-[10px]"
                    title="Send this run's results to TestRail"
                    onClick={() => void sendRunToTestRail(r.id)}
                  >
                    TR
                  </Button>
                  {(['html', 'pdf', 'junit'] as const).map((fmt) => (
                    <Button
                      key={fmt}
                      size="xs"
                      variant="ghost"
                      className="h-6 px-1.5 text-[10px] uppercase"
                      title={`Export ${fmt.toUpperCase()} report`}
                      onClick={async () => {
                        const ext = fmt === 'junit' ? 'xml' : fmt;
                        const path = await saveDialog({
                          title: `Export ${fmt.toUpperCase()} report`,
                          defaultPath: `${r.name.replace(/\s+/g, '-').toLowerCase()}.${ext}`,
                          filters: [{ name: fmt.toUpperCase(), extensions: [ext] }],
                        });
                        if (!path) return;
                        try {
                          await commands.reportExport(r.id, fmt, path);
                          log('info', `Exported ${fmt.toUpperCase()} report to ${path}`);
                        } catch (err) {
                          log('error', `Export failed: ${errorMessage(err)}`);
                        }
                      }}
                    >
                      <Download className="size-3" /> {fmt}
                    </Button>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
