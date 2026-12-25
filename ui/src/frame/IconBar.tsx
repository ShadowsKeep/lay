/** The places at the left. A click on the one that is open hides its side bar. At the bottom: Connect AI, and the wheel. */
import { keyFor } from '../commands';
import { normCounts } from '../issues';
import { PAGES, PLACES, type PlaceId } from '../pages';
import { usePartProblems } from '../panel/data';
import { activePage, clickPlace, openMenu, openPage, placeShown, sideShown, useStore } from '../state';
import { fmtCompact, fmtNum } from '../util';
import { Icon, type IconName } from './icons';
import { MenuButton } from './Menu';
import { MANAGE, item } from './menus';

export const PLACE_COMMAND: Partial<Record<PlaceId, string>> = {
  system: 'workbench.view.system',
  code: 'workbench.view.code',
  problems: 'workbench.view.problems',
  changes: 'workbench.view.scm',
  packs: 'workbench.view.extensions',
};

function Item({ name, label, hint, active, count, countText, on }: { name: IconName; label: string; hint?: string; active: boolean; count?: number; countText?: string; on: () => void }) {
  const about = count ? `${label}, ${countText}` : label;
  return (
    <button class={`icon-item${active ? ' on' : ''}`} aria-label={about} title={hint ? `${about} (${hint})` : about} aria-current={active ? 'page' : undefined} onClick={on}>
      <Icon name={name} size={20} />
      {count ? <span class="count">{fmtCompact(count)}</span> : null}
    </button>
  );
}

export function IconBar() {
  const kind = useStore((s) => activePage(s)?.kind);
  const known = useStore((s) => s.noFolder || !!activePage(s));
  const inCode = useStore((s) => normCounts(s.meta?.issueCounts).error);
  const errors = inCode + usePartProblems().error;
  const place = useStore(placeShown);
  const side = useStore(sideShown);
  return (
    <nav
      class="icon-bar"
      aria-label="Places"
      onContextMenu={(e) => openMenu(e, [item('workbench.action.toggleSidebarVisibility', 'Primary Side Bar'), item('workbench.action.togglePanel', 'Panel'), item('workbench.action.toggleAuxiliaryBar', 'Secondary Side Bar')])}
    >
      {PLACES.map((p) => (
        <Item
          key={p.id}
          name={p.id}
          label={p.label}
          hint={PLACE_COMMAND[p.id] && keyFor(PLACE_COMMAND[p.id]!)}
          active={known && side && p.id === place}
          count={p.id === 'problems' ? errors : undefined}
          countText={`${fmtNum(errors)} ${errors === 1 ? 'error' : 'errors'}`}
          on={() => clickPlace(p.id)}
        />
      ))}
      <span class="grow" />
      <Item name="ai" label={PAGES.ai.title} active={kind === 'ai'} on={() => openPage({ kind: 'ai' })} />
      <MenuButton cls="icon-item" up menu={{ ...MANAGE, face: <Icon name="gear" size={20} /> }} />
    </nav>
  );
}
