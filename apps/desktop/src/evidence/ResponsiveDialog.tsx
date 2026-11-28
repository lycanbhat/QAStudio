import { useState } from 'react';
import { MonitorSmartphone } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { commands, errorMessage } from '@/ipc';
import type { ResponsiveShotDto } from '@/ipc/bindings';
import { useEvidence } from './store';
import { useApp } from '@/stores/app';

interface Preset {
  name: string;
  width: number;
  height: number;
  enabled: boolean;
}

const DEFAULT_PRESETS: Preset[] = [
  { name: 'Mobile', width: 375, height: 667, enabled: true },
  { name: 'Tablet', width: 768, height: 1024, enabled: true },
  { name: 'Laptop', width: 1280, height: 800, enabled: true },
  { name: 'Desktop', width: 1440, height: 900, enabled: false },
];

export function ResponsiveDialog() {
  const open = useEvidence((s) => s.responsiveOpen);
  const previewOpen = useApp((s) => s.preview.status === 'open');
  const close = () => useEvidence.getState().openResponsive(false);
  const [presets, setPresets] = useState<Preset[]>(DEFAULT_PRESETS);
  const [fullPage, setFullPage] = useState(false);
  const [customW, setCustomW] = useState('414');
  const [customH, setCustomH] = useState('896');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shots, setShots] = useState<ResponsiveShotDto[]>([]);

  const capture = async () => {
    const viewports = presets
      .filter((p) => p.enabled)
      .map(({ name, width, height }) => ({ name, width, height }));
    if (!viewports.length) return;
    setBusy(true);
    setError(null);
    try {
      setShots(await commands.responsiveCapture(viewports, fullPage));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const addCustom = () => {
    const w = Math.max(200, Number(customW) || 414);
    const h = Math.max(200, Number(customH) || 896);
    setPresets((ps) => [...ps, { name: `${w}x${h}`, width: w, height: h, enabled: true }]);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="flex h-[85vh] max-w-6xl flex-col">
        <div className="flex flex-wrap items-center gap-2 pr-6">
          <DialogTitle>Responsive check</DialogTitle>
          <div className="ml-auto flex flex-wrap items-center gap-2 text-xs">
            {presets.map((p, i) => (
              <label key={`${p.name}-${i}`} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={p.enabled}
                  onChange={(e) =>
                    setPresets((ps) =>
                      ps.map((x, j) => (j === i ? { ...x, enabled: e.target.checked } : x)),
                    )
                  }
                />
                {p.name} ({p.width}×{p.height})
              </label>
            ))}
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={fullPage}
                onChange={(e) => setFullPage(e.target.checked)}
              />
              Full page
            </label>
            <Button size="sm" disabled={!previewOpen || busy} onClick={() => void capture()}>
              <MonitorSmartphone /> {busy ? 'Capturing…' : 'Capture all'}
            </Button>
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="text-muted-foreground">Custom viewport:</span>
          <Input
            className="h-7 w-20"
            type="number"
            value={customW}
            onChange={(e) => setCustomW(e.target.value)}
          />
          <span>×</span>
          <Input
            className="h-7 w-20"
            type="number"
            value={customH}
            onChange={(e) => setCustomH(e.target.value)}
          />
          <Button size="xs" variant="outline" onClick={addCustom}>
            Add
          </Button>
        </div>

        {error && <p className="text-xs text-red-600">{error}</p>}

        <div className="min-h-0 flex-1 overflow-auto">
          {shots.length === 0 ? (
            <p className="py-12 text-center text-xs text-muted-foreground">
              Select viewports and click Capture all to preview this page across screen sizes side
              by side.
            </p>
          ) : (
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {shots.map((s) => (
                <div key={`${s.name}-${s.width}x${s.height}`} className="rounded-md border p-2">
                  <div className="mb-1.5 flex items-center justify-between text-xs font-medium">
                    <span>{s.name}</span>
                    <span className="font-mono text-muted-foreground">
                      {s.width}×{s.height}
                    </span>
                  </div>
                  <img
                    src={s.dataUrl}
                    alt={`${s.name} (${s.width}x${s.height})`}
                    className="max-h-[55vh] w-full rounded border object-contain object-top"
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
