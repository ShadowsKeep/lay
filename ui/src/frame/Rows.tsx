/** A list of equally high rows, of which only those in sight are drawn: a big project has thousands. */
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { createTyped, typedTo } from './typed';

export interface RowsProps {
  count: number;
  /** In pixels; as the row in frame.css. */
  height?: number;
  label: string;
  /** The row the keyboard is on. It is kept in sight. */
  at: number;
  onAt: (at: number) => void;
  /** A key other than up, down, Home, End and the pages. True when it was used. */
  onKey?: (e: KeyboardEvent) => boolean;
  /** The name of each row: then typing one goes to it. */
  names?: () => readonly string[];
  render: (at: number) => ComponentChildren;
  /** Under the rows, or in place of them. */
  children?: ComponentChildren;
}

const SPARE = 8;

export function Rows({ count, height = 22, label, at, onAt, onKey, names, render, children }: RowsProps) {
  const root = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState({ top: 0, room: 600 });
  const typed = useRef(createTyped());
  /** Scrolls no further than needed to have the row in sight. */
  const keep = useRef(() => {});
  keep.current = () => {
    const el = root.current!;
    if (at < 0 || !el.clientHeight) return;
    if (at * height < el.scrollTop) el.scrollTop = at * height;
    else if ((at + 1) * height > el.scrollTop + el.clientHeight) el.scrollTop = (at + 1) * height - el.clientHeight;
  };
  const row = useRef(at);
  row.current = at;
  useLayoutEffect(() => {
    const el = root.current!;
    let room = 0;
    const look = () => {
      // it became lower, such as by code that opens under it: the row that was in sight stays so
      const top = row.current * height;
      if (el.clientHeight < room && top + height > el.scrollTop && top < el.scrollTop + room) keep.current();
      room = el.clientHeight;
      setSeen((s) => (s.top === el.scrollTop && s.room === el.clientHeight ? s : { top: el.scrollTop, room: el.clientHeight }));
    };
    look();
    const sizes = new ResizeObserver(look);
    sizes.observe(el);
    return () => sizes.disconnect();
  }, []);
  useEffect(() => keep.current(), [at]);

  const from = Math.max(0, Math.floor(seen.top / height) - SPARE);
  const to = Math.min(count, Math.ceil((seen.top + seen.room) / height) + SPARE);
  const page = Math.max(1, Math.floor(seen.room / height) - 1);
  const onKeyDown = (e: KeyboardEvent) => {
    const steps: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: count - 1, PageDown: at + page, PageUp: at - page };
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (Object.hasOwn(steps, e.key) && count) onAt(Math.min(count - 1, Math.max(0, steps[e.key])));
    else if (!onKey?.(e)) {
      const to = names ? typedTo(names(), at, typed.current(e.key, e.timeStamp) || '\0') : -1;
      if (to < 0) return;
      onAt(to);
    }
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div
      class="list"
      role="tree"
      aria-label={label}
      aria-activedescendant={at >= from && at < to ? `${label}-${at}`.replace(/\W+/g, '-') : undefined}
      tabIndex={0}
      ref={root}
      onKeyDown={onKeyDown}
      onScroll={(e) => {
        const { scrollTop: top, clientHeight: room } = e.currentTarget;
        setSeen({ top, room });
      }}
    >
      <div style={{ height: `${count * height}px`, paddingTop: `${from * height}px` }}>{Array.from({ length: Math.max(0, to - from) }, (_, i) => render(from + i))}</div>
      {children}
    </div>
  );
}

export const rowId = (label: string, at: number): string => `${label}-${at}`.replace(/\W+/g, '-');
