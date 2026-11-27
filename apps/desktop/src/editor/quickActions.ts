import type { ElementInfo, Locator, Step } from '@qastudio/protocol';

export interface QuickAction {
  label: string;
  step: Omit<Step, 'id'>;
}

const TEXT_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);

/** Useful steps for a picked element, most likely first. */
export function quickActions(el: ElementInfo | undefined, target: Locator): QuickAction[] {
  const out: QuickAction[] = [];
  const role = el?.role ?? '';
  const isField =
    TEXT_ROLES.has(role) ||
    el?.tag === 'textarea' ||
    (el?.tag === 'input' && el.checked === undefined);
  const isCheck = el?.checked !== undefined;
  if (isCheck)
    out.push({
      label: el?.checked ? 'Uncheck' : 'Check',
      step: { action: el?.checked ? 'uncheck' : 'check', target },
    });
  else if (el?.tag === 'select')
    out.push({
      label: 'Select option',
      step: { action: 'selectOption', target, value: el.value ?? '' },
    });
  else if (isField)
    out.push({ label: 'Fill', step: { action: 'fill', target, value: el?.value ?? '' } });
  else out.push({ label: 'Click', step: { action: 'click', target } });
  out.push({
    label: 'Assert visible',
    step: { action: 'assert', target, assert: { type: 'visible' } },
  });
  if (el?.text && !isField) {
    out.push({
      label: `Assert text = "${el.text.slice(0, 40)}"`,
      step: { action: 'assert', target, assert: { type: 'textEquals', value: el.text } },
    });
  }
  if (el?.value !== undefined && isField) {
    out.push({
      label: `Assert value = "${el.value.slice(0, 40)}"`,
      step: { action: 'assert', target, assert: { type: 'valueEquals', value: el.value } },
    });
  }
  if (isCheck)
    out.push({
      label: `Assert ${el?.checked ? 'checked' : 'unchecked'}`,
      step: { action: 'assert', target, assert: { type: el?.checked ? 'checked' : 'unchecked' } },
    });
  out.push({ label: 'Hover', step: { action: 'hover', target } });
  if (!isCheck && !isField)
    out.push({ label: 'Click (right)', step: { action: 'rightClick', target } });
  return out;
}
