import { useEffect, useState } from 'react';
import { CalendarClock, Play, Plus, Save, Trash2 } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { commands, errorMessage } from '@/ipc';
import type { NotifyConfigDto, TestPlanDto } from '@/ipc/bindings';
import { useEvidence } from '@/evidence/store';
import { useWorkspace } from '@/stores/workspace';
import { log } from '@/run/actions';

function csvSplit(s: string): string[] {
  return s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
}

export function PlansDialog() {
  const open = useEvidence((s) => s.plansOpen);
  const close = () => useEvidence.getState().openPlans(false);
  const project = useWorkspace((s) => s.project);
  const [plans, setPlans] = useState<TestPlanDto[]>([]);
  const [notify, setNotify] = useState<NotifyConfigDto>({
    desktop: true,
    slackWebhook: null,
    teamsWebhook: null,
    onFailureOnly: false,
  });
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !project) return;
    let cancelled = false;
    void commands
      .integrationsGet()
      .then((res) => {
        if (cancelled) return;
        setPlans(res.plans);
        setNotify(res.notifications);
        setError(null);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errorMessage(e));
      });
    return () => {
      cancelled = true;
    };
  }, [open, project]);

  const addPlan = () => {
    const id = `plan-${Date.now().toString(36).slice(-4)}`;
    setPlans((ps) => [
      ...ps,
      {
        id,
        name: 'New Test Plan',
        testIds: [],
        folders: [],
        tags: [],
        env: null,
        browser: 'chromium',
        workers: 1,
        retries: 0,
        scheduleCron: null,
        scheduleEnabled: false,
        notify: null,
      },
    ]);
  };

  const saveAll = async () => {
    setError(null);
    setSavedMsg(null);
    try {
      await commands.plansSave(plans);
      const res = await commands.notificationsSave(notify);
      setPlans(res.plans);
      setNotify(res.notifications);
      setSavedMsg('Saved test plans and notifications to qastudio.yaml');
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const runNow = async (planId: string) => {
    setError(null);
    try {
      await commands.plansSave(plans);
      await commands.planRun(planId);
      close();
    } catch (e) {
      setError(errorMessage(e));
      log('error', errorMessage(e));
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setSavedMsg(null);
          setError(null);
          close();
        }
      }}
    >
      <DialogContent className="flex h-[85vh] max-w-4xl flex-col text-xs">
        <div className="flex items-center gap-2 pr-6">
          <CalendarClock className="size-4" />
          <DialogTitle>Test Plans, Scheduler & Notifications</DialogTitle>
          <div className="ml-auto flex gap-1.5">
            <Button size="xs" variant="outline" onClick={addPlan}>
              <Plus /> Add plan
            </Button>
            <Button size="xs" onClick={() => void saveAll()}>
              <Save /> Save all
            </Button>
          </div>
        </div>

        {error && <p className="rounded bg-red-500/10 p-2 text-red-600">{error}</p>}
        {savedMsg && <p className="rounded bg-emerald-500/10 p-2 text-emerald-700">{savedMsg}</p>}

        <div className="min-h-0 flex-1 space-y-4 overflow-auto pr-1">
          <section className="space-y-2">
            <h3 className="font-medium">Saved Test Plans</h3>
            {plans.length === 0 ? (
              <p className="text-muted-foreground">
                No plans yet. Create a plan to group suites/tags or run on a cron schedule while the
                app is open.
              </p>
            ) : (
              plans.map((p, i) => (
                <div key={p.id} className="space-y-2 rounded-md border p-3">
                  <div className="flex items-center gap-2">
                    <Input
                      className="h-7 max-w-xs font-medium"
                      value={p.name}
                      onChange={(e) =>
                        setPlans((ps) =>
                          ps.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                        )
                      }
                    />
                    <span className="font-mono text-[11px] text-muted-foreground">{p.id}</span>
                    <div className="ml-auto flex gap-1">
                      <Button size="xs" variant="outline" onClick={() => void runNow(p.id)}>
                        <Play /> Run plan
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        onClick={() => setPlans((ps) => ps.filter((_, j) => j !== i))}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  </div>
                  <div className="grid gap-2 md:grid-cols-3">
                    <label>
                      <span className="mb-0.5 block text-[11px] text-muted-foreground">
                        Test IDs (comma-separated, blank = all)
                      </span>
                      <Input
                        className="h-7 font-mono"
                        placeholder="TC-0001, TC-0002"
                        value={p.testIds.join(', ')}
                        onChange={(e) =>
                          setPlans((ps) =>
                            ps.map((x, j) =>
                              j === i ? { ...x, testIds: csvSplit(e.target.value) } : x,
                            ),
                          )
                        }
                      />
                    </label>
                    <label>
                      <span className="mb-0.5 block text-[11px] text-muted-foreground">
                        Folders (comma-separated)
                      </span>
                      <Input
                        className="h-7 font-mono"
                        placeholder="auth, forms"
                        value={p.folders.join(', ')}
                        onChange={(e) =>
                          setPlans((ps) =>
                            ps.map((x, j) =>
                              j === i ? { ...x, folders: csvSplit(e.target.value) } : x,
                            ),
                          )
                        }
                      />
                    </label>
                    <label>
                      <span className="mb-0.5 block text-[11px] text-muted-foreground">
                        Tags (comma-separated)
                      </span>
                      <Input
                        className="h-7 font-mono"
                        placeholder="smoke, critical"
                        value={p.tags.join(', ')}
                        onChange={(e) =>
                          setPlans((ps) =>
                            ps.map((x, j) =>
                              j === i ? { ...x, tags: csvSplit(e.target.value) } : x,
                            ),
                          )
                        }
                      />
                    </label>
                    <label>
                      <span className="mb-0.5 block text-[11px] text-muted-foreground">
                        Environment
                      </span>
                      <Input
                        className="h-7"
                        placeholder="qa"
                        value={p.env ?? ''}
                        onChange={(e) =>
                          setPlans((ps) =>
                            ps.map((x, j) => (j === i ? { ...x, env: e.target.value || null } : x)),
                          )
                        }
                      />
                    </label>
                    <label>
                      <span className="mb-0.5 block text-[11px] text-muted-foreground">
                        Browser / Workers / Retries
                      </span>
                      <div className="flex gap-1">
                        <select
                          className="h-7 rounded border bg-background px-1.5"
                          value={p.browser ?? 'chromium'}
                          onChange={(e) =>
                            setPlans((ps) =>
                              ps.map((x, j) =>
                                j === i ? { ...x, browser: e.target.value || null } : x,
                              ),
                            )
                          }
                        >
                          {['chromium', 'chrome', 'msedge', 'firefox', 'webkit'].map((b) => (
                            <option key={b}>{b}</option>
                          ))}
                        </select>
                        <Input
                          className="h-7 w-14"
                          type="number"
                          min={1}
                          max={8}
                          value={p.workers ?? 1}
                          onChange={(e) =>
                            setPlans((ps) =>
                              ps.map((x, j) =>
                                j === i ? { ...x, workers: Number(e.target.value) || 1 } : x,
                              ),
                            )
                          }
                        />
                        <Input
                          className="h-7 w-14"
                          type="number"
                          min={0}
                          max={5}
                          value={p.retries ?? 0}
                          onChange={(e) =>
                            setPlans((ps) =>
                              ps.map((x, j) =>
                                j === i ? { ...x, retries: Number(e.target.value) || 0 } : x,
                              ),
                            )
                          }
                        />
                      </div>
                    </label>
                    <div>
                      <span className="mb-0.5 block text-[11px] text-muted-foreground">
                        Cron schedule (5 fields, while app is open)
                      </span>
                      <div className="flex items-center gap-2">
                        <Input
                          className="h-7 font-mono"
                          placeholder="0 9 * * 1-5"
                          value={p.scheduleCron ?? ''}
                          onChange={(e) =>
                            setPlans((ps) =>
                              ps.map((x, j) =>
                                j === i ? { ...x, scheduleCron: e.target.value || null } : x,
                              ),
                            )
                          }
                        />
                        <label className="flex shrink-0 items-center gap-1">
                          <input
                            type="checkbox"
                            checked={p.scheduleEnabled}
                            onChange={(e) =>
                              setPlans((ps) =>
                                ps.map((x, j) =>
                                  j === i ? { ...x, scheduleEnabled: e.target.checked } : x,
                                ),
                              )
                            }
                          />
                          Active
                        </label>
                      </div>
                    </div>
                  </div>
                </div>
              ))
            )}
          </section>

          <section className="space-y-2 rounded-md border p-3">
            <h3 className="font-medium">Completion Notifications</h3>
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={notify.desktop}
                  onChange={(e) => setNotify((n) => ({ ...n, desktop: e.target.checked }))}
                />
                Desktop notification when run completes
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={notify.onFailureOnly}
                  onChange={(e) => setNotify((n) => ({ ...n, onFailureOnly: e.target.checked }))}
                />
                Only notify on failures
              </label>
            </div>
            <div className="grid gap-2 md:grid-cols-2">
              <label>
                <span className="mb-0.5 block text-[11px] text-muted-foreground">
                  Slack incoming webhook URL
                </span>
                <Input
                  className="h-7 font-mono"
                  placeholder="https://hooks.slack.com/services/..."
                  value={notify.slackWebhook ?? ''}
                  onChange={(e) =>
                    setNotify((n) => ({ ...n, slackWebhook: e.target.value || null }))
                  }
                />
              </label>
              <label>
                <span className="mb-0.5 block text-[11px] text-muted-foreground">
                  Microsoft Teams webhook URL
                </span>
                <Input
                  className="h-7 font-mono"
                  placeholder="https://outlook.office.com/webhook/..."
                  value={notify.teamsWebhook ?? ''}
                  onChange={(e) =>
                    setNotify((n) => ({ ...n, teamsWebhook: e.target.value || null }))
                  }
                />
              </label>
            </div>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
