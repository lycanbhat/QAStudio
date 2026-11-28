import { useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { FolderOpen } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { errorMessage } from '@/ipc';
import { useWorkspace } from '@/stores/workspace';
import { createProject, saveProjectSettings } from './actions';
import { useProjectDialog } from './store';

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? '';

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-muted-foreground">{hint}</span>}
    </label>
  );
}

/** Body is keyed by the dialog's mode/path so each opening starts from fresh values. */
function ProjectForm({
  mode,
  initialPath,
}: {
  mode: 'create' | 'edit';
  initialPath: string | null;
}) {
  const project = useWorkspace((s) => s.project);
  const editing = mode === 'edit';
  const [path, setPath] = useState(initialPath ?? '');
  const [name, setName] = useState(
    editing ? (project?.name ?? '') : initialPath ? baseName(initialPath) : '',
  );
  const [baseUrl, setBaseUrl] = useState(
    editing ? (project?.baseUrl ?? '') : 'http://localhost:3000',
  );
  const [command, setCommand] = useState(editing ? (project?.webServerCommand ?? '') : '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const close = () => useProjectDialog.setState({ mode: null, path: null });

  const browse = async () => {
    const dir = await openDialog({
      directory: true,
      title: 'Choose the folder of your app (or an empty folder)',
    });
    if (typeof dir !== 'string') return;
    setPath(dir);
    if (!name.trim()) setName(baseName(dir));
  };

  const submit = async () => {
    setError(null);
    if (!editing && !path.trim()) return setError('Choose a folder for the project.');
    if (!name.trim()) return setError('Give the project a name.');
    if (command.trim() && !baseUrl.trim()) {
      return setError('Set the app URL so QA Studio knows when your app is up.');
    }
    setSaving(true);
    try {
      const url = baseUrl.trim() || null;
      const cmd = command.trim() || null;
      if (editing) await saveProjectSettings(name, url, cmd);
      else await createProject(path, name, url, cmd);
      close();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {!editing && (
        <Field
          label="Folder"
          hint="Usually your app's own repository. QA Studio adds qastudio.yaml and a tests/ folder to it."
        >
          <div className="flex gap-2">
            <Input
              className="h-8 flex-1 font-mono text-xs"
              value={path}
              onChange={(e) => setPath(e.target.value)}
            />
            <Button size="sm" variant="outline" onClick={() => void browse()}>
              <FolderOpen /> Browse…
            </Button>
          </div>
        </Field>
      )}
      <Field label="Project name">
        <Input className="h-8" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field
        label="App URL"
        hint="Where your app runs. Relative URLs in tests (e.g. /login) start from here."
      >
        <Input
          className="h-8 font-mono text-xs"
          placeholder="http://localhost:3000"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
        />
      </Field>
      <Field
        label="Start command (optional)"
        hint="Runs in the project folder, like in your terminal. QA Studio shows its output in the Server tab, waits until the URL answers, and starts it automatically before runs. Leave empty if you start the app yourself."
      >
        <Input
          className="h-8 font-mono text-xs"
          placeholder="npm run dev"
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          data-testid="project-command"
        />
      </Field>
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={close}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={saving}
          onClick={() => void submit()}
          data-testid="project-save"
        >
          {editing ? 'Save' : 'Create project'}
        </Button>
      </div>
    </div>
  );
}

/** New project / project settings: folder, name, app URL and start command. */
export function ProjectDialog() {
  const mode = useProjectDialog((s) => s.mode);
  const path = useProjectDialog((s) => s.path);
  return (
    <Dialog
      open={mode !== null}
      onOpenChange={(o) => !o && useProjectDialog.setState({ mode: null, path: null })}
    >
      <DialogContent className="max-w-lg">
        <DialogTitle>{mode === 'edit' ? 'Project settings' : 'New project'}</DialogTitle>
        {mode && <ProjectForm key={`${mode}:${path ?? ''}`} mode={mode} initialPath={path} />}
      </DialogContent>
    </Dialog>
  );
}
