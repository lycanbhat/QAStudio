import { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { commands, errorMessage } from '@/ipc';
import type { TestRailDto_Deserialize } from '@/ipc/bindings';

const EMPTY: TestRailDto_Deserialize = {
  url: '',
  username: '',
  projectId: 0,
  suiteId: null,
  sectionId: null,
  hasKey: false,
  apiKey: null,
};

const num = (s: string) => {
  const n = Number(s.replace(/^[A-Za-z]+/, ''));
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** TestRail connection settings (Integrations dialog). */
export function TestRailSettings() {
  const [cfg, setCfg] = useState<TestRailDto_Deserialize>(EMPTY);
  const [key, setKey] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    void commands
      .testrailGet()
      .then((c) => c && setCfg(c))
      .catch(() => undefined);
  }, []);

  const save = async () => {
    setMsg(null);
    try {
      const r = await commands.testrailSave({ ...cfg, apiKey: key || null });
      if (r) setCfg(r);
      setKey('');
      setMsg({ ok: true, text: 'Saved. The API key is in your keychain, not in the project.' });
    } catch (e) {
      setMsg({ ok: false, text: errorMessage(e) });
    }
  };

  const field = (
    label: string,
    value: string,
    onChange: (v: string) => void,
    placeholder: string,
    type = 'text',
  ) => (
    <label className="block">
      <span className="mb-0.5 block text-[11px] text-muted-foreground">{label}</span>
      <Input
        className="h-7"
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );

  return (
    <div className="space-y-2.5 rounded border p-3" data-testid="testrail-settings">
      <div className="font-medium">TestRail</div>
      <p className="text-muted-foreground">
        Send test cases to TestRail (steps and expected results), and run results to a new TestRail
        run with failure screenshots. Find the ids in TestRail&apos;s URLs: project{' '}
        <code>…/projects/overview/3</code>, suite <code>suites/view/4</code>, section in the
        suite&apos;s sections. The API key is under <b>My Settings → API Keys</b>.
      </p>
      <div className="grid gap-2 md:grid-cols-2">
        {field(
          'Address',
          cfg.url,
          (url) => setCfg({ ...cfg, url }),
          'https://yourcompany.testrail.io',
        )}
        {field(
          'Login email',
          cfg.username,
          (username) => setCfg({ ...cfg, username }),
          'qa@company.com',
        )}
        {field(
          `API key${cfg.hasKey ? ' (saved; type to replace)' : ''}`,
          key,
          setKey,
          cfg.hasKey ? '••••••••' : 'Paste the API key',
          'password',
        )}
        {field(
          'Project id',
          cfg.projectId ? String(cfg.projectId) : '',
          (v) => setCfg({ ...cfg, projectId: num(v) ?? 0 }),
          'e.g. 3',
        )}
        {field(
          'Suite id (if the project has several)',
          cfg.suiteId ? String(cfg.suiteId) : '',
          (v) => setCfg({ ...cfg, suiteId: num(v) }),
          'e.g. 4',
        )}
        {field(
          'Section id for new test cases',
          cfg.sectionId ? String(cfg.sectionId) : '',
          (v) => setCfg({ ...cfg, sectionId: num(v) }),
          'e.g. 12',
        )}
      </div>
      <div className="flex items-center gap-2">
        <Button size="xs" onClick={() => void save()}>
          <Save /> Save TestRail settings
        </Button>
        {msg && <span className={msg.ok ? 'text-emerald-600' : 'text-red-600'}>{msg.text}</span>}
      </div>
      <p className="text-muted-foreground">
        Then: right-click tests → <b>Send to TestRail</b>, and in <b>Runs</b> click <b>TR</b> to
        send a run&apos;s results.
      </p>
    </div>
  );
}
