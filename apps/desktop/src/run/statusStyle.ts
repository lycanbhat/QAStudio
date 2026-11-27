/** Text colour per run/test/step status. */
export const STATUS_TEXT: Record<string, string> = {
  passed: 'text-emerald-600 dark:text-emerald-400',
  failed: 'text-red-600 dark:text-red-400',
  error: 'text-red-600 dark:text-red-400',
  running: 'text-sky-600 dark:text-sky-400',
  stopped: 'text-amber-600 dark:text-amber-400',
  interrupted: 'text-amber-600 dark:text-amber-400',
  skipped: 'text-muted-foreground',
  queued: 'text-muted-foreground',
  pending: 'text-muted-foreground/60',
};
