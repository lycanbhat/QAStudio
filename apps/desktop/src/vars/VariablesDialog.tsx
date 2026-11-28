import { useEffect, useState } from 'react';
import { KeyRound, Plus, Trash2 } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { commands, errorMessage } from '@/ipc';
import type { VariablesInfo_Serialize as VariablesInfo } from '@/ipc/bindings';
import { useWorkspace } from '@/stores/workspace';
import { useApp } from '@/stores/app';
import { log } from '@/run/actions';
import { cn } from '@/lib/utils';
import { useVarsDialog } from './store';

type Pairs = [string, string][];

interface EnvDraft {
  name: string;
  /** Name when loaded (secrets are keyed by environment name). */
  original: string | null;
  baseUrl: string;
  variables: Pairs;
  secrets: { name: string; isSet: boolean; value: string; clear: boolean }[];
}

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

function toPairs(r: Record<string, string>): Pairs {
  return Object.entries(r).sort(([a], [b]) => a.localeCompare(b));
}
function fromPairs(p: Pairs): Record<string, string> {
  return Object.fromEntries(p.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v]));
}

function PairsEditor({
  pairs,
  onChange,
  testId,
}: {
  pairs: Pairs;
  onChange: (p: Pairs) => void;
  testId: string;
}) {
  return (
    <div className="space-y-1" data-testid={testId}>
      {pairs.map(([k, v], i) => (
        <div key={i} className="flex gap-1">
          <Input
            className={cn('h-7 w-44 font-mono text-xs', k && !NAME_RE.test(k) && 'border-red-500')}
            placeholder="name"
            value={k}
            onChange={(e) => onChange(pairs.map((p, j) => (j === i ? [e.target.value, p[1]] : p)))}
          />
          <Input
            className="h-7 flex-1 font-mono text-xs"
            placeholder="value (may use {{other}} or {{$fake.email}})"
            value={v}
            onChange={(e) => onChange(pairs.map((p, j) => (j === i ? [p[0], e.target.value] : p)))}
          />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Remove variable"
            onClick={() => onChange(pairs.filter((_, j) => j !== i))}
          >
            <Trash2 />
          </Button>
        </div>
      ))}
      <Button variant="ghost" size="xs" onClick={() => onChange([...pairs, ['', '']])}>
        <Plus /> Add variable
      </Button>
    </div>
  );
}

/**
 * Global (this machine), project and per-environment variables, plus secrets.
 * Secret values go straight to the OS keychain and are never shown again.
 */
