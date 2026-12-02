/**
 * Runs inside the page under test (installed with `addInitScript`). It must be
 * self-contained: no imports or closures, because it is serialised with toString().
 *
 * Provides `window.__qas`:
 *   - candidates(el): locator candidates with in-page match counts
 *   - at(x, y): the element at a viewport point (normalised to the interactive target)
 *   - describe(el): ElementInfo
 * and, for the recorder, capture-phase listeners that report user actions to the
 * `__qasRecord` binding.
 *
 * In-page counts approximate Playwright's matching; the sidecar re-validates with
 * real Playwright locators whenever the page is still there.
 */
export function qasPageScript(): void {
  type Loc = Record<string, unknown> & { by: string };
  interface Cand {
    locator: Loc;
    count: number;
    index: number;
    score: number;
  }
  const w = window as unknown as Record<string, unknown>;
  if (w.__qas) return;

  const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  const MAX_TEXT = 80;

  const INPUT_ROLES: Record<string, string> = {
    button: 'button',
    submit: 'button',
    reset: 'button',
    image: 'button',
    checkbox: 'checkbox',
    radio: 'radio',
    range: 'slider',
    number: 'spinbutton',
    search: 'searchbox',
    email: 'textbox',
    tel: 'textbox',
    text: 'textbox',
    url: 'textbox',
    '': 'textbox',
  };
  const TAG_ROLES: Record<string, string> = {
    BUTTON: 'button',
    TEXTAREA: 'textbox',
    OPTION: 'option',
    H1: 'heading',
    H2: 'heading',
    H3: 'heading',
    H4: 'heading',
    H5: 'heading',
    H6: 'heading',
    UL: 'list',
    OL: 'list',
    LI: 'listitem',
    NAV: 'navigation',
    MAIN: 'main',
    TABLE: 'table',
    TR: 'row',
    TD: 'cell',
    DIALOG: 'dialog',
    ARTICLE: 'article',
    ASIDE: 'complementary',
    PROGRESS: 'progressbar',
    FIELDSET: 'group',
  };
  /** Roles whose accessible name comes from their content. */
  const NAME_FROM_CONTENT = new Set([
    'button',
    'link',
    'heading',
    'cell',
    'columnheader',
    'rowheader',
    'option',
    'tab',
    'menuitem',
    'treeitem',
    'checkbox',
    'radio',
    'switch',
    'tooltip',
  ]);
  const INTERACTIVE =
    'button, a[href], input, select, textarea, summary, label, [role=button], [role=link], [role=checkbox], [role=radio], [role=tab], [role=menuitem], [role=option], [role=switch], [contenteditable=""], [contenteditable=true]';

  function roleOf(el: Element): string | null {
    const explicit = el.getAttribute('role')?.trim().split(/\s+/)[0];
    if (explicit) return explicit;
    const tag = el.tagName;
    if (tag === 'A') return el.hasAttribute('href') ? 'link' : null;
    if (tag === 'INPUT') {
      const input = el as HTMLInputElement;
      const type = (input.getAttribute('type') ?? '').toLowerCase();
      if (type === 'hidden' || type === 'password' || type === 'file') return null;
      if (input.hasAttribute('list') && (type === '' || type === 'text' || type === 'search'))
        return 'combobox';
      return INPUT_ROLES[type] ?? 'textbox';
    }
    if (tag === 'SELECT') {
      const s = el as HTMLSelectElement;
      return s.multiple || s.size > 1 ? 'listbox' : 'combobox';
    }
    if (tag === 'IMG') return el.getAttribute('alt') === '' ? 'presentation' : 'img';
    if (tag === 'TH') return el.getAttribute('scope') === 'row' ? 'rowheader' : 'columnheader';
    return TAG_ROLES[tag] ?? null;
  }

  function labelsText(el: Element): string {
    const labels = (el as HTMLInputElement).labels;
    return labels
      ? norm(
          Array.from(labels)
            .map((l) => (l as HTMLElement).innerText)
            .join(' '),
        )
      : '';
  }

  function nameOf(el: Element, role: string | null): string {
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = norm(
        by
          .split(/\s+/)
          .map((id) => (document.getElementById(id) as HTMLElement | null)?.innerText ?? '')
          .join(' '),
      );
      if (t) return t;
    }
    const aria = norm(el.getAttribute('aria-label'));
    if (aria) return aria;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
      const input = el as HTMLInputElement;
      const type = (input.type || '').toLowerCase();
      if (['button', 'submit', 'reset'].includes(type))
        return (
          norm(input.value) || (type === 'submit' ? 'Submit' : type === 'reset' ? 'Reset' : '')
        );
      const l = labelsText(el);
      if (l) return l;
      return norm(el.getAttribute('title')) || norm(el.getAttribute('placeholder'));
    }
    if (tag === 'IMG') return norm(el.getAttribute('alt')) || norm(el.getAttribute('title'));
    if (role && NAME_FROM_CONTENT.has(role)) {
      const t = norm((el as HTMLElement).innerText);
      if (t) return t;
    }
    if (tag === 'DIALOG' || role === 'dialog') {
      const h = el.querySelector('h1,h2,h3');
      if (h) return norm((h as HTMLElement).innerText);
    }
    return norm(el.getAttribute('title'));
  }

  function hidden(el: Element): boolean {
    if (el.closest('[aria-hidden="true"]')) return true;
    const e = el as HTMLElement & { checkVisibility?: () => boolean };
    return e.checkVisibility
      ? !e.checkVisibility()
      : e.offsetParent === null && e.tagName !== 'BODY';
  }

  const MAX_ELEMENTS = 20000;

  /** Open shadow roots in `root`, nested ones included. */
  function shadowRoots(root: Document | ShadowRoot): ShadowRoot[] {
    const out: ShadowRoot[] = [];
    const walk = (r: Document | ShadowRoot) => {
      for (const e of Array.from(r.querySelectorAll('*'))) {
        if (e.shadowRoot && out.length < 500) {
          out.push(e.shadowRoot);
          walk(e.shadowRoot);
        }
      }
    };
    walk(root);
    return out;
  }

  /** Every element on the page, including those in open shadow roots (like Playwright). */
  const all = (): Element[] => {
    const out = Array.from(document.querySelectorAll('body *'));
    for (const r of shadowRoots(document)) {
      if (out.length >= MAX_ELEMENTS) break;
      out.push(...Array.from(r.querySelectorAll('*')));
    }
    return out.slice(0, MAX_ELEMENTS);
  };

  /** querySelectorAll that also looks inside open shadow roots. */
  const queryAll = (selector: string): Element[] => [
    ...Array.from(document.querySelectorAll(selector)),
    ...shadowRoots(document).flatMap((r) => Array.from(r.querySelectorAll(selector))),
  ];

  const inShadow = (el: Element) => el.getRootNode() instanceof ShadowRoot;

  function match(name: string, want: string, exact: boolean): boolean {
    return exact ? name === want : name.toLowerCase().includes(want.toLowerCase());
  }

  /** Elements a locator matches, in document order (approximation of Playwright). */
  function resolve(l: Loc): Element[] {
    const exact = l.exact === true;
    const els = all();
    switch (l.by) {
      case 'role':
        return els.filter(
          (e) =>
            !hidden(e) &&
            roleOf(e) === l.role &&
            (l.name === undefined || match(nameOf(e, l.role as string), l.name as string, exact)),
        );
      case 'label':
        return els.filter((e) => {
          if (
            !/^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) &&
            !e.hasAttribute('aria-label') &&
            !e.hasAttribute('aria-labelledby')
          )
            return false;
          const names = [labelsText(e), norm(e.getAttribute('aria-label'))].filter(Boolean);
          return names.some((n) => match(n, l.text as string, exact));
        });
      case 'placeholder':
        return els.filter(
          (e) =>
            match(norm(e.getAttribute('placeholder')), l.text as string, exact) &&
            e.hasAttribute('placeholder'),
        );
      case 'altText':
        return els.filter(
          (e) =>
            e.hasAttribute('alt') && match(norm(e.getAttribute('alt')), l.text as string, exact),
        );
      case 'title':
        return els.filter(
          (e) =>
            e.hasAttribute('title') &&
            match(norm(e.getAttribute('title')), l.text as string, exact),
        );
      case 'testId':
        return queryAll(`[data-testid="${CSS.escape(l.testId as string)}"]`);
      case 'text': {
        const hits = els.filter(
          (e) => !hidden(e) && match(norm((e as HTMLElement).innerText), l.text as string, exact),
        );
        const set = new Set(hits);
        // Keep the innermost matches only.
        return hits.filter((e) => !Array.from(e.children).some((c) => set.has(c)));
      }
      case 'css':
        try {
          return queryAll(l.selector as string);
        } catch {
          return [];
        }
      case 'xpath': {
        const out: Element[] = [];
        try {
          const r = document.evaluate(
            l.selector as string,
            document,
            null,
            XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
            null,
          );
          for (let i = 0; i < r.snapshotLength; i++) {
            const n = r.snapshotItem(i);
            if (n instanceof Element) out.push(n);
          }
        } catch {
          /* invalid xpath */
        }
        return out;
      }
      default:
        return [];
    }
  }

  const GENERATED = /\d{4,}|[a-f0-9]{8,}|^(css|sc|jsx|emotion|svelte)-|__|:/i;
  const stableId = (id: string) => !!id && !GENERATED.test(id);

  function cssPath(el: Element): string {
    const parts: string[] = [];
    let node: Element | null = el;
    while (node && node !== document.body && parts.length < 6) {
      if (node.id && stableId(node.id)) {
        parts.unshift(`#${CSS.escape(node.id)}`);
        break;
      }
      const tag = node.tagName.toLowerCase();
      const parent: Element | null = node.parentElement;
      if (!parent) break;
      const tagName = node.tagName;
      const same = Array.from(parent.children).filter((c) => c.tagName === tagName);
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag);
      node = parent;
    }
    return parts.join(' > ');
  }

  function xpathOf(el: Element): string {
    const parts: string[] = [];
    let node: Element | null = el;
    while (node && node.nodeType === 1) {
      if (node.id && stableId(node.id)) {
        parts.unshift(`//*[@id="${node.id}"]`);
        return parts.join('/');
      }
      const parent: Element | null = node.parentElement;
      const tag = node.tagName.toLowerCase();
      if (!parent) {
        parts.unshift(`/${tag}`);
        break;
      }
      const tagName = node.tagName;
      const same = Array.from(parent.children).filter((c) => c.tagName === tagName);
      parts.unshift(same.length > 1 ? `${tag}[${same.indexOf(node) + 1}]` : tag);
      node = parent;
    }
    return parts.join('/').replace(/^\/html/, '/html');
  }

  function candidates(el: Element): Cand[] {
    const raw: { locator: Loc; score: number }[] = [];
    const add = (locator: Loc, score: number) => raw.push({ locator, score });
    const role = roleOf(el);
    const name = nameOf(el, role);
    const tag = el.tagName.toLowerCase();

    const testId = el.getAttribute('data-testid');
    if (testId) add({ by: 'testId', testId }, 100);
    if (role && name && name.length <= MAX_TEXT) {
      add({ by: 'role', role, name }, 90);
      add({ by: 'role', role, name, exact: true }, 88);
    }
    if (/^(input|select|textarea)$/.test(tag)) {
      const label = labelsText(el) || norm(el.getAttribute('aria-label'));
      if (label && label.length <= MAX_TEXT) {
        add({ by: 'label', text: label }, 86);
        add({ by: 'label', text: label, exact: true }, 84);
      }
      const ph = norm(el.getAttribute('placeholder'));
      if (ph) add({ by: 'placeholder', text: ph }, 80);
    }
    const alt = norm(el.getAttribute('alt'));
    if (alt) add({ by: 'altText', text: alt }, 75);
    const text = norm((el as HTMLElement).innerText);
    if (
      text &&
      text.length <= MAX_TEXT &&
      !(role && NAME_FROM_CONTENT.has(role) && name === text)
    ) {
      add({ by: 'text', text }, 70);
      add({ by: 'text', text, exact: true }, 68);
    }
    const title = norm(el.getAttribute('title'));
    if (title) add({ by: 'title', text: title }, 60);
    if (role && !name) add({ by: 'role', role }, 35);
    if (el.id && stableId(el.id)) add({ by: 'css', selector: `#${CSS.escape(el.id)}` }, 55);
    for (const attr of ['name', 'aria-label', 'type', 'href']) {
      const v = el.getAttribute(attr);
      if (v && v.length <= MAX_TEXT && !GENERATED.test(v))
        add({ by: 'css', selector: `${tag}[${attr}="${CSS.escape(v)}"]` }, 50);
    }
    const classes = Array.from(el.classList)
      .filter((c) => !GENERATED.test(c))
      .slice(0, 2);
    if (classes.length)
      add({ by: 'css', selector: `${tag}.${classes.map((c) => CSS.escape(c)).join('.')}` }, 40);
    add({ by: 'css', selector: cssPath(el) }, 30);
    // XPath can't reach into shadow roots.
    if (!inShadow(el)) add({ by: 'xpath', selector: xpathOf(el) }, 20);

    const out: Cand[] = [];
    const seen = new Set<string>();
    for (const r of raw) {
      const matches = resolve(r.locator);
      const index = matches.indexOf(el);
      if (index < 0) continue;
      let locator = r.locator;
      let score = r.score;
      if (matches.length > 1) {
        locator = { ...locator, nth: index };
        score -= 30;
      }
      const key = JSON.stringify(locator);
      if (seen.has(key)) continue;
      seen.add(key);
      // Exact variants only matter when the loose one was ambiguous.
      if (locator.exact && matches.length === 1) {
        const loose = { ...locator };
        delete loose.exact;
        if (seen.has(JSON.stringify(loose))) continue;
      }
      out.push({ locator, count: matches.length > 1 ? 1 : matches.length, index, score });
    }
    out.sort((a, b) => b.score - a.score);
    return out;
  }

  /** Climb from a deep node (svg, span in a button) to the element a user means. */
  function target(el: Element | null): Element | null {
    if (!el) return null;
    const interactive = el.closest(INTERACTIVE);
    if (interactive) {
      // A label for a control: the control is the target.
      if (interactive.tagName === 'LABEL') {
        const control = (interactive as HTMLLabelElement).control;
        return control ?? interactive;
      }
      return interactive;
    }
    return el;
  }

  function at(x: number, y: number): Element | null {
    let el = document.elementFromPoint(x, y);
    // Descend into open shadow roots: the document only reports the host.
    while (el?.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return target(el);
  }

  /** The element an event really started on (events from shadow DOM report the host). */
  const origin = (e: Event): Element | null => {
    const first = e.composedPath()[0];
    if (first instanceof Element) return first;
    return e.target instanceof Element ? e.target : null;
  };

  /** The focused element, looking inside shadow roots. */
  const deepActive = (): Element | null => {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return el;
  };

  function describe(el: Element) {
    const r = el.getBoundingClientRect();
    const role = roleOf(el);
    const text = norm((el as HTMLElement).innerText).slice(0, 200);
    const info: Record<string, unknown> = {
      tag: el.tagName.toLowerCase(),
      box: { x: r.x, y: r.y, width: r.width, height: r.height },
    };
    if (role) info.role = role;
    const name = nameOf(el, role);
    if (name) info.name = name.slice(0, 200);
    if (text) info.text = text;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) {
      const input = el as HTMLInputElement;
      if (input.type === 'checkbox' || input.type === 'radio') info.checked = input.checked;
      else
        info.value =
          el.tagName === 'SELECT'
            ? norm((el as HTMLSelectElement).selectedOptions[0]?.text)
            : input.value;
    }
    return info;
  }

  /** The best unique CSS selector and an XPath for an element (CSS/XPath view in the editor). */
  function selectorsFor(el: Element): { css: string; xpath: string } {
    const cands = candidates(el);
    const css =
      cands.find((c) => c.locator.by === 'css' && c.locator.nth === undefined)?.locator ??
      ({ by: 'css', selector: cssPath(el) } as Loc);
    const byId = el.id && stableId(el.id) ? `//*[@id="${el.id}"]` : null;
    return { css: css.selector as string, xpath: byId ?? xpathOf(el) };
  }

  w.__qas = { candidates, at, describe, roleOf, nameOf, resolve, selectorsFor };

  // ---------------------------------------------------------------- recorder

  const send = (payload: Record<string, unknown>) => {
    const fn = w.__qasRecord as ((p: unknown) => Promise<unknown>) | undefined;
    if (typeof fn === 'function') void fn(payload).catch(() => undefined);
  };
  const best = (el: Element) => {
    const c = candidates(el);
    return { candidates: c.slice(0, 6).map((x) => x.locator), element: describe(el) };
  };
  const isTextField = (el: Element) =>
    (el.tagName === 'INPUT' &&
      ![
        'checkbox',
        'radio',
        'button',
        'submit',
        'reset',
        'file',
        'image',
        'range',
        'color',
      ].includes((el as HTMLInputElement).type)) ||
    el.tagName === 'TEXTAREA' ||
    (el as HTMLElement).isContentEditable;

  let lastClick: { el: Element; t: number } | null = null;

  document.addEventListener(
    'click',
    (e) => {
      // detail === 0: not a real mouse click (implicit form submission, keyboard activation).
      if (!e.isTrusted || e.button !== 0 || e.detail === 0) return;
      const el = target(origin(e));
      if (!el) return;
      // Checkboxes/radios/selects are recorded from their change events.
      if (el.tagName === 'INPUT' && ['checkbox', 'radio'].includes((el as HTMLInputElement).type))
        return;
      if (el.tagName === 'SELECT' || el.tagName === 'OPTION') return;
      if (isTextField(el)) return; // focusing a field is implied by fill
      const now = Date.now();
      const isSecond = lastClick && lastClick.el === el && now - lastClick.t < 500 && e.detail >= 2;
      lastClick = { el, t: now };
      if (isSecond) return; // the dblclick event records it
      send({ kind: 'click', ...best(el) });
    },
    true,
  );
  document.addEventListener(
    'dblclick',
    (e) => {
      if (!e.isTrusted) return;
      const el = target(origin(e));
      if (el) send({ kind: 'dblclick', ...best(el) });
    },
    true,
  );
  document.addEventListener(
    'contextmenu',
    (e) => {
      if (!e.isTrusted) return;
      const el = target(origin(e));
      if (el) send({ kind: 'rightClick', ...best(el) });
    },
    true,
  );
  document.addEventListener(
    'input',
    (e) => {
      if (!e.isTrusted) return;
      const el = origin(e);
      if (!el || !isTextField(el)) return;
      const value = (el as HTMLElement).isContentEditable
        ? (el as HTMLElement).innerText
        : (el as HTMLInputElement).value;
      send({ kind: 'fill', value, ...best(el) });
    },
    true,
  );
  document.addEventListener(
    'change',
    (e) => {
      const el = origin(e);
      if (!el) return;
      // Selects may change through scripted pickers; other controls need a trusted event.
      if (!e.isTrusted && el.tagName !== 'SELECT') return;
      if (el.tagName === 'SELECT') {
        const s = el as HTMLSelectElement;
        send({ kind: 'select', value: norm(s.selectedOptions[0]?.text) || s.value, ...best(el) });
      } else if (
        el.tagName === 'INPUT' &&
        ['checkbox', 'radio'].includes((el as HTMLInputElement).type)
      ) {
        send({ kind: (el as HTMLInputElement).checked ? 'check' : 'uncheck', ...best(el) });
      }
    },
    true,
  );
  const SPECIAL_KEYS = new Set([
    'Enter',
    'Escape',
    'Tab',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'PageUp',
    'PageDown',
    'Home',
    'End',
    'Delete',
    'Backspace',
  ]);
  document.addEventListener(
    'keydown',
    (e) => {
      if (!e.isTrusted || e.isComposing) return;
      const active = deepActive();
      const el = active && active !== document.body ? active : null;
      const mods = [
        e.ctrlKey && 'Control',
        e.altKey && 'Alt',
        e.metaKey && 'Meta',
        e.shiftKey && 'Shift',
      ].filter(Boolean) as string[];
      const inText = el && isTextField(el);
      // Plain typing in a field is captured by `input`; record only keys with meaning.
      if (inText && !SPECIAL_KEYS.has(e.key) && mods.filter((m) => m !== 'Shift').length === 0)
        return;
      if (
        inText &&
        (e.key === 'Backspace' ||
          e.key === 'Delete' ||
          e.key.startsWith('Arrow') ||
          e.key === 'Home' ||
          e.key === 'End')
      )
        return;
      if (!SPECIAL_KEYS.has(e.key) && mods.filter((m) => m !== 'Shift').length === 0) return;
      if (['Control', 'Alt', 'Meta', 'Shift'].includes(e.key)) return;
      const key = [...mods, e.key].join('+');
      send({ kind: 'press', value: key, ...(el ? best(el) : { candidates: [], element: null }) });
    },
    true,
  );
}
