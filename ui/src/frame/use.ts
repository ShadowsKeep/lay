/** What the frame watches: the window's width, the time, the keys. */
import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useReducer } from 'preact/hooks';
import { focusMenuBar, keyDown } from '../commands';
import { desktop } from '../desktop';
import { widthOf, type Width } from './sizes';

export function useWidth(): Width {
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const width = widthOf(window.innerWidth);
  useEffect(() => {
    const on = () => widthOf(window.innerWidth) !== width && draw(0);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, [width]);
  return width;
}

/** The time, and a new drawing every half minute. */
export function useNow(): number {
  const [, draw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const timer = setInterval(() => draw(0), 30_000);
    return () => clearInterval(timer);
  }, []);
  return Date.now();
}

/** When a box closes, the focus goes back to where it was before, unless something else has it by then. */
export function useFocusBack(box: RefObject<HTMLElement | null>, shown = true): void {
  useLayoutEffect(() => {
    if (!shown) return;
    const before = document.activeElement;
    return () => {
      const now = document.activeElement;
      if (before instanceof HTMLElement && before.isConnected && (!now || now === document.body || box.current?.contains(now))) before.focus();
    };
  }, [shown]);
}

/** The arrow keys, Home and End in lists of buttons that stand below each other: for the element around them. */
export function onListKey(e: KeyboardEvent): void {
  const rows = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('.pack-row, .rows .row')];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const to: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 };
  if (at < 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !Object.hasOwn(to, e.key)) return;
  e.preventDefault();
  rows[Math.min(rows.length - 1, Math.max(0, to[e.key]!))]!.focus();
}

function isTyping(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t instanceof HTMLInputElement) return !['checkbox', 'radio', 'button', 'range'].includes(t.type);
  return t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
}

/** No menu of the browser (Back, Save As, Print), as in a window of its own. It stays where it is of use: in a field, on a link and on chosen text. */
export function useNoBrowserMenu(): void {
  useEffect(() => {
    const on = (e: MouseEvent) => {
      const at = e.target as Element | null;
      if (at?.closest?.('input, textarea, [contenteditable="true"], a[href]') || String(window.getSelection() ?? '')) return;
      e.preventDefault();
    };
    window.addEventListener('contextmenu', on);
    return () => window.removeEventListener('contextmenu', on);
  }, []);
}

/** Of a list the focus is on the box around the rows, and of a map on no box at all: what is marked there. */
function marked(): Element | null | undefined {
  const at = document.activeElement;
  const row = at?.getAttribute('aria-activedescendant');
  if (row) return document.getElementById(row);
  if (at?.matches('.code-table')) return at.querySelector('tr.on');
  return at === document.body || at?.matches('.system-view') || at?.closest('.map, .sv-canvas') ? document.querySelector('.map .n.sel, .sv-canvas .sn-sel') : undefined;
}

/** The menu key and Shift+F10 are a right click on what is marked. */
export function useMenuKey(): void {
  useEffect(() => {
    let byKey = false;
    const key = (e: KeyboardEvent) => (byKey = e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey));
    const mouse = () => (byKey = false);
    const menu = (e: MouseEvent) => {
      const row = byKey && e.isTrusted ? marked() : undefined;
      if (!row) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const { left, bottom, width, height } = row.getBoundingClientRect();
      const [clientX, clientY] = [left + Math.min(24, width / 2), bottom - Math.min(4, height / 2)];
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX, clientY }));
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerdown', mouse, true);
    window.addEventListener('contextmenu', menu, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('pointerdown', mouse, true);
      window.removeEventListener('contextmenu', menu, true);
    };
  }, []);
}

export function useKeys(): void {
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const typing = isTyping(e.target);
      if (typing && e.key === 'Escape' && !document.querySelector('.box')?.contains(e.target as Node)) (e.target as HTMLElement).blur();
      else if (!keyDown(e, { typing })) return;
      e.preventDefault();
    };
    // Alt pressed and let go, with nothing in between, goes to the menus, as in every window of the computer
    let alone = false;
    const down = (e: KeyboardEvent) => (alone = e.key === 'Alt' && !e.ctrlKey && !e.shiftKey && !e.metaKey);
    const other = () => (alone = false);
    const up = (e: KeyboardEvent) => {
      if (e.key !== 'Alt' || !alone || !desktop()) return;
      alone = false;
      e.preventDefault();
      focusMenuBar();
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('pointerdown', other, true);
    window.addEventListener('blur', other);
    window.addEventListener('keyup', up);
    // not on the window: VS Code's browser listens there, and takes Escape before it gets here
    document.addEventListener('keydown', on);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('pointerdown', other, true);
      window.removeEventListener('blur', other);
      window.removeEventListener('keyup', up);
      document.removeEventListener('keydown', on);
    };
  }, []);
}
