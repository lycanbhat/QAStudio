import { create } from 'zustand';

interface HistoryStore {
  testId: string | null;
}
export const useHistory = create<HistoryStore>(() => ({ testId: null }));

/** Show the Git history dialog for a test. */
export function openHistory(testId: string): void {
  useHistory.setState({ testId });
}
