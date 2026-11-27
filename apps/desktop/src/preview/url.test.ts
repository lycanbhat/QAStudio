import { describe, expect, it } from 'vitest';
import { normalizeUrl } from './url.ts';

describe('normalizeUrl', () => {
  it('adds a sensible scheme', () => {
    expect(normalizeUrl('example.com')).toBe('https://example.com');
    expect(normalizeUrl('  localhost:3000/x ')).toBe('http://localhost:3000/x');
    expect(normalizeUrl('127.0.0.1:4400')).toBe('http://127.0.0.1:4400');
    expect(normalizeUrl('http://a.test')).toBe('http://a.test');
    expect(normalizeUrl('about:blank')).toBe('about:blank');
    expect(normalizeUrl('example.com:8080/a')).toBe('https://example.com:8080/a');
    expect(normalizeUrl('')).toBe('');
  });
});
