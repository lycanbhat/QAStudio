import { create } from 'zustand';

/** What to put in the document: tests by id, or every test of one run. */
export interface DocRequest {
  ids: string[];
  runId?: string;
  runName?: string;
}

export const useTestDoc = create<{ req: DocRequest | null }>(() => ({ req: null }));

/** Open the "Test case document" dialog. */
export function openTestDoc(req: DocRequest): void {
  useTestDoc.setState({ req });
}
