import { create } from 'zustand';

interface Request {
  path: string;
  title: string;
  /** Header `x-step-index` for the upload (manual run attachments). */
  stepIndex: number | null;
  resolve: (savedPath: string | null) => void;
}

interface AnnotatorStore {
  request: Request | null;
  close(saved: string | null): void;
}

export const useAnnotator = create<AnnotatorStore>((set, get) => ({
  request: null,
  close: (saved) => {
    get().request?.resolve(saved);
    set({ request: null });
  },
}));

/** Open the annotator on an image; resolves with the saved file path (or null if cancelled). */
export function annotate(
  path: string,
  title: string,
  stepIndex: number | null = null,
): Promise<string | null> {
  return new Promise((resolve) => {
    useAnnotator.getState().request?.resolve(null);
    useAnnotator.setState({ request: { path, title, stepIndex, resolve } });
  });
}
