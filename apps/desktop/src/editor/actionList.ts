import type { StepAction } from '@qastudio/protocol';

/** Step actions grouped for pickers and menus. */
export const ACTIONS: { value: StepAction; label: string; group: string }[] = [
  { value: 'navigate', label: 'Navigate', group: 'Page' },
  { value: 'goBack', label: 'Go back', group: 'Page' },
  { value: 'goForward', label: 'Go forward', group: 'Page' },
  { value: 'reload', label: 'Reload', group: 'Page' },
  { value: 'click', label: 'Click', group: 'Mouse' },
  { value: 'dblclick', label: 'Double-click', group: 'Mouse' },
  { value: 'rightClick', label: 'Right-click', group: 'Mouse' },
  { value: 'hover', label: 'Hover', group: 'Mouse' },
  { value: 'scroll', label: 'Scroll', group: 'Mouse' },
  { value: 'fill', label: 'Fill', group: 'Keyboard & forms' },
  { value: 'type', label: 'Type (key by key)', group: 'Keyboard & forms' },
  { value: 'press', label: 'Press key', group: 'Keyboard & forms' },
  { value: 'selectOption', label: 'Select option', group: 'Keyboard & forms' },
  { value: 'check', label: 'Check', group: 'Keyboard & forms' },
  { value: 'uncheck', label: 'Uncheck', group: 'Keyboard & forms' },
  { value: 'assert', label: 'Assert', group: 'Verify' },
  { value: 'wait', label: 'Wait (ms)', group: 'Wait' },
  { value: 'waitFor', label: 'Wait for element', group: 'Wait' },
  { value: 'waitForUrl', label: 'Wait for URL', group: 'Wait' },
  { value: 'waitForLoadState', label: 'Wait for load state', group: 'Wait' },
  { value: 'evaluate', label: 'Run JavaScript', group: 'Advanced' },
  { value: 'playwright', label: 'Run Playwright code', group: 'Advanced' },
  { value: 'manual', label: 'Manual step', group: 'Advanced' },
];