export function VariablesDialog() {
  const open = useVarsDialog((s) => s.open);
  const [global, setGlobal] = useState<Pairs>([]);
  const [project, setProject] = useState<Pairs>([]);
  const [envs, setEnvs] = useState<EnvDraft[]>([]);
  const [generators, setGenerators] = useState<string[]>([]);
  const [tab, setTab] = useState<string>('project');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = (v: VariablesInfo) => {
    setGlobal(toPairs(v.global));
    setProject(toPairs(v.project));
    setGenerators(v.generators);
    setEnvs(
      v.environments.map((e) => ({
        name: e.name,
        original: e.name,
        baseUrl: e.baseUrl ?? '',
        variables: toPairs(e.variables),
        secrets: e.secrets.map((s) => ({ name: s.name, isSet: s.isSet, value: '', clear: false })),
      })),
    );
  };

  useEffect(() => {
    if (!open) return;
    void commands
      .variablesInfo()
      .then((v) => {
        setError(null);
        load(v);
      })
      .catch((e: unknown) => setError(errorMessage(e)));
  }, [open]);

  const close = () => useVarsDialog.setState({ open: false });
  const patchEnv = (i: number, p: Partial<EnvDraft>) =>
    setEnvs((es) => es.map((e, j) => (j === i ? { ...e, ...p } : e)));

  const validate = (): string | null => {
    const names = new Set<string>();
    for (const e of envs) {
      if (!NAME_RE.test(e.name))
        return `Environment name "${e.name}" is not valid (letters, digits, _ . -)`;
      if (names.has(e.name)) return `Environment "${e.name}" is defined twice`;
      names.add(e.name);
      for (const s of e.secrets)
        if (!NAME_RE.test(s.name)) return `Secret name "${s.name}" in ${e.name} is not valid`;
    }
    for (const [k] of [...global, ...project, ...envs.flatMap((e) => e.variables)]) {
      if (k && !NAME_RE.test(k)) return `Variable name "${k}" is not valid`;
    }
    return null;
  };

  const save = async () => {
    const problem = validate();
    if (problem) return setError(problem);
    setSaving(true);
    setError(null);
    try {
      await commands.variablesSave(
        fromPairs(global),
        fromPairs(project),
        envs.map((e) => ({
          name: e.name,
          baseUrl: e.baseUrl.trim() || null,
          variables: fromPairs(e.variables),
          secrets: e.secrets.map((s) => s.name),
        })),
      );
      for (const e of envs) {
        for (const s of e.secrets) {
          if (s.value) await commands.secretSet(e.name, s.name, s.value);
          else if (s.clear) await commands.secretSet(e.name, s.name, null);
          else if (s.isSet && e.original && e.original !== e.name) {
            log(
              'warn',
              `Secret ${s.name} was stored for "${e.original}"; set it again for "${e.name}"`,
            );
          }
        }
      }
      const v = await commands.variablesInfo();
      useWorkspace.setState({ vars: v });
      const env = useApp.getState().environment;
      if (env && !v.environments.some((x) => x.name === env))
        useApp.getState().setEnvironment(null);
      log('info', 'Saved variables and environments');
      close();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const envIndex = tab.startsWith('env:') ? Number(tab.slice(4)) : -1;
  const env = envIndex >= 0 ? envs[envIndex] : undefined;
  const tabBtn = (key: string, label: string) => (
    <button
      key={key}
      className={cn(
        'w-full truncate rounded px-2 py-1 text-left text-xs hover:bg-accent',
        tab === key && 'bg-accent font-medium',
      )}
      onClick={() => setTab(key)}
    >
      {label}
    </button>
  );

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-4xl">
        <DialogTitle>Variables and environments</DialogTitle>
        <div className="flex h-[55vh] gap-3">
          <nav className="w-44 shrink-0 space-y-0.5 border-r pr-2">
            {tabBtn('project', 'Project')}
            {tabBtn('global', 'This machine')}
            <p className="px-2 pt-3 pb-1 text-[11px] font-medium text-muted-foreground uppercase">
              Environments
            </p>
            {envs.map((e, i) => tabBtn(`env:${i}`, e.name || '(unnamed)'))}
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                setEnvs((es) => [
                  ...es,
                  {
                    name: `env${es.length + 1}`,
                    original: null,
                    baseUrl: '',
                    variables: [],
                    secrets: [],
                  },
                ]);
                setTab(`env:${envs.length}`);
              }}
            >
              <Plus /> Add environment
            </Button>
          </nav>
          <div className="min-w-0 flex-1 space-y-3 overflow-auto pr-1 text-xs">
            {tab === 'project' && (
              <>
                <p className="text-muted-foreground">
                  Saved in qastudio.yaml and shared with the team. Tests can override them under{' '}
                  <code>variables:</code>.
                </p>
                <PairsEditor pairs={project} onChange={setProject} testId="vars-project" />
              </>
            )}
            {tab === 'global' && (
              <>
                <p className="text-muted-foreground">
                  Stored on this machine only, for every project. Project and environment values win
                  over these.
                </p>
                <PairsEditor pairs={global} onChange={setGlobal} testId="vars-global" />
              </>
            )}
            {env && (
              <>
                <div className="flex items-end gap-2">
                  <label className="block">
                    Name
                    <Input
                      className="h-8 w-48"
                      value={env.name}
                      onChange={(e) => patchEnv(envIndex, { name: e.target.value })}
                    />
                  </label>
                  <label className="block flex-1">
                    Base URL (relative <code>navigate</code> URLs resolve against it)
                    <Input
                      className="h-8"
                      placeholder="https://staging.example.com"
                      value={env.baseUrl}
                      onChange={(e) => patchEnv(envIndex, { baseUrl: e.target.value })}
                    />
                  </label>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Delete environment"
                    onClick={() => {
                      setEnvs((es) => es.filter((_, j) => j !== envIndex));
                      setTab('project');
                    }}
                  >
                    <Trash2 />
                  </Button>
                </div>
                <div>
                  <p className="mb-1 font-medium">Variables</p>
                  <PairsEditor
                    pairs={env.variables}
                    onChange={(p) => patchEnv(envIndex, { variables: p })}
                    testId="vars-env"
                  />
                </div>
                <div>
                  <p className="mb-1 font-medium">Secrets</p>
                  <p className="mb-1 text-muted-foreground">
                    Only the names are saved in the project. Values live in the OS keychain and are
                    masked in logs and reports.
                  </p>
                  {env.secrets.map((s, i) => (
                    <div key={i} className="mb-1 flex items-center gap-1">
                      <KeyRound className="size-3.5 text-muted-foreground" />
                      <Input
                        className="h-7 w-44 font-mono text-xs"
                        placeholder="name"
                        value={s.name}
                        onChange={(e) =>
                          patchEnv(envIndex, {
                            secrets: env.secrets.map((x, j) =>
                              j === i ? { ...x, name: e.target.value } : x,
                            ),
                          })
                        }
                      />
                      <Input
                        className="h-7 flex-1 text-xs"
                        type="password"
                        autoComplete="off"
                        placeholder={
                          s.clear
                            ? 'will be cleared'
                            : s.isSet
                              ? '•••••• (stored, type to replace)'
                              : 'not set'
                        }
                        value={s.value}
                        onChange={(e) =>
                          patchEnv(envIndex, {
                            secrets: env.secrets.map((x, j) =>
                              j === i ? { ...x, value: e.target.value, clear: false } : x,
                            ),
                          })
                        }
                      />
                      {s.isSet && (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() =>
                            patchEnv(envIndex, {
                              secrets: env.secrets.map((x, j) =>
                                j === i ? { ...x, value: '', clear: true } : x,
                              ),
                            })
                          }
                        >
                          Clear
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Remove secret"
                        onClick={() =>
                          patchEnv(envIndex, { secrets: env.secrets.filter((_, j) => j !== i) })
                        }
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  ))}
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() =>
                      patchEnv(envIndex, {
                        secrets: [
                          ...env.secrets,
                          { name: '', isSet: false, value: '', clear: false },
                        ],
                      })
                    }
                  >
                    <Plus /> Add secret
                  </Button>
                </div>
              </>
            )}
            <details className="text-muted-foreground">
              <summary className="cursor-pointer">Built-in generators</summary>
              <p className="mt-1 font-mono text-[11px] leading-5">
                {generators.map((g) => `{{${g}}}`).join('  ')}
              </p>
            </details>
          </div>
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={close}>
            Cancel
          </Button>
          <Button size="sm" disabled={saving} onClick={() => void save()} data-testid="vars-save">
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
