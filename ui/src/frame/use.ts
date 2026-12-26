/** What the frame watches: the window's width, the time, the keys. */
import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useReducer, useRef } from 'preact/hooks';
import { focusMenuBar, keyDown, onMac } from '../commands';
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
  // looked at before the box is drawn: a field in it takes the focus at once
  const opened = useRef<Element | null>(null);
  const was = useRef(false);
  if (shown && !was.current) opened.current = document.activeElement;
  was.current = shown;
  useLayoutEffect(() => {
    if (!shown) return;
    const before = opened.current;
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

/**
 * Did the person go somewhere else while a page waited for what it shows? Then the page leaves the focus there when it comes.
 * `page`: its name, for one that is opened while the one before it still waits.
 */
export function useLeftMeanwhile(waits: boolean, page: string): boolean {
  /** What had the focus when the wait began. */
  const began = useRef<{ page: string; at: Element | null } | undefined>(undefined);
  const now = document.activeElement;
  if (waits) {
    if (began.current?.page !== page) began.current = { page, at: now };
    return false;
  }
  const left = !!began.current && !!now && now !== document.body && now !== began.current.at;
  began.current = undefined;
  return left;
}

/** No menu of the browser (Back, Save As, Print), as in a window of its own. It stays where it is of use: in a field, on a link and on chosen text. */
export function useNoBrowserMenu(): void {
  useLayoutEffect(() => {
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
  // the search has rows too, but the right click is on what is typed
  if (isTyping(at)) return undefined;
  const row = at?.getAttribute('aria-activedescendant');
  if (row) return document.getElementById(row);
  if (at?.matches('.code-table')) return at.querySelector('tr.on');
  return at === document.body || at?.matches('.system-view') || at?.closest('.map, .sv-canvas') ? [...document.querySelectorAll('.map .n.sel, .sv-canvas .sn-sel')].find((e) => e.getClientRects().length) : undefined;
}

/** The menu key and Shift+F10 are a right click on what is marked. lay sends it itself: a browser on a Mac does not. */
export function useMenuKey(): void {
  useLayoutEffect(() => {
    /** This press had its right click: the one that other browsers send for it is one too many. */
    let had = false;
    const key = (e: KeyboardEvent) => {
      if (e.repeat) return;
      had = false;
      if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
      const at = marked() ?? document.activeElement;
      if (!at) return;
      const { left, bottom, width, height } = at.getBoundingClientRect();
      const [clientX, clientY] = [left + Math.min(24, width / 2), bottom - Math.min(4, height / 2)];
      // where nothing in lay takes it, as in a field, the browser may do what it does
      had = !at.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX, clientY }));
      if (had) e.preventDefault();
    };
    const mouse = () => (had = false);
    const menu = (e: MouseEvent) => {
      if (!had || !e.isTrusted) return;
      e.preventDefault();
      e.stopImmediatePropagation();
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

/** From the first moment that the window is drawn: with an effect that waits for a frame, a key that comes at once is lost. */
export function useKeys(): void {
  useLayoutEffect(() => {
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
      if (e.key !== 'Alt' || !alone || !desktop() || onMac()) return;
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
