/** Menus like those of a window: open with a click or the keyboard, move with the arrows, close with Escape. */
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { store, useStore } from '../state';
import { Icon } from './icons';

export type MenuItem =
  | '-'
  | {
      text: string;
      /** The key that does the same. */
      hint?: string;
      on?: () => void;
      /** A page outside lay. */
      href?: string;
      /** For one that can be on: is it? */
      checked?: boolean;
      off?: boolean;
      /** A menu of its own, beside this row. */
      items?: () => MenuItem[];
    };

export interface MenuInfo {
  label: string;
  /** What the button shows, when that is not the label. */
  face?: ComponentChildren;
  items: () => readonly MenuItem[];
}

type Row = Exclude<MenuItem, '-'>;

/** No line at an end, and never two together: what a menu leaves out may leave them. */
export function tidy(items: readonly MenuItem[]): MenuItem[] {
  const out = items.filter((item, i) => item !== '-' || (i > 0 && items[i - 1] !== '-'));
  if (out[0] === '-') out.shift();
  if (out.at(-1) === '-') out.pop();
  return out;
}

/** Room between a menu and the edge of the window. */
const EDGE = 4;

/** Where a menu goes. `from`: its button, its row, or the point of the click. Pure (unit tested). */
export function placeMenu(how: 'under' | 'above' | 'beside' | 'at', from: { left: number; right: number; top: number; bottom: number }, menu: { width: number; height: number }, window: { width: number; height: number }): { left: number; top: number } {
  const last = window.width - EDGE - menu.width;
  const [left, other] = how === 'beside' ? [from.right - 2, from.left + 2 - menu.width] : how === 'above' ? [from.right + EDGE, last] : [from.left, from.right - menu.width];
  const top = how === 'under' ? from.bottom + 3 : how === 'beside' ? from.top - 5 : how === 'above' ? from.bottom - menu.height : from.top;
  return {
    left: Math.max(EDGE, left <= last ? left : other >= EDGE ? other : last),
    top: Math.max(EDGE, Math.min(top, window.height - EDGE - menu.height)),
  };
}

