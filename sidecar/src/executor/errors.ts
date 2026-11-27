import { errors } from 'playwright-core';
import type { StepError, StepErrorKind } from '@qastudio/protocol';

/** A step failure with a structured reason (becomes StepResult.error). */
export class StepFailure extends Error {
  readonly kind: StepErrorKind;
  readonly expected: string | undefined;
  readonly actual: string | undefined;
  constructor(
    kind: StepErrorKind,
    message: string,
    detail: { expected?: string; actual?: string } = {},
  ) {
    super(message);
    this.kind = kind;
    this.expected = detail.expected;
    this.actual = detail.actual;
  }
  toError(): StepError {
    return {
      kind: this.kind,
      message: this.message,
      ...(this.expected !== undefined ? { expected: this.expected } : {}),
      ...(this.actual !== undefined ? { actual: this.actual } : {}),
    };
  }
}

/** First line of a Playwright error, without the call log noise. */
export function shortMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  // eslint-disable-next-line no-control-regex
  const clean = msg.replace(/\u001b\[[0-9;]*m/g, '');
  const [head = ''] = clean.split('\n=====');
  const [first = ''] = head.split('\nCall log:');
  return first.trim();
}

/** Map an unknown error thrown while executing a step to a StepFailure. */
export function classify(e: unknown, fallback: StepErrorKind = 'internal'): StepFailure {
  if (e instanceof StepFailure) return e;
  const message = shortMessage(e);
  if (/strict mode violation/i.test(message)) return new StepFailure('ambiguous', message);
  if (e instanceof errors.TimeoutError) return new StepFailure('timeout', message);
  if (/net::ERR_|NS_ERROR_|Navigation failed|navigating to/i.test(message)) {
    return new StepFailure('navigation', message);
  }
  return new StepFailure(fallback, message);
}
