/** What is in the menus. Nearly all of it is commands. */
import { GUIDE, THEMES, applies, commandOf, hasFilter, keyFor } from '../commands';
import { askDesktop, desktop } from '../desktop';
import { activePage, host, setThemeChoice, store } from '../state';
import type { MenuInfo, MenuItem } from './Menu';

export { GUIDE };

/** `text`: what it is called in this menu, where that is shorter. */
export function item(id: string, text?: string): MenuItem {
  const c = commandOf(id);
  return { text: text ?? c.title, hint: keyFor(id), ...(c.checked ? { checked: c.checked() } : {}), off: !applies(c), on: c.run };
}

const themes = (): MenuItem[] => THEMES.map(([choice, text]) => ({ text, checked: store.state.themeChoice === choice, on: () => setThemeChoice(choice) }));
const theme = (): MenuItem[] => (host.theme ? [] : [{ text: 'Theme', items: themes }]);

const preferences = (): MenuItem[] => [item('workbench.action.openSettings', 'Settings'), item('workbench.view.extensions', 'Packs'), item('workbench.action.openGlobalKeybindings', 'Keyboard Shortcuts'), ...theme()];

export const FILE: MenuInfo = {
  label: 'File',
  items: () => {
    const app = desktop();
    return [
      ...(app
        ? ([
            item('workbench.action.files.openFolder'),
            { text: 'Open Recent', off: !app.recent.length, items: () => app.recent.map((text, i) => ({ text, on: () => askDesktop('recent', i) })) },
            '-',
            item('lay.openWith'),
            item('lay.rescan'),
            item('lay.inBrowser'),
            '-',
          ] as MenuItem[])
        : [item('lay.reload'), '-' as const]),
      { text: 'Preferences', items: preferences },
      '-',
      item('workbench.action.closeActiveEditor'),
      item('workbench.action.closeAllEditors'),
      ...(app ? ([item('workbench.action.closeFolder'), '-', item('workbench.action.quit')] as MenuItem[]) : []),
    ];
  },
};

export const VIEW: MenuInfo = {
  label: 'View',
  items: () => [
    item('workbench.action.showCommands', 'Command Palette...'),
    '-',
    {
      text: 'Appearance',
      items: () => [
        item('workbench.action.toggleSidebarVisibility', 'Primary Side Bar'),
        item('workbench.action.toggleAuxiliaryBar', 'Secondary Side Bar'),
        item('workbench.action.togglePanel', 'Panel'),
        '-',
        item('lay.resetSizes', 'Reset Sizes'),
        ...(host.theme ? [] : (['-', ...themes()] as MenuItem[])),
      ],
    },
    '-',
    item('workbench.view.system', 'System'),
    item('workbench.view.code', 'Code'),
    item('workbench.view.problems', 'Problems Page'),
    item('lay.view.security', 'Security'),
    item('workbench.view.scm', 'Changes'),
    item('workbench.view.extensions', 'Packs'),
    '-',
    ...(store.state.noFolder
      ? [item('workbench.actions.view.problems', 'Problems'), item('workbench.action.output.toggleOutput', 'Output')]
      : ([
          item('lay.panel.details', 'Details'),
          item('workbench.actions.view.problems', 'Problems'),
          item('lay.panel.live', 'Live Calls'),
          item('lay.messages', 'Messages of the Scan'),
          '-',
          item('lay.map.fit'),
          item('lay.map.zoomIn'),
          item('lay.map.zoomOut'),
          item('lay.map.whole'),
          item('lay.map.overview'),
          item(activePage(store.state)?.kind === 'map' ? 'lay.codeMap.unfold' : 'lay.map.unfoldAll'),
          item('lay.map.foldAll'),
        ] as MenuItem[])),
  ],
};

export const GO: MenuInfo = {
  label: 'Go',
  items: () => [
    item('workbench.action.navigateBack', 'Back'),
    item('workbench.action.navigateForward', 'Forward'),
    '-',
    item('workbench.action.quickOpen'),
    item('actions.find', hasFilter() ? 'Find in the List' : 'Find on the Map'),
    '-',
    item('lay.page.function', 'Functions and Routes'),
    item('lay.page.timers', 'Timers'),
    item('lay.page.checks', 'Your Map'),
    '-',
    item('lay.page.table', 'All Code'),
    item('lay.page.flow', 'Calls'),
    item('lay.page.summary', 'About This Project'),
    item('lay.page.cycles', 'Import Cycles'),
  ],
};

export const HELP: MenuInfo = {
  label: 'Help',
  items: () => [
    item('workbench.action.openWalkthrough'),
    item('workbench.action.showCommands'),
    '-',
    item('workbench.action.keybindingsReference'),
    { text: 'Guide on GitHub', href: GUIDE },
    '-',
    item('lay.page.ai', 'Connect AI'),
    ...(store.state.meta ? (['-', { text: `lay ${store.state.meta.toolVersion}`, off: true }] as MenuItem[]) : []),
  ],
};

export const menuBar = (): MenuInfo[] => [FILE, VIEW, GO, HELP];

/** The wheel at the bottom of the icon bar. */
export const MANAGE: MenuInfo = {
  label: 'Manage',
  items: () => [item('workbench.action.showCommands', 'Command Palette...'), '-', ...preferences(), '-', item('workbench.action.openDocumentationUrl')],
};
