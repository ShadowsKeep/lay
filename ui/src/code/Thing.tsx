/** A file, a class or a function as one row. A click picks it, a second one goes to the code map. */
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { EntitySummary } from '../../../src/model/api';
import { Icon } from '../frame/icons';
import { codeIcon } from '../search';
import { openMenu, selectEntity, useStore } from '../state';
import { fmtNum } from '../util';
import { codeMenu, hasBox, showOnCodeMap } from './code-menu';
import { kindWord } from './rows';

export const placeOf = (e: EntitySummary): string => (e.file ? `${e.file}${e.line ? `:${e.line}` : ''}` : '');

export function CodeIcon({ kind }: { kind: string }) {
  const icon = codeIcon(kind);
  return (
    <span class={`kind-icon ic-${icon}`} title={kindWord(kind)}>
      <Icon name={icon} />
    </span>
  );
}

/** The first click picks it, and the row may be gone by the second one: that one still goes to the map. */
function onceMore(id: string, first: MouseEvent): void {
  window.addEventListener(
    'click',
    (e) => {
      if (e.detail !== 2 || e.timeStamp - first.timeStamp > 600 || !hasBox(id)) return;
      e.preventDefault();
      e.stopPropagation();
      showOnCodeMap(id);
    },
    { capture: true, once: true },
  );
}

export function Thing({ e, about, count, title }: { e: EntitySummary; /** After the name. */ about?: string; count?: number; title?: string }) {
  const picked = useStore((s) => s.selection?.type === 'entity' && s.selection.id === e.id);
  return (
    <button
      class={`row thing${picked ? ' on' : ''}`}
      title={title ?? [e.name, placeOf(e), about].filter(Boolean).join('\n')}
      onClick={(ev) => {
        selectEntity(e.id);
        if (ev.detail === 1) onceMore(e.id, ev);
      }}
      onContextMenu={(ev) => openMenu(ev, codeMenu(e))}
    >
      <CodeIcon kind={e.kind} />
      <span class="row-name">{e.name}</span>
      <span class="row-text dim">{about}</span>
      {count === undefined ? null : <span class="row-count">{fmtNum(count)}</span>}
    </button>
  );
}

/** The first of them, and the rest after a click. */
export function Some<T>({ of, first, children }: { of: readonly T[]; first: number; children: (item: T) => ComponentChildren }) {
  const [all, setAll] = useState(false);
  return (
    <>
      {(all ? of : of.slice(0, first)).map(children)}
      {of.length > first ? (
        <button class="text-link some-more" onClick={() => setAll(!all)}>
          {all ? 'Show Fewer' : `Show All ${fmtNum(of.length)}`}
        </button>
      ) : null}
    </>
  );
}
