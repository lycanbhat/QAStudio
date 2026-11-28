import type { BrowserContext, Request, Route } from 'playwright-core';
import type { MockRule } from '@qastudio/protocol';

const REGEX_RE = /^\/(.*)\/([a-z]*)$/s;

function compilePattern(pattern: string): (url: string) => boolean {
  const m = REGEX_RE.exec(pattern);
  if (m) {
    try {
      const re = new RegExp(m[1] ?? '', m[2] ?? '');
      return (url) => re.test(url);
    } catch {
      return (url) => url.includes(pattern);
    }
  }
  if (pattern.includes('*') || pattern.includes('?')) {
    let re = '^';
    for (let i = 0; i < pattern.length; i++) {
      const c = pattern[i] ?? '';
      if (c === '*') {
        if (pattern[i + 1] === '*') {
          re += '.*';
          i++;
        } else {
          re += '[^/]*';
        }
      } else if (c === '?') {
        re += '.';
      } else {
        re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      }
    }
    re += '$';
    const compiled = new RegExp(re);
    return (url) => compiled.test(url);
  }
  return (url) => url.includes(pattern);
}

interface CompiledRule {
  rule: MockRule;
  matchUrl: (url: string) => boolean;
  method?: string;
}

/** Intercepts requests on a BrowserContext and fulfills or aborts matching MockRules. */
export class MockRouter {
  private readonly context: BrowserContext;
  private rules: CompiledRule[] = [];
  private installed = false;
  private readonly mocked = new WeakSet<Request>();

  private readonly handler = async (route: Route): Promise<void> => {
    const req = route.request();
    const url = req.url();
    const method = req.method().toUpperCase();
    const found = this.rules.find((r) => (!r.method || r.method === method) && r.matchUrl(url));
    if (!found) {
      await route.fallback().catch(() => undefined);
      return;
    }
    this.mocked.add(req);
    const { rule } = found;
    if (rule.delayMs && rule.delayMs > 0) {
      await new Promise((r) => setTimeout(r, rule.delayMs));
    }
    try {
      if (rule.abort) {
        await route.abort();
      } else {
        await route.fulfill({
          status: rule.status ?? 200,
          ...(rule.headers ? { headers: rule.headers } : {}),
          ...(rule.contentType ? { contentType: rule.contentType } : {}),
          body: rule.body ?? '',
        });
      }
    } catch {
      // Context may close while a delayed response is waiting.
    }
  };

  constructor(context: BrowserContext) {
    this.context = context;
  }

  isMocked(req: Request): boolean {
    return this.mocked.has(req);
  }

  async setMocks(mocks: MockRule[]): Promise<void> {
    this.rules = mocks
      .filter((r) => r.enabled !== false && r.url.trim() !== '')
      .map((rule) => ({
        rule,
        matchUrl: compilePattern(rule.url.trim()),
        ...(rule.method?.trim() ? { method: rule.method.trim().toUpperCase() } : {}),
      }));
    if (this.rules.length > 0 && !this.installed) {
      this.installed = true;
      await this.context.route('**/*', this.handler);
    } else if (this.rules.length === 0 && this.installed) {
      this.installed = false;
      await this.context.unroute('**/*', this.handler).catch(() => undefined);
    }
  }
}
