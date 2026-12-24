/** The packs in the side bar, as VS Code lists extensions: a search, groups, and a page for each. */
import { useState } from 'preact/hooks';
import type { PackRunInfo } from '../../../src/system/types';
import { Icon } from '../frame/icons';
import { IconButton } from '../frame/TitleRow';
import { activePage, keepPage, openPage, useStore } from '../state';
import { pageKey } from '../tabs';
import { useSystem } from './data';

export const packGroups = (packs: readonly PackRunInfo[]): Array<[title: string, packs: PackRunInfo[]]> => {
  const sorted = [...packs].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const groups: Array<[string, PackRunInfo[]]> = [
    ['Failed', sorted.filter((p) => p.error)],
    ['In use', sorted.filter((p) => !p.error && p.applied)],
    ['Not used here', sorted.filter((p) => !p.error && !p.applied)],
  ];
  return groups.filter(([, list]) => list.length);
};

const folded = new Set<string>();

export function PacksSide() {
  const { model, error } = useSystem();
  const [q, setQ] = useState('');
  const [, draw] = useState(0);
  const open = useStore((s) => {
    const page = activePage(s);
    return page?.kind === 'packs' ? page.id : undefined;
  });
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const packs = model?.packs.filter((p) => words.every((w) => `${p.name} ${p.description ?? ''}`.toLowerCase().includes(w))) ?? [];
  return (
    <>
      <div class="side-filter">
        <input type="text" value={q} placeholder="Search packs" aria-label="Search packs" spellcheck={false} autocomplete="off" onInput={(e) => setQ(e.currentTarget.value)} />
        {q ? <IconButton name="close" label="Clear" on={() => setQ('')} /> : null}
      </div>
      {!model ? <p class="side-note">{error ? 'The packs could not be read.' : 'Reading the packs…'}</p> : null}
      <div class="side-scroll">
        {packGroups(packs).map(([title, list]) => {
          const shown = !folded.has(title) || !!q;
          return (
            <section key={title} class="side-pane">
              <button
                class="side-pane-h"
                aria-expanded={shown}
                onClick={() => {
                  if (!folded.delete(title)) folded.add(title);
                  draw((n) => n + 1);
                }}
              >
                <Icon name={shown ? 'down' : 'right'} />
                {title}
                <span class="grow" />
                <span class="badge">{list.length}</span>
              </button>
              {shown
                ? list.map((p) => {
                    const page = { kind: 'packs', id: p.name } as const;
                    return (
                      <button key={`${p.name} ${p.origin ?? ''}`} class={`pack-row${open === p.name ? ' on' : ''}`} aria-current={open === p.name ? 'page' : undefined} onClick={() => openPage(page)} onDblClick={() => keepPage(pageKey(page))}>
                        <span class="pack-name">
                          {p.name}
                          {p.version ? <span class="dim"> {p.version}</span> : null}
                        </span>
                        <span class="pack-about">{p.error ?? p.description ?? p.reason ?? ''}</span>
                      </button>
                    );
                  })
                : null}
            </section>
          );
        })}
        {model && !packs.length ? <p class="side-note">No packs found.</p> : null}
      </div>
    </>
  );
}
