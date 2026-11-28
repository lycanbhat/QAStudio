import { convertFileSrc } from '@tauri-apps/api/core';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useEvidence } from './store';

export function VideoPlayerDialog() {
  const target = useEvidence((s) => s.videoViewer);
  const close = () => useEvidence.getState().openVideo(null);

  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-4xl">
        <DialogTitle className="truncate">Video · {target?.title}</DialogTitle>
        {target && (
          <>
            <video
              controls
              autoPlay
              src={convertFileSrc(target.path)}
              className="max-h-[70vh] w-full rounded border bg-black"
            />
            <p className="truncate font-mono text-[11px] text-muted-foreground">{target.path}</p>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
