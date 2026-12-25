/** The one row inside VS Code, which draws its own title row, icon bar and status bar. */
import { PAGES, PLACES } from '../pages';
import { activePage, useStore } from '../state';
import { PLACE_COMMAND } from './IconBar';
import { Icon } from './icons';
import { MenuBar, type MenuInfo } from './Menu';
import { GO, HELP, VIEW, item } from './menus';
import { stateItem } from './status';
import { StatusText, useStatus } from './StatusBar';
import { BackForward, LayoutButtons, SearchField } from './TitleRow';

export function HostRow({ narrow }: { narrow: boolean }) {
  const state = stateItem(useStatus());
  const kind = useStore((s) => activePage(s)?.kind);
  const here = kind && (PLACES.find((p) => p.id === PAGES[kind].place)?.label ?? PAGES[kind].title);
  const menu: MenuInfo = {
    label: 'Places and view',
    face: (
      <>
        <Icon name="menu" />
        {here}
      </>
    ),
    items: () => [
      ...PLACES.map((p) => item(PLACE_COMMAND[p.id], p.label)),
      '-',
      item('workbench.action.showCommands', 'Command Palette...'),
      item('workbench.action.openSettings', 'Settings'),
      item('lay.reload'),
      '-',
      { text: 'View', items: () => [...VIEW.items()] },
      { text: 'Go', items: () => [...GO.items()] },
      { text: 'Help', items: () => [...HELP.items()] },
    ],
  };
  return (
    <header class="title-row host-row">
      <MenuBar label="lay" menus={[menu]} />
      <BackForward />
      <SearchField />
      {state ? <StatusText item={state} /> : null}
      <LayoutButtons over={narrow} />
    </header>
  );
}
