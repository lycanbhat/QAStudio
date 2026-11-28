import { useMemo } from 'react';
import { CheckCircle2, CircleDashed, CircleHelp, XCircle } from 'lucide-react';
import { coverage, type CoverageRow } from '@/layout/tree';
import { focusTest } from '@/run/actions';
import { StatusIcon } from '@/run/StatusIcon';
import { useWorkspace } from '@/stores/workspace';
import { cn } from '@/lib/utils';

const STATE: Record<
  CoverageRow['state'],
  { label: string; icon: typeof CheckCircle2; cls: string }
> = {
  uncovered: { label: 'No tests', icon: CircleHelp, cls: 'text-red-600 dark:text-red-400' },
  notRun: { label: 'Not run', icon: CircleDashed, cls: 'text-muted-foreground' },
  passing: { label: 'Passing', icon: CheckCircle2, cls: 'text-emerald-600 dark:text-emerald-400' },
  failing: { label: 'Failing', icon: XCircle, cls: 'text-red-600 dark:text-red-400' },
};

/** Requirement traceability: which requirements have tests, and how they did. */
export function CoverageView() {
  const project = useWorkspace((s) => s.project);
  const lastStatus = useWorkspace((s) => s.lastStatus);
  const rows = useMemo(
    () => (project ? coverage(project.tests, project.requirements, lastStatus) : []),
    [project, lastStatus],
  );
  if (!project)
    return (
      <p className="p-3 text-sm text-muted-foreground">
        Open a project to see requirement coverage.
      </p>
    );
  if (!rows.length) {
    return (
      <p className="p-3 text-sm text-muted-foreground">
        No requirements yet. Link tests in their Details (Requirements), or declare requirements in
        qastudio.yaml under <code>requirements:</code>.
      </p>
    );
  }
  const covered = rows.filter((r) => r.state !== 'uncovered').length;
  const pct = Math.round((covered / rows.length) * 100);
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b px-3 py-1.5 text-xs">
        <span className="font-medium">
          {covered}/{rows.length} requirements covered ({pct}%)
        </span>
        <div className="h-1.5 w-40 overflow-hidden rounded bg-muted">
          <div className="h-full bg-emerald-500" style={{ width: `${pct}%` }} />
        </div>
        <span className="text-muted-foreground">Results are from runs in this session.</span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-background text-left text-muted-foreground">
            <tr>
              <th className="py-1.5 pl-3 font-normal">Requirement</th>
              <th className="px-2 font-normal">State</th>
              <th className="px-2 font-normal">Tests</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const st = STATE[r.state];
              return (
                <tr key={r.id} className="border-t align-top">
                  <td className="py-1.5 pl-3">
                    <span className="font-mono">{r.id}</span>
                    {r.title && <span className="ml-2 text-muted-foreground">{r.title}</span>}
                  </td>
                  <td className="px-2 py-1.5 whitespace-nowrap">
                    <span className={cn('flex items-center gap-1', st.cls)}>
                      <st.icon className="size-3.5" /> {st.label}
                    </span>
                  </td>
                  <td className="px-2 py-1">
                    <div className="flex flex-wrap gap-1">
                      {r.tests.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          className="flex items-center gap-1 rounded border px-1.5 py-0.5 hover:bg-accent"
                          onClick={() =>
                            void focusTest(t.id).then(
                              (ok) => ok && useWorkspace.getState().select([t.id], t.id),
                            )
                          }
                          title={t.title}
                        >
                          {t.status ? <StatusIcon status={t.status} /> : null}
                          <span className="font-mono">{t.id}</span>
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
