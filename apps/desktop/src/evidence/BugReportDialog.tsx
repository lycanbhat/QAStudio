import { useEffect, useState } from 'react';
import { Bug, ExternalLink, Save, Send } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { commands, errorMessage } from '@/ipc';
import type { BugDraftDto, IssueTrackerDto, LinkedBugRecord } from '@/ipc/bindings';
import { useEvidence } from './store';
import { TestRailSettings } from './TestRailSettings';

export function BugReportDialog() {
  const target = useEvidence((s) => s.bugReportTarget);
  const integrationsOpen = useEvidence((s) => s.integrationsOpen);
  const open = !!target || integrationsOpen;
  const close = () => {
    useEvidence.getState().openBugReport(null);
    useEvidence.getState().openIntegrations(false);
  };

  const [tab, setTab] = useState<'report' | 'settings'>('report');
  const [draft, setDraft] = useState<BugDraftDto | null>(null);
  const [tracker, setTracker] = useState<IssueTrackerDto>({
    kind: 'jira',
    url: 'https://your-domain.atlassian.net',
    projectKey: 'QA',
    username: '',
    issueType: 'Bug',
    secretName: 'issue_tracker_token',
    hasToken: false,
  });
  const [tokenInput, setTokenInput] = useState('');
  const [bugs, setBugs] = useState<LinkedBugRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<LinkedBugRecord | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void Promise.all([
      commands.integrationsGet(),
      commands.bugsList(target ? target.runId : null),
      target
        ? commands.bugDraftBuild(target.runId, target.testResultId, target.stepIndex)
        : Promise.resolve(null),
    ])
      .then(([integ, list, d]) => {
        if (cancelled) return;
        if (integ.tracker) setTracker(integ.tracker);
        setBugs(list);
        if (d) {
          setDraft(d);
          setTab('report');
        } else {
          setTab('settings');
        }
        setError(null);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errorMessage(e));
      });
    return () => {
      cancelled = true;
    };
  }, [open, target]);

  const submitBug = async () => {
    if (!target || !draft) return;
    setBusy(true);
    setError(null);
    try {
      const rec = await commands.bugReportSubmit(
        target.runId,
        target.testResultId,
        target.stepIndex,
        draft,
      );
      setCreated(rec);
      setBugs((b) => [rec, ...b]);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const saveSettings = async () => {
    setBusy(true);
    setError(null);
    setSavedMsg(null);
    try {
      const res = await commands.trackerSave({
        kind: tracker.kind,
        url: tracker.url,
        projectKey: tracker.projectKey,
        username: tracker.username,
        issueType: tracker.issueType,
        secretName: tracker.secretName,
        token: tokenInput || null,
      });
      if (res.tracker) setTracker(res.tracker);
      setTokenInput('');
      setSavedMsg('Saved tracker configuration and keychain token.');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setCreated(null);
          setSavedMsg(null);
          setError(null);
          close();
        }
      }}
    >
      <DialogContent className="flex h-[85vh] max-w-4xl flex-col text-xs">
        <div className="flex items-center gap-2 pr-6">
          <Bug className="size-4" />
          <DialogTitle>Bug Reporting & Issue Tracker Integrations</DialogTitle>
          <div className="ml-auto flex gap-1">
            {target && (
              <Button
                size="xs"
                variant={tab === 'report' ? 'secondary' : 'ghost'}
                onClick={() => setTab('report')}
              >
                Report bug
              </Button>
            )}
            <Button
              size="xs"
              variant={tab === 'settings' ? 'secondary' : 'ghost'}
              onClick={() => setTab('settings')}
            >
              Integrations: trackers, TestRail ({bugs.length} bugs)
            </Button>
          </div>
        </div>

        {error && <p className="rounded bg-red-500/10 p-2 text-red-600">{error}</p>}
        {savedMsg && <p className="rounded bg-emerald-500/10 p-2 text-emerald-700">{savedMsg}</p>}
        {created && (
          <div className="flex items-center gap-2 rounded border border-emerald-500/40 bg-emerald-500/10 p-2 text-emerald-700 dark:text-emerald-300">
            <span>Created {created.tracker} issue:</span>
            <a
              href={created.issueUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-mono font-semibold underline"
            >
              {created.issueKey} <ExternalLink className="size-3" />
            </a>
          </div>
        )}

        {tab === 'report' && draft && (
          <div className="min-h-0 flex-1 space-y-2.5 overflow-auto pr-1">
            <label className="block">
              <span className="mb-0.5 block text-[11px] text-muted-foreground">
                Summary / Title
              </span>
              <Input
                className="h-8"
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              />
            </label>
            <div className="grid gap-2 md:grid-cols-2">
              <label>
                <span className="mb-0.5 block text-[11px] text-muted-foreground">Environment</span>
                <Input
                  className="h-7"
                  value={draft.environment}
                  onChange={(e) => setDraft({ ...draft, environment: e.target.value })}
                />
              </label>
              <label>
                <span className="mb-0.5 block text-[11px] text-muted-foreground">Browser</span>
                <Input
                  className="h-7"
                  value={draft.browser}
                  onChange={(e) => setDraft({ ...draft, browser: e.target.value })}
                />
              </label>
            </div>
            <label className="block">
              <span className="mb-0.5 block text-[11px] text-muted-foreground">
                Steps to reproduce (one per line)
              </span>
              <textarea
                className="h-24 w-full rounded border bg-background p-2 font-mono text-[11px]"
                value={draft.stepsToReproduce.join('\n')}
                onChange={(e) =>
                  setDraft({ ...draft, stepsToReproduce: e.target.value.split('\n') })
                }
              />
            </label>
            <div className="grid gap-2 md:grid-cols-2">
              <label>
                <span className="mb-0.5 block text-[11px] text-muted-foreground">Expected</span>
                <Input
                  className="h-7 font-mono"
                  value={draft.expected ?? ''}
                  onChange={(e) => setDraft({ ...draft, expected: e.target.value || null })}
                />
              </label>
              <label>
                <span className="mb-0.5 block text-[11px] text-muted-foreground">Actual</span>
                <Input
                  className="h-7 font-mono"
                  value={draft.actual ?? ''}
                  onChange={(e) => setDraft({ ...draft, actual: e.target.value || null })}
                />
              </label>
            </div>
            {draft.consoleLogs.length > 0 && (
              <div>
                <span className="mb-0.5 block text-[11px] text-muted-foreground">
                  Console & page errors ({draft.consoleLogs.length})
                </span>
                <pre className="max-h-24 overflow-auto rounded border bg-muted/40 p-2 font-mono text-[11px]">
                  {draft.consoleLogs.join('\n')}
                </pre>
              </div>
            )}
            {draft.attachmentPaths.length > 0 && (
              <div className="text-[11px] text-muted-foreground">
                Attachments ({draft.attachmentPaths.length}):{' '}
                <span className="font-mono">{draft.attachmentPaths.join(', ')}</span>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button size="sm" variant="outline" onClick={() => setTab('settings')}>
                Configure tracker ({tracker.kind})
              </Button>
              <Button size="sm" disabled={busy} onClick={() => void submitBug()}>
                <Send /> {busy ? 'Filing issue…' : `Report to ${tracker.kind}`}
              </Button>
            </div>
          </div>
        )}

        {tab === 'settings' && (
          <div className="min-h-0 flex-1 space-y-4 overflow-auto pr-1">
            <div className="space-y-2 rounded-md border p-3">
              <div className="flex items-center gap-2 font-medium">
                Issue tracker backend
                {tracker.hasToken && (
                  <Badge variant="outline" className="border-emerald-500/40 text-emerald-600">
                    Token in Keychain
                  </Badge>
                )}
              </div>
              <div className="grid gap-2 md:grid-cols-2">
                <label>
                  <span className="mb-0.5 block text-[11px] text-muted-foreground">Tracker</span>
                  <select
                    className="h-8 w-full rounded border bg-background px-2"
                    value={tracker.kind}
                    onChange={(e) => setTracker({ ...tracker, kind: e.target.value })}
                  >
                    <option value="jira">Jira</option>
                    <option value="github">GitHub Issues</option>
                    <option value="azureDevOps">Azure DevOps</option>
                    <option value="linear">Linear</option>
                  </select>
                </label>
                <label>
                  <span className="mb-0.5 block text-[11px] text-muted-foreground">Base URL</span>
                  <Input
                    className="h-8 font-mono"
                    placeholder="https://company.atlassian.net"
                    value={tracker.url}
                    onChange={(e) => setTracker({ ...tracker, url: e.target.value })}
                  />
                </label>
                <label>
                  <span className="mb-0.5 block text-[11px] text-muted-foreground">
                    {tracker.kind === 'github'
                      ? 'Repository (owner/repo)'
                      : tracker.kind === 'linear'
                        ? 'Team ID'
                        : 'Project key'}
                  </span>
                  <Input
                    className="h-8 font-mono"
                    value={tracker.projectKey}
                    onChange={(e) => setTracker({ ...tracker, projectKey: e.target.value })}
                  />
                </label>
                <label>
                  <span className="mb-0.5 block text-[11px] text-muted-foreground">
                    Account email (Jira) / Issue type
                  </span>
                  <div className="flex gap-1">
                    <Input
                      className="h-8"
                      placeholder="qa@company.com"
                      value={tracker.username ?? ''}
                      onChange={(e) => setTracker({ ...tracker, username: e.target.value || null })}
                    />
                    <Input
                      className="h-8 w-24"
                      placeholder="Bug"
                      value={tracker.issueType ?? ''}
                      onChange={(e) =>
                        setTracker({ ...tracker, issueType: e.target.value || null })
                      }
                    />
                  </div>
                </label>
                <label className="md:col-span-2">
                  <span className="mb-0.5 block text-[11px] text-muted-foreground">
                    API token / PAT (stored in OS Keychain; leave blank to keep existing)
                  </span>
                  <Input
                    className="h-8 font-mono"
                    type="password"
                    placeholder={
                      tracker.hasToken ? '•••••••• (saved in keychain)' : 'Paste API token'
                    }
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                  />
                </label>
              </div>
              <div className="flex justify-end">
                <Button size="xs" disabled={busy} onClick={() => void saveSettings()}>
                  <Save /> Save integration
                </Button>
              </div>
            </div>

            <TestRailSettings />

            <div className="rounded-md border p-3">
              <div className="mb-2 font-medium">Linked bugs ({bugs.length})</div>
              {bugs.length === 0 ? (
                <p className="text-muted-foreground">No bugs reported yet.</p>
              ) : (
                <ul className="space-y-1.5">
                  {bugs.map((b) => (
                    <li
                      key={b.id}
                      className="flex items-center gap-2 border-t pt-1.5 first:border-0"
                    >
                      <Badge variant="outline">{b.tracker}</Badge>
                      <a
                        href={b.issueUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-sky-600 hover:underline"
                      >
                        {b.issueKey}
                      </a>
                      <span className="truncate">{b.title}</span>
                      <span className="ml-auto font-mono text-[11px] text-muted-foreground">
                        {b.testId}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
