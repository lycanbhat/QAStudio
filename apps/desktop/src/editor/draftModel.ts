/** Pure helpers for editing a test draft (unit-tested). */
import { Value } from '@sinclair/typebox/value';
import {
  TestCase as TestCaseSchema,
  type Locator,
  type Step,
  type TestCase,
} from '@qastudio/protocol';

export const clone = <T>(v: T): T => structuredClone(v);

/** Deep equality for JSON-like values (key order independent). */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  if (ka.length !== kb.length) return false;
  return ka.every((k) =>
    same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

/** Remove empty optional fields so saved YAML stays tidy. */
export function tidy<T>(v: T): T {
  if (Array.isArray(v)) return v.map(tidy) as T;
  if (typeof v !== 'object' || v === null) return v;
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v)) {
    if (
      val === undefined ||
      val === '' ||
      (Array.isArray(val) && val.length === 0 && k !== 'steps')
    )
      continue;
    if (
      typeof val === 'object' &&
      val !== null &&
      !Array.isArray(val) &&
      Object.keys(tidy(val)).length === 0
    )
      continue;
    out[k] = tidy(val);
  }
  return out as T;
}

export function validate(t: TestCase): string[] {
  const errors = [...Value.Errors(TestCaseSchema, t)]
    .slice(0, 8)
    .map((e) => `${e.path || '/'}: ${e.message}`);
  const ids = new Map<string, number>();
  t.steps.forEach((s, i) => {
    const prev = ids.get(s.id);
    if (prev !== undefined) errors.push(`Steps ${prev + 1} and ${i + 1} share the id "${s.id}"`);
    ids.set(s.id, i);
  });
  if (!t.title.trim()) errors.push('Title is required');
  return errors;
}

/** A step id not used in the test: s1, s2, ... */
export function newStepId(t: TestCase, prefix = 's'): string {
  const used = new Set(t.steps.map((s) => s.id));
  let n = t.steps.length + 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

export function moveItem<T>(list: T[], from: number, to: number): T[] {
  const copy = list.slice();
  const [item] = copy.splice(from, 1);
  if (item === undefined) return list;
  copy.splice(Math.max(0, Math.min(to, copy.length)), 0, item);
  return copy;
}

/** Make absolute URLs under baseUrl relative ("/login.html"), as tests are written. */
export function relativize(url: string, baseUrl: string | null | undefined): string {
  if (!baseUrl) return url;
  try {
    const u = new URL(url);
    const b = new URL(baseUrl);
    if (u.origin !== b.origin) return url;
    const basePath = b.pathname.replace(/\/$/, '');
    if (!u.pathname.startsWith(basePath)) return url;
    return `${u.pathname.slice(basePath.length) || '/'}${u.search}${u.hash}`;
  } catch {
    return url;
  }
}

/**
 * Apply a recorded step: drop the last `replaceCount` recorded steps (typing
 * coalescing, double-click), then append. Only steps recorded in this session
 * (tracked by `recordedIds`) are ever replaced.
 */
export function applyRecorded(
  t: TestCase,
  step: Step,
  replaceCount: number,
  recordedIds: string[],
  baseUrl?: string | null,
): { test: TestCase; recordedIds: string[] } {
  let steps = t.steps.slice();
  let recorded = recordedIds.slice();
  for (let i = 0; i < replaceCount && recorded.length > 0; i++) {
    const id = recorded.pop();
    const last = steps[steps.length - 1];
    if (last && last.id === id) steps = steps.slice(0, -1);
  }
  const s = clone(step);
  if (s.action === 'navigate' && s.value) s.value = relativize(s.value, baseUrl);
  s.id = newStepId({ ...t, steps });
  steps.push(s);
  recorded = [...recorded, s.id];
  return { test: { ...t, steps }, recordedIds: recorded };
}

/** Target + fallbacks from ranked suggestions: up to 2 unique fallbacks of other kinds. */
export function targetFromSuggestions(
  locators: Locator[],
  chosen: Locator,
): { target: Locator; fallbacks?: Locator[] } {
  const fallbacks = locators
    .filter((l) => l !== chosen && l.nth === undefined && l.by !== chosen.by)
    .slice(0, 2);
  return fallbacks.length ? { target: chosen, fallbacks } : { target: chosen };
}

/** Drop undefined / '' / false entries (for optional fields edited in forms). */
export function compact<T extends object>(o: T, dropFalse = false): T {
  return Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && !(dropFalse && v === false)),
  ) as T;
}
