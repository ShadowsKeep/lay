/** The side bar without a folder. The packs are the ones of this computer, whatever is open. */
import { useEffect, useState } from 'preact/hooks';
import { run } from '../commands';
import { Edge } from '../frame/Edge';
import { FilterField } from '../frame/FilterField';
import { Icon } from '../frame/icons';
import { MenuButton } from '../frame/Menu';
import { item } from '../frame/menus';
import { Pane } from '../frame/Pane';
import { PLACES, type PlaceId } from '../pages';
import { activePage, keepPage, openPage, placeShown, useStore } from '../state';
import { pageKey } from '../tabs';
import { folderName } from '../desktop';
import { addKit, readKits, useStart } from './data';
import { printable, sideGroups, type SideRow } from './model';

const NOT_YET: Partial<Record<PlaceId, string>> = {
  problems: 'Open a folder to see the problems in its code.',
  security: 'Open a folder to look for known problems in the packages it uses.',
  changes: 'Open a folder to compare two scans of it.',
};

function NoFolder({ place }: { place: PlaceId }) {
  const folder = useStore((s) => (s.opening && s.opening.phase !== 'failed' ? s.opening.folder : undefined));
  const { projects } = useStart();
  if (folder)
    return (
      <Pane id="none" title={folderName(folder)}>
        <p class="side-note">What is in it comes here when lay has read it.</p>
      </Pane>
    );
  return (
    <Pane id="none" title="No Folder Opened">
      <div class="side-welcome">
        <p>{NOT_YET[place] ?? 'You have not yet opened a folder.'}</p>
        <button class="primary" onClick={() => run('workbench.action.files.openFolder')}>
          Open Folder
        </button>
        {projects.length ? (
          <>
            <p>Or go back to one that lay has read before.</p>
            <button class="primary" onClick={() => run('workbench.action.openRecent')}>
              Open Recent
            </button>
          </>
        ) : null}
      </div>
    </Pane>
  );
}

function Row({ row, on }: { row: SideRow; on: boolean }) {
  const [busy, setBusy] = useState(false);
  const page = { kind: 'packs', id: row.id } as const;
  const add = async () => {
    setBusy(true);
    if (await addKit(row.name)) openPage({ kind: 'packs', id: `kit/${row.name}` });
    setBusy(false);
  };
  return (
    <div class={`pack-line${on ? ' on' : ''}`}>
      <button class="pack-row" aria-current={on ? 'page' : undefined} onClick={() => openPage(page)} onDblClick={() => keepPage(pageKey(page))}>
        <span class="pack-name">
          {row.name}
          {row.version ? <span class="dim"> {printable(row.version)}</span> : null}
        </span>
        <span class="pack-about">{row.off ? 'Its code is off until you allow it' : printable(row.about ?? '')}</span>
      </button>
      {row.action ? (
        <button class="primary small" disabled={busy} aria-label={`${row.action} ${row.name}`} onClick={() => void add()}>
          {row.action}
        </button>
      ) : null}
    </div>
  );
}

/** The search stays when another place is shown. */
const kept = { q: '' };

function Kits() {
  const { kits, library, builtin, problems } = useStart();
  const [q, setQ] = useState(kept.q);
  kept.q = q;
  const open = useStore((s) => {
    const page = activePage(s);
    return page?.kind === 'packs' ? page.id : undefined;
  });
  useEffect(() => void readKits(), []);
  const groups = sideGroups(kits ?? [], library, builtin, q);
  return (
    <>
      <div class="side-filter">
        <FilterField label="Search packs" hint="Search packs" value={q} on={setQ} />
      </div>
      <div class="side-scroll">
        {problems.map((text) => (
          <p key={text} class="side-note tone-warn">
            {printable(text)}
          </p>
        ))}
        {kits ? null : <p class="side-note">Reading the packs…</p>}
        {groups.map(({ title, rows }) => (
          <Pane key={title} id={title} title={title} count={rows.length}>
            {rows.map((row) => (
              <Row key={row.id} row={row} on={open === row.id} />
            ))}
          </Pane>
        ))}
        {kits && !groups.length ? <p class="side-note">No packs found.</p> : null}
      </div>
    </>
  );
}

export function StartSide({ over }: { over: boolean }) {
  const place = useStore(placeShown);
  const label = PLACES.find((p) => p.id === place)?.label;
  return (
    <aside class={`side-bar${over ? ' over' : ''}`} aria-label={label}>
      <h2 class="side-title">
        <span class="grow">{label}</span>
        {place === 'packs' ? (
          <MenuButton cls="icon-button" menu={{ label: 'More Actions...', face: <Icon name="more" />, items: () => [item('lay.kit.import'), item('lay.kit.export'), '-', { text: 'Refresh', on: () => void readKits() }] }} />
        ) : null}
      </h2>
      {place === 'packs' ? <Kits /> : <NoFolder place={place} />}
      {over ? null : <Edge which="side" label="Side bar size" />}
    </aside>
  );
}