/** The box of rows. `side`: the arrow keys that lead out of it, for the row of menus. */
function MenuList({ label, items, done, close, side, at, how, first }: { label: string; items: readonly MenuItem[]; done: () => void; close: () => void; side?: (by: 1 | -1) => void; at?: { x: number; y: number }; how: 'under' | 'above' | 'beside' | 'at'; first?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(-1);
  const byKey = useRef(false);
  const shown = tidy(items);
  const rows = () => [...(root.current?.querySelectorAll<HTMLElement>(':scope > .menu-row > .menu-item:not([aria-disabled])') ?? [])];
  const under = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useLayoutEffect(() => {
    const el = root.current!;
    if (first) rows()[0]?.focus();
    else if (at) el.focus();
    const place = placeMenu(how, at ? { left: at.x, right: at.x, top: at.y, bottom: at.y } : el.parentElement!.getBoundingClientRect(), el.getBoundingClientRect(), { width: innerWidth, height: innerHeight });
    Object.assign(el.style, { left: `${place.left}px`, top: `${place.top}px` });
    // a box around it can be what "fixed" counts from
    const got = el.getBoundingClientRect();
    if (got.left !== place.left || got.top !== place.top) Object.assign(el.style, { left: `${2 * place.left - got.left}px`, top: `${2 * place.top - got.top}px` });
    return () => clearTimeout(under.current);
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    const all = rows();
    const now = all.indexOf(document.activeElement as HTMLElement);
    const more = document.activeElement?.getAttribute('aria-haspopup');
    if (e.key === 'ArrowDown') all[(now + 1) % all.length]?.focus();
    else if (e.key === 'ArrowUp') all[(Math.max(now, 0) - 1 + all.length) % all.length]?.focus();
    else if (e.key === 'Home') all[0]?.focus();
    else if (e.key === 'End') all.at(-1)?.focus();
    else if (e.key === 'ArrowRight' && more) {
      byKey.current = true;
      (document.activeElement as HTMLElement).click();
    } else if (e.key === 'ArrowRight' && side) side(1);
    else if (e.key === 'ArrowLeft' && side) side(-1);
    else if (e.key === 'ArrowLeft' && !at) close();
    else if (e.key === 'Escape') close();
    else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && e.key !== ' ') {
      const next = [...all.slice(now + 1), ...all.slice(0, now + 1)].find((row) => row.textContent?.replace('✓', '').trim().toLowerCase().startsWith(e.key.toLowerCase()));
      next?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div class={`menu-list${at ? ' menu-free' : ''}`} role="menu" aria-label={label} tabIndex={-1} ref={root} onKeyDown={onKeyDown}>
      {shown.map((item, i) =>
        item === '-' ? (
          <div key={i} class="menu-rule" role="separator" />
        ) : (
          <div
            key={i}
            class="menu-row"
            onPointerEnter={(e) => {
              // one row is marked at a time, and the arrow keys go on from it
              e.currentTarget.querySelector<HTMLElement>(':scope > .menu-item:not([aria-disabled])')?.focus({ preventScroll: true });
              clearTimeout(under.current);
              under.current = setTimeout(() => {
                byKey.current = false;
                setOpen(item.items && !item.off ? i : -1);
              }, 180);
            }}
          >
            <MenuRow
              item={item}
              open={open === i}
              done={() => {
                if (!item.items) return done();
                clearTimeout(under.current);
                setOpen(i);
              }}
            />
            {open === i && item.items ? (
              <MenuList
                label={item.text}
                how="beside"
                items={item.items()}
                done={done}
                first={byKey.current}
                close={() => {
                  setOpen(-1);
                  root.current?.querySelectorAll<HTMLElement>(':scope > .menu-row > .menu-item')[shown.slice(0, i).filter((x) => x !== '-').length]?.focus();
                }}
              />
            ) : null}
          </div>
        ),
      )}
    </div>
  );
}

function MenuRow({ item, done, open }: { item: Row; done: () => void; open: boolean }) {
  const inside = (
    <>
      <span class="menu-check">{item.checked ? '✓' : ''}</span>
      <span class="menu-text">{item.text}</span>
      {item.hint ? <span class="menu-hint">{item.hint}</span> : null}
      {item.href ? <Icon name="open" /> : item.items ? <Icon name="right" /> : null}
    </>
  );
  const role = item.checked === undefined ? 'menuitem' : 'menuitemcheckbox';
  if (item.href)
    return (
      <a class="menu-item" role={role} href={item.href} target="_blank" rel="noreferrer" tabIndex={-1} onClick={done}>
        {inside}
      </a>
    );
  return (
    <button
      class={`menu-item${open ? ' on' : ''}`}
      role={role}
      aria-checked={item.checked}
      aria-disabled={item.off || undefined}
      aria-haspopup={item.items ? 'menu' : undefined}
      aria-expanded={item.items ? open : undefined}
      tabIndex={-1}
      onClick={() => {
        if (item.off) return;
        done();
        item.on?.();
      }}
    >
      {inside}
    </button>
  );
}

/** Closes when something else is pressed or gets the focus. */
function useOutside(root: { current: HTMLElement | null }, on: boolean, close: () => void): void {
  useEffect(() => {
    if (!on) return;
    const outside = (e: Event) => !root.current?.contains(e.target as Node) && close();
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('focusin', outside);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('focusin', outside);
      window.removeEventListener('blur', close);
    };
  }, [on]);
}

export function MenuBar({ menus, label }: { menus: readonly MenuInfo[]; label: string }) {
  const [open, setOpen] = useState(-1);
  const root = useRef<HTMLDivElement>(null);
  const buttons = () => [...(root.current?.querySelectorAll<HTMLElement>('.menu-button') ?? [])];
  useOutside(root, open >= 0, () => setOpen(-1));

  const close = (at: number) => {
    setOpen(-1);
    buttons()[at]?.focus();
  };
  const side = (by: 1 | -1) => {
    const at = open >= 0 ? open : buttons().indexOf(document.activeElement as HTMLElement);
    const next = (at + by + menus.length) % menus.length;
    if (open >= 0) setOpen(next);
    else buttons()[next]?.focus();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowRight') side(1);
    else if (e.key === 'ArrowLeft') side(-1);
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && open < 0) setOpen(buttons().indexOf(document.activeElement as HTMLElement));
    else if (e.key === 'Escape') (document.activeElement as HTMLElement).blur();
    else if (/^[a-z]$/i.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const named = menus.findIndex((m) => m.label.toLowerCase().startsWith(e.key.toLowerCase()));
      if (named >= 0) setOpen(named);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div class="menu-bar" role="menubar" aria-label={label} ref={root} onKeyDown={onKeyDown}>
      {menus.map((menu, i) => (
        <div key={menu.label} class="menu">
          <button
            class={`menu-button${open === i ? ' on' : ''}`}
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={open === i}
            aria-label={menu.face ? menu.label : undefined}
            title={menu.face ? menu.label : undefined}
            tabIndex={i === 0 ? 0 : -1}
            onClick={() => setOpen(open === i ? -1 : i)}
            onPointerEnter={() => open >= 0 && setOpen(i)}
          >
            {menu.face ?? menu.label}
          </button>
          {open === i ? <MenuList label={menu.label} how="under" items={menu.items()} done={() => close(i)} close={() => close(i)} side={side} first /> : null}
        </div>
      ))}
    </div>
  );
}

/** A button that opens a menu, such as "…" beside the tabs. */
export function MenuButton({ menu, cls, up }: { menu: MenuInfo; cls: string; up?: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useOutside(root, open, () => setOpen(false));
  const close = () => {
    setOpen(false);
    root.current?.querySelector('button')?.focus();
  };
  return (
    <div class="menu" ref={root}>
      <button class={cls} aria-label={menu.label} title={menu.label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {menu.face}
      </button>
      {open ? <MenuList label={menu.label} how={up ? 'above' : 'under'} items={menu.items()} done={close} close={close} first /> : null}
    </div>
  );
}

/** The menu of a right click. */
export function ContextMenu() {
  const at = useStore((s) => s.menuAt);
  const root = useRef<HTMLDivElement>(null);
  const before = useRef<Element | null>(null);
  const close = () => {
    store.set({ menuAt: null });
    if (before.current instanceof HTMLElement && before.current.isConnected) before.current.focus();
  };
  useOutside(root, !!at, () => store.set({ menuAt: null }));
  if (!at) return null;
  if (!root.current) before.current = document.activeElement;
  return (
    <div ref={root} key={`${at.x} ${at.y}`} onContextMenu={(e) => e.preventDefault()}>
      <MenuList label="Actions" how="at" items={at.items} at={at} done={close} close={close} />
    </div>
  );
}
