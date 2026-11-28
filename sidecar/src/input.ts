import type { CDPSession, Page } from 'playwright-core';
import type { HostNotificationParams } from '@qastudio/protocol';
import { errMessage, type Logger } from './logger.ts';

type MouseParams = HostNotificationParams<'input.mouse'>;
type KeyParams = HostNotificationParams<'input.key'>;

const CDP_MOUSE_TYPE = {
  move: 'mouseMoved',
  down: 'mousePressed',
  up: 'mouseReleased',
  wheel: 'mouseWheel',
} as const;

/** Keys that never produce input and that Playwright does not know; drop silently. */
const IGNORED_KEYS = new Set(['Dead', 'Unidentified', 'Process', 'Compose']);

/**
 * Serialises input for one page so events apply in order, and coalesces runs of
 * mouse moves into the newest one. Mouse goes through CDP for exact control;
 * keyboard goes through Playwright, which maps keys to the right key codes/text.
 */
export class InputQueue {
  private readonly cdp: CDPSession | null;
  private readonly page: Page;
  private readonly log: Logger;
  private tail: Promise<void> = Promise.resolve();
  private openMove: { params: MouseParams } | null = null;

  constructor(cdp: CDPSession | null, page: Page, log: Logger) {
    this.cdp = cdp;
    this.page = page;
    this.log = log;
  }

  /** Resolves when everything queued so far has been applied (used by tests). */
  idle(): Promise<void> {
    return this.tail;
  }

  mouse(p: MouseParams): void {
    if (p.type === 'move') {
      if (this.openMove) {
        this.openMove.params = p;
        return;
      }
      const box = { params: p };
      this.openMove = box;
      this.enqueue(() => {
        if (this.openMove === box) this.openMove = null;
        return this.dispatchMouse(box.params);
      });
      return;
    }
    this.openMove = null;
    this.enqueue(() => this.dispatchMouse(p));
  }

  key(p: KeyParams): void {
    this.openMove = null;
    this.enqueue(() => this.dispatchKey(p));
  }

  insertText(text: string): void {
    this.openMove = null;
    this.enqueue(() => this.page.keyboard.insertText(text));
  }

  private enqueue(task: () => Promise<unknown>): void {
    this.tail = this.tail.then(task).then(
      () => undefined,
      (e: unknown) => this.log.warn(`input failed: ${errMessage(e)}`),
    );
  }

  private async dispatchMouse(p: MouseParams): Promise<void> {
    if (!this.cdp) return this.dispatchMousePlaywright(p);
    const pressOrRelease = p.type === 'down' || p.type === 'up';
    await this.cdp.send('Input.dispatchMouseEvent', {
      type: CDP_MOUSE_TYPE[p.type],
      x: p.x,
      y: p.y,
      button: p.button ?? 'none',
      buttons: p.buttons ?? 0,
      clickCount: p.clickCount ?? (pressOrRelease ? 1 : 0),
      modifiers: p.modifiers ?? 0,
      ...(p.type === 'wheel' ? { deltaX: p.deltaX ?? 0, deltaY: p.deltaY ?? 0 } : {}),
    });
  }

  /** Firefox / WebKit: no CDP, use Playwright's mouse. */
  private async dispatchMousePlaywright(p: MouseParams): Promise<void> {
    const m = this.page.mouse;
    const button = p.button === 'right' ? 'right' : p.button === 'middle' ? 'middle' : 'left';
    switch (p.type) {
      case 'move':
        return m.move(p.x, p.y);
      case 'down':
        await m.move(p.x, p.y);
        return m.down({ button, clickCount: p.clickCount ?? 1 });
      case 'up':
        await m.move(p.x, p.y);
        return m.up({ button, clickCount: p.clickCount ?? 1 });
      case 'wheel':
        await m.move(p.x, p.y);
        return m.wheel(p.deltaX ?? 0, p.deltaY ?? 0);
    }
  }

  private async dispatchKey(p: KeyParams): Promise<void> {
    if (IGNORED_KEYS.has(p.key)) return;
    try {
      if (p.type === 'down') await this.page.keyboard.down(p.key);
      else await this.page.keyboard.up(p.key);
    } catch (e) {
      // Characters outside Playwright's US layout (é, ß, emoji…): insert as text.
      if (/Unknown key/i.test(errMessage(e)) && [...p.key].length === 1) {
        if (p.type === 'down') await this.page.keyboard.insertText(p.key);
        return;
      }
      throw e;
    }
  }
}
