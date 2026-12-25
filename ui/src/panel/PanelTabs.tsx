/** The names of the lists in the panel. The arrow keys go from one to the next. */
import type { ComponentChildren } from 'preact';
import { useRef } from 'preact/hooks';

export interface PanelTabsProps<T extends string> {
  tabs: ReadonlyArray<readonly [id: T, title: string]>;
  on: T;
  choose: (id: T) => void;
  /** After the title. */
  more?: (id: T) => ComponentChildren;
}

export function PanelTabs<T extends string>({ tabs, on, choose, more }: PanelTabsProps<T>) {
  const strip = useRef<HTMLDivElement>(null);
  return (
    <div
      class="panel-tabs"
      role="tablist"
      aria-label="Lists of the panel"
      ref={strip}
      onKeyDown={(e) => {
        const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!by) return;
        e.preventDefault();
        choose(tabs[(tabs.findIndex(([id]) => id === on) + by + tabs.length) % tabs.length][0]);
        requestAnimationFrame(() => strip.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
      }}
    >
      {tabs.map(([id, title]) => (
        <button key={id} role="tab" aria-selected={id === on} tabIndex={id === on ? 0 : -1} class={`panel-tab${id === on ? ' on' : ''}`} onClick={() => choose(id)}>
          {title}
          {more?.(id)}
        </button>
      ))}
    </div>
  );
}
