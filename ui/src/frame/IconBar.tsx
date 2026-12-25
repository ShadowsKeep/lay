/** The places at the left. A click on the one that is open hides its side bar. At the bottom: Connect AI, and the wheel. */
import { keyFor } from '../commands';
import { normCounts } from '../issues';
import { PAGES, PLACES, type PlaceId } from '../pages';
import { usePartProblems } from '../panel/data';
import { useSecurity } from '../security/data';
import { activePage, clickPlace, openMenu, openPage, placeShown, sideShown, useStore } from '../state';
import { fmtCompact, fmtNum } from '../util';
import { Icon, type IconName } from './icons';
import { MenuButton } from './Menu';
import { MANAGE, item } from './menus';

export const PLACE_COMMAND: Record<PlaceId, string> = {
  system: 'workbench.view.system',
  code: 'workbench.view.code',
  problems: 'workbench.view.problems',
  security: 'lay.view.security',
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
  const opened = useStore((s) => s.noFolder || !!activePage(s));
  const inCode = useStore((s) => normCounts(s.meta?.issueCounts).error);
  const errors = inCode + usePartProblems().error;
  // without a check there is nothing to count, and the lockfiles are not read for it
  const checked = useStore((s) => !s.noFolder && !!s.meta?.security?.checked);
  const known = useSecurity(checked).answer;
  const packages = checked && known ? known.totals.packages : 0;
  const counts: Partial<Record<PlaceId, { count: number; countText: string }>> = {
    problems: { count: errors, countText: `${fmtNum(errors)} ${errors === 1 ? 'error' : 'errors'}` },
    security: { count: packages, countText: `${fmtNum(packages)} ${packages === 1 ? 'package' : 'packages'} with a known problem` },
  };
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
          hint={keyFor(PLACE_COMMAND[p.id])}
          active={opened && side && p.id === place}
          {...counts[p.id]}
          on={() => clickPlace(p.id)}
        />
      ))}
      <span class="grow" />
      <Item name="ai" label={PAGES.ai.title} active={kind === 'ai'} on={() => openPage({ kind: 'ai' })} />
      <MenuButton cls="icon-item" up menu={{ ...MANAGE, face: <Icon name="gear" size={20} /> }} />
    </nav>
  );
}
