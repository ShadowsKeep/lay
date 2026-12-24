/** What the frame watches: the window's width, the time, the keys. */
import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useReducer } from 'preact/hooks';
import { keyDown } from '../commands';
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

function isTyping(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t instanceof HTMLInputElement) return !['checkbox', 'radio', 'button', 'range'].includes(t.type);
  return t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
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
    // not on the window: VS Code's browser listens there, and takes Escape before it gets here
    document.addEventListener('keydown', on);
    return () => document.removeEventListener('keydown', on);
  }, []);
}
