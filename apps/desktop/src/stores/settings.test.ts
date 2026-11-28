import { describe, expect, it } from 'vitest';
import { applyTheme, buildDiagnosticsText, useSettings } from './settings';

describe('settings & diagnostics', () => {
  it('switches themes and builds structured diagnostics text', () => {
    const s = useSettings.getState();
    s.setTheme('dark');
    expect(useSettings.getState().theme).toBe('dark');
    s.setAutosave(false);
    expect(useSettings.getState().autosave).toBe(false);

    applyTheme('light');
    const text = buildDiagnosticsText();
    const parsed = JSON.parse(text) as { capturedAt: string; browser: string };
    expect(parsed.capturedAt).toBeTruthy();
    expect(parsed.browser).toBe('chromium');
  });
});
