/** A part of the side bar that folds. */
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { Icon } from './icons';

/** The panes that were folded, for as long as the page is open. */
const folded = new Set<string>(['shown']);

export function Pane({ id, title, fill, count, does, children }: { id: string; title: string; fill?: boolean; count?: number; /** Buttons in the heading, while it is open. */ does?: ComponentChildren; children: ComponentChildren }) {
  const [open, setOpen] = useState(!folded.has(id));
  const toggle = () => {
    if (open) folded.add(id);
    else folded.delete(id);
    setOpen(!open);
  };
  return (
    <section class={`side-pane${fill && open ? ' fill' : ''}`}>
      {does && open ? <div class="side-pane-does">{does}</div> : null}
      <button class="side-pane-h" aria-expanded={open} onClick={toggle}>
        <Icon name={open ? 'down' : 'right'} />
        {title}
        {count === undefined ? null : (
          <>
            <span class="grow" />
            <span class="badge">{count}</span>
          </>
        )}
      </button>
      {open ? children : null}
    </section>
  );
}
