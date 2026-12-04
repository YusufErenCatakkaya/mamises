import type { KeyBinding } from '../types';

const KEY_CODE_LABELS: Record<string, string> = {
  Space: 'Boşluk',
  ControlLeft: 'Sol Ctrl',
  ControlRight: 'Sağ Ctrl',
  ShiftLeft: 'Sol Shift',
  ShiftRight: 'Sağ Shift',
  AltLeft: 'Sol Alt',
  AltRight: 'Sağ Alt',
  CapsLock: 'Caps Lock',
  Tab: 'Tab',
  Backquote: 'É / ~',
  Enter: 'Enter',
  NumpadEnter: 'Num Enter',
  Backspace: 'Backspace',
  Escape: 'ESC',
  Insert: 'Insert',
  Delete: 'Delete',
  Home: 'Home',
  End: 'End',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
  ArrowUp: 'Yukarı Ok',
  ArrowDown: 'Aşağı Ok',
  ArrowLeft: 'Sol Ok',
  ArrowRight: 'Sağ Ok',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
};

export function formatKeyboardCode(code: string): string {
  if (KEY_CODE_LABELS[code]) return KEY_CODE_LABELS[code];
  if (code.startsWith('Key') && code.length === 4) {
    return code.slice(3).toUpperCase();
  }
  if (code.startsWith('Digit') && code.length === 6) {
    return code.slice(5);
  }
  if (code.startsWith('Numpad')) {
    return `Num ${code.slice(6)}`;
  }
  return code;
}

export function formatMouseButton(button: number): string {
  switch (button) {
    case 1:
      return 'Mouse Orta Tık';
    case 3:
      return 'Mouse 4 (Geri)';
    case 4:
      return 'Mouse 5 (İleri)';
    default:
      return `Mouse ${button + 1}`;
  }
}

export function bindingFromKeyboardEvent(e: KeyboardEvent): KeyBinding {
  return {
    type: 'keyboard',
    code: e.code,
    label: formatKeyboardCode(e.code),
  };
}

export function bindingFromMouseEvent(e: MouseEvent): KeyBinding | null {
  // Disallow left (0) and right (2) click as keybinds to keep UI usable
  if (e.button === 0 || e.button === 2) return null;
  return {
    type: 'mouse',
    button: e.button,
    label: formatMouseButton(e.button),
  };
}

export function matchesKeyboardBinding(
  binding: KeyBinding | null,
  e: KeyboardEvent
): boolean {
  if (!binding || binding.type !== 'keyboard') return false;
  return e.code === binding.code;
}

export function matchesMouseBinding(
  binding: KeyBinding | null,
  e: MouseEvent
): boolean {
  if (!binding || binding.type !== 'mouse') return false;
  return e.button === binding.button;
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return false;
}

export function keyBindingsEqual(a: KeyBinding | null, b: KeyBinding | null): boolean {
  if (!a || !b) return false;
  if (a.type !== b.type) return false;
  if (a.type === 'keyboard' && b.type === 'keyboard') return a.code === b.code;
  if (a.type === 'mouse' && b.type === 'mouse') return a.button === b.button;
  return false;
}
