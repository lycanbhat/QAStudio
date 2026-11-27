export const DEMO_URL = 'http://127.0.0.1:4400';

/** "example.com" -> "https://example.com"; keeps explicit schemes and localhost-ish hosts sensible. */
export function normalizeUrl(raw: string): string {
  const v = raw.trim();
  if (!v) return v;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v) || /^(about|data|blob):/i.test(v)) return v;
  if (/^(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(v)) return `http://${v}`;
  return `https://${v}`;
}
