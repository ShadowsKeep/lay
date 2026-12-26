/** How a key is written ("Ctrl+K Ctrl+S"), and which command a key press is. Pure (unit tested). */

export interface Press {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  /** Which key of the keyboard it is, whatever it types. */
  code?: string;
}

/** Something with keys: a command. */
export interface Bound {
  id: string;
  /** The first one is the one that is shown. */
  keys?: readonly string[];
  /** Also while something is typed, and over an open box. Keys with Ctrl always are. */
  always?: boolean;
}

export interface KeyContext {
  /** The focus is in a text field. */
  typing: boolean;
  /** A box is open over the page. */
  over: boolean;
  /** Inside VS Code, which has uses of its own for keys with Ctrl or Alt and for the F keys. */
  inEditor: boolean;
  /** On a Mac Option is Alt, and it also types: other signs, and with the arrows a word further. */
  mac?: boolean;
  /** The first of two keys was pressed. */
  waiting?: string;
}

/** `wait`: a second key must follow. `none`: these two are no command; undefined when the first one was only taken back. */
export type KeyResult = { run: string } | { wait: string } | { none: string | undefined };

/** As VS Code writes them. */
const NAMES: Record<string, string> = { LeftArrow: 'ArrowLeft', RightArrow: 'ArrowRight', UpArrow: 'ArrowUp', DownArrow: 'ArrowDown' };
const WRITTEN = Object.fromEntries(Object.entries(NAMES).map(([name, key]) => [key, name]));
const MODIFIERS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph']);

const isLetter = (key: string): boolean => key.length === 1;
const plain = (key: string): string => (isLetter(key) ? key.toLowerCase() : key);

function onePress(text: string): Press {
  const parts = text.split(/\+(?=.)/);
  const key = parts.pop()!;
  const has = (name: string) => parts.includes(name);
  return { key: plain(NAMES[key] ?? key), ctrlKey: has('Ctrl'), metaKey: false, altKey: has('Alt'), shiftKey: has('Shift') };
}

export const pressesOf = (text: string): Press[] => text.split(' ').map(onePress);

/** Named one by one: a real key event has nothing to spread. */
const pressOf = (e: Press): Press => ({ key: plain(e.key), ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey });

export function keyText(p: Press): string {
  const command = p.ctrlKey || p.metaKey;
  const key = WRITTEN[p.key] ?? p.key;
  return [command && 'Ctrl', p.shiftKey && 'Shift', p.altKey && 'Alt', isLetter(key) && command ? key.toUpperCase() : key].filter(Boolean).join('+');
}

function same(want: Press, e: Press, mac = false): boolean {
  const key = mac && e.altKey && /^Key[A-Z]$/.test(e.code ?? '') ? e.code!.slice(3) : e.key;
  if (want.key !== plain(key) || want.altKey !== e.altKey || want.ctrlKey !== (e.ctrlKey || e.metaKey)) return false;
  // on some keyboards a sign needs Shift, and Shift or Caps Lock may be down for a letter
  const single = isLetter(want.key) && !want.ctrlKey && !want.altKey;
  return want.shiftKey === e.shiftKey || (single && !want.shiftKey);
}

const isCommand = (p: Press): boolean => p.ctrlKey || p.altKey || /^F\d+$/.test(p.key);

/** The keys of a command that work here. */
export const keysHere = (b: Bound, inEditor: boolean): readonly string[] => (b.keys ?? []).filter((k) => !inEditor || !pressesOf(k).some(isCommand));

/** A browser keeps these for its own tabs and windows: they never get to the page. */
const isBrowsers = (p: Press): boolean => p.ctrlKey && ['w', 't', 'n', 'F4', 'PageUp', 'PageDown'].includes(p.key);

/** Those that are named in menus, tips and lists. */
export const keysShown = (b: Bound, at: { inEditor: boolean; inApp: boolean }): readonly string[] => keysHere(b, at.inEditor).filter((k) => at.inApp || !pressesOf(k).some(isBrowsers));

/** Undefined: the key is not lay's. */
export function keyResult(list: readonly Bound[], e: Press, at: KeyContext): KeyResult | undefined {
  if (MODIFIERS.has(e.key)) return undefined;
  if (at.waiting) {
    const first = pressesOf(at.waiting)[0];
    for (const b of list) {
      for (const [one, two] of keysHere(b, at.inEditor).map(pressesOf)) if (two && same(one, first) && same(two, e, at.mac)) return { run: b.id };
    }
    return { none: e.key === 'Escape' ? undefined : `${at.waiting} ${keyText(pressOf(e))}` };
  }
  let waits = false;
  for (const b of list) {
    for (const [one, two] of keysHere(b, at.inEditor).map(pressesOf)) {
      if (!same(one, e, at.mac) || (at.mac && at.typing && one.altKey && one.key.startsWith('Arrow'))) continue;
      if (two) waits = true;
      else if (b.always || isCommand(one) || !(at.typing || at.over)) return { run: b.id };
    }
  }
  return waits ? { wait: keyText(pressOf(e)) } : undefined;
}
