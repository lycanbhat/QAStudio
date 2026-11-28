import { create } from 'zustand';

interface VarsDialogStore {
  open: boolean;
}
export const useVarsDialog = create<VarsDialogStore>(() => ({ open: false }));

/** Show the variables / environments / secrets dialog. */
export function openVariables(): void {
  useVarsDialog.setState({ open: true });
}
