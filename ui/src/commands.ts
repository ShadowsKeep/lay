/**
 * Everything the page can do, once: the menus, the keys, the icons, the command list and the list of keys come from
 * here. Where VS Code has the same command, its id, name and keys are used.
 */
import { codeMap, drawing } from './map/handle';
import { askDesktop, desktop, folderName, keepInApp } from './desktop';
import { widthOf } from './frame/sizes';
import { keyResult, keysShown, type Bound, type Press } from './keys';
import { loadMeta } from './live';
import { PAGES, type PageKind } from './pages';
import {
  activePage, back, bumpData, canGoBack, canGoForward, clearSelection, closePage, closePages, closeSearch, forward, goPlace, hasDetailsColumn, host, keepPage, openBox, openPage, openPick, openSearch,
  requestFit, requestZoom, resetSizes, setSetting, setSizes, showPanel, sideShown, stepTab, store, togglePanel, toggleSide, type ThemeChoice, setExpanded,
} from './state';
import { securityData } from './security/data';
import { systemData } from './system/data';
import { screen } from './system/screen';
import { pageKey } from './tabs';
import { valueOf } from './settings';

export interface Command extends Bound {
  category?: string;
  title: string;
  /** Does it apply now? */
  when?: () => boolean;
  /** For one that is on or off. */
  checked?: () => boolean;
  /** Not in the command list. */
  hidden?: true;
  /** Its keys also count while the settings are open over the page: it closes them, or puts something else there. */
  overBox?: true;
  run: () => void;
}

export const GUIDE = 'https://github.com/ShadowsKeep/lay#readme';

const now = () => store.state;
const kind = () => activePage(now())?.kind;
const onMap = () => kind() === 'system' && !!screen.get()?.view;
/** Something is drawn that can be made larger and smaller. */
const onDrawing = () => kind() === 'map' || onMap() || (kind() === 'function' && !!drawing.fit);
const wholeMap = () => onMap() && !!screen.get()?.whole;
/** The pages with a list that a field narrows, in the page or in its side bar. */
export const hasFilter = () => ['broken', 'table', 'cycles'].includes(kind() ?? '');
function toFilter(): void {
  const field = () => document.querySelector<HTMLInputElement>('input[data-find]');
  if (field()) return field()!.select();
  if (!sideShown(now())) toggleSide();
  requestAnimationFrame(() => field()?.select());
}
/** The details of code: a column beside the page, or under it where there is no room for one. */
const besidePage = () => widthOf(window.innerWidth) === 'wide';
export const secondShown = (s = now()) => hasDetailsColumn(s) && (besidePage() ? s.sizes.secondOpen : s.detailsOpen);
const toggleSecond = () => (besidePage() ? setSizes({ secondOpen: !now().sizes.secondOpen }) : store.set({ detailsOpen: !now().detailsOpen }));
const inApp = () => !!desktop();
const menuBar = () => document.querySelector<HTMLElement>('.title-row .menu-button');
/** To the row of menus, and from there back to the page. */
export function focusMenuBar(): void {
  const { activeElement } = document;
  if (activeElement instanceof HTMLElement && activeElement.closest('.menu-bar')) activeElement.blur();
  else menuBar()?.focus();
}
const hasFolder = () => !now().noFolder;
/** A folder is open in lay's own window, or on its way, or could not be opened. */
const openInApp = () => inApp() && (hasFolder() || !!now().opening);
const act = () => screen.get()!.act;
const themeIsOurs = () => !host.theme;

/** Asks lay again for everything that is shown. */
export function reload(): void {
  void loadMeta();
  bumpData();
  systemData.refresh();
  securityData.refresh();
}

/** Asks the services again: only where a person has agreed to it already. */
const canCheck = () => hasFolder() && !!securityData.get().answer?.canCheck && !securityData.get().answer?.busy;
function checkNow(): void {
  // the overview says why nothing was done, the page of a package does not
  openPage({ kind: 'security' });
  void securityData.press('check', {});
}

/** Closes what is open over the page, one thing at a time, and then takes the choice back where it is shown. */
function escape(): void {
  const s = now();
  if (s.menuAt) store.set({ menuAt: null });
  else if (s.search !== null) closeSearch();
  else if (s.box) store.set({ box: null });
  else if (s.messagesOpen) store.set({ messagesOpen: false });
  else if (s.sideOver) store.set({ sideOver: false });
  else if (kind() === 'system') screen.get()?.act.escape();
  else if (hasDetailsColumn(s)) clearSelection();
}

export const THEMES: ReadonlyArray<readonly [ThemeChoice, string]> = [
  ['dark', 'Dark'],
  ['light', 'Light'],
  ['system', 'Same as the Computer'],
];

/** As in VS Code: the page shows each theme while it is the one that Enter would take. */
function pickTheme(): void {
  const before = now().themeChoice;
  const take = (choice: ThemeChoice) => setSetting('workbench.colorTheme', choice);
  openPick({
    hint: 'Select Color Theme (Up/Down Keys to Preview)',
    items: THEMES.map(([choice, text]) => ({ text, now: choice === before, on: () => take(choice), look: () => take(choice) })),
    left: () => take(before),
  });
}

export const recentFolders = () => (desktop()?.recent ?? []).map((folder, i) => ({ text: folderName(folder), about: folder, on: () => askDesktop('recent', i) }));

export function pickRecent(): void {
  openPick({ hint: 'Select to open', items: recentFolders() });
}

const page = (k: PageKind, title = PAGES[k].title, when: () => boolean = hasFolder): Command => ({ id: `lay.page.${k}`, title: `Go to ${title}`, when, checked: () => kind() === k, run: () => openPage({ kind: k }) });

/** Only without a folder: the packs come beside the page. */
function openKits(kind: 'kitImport' | 'kitExport'): void {
  store.set((s) => ({ sidePlace: 'packs', kitAsked: s.kitAsked + (kind === 'kitImport' ? 1 : 0) }));
  openPage({ kind });
}

export const COMMANDS: readonly Command[] = [
  { id: 'workbench.action.showCommands', title: 'Show All Commands', keys: ['Ctrl+Shift+P', 'F1'], overBox: true, run: () => openSearch('>') },
  { id: 'workbench.action.quickOpen', get title() { return hasFolder() ? 'Go to Part, File or Code...' : 'Go to Folder...'; }, keys: ['Ctrl+P', '/'], overBox: true, run: () => openSearch() },
  { id: 'workbench.action.navigateBack', title: 'Go Back', keys: ['Alt+LeftArrow', '['], when: () => canGoBack(now()), run: back },
  { id: 'workbench.action.navigateForward', title: 'Go Forward', keys: ['Alt+RightArrow', ']'], when: () => canGoForward(now()), run: forward },

  { id: 'workbench.view.system', category: 'View', title: 'Show System', keys: ['Ctrl+Shift+E', '1'], run: () => goPlace('system') },
  { id: 'workbench.view.code', category: 'View', title: 'Show Code', keys: ['2'], run: () => goPlace('code') },
  { id: 'workbench.view.problems', category: 'View', title: 'Show Problems Page', keys: ['3'], run: () => goPlace('problems') },
  { id: 'lay.view.security', category: 'View', title: 'Show Security', keys: ['4'], run: () => goPlace('security') },
  { id: 'workbench.view.scm', category: 'View', title: 'Show Changes', keys: ['Ctrl+Shift+G', '5'], run: () => goPlace('changes') },
  { id: 'workbench.view.extensions', category: 'View', title: 'Show Packs', keys: ['Ctrl+Shift+X'], run: () => goPlace('packs') },
  page('function', 'Functions and Routes'),
  page('timers'),
  page('checks', 'Your Map'),
  page('table', 'All Code'),
  page('flow'),
  page('summary', 'About This Project'),
  page('cycles', 'Import Cycles'),
  page('ai', PAGES.ai.title, () => true),

  { id: 'workbench.action.toggleSidebarVisibility', category: 'View', title: 'Toggle Primary Side Bar Visibility', keys: ['Ctrl+B'], checked: () => sideShown(now()), run: toggleSide },
  { id: 'workbench.action.toggleAuxiliaryBar', category: 'View', title: 'Toggle Secondary Side Bar Visibility', keys: ['Ctrl+Alt+B'], when: () => hasDetailsColumn(now()), checked: () => secondShown(), run: toggleSecond },
  { id: 'workbench.action.togglePanel', category: 'View', title: 'Toggle Panel Visibility', keys: ['Ctrl+J'], checked: () => now().sizes.panelOpen, run: togglePanel },
  { id: 'workbench.action.toggleMaximizedPanel', category: 'View', title: 'Toggle Maximized Panel', when: () => now().sizes.panelOpen, checked: () => now().panelFull, run: () => store.set({ panelFull: !now().panelFull }) },
  { id: 'lay.panel.details', category: 'View', title: 'Toggle Details', when: hasFolder, run: () => (hasDetailsColumn(now()) ? toggleSecond() : showPanel('details', true)) },
  { id: 'workbench.actions.view.problems', category: 'View', title: 'Toggle Problems', keys: ['Ctrl+Shift+M'], run: () => showPanel('problems', true) },
  { id: 'lay.panel.live', category: 'View', title: 'Toggle Live Calls', when: hasFolder, run: () => showPanel('live', true) },
  { id: 'workbench.action.output.toggleOutput', category: 'View', title: 'Toggle Output', keys: ['Ctrl+Shift+U'], when: () => !hasFolder(), run: () => showPanel('output', true) },
  { id: 'lay.resetSizes', category: 'View', title: 'Reset Sizes of the Side Bars and the Panel', run: resetSizes },
  { id: 'lay.messages', category: 'View', title: 'Toggle Messages of the Scan', when: () => !!now().meta?.diagnostics?.length, checked: () => now().messagesOpen, run: () => store.set({ messagesOpen: !now().messagesOpen }) },

  {
    id: 'workbench.action.closeActiveEditor', category: 'View', title: 'Close Editor', keys: ['Ctrl+F4', 'Ctrl+W'], overBox: true, when: () => !!now().box || !!activePage(now()),
    run: () => (now().box ? openBox(null) : closePage(pageKey(activePage(now())!))),
  },
  { id: 'workbench.action.closeOtherEditors', category: 'View', title: 'Close Other Editors', when: () => now().main.tabs.length > 1, run: () => closePages('others', pageKey(activePage(now())!)) },
  { id: 'workbench.action.closeAllEditors', category: 'View', title: 'Close All Editors', keys: ['Ctrl+K Ctrl+W'], when: () => !!activePage(now()), run: () => closePages('all') },
  { id: 'workbench.action.keepEditor', category: 'View', title: 'Keep Editor', keys: ['Ctrl+K Enter'], when: () => !!now().main.tabs[now().main.active]?.preview, run: () => keepPage(pageKey(activePage(now())!)) },
  { id: 'workbench.action.nextEditor', category: 'View', title: 'Open Next Editor', keys: ['Ctrl+PageDown'], when: () => now().main.tabs.length > 1, run: () => stepTab(1) },
  { id: 'workbench.action.previousEditor', category: 'View', title: 'Open Previous Editor', keys: ['Ctrl+PageUp'], when: () => now().main.tabs.length > 1, run: () => stepTab(-1) },

  { id: 'workbench.action.openSettings', category: 'Preferences', title: 'Open Settings', keys: ['Ctrl+,'], overBox: true, run: () => openBox('settings') },
  { id: 'workbench.action.openGlobalKeybindings', category: 'Preferences', title: 'Open Keyboard Shortcuts', keys: ['Ctrl+K Ctrl+S'], overBox: true, run: () => openBox('keys') },
  { id: 'workbench.action.selectTheme', category: 'Preferences', title: 'Color Theme', keys: ['Ctrl+K Ctrl+T'], overBox: true, when: themeIsOurs, run: pickTheme },
  { id: 'workbench.action.toggleLightDarkThemes', category: 'Preferences', title: 'Toggle between Light/Dark Themes', when: themeIsOurs, run: () => setSetting('workbench.colorTheme', now().theme === 'dark' ? 'light' : 'dark') },
  {
    id: 'workbench.action.togglePreview', category: 'Preferences', title: 'Toggle Preview Editors', checked: () => valueOf(now().settings, 'workbench.editor.enablePreview'),
    run: () => setSetting('workbench.editor.enablePreview', !valueOf(now().settings, 'workbench.editor.enablePreview')),
  },

  { id: 'lay.map.fit', category: 'Map', title: 'Fit to Window', keys: ['F'], when: onDrawing, run: () => (kind() === 'map' ? requestFit() : onMap() ? act().fit() : drawing.fit!()) },
  { id: 'lay.map.zoomIn', category: 'Map', title: 'Zoom In', keys: ['=', '+'], when: onDrawing, run: () => requestZoom(1.25) },
  { id: 'lay.map.zoomOut', category: 'Map', title: 'Zoom Out', keys: ['-'], when: onDrawing, run: () => requestZoom(0.8) },
  // the Code map has no list of its own to narrow: the search over parts and code finds what is on it
  { id: 'editor.action.nextMatchFindAction', title: 'Find Next', keys: ['F3'], when: onMap, run: () => act().nextMatch(1) },
  { id: 'editor.action.previousMatchFindAction', title: 'Find Previous', keys: ['Shift+F3'], when: onMap, run: () => act().nextMatch(-1) },
  { id: 'actions.find', title: 'Find', keys: ['Ctrl+F'], when: () => onMap() || kind() === 'map' || hasFilter(), run: () => (onMap() ? act().find(true) : kind() === 'map' ? openSearch() : toFilter()) },
  { id: 'lay.map.whole', category: 'Map', title: 'Show Every Part', when: () => onMap() && !wholeMap(), run: () => act().toWhole() },
  { id: 'lay.map.overview', category: 'Map', title: 'Show Overview', when: wholeMap, run: () => act().toOverview() },
  { id: 'lay.map.unfoldAll', category: 'Map', title: 'Expand All', keys: ['Ctrl+K Ctrl+J'], when: wholeMap, run: () => act().expandAll() },
  { id: 'lay.codeMap.unfold', category: 'Map', title: 'Expand One Level', when: () => kind() === 'map' && !!codeMap.unfold, run: () => codeMap.unfold!() },
  { id: 'lay.map.foldAll', category: 'Map', title: 'Collapse All', keys: ['Ctrl+K Ctrl+0'], when: () => wholeMap() || (kind() === 'map' && now().expanded.length > 0), run: () => (kind() === 'map' ? setExpanded([]) : act().collapseAll()) },
  { id: 'lay.map.foldAgain', category: 'Map', title: 'Fold as at the Start', when: wholeMap, run: () => act().foldAgain() },
  { id: 'lay.map.onlyProblems', category: 'Map', title: 'Show Only Parts with Problems', when: wholeMap, checked: () => !!screen.get()?.filters.onlyIssues, run: () => act().setFilters({ ...screen.get()!.filters, onlyIssues: !screen.get()!.filters.onlyIssues }) },
  { id: 'lay.map.hideWorkedOut', category: 'Map', title: 'Hide Worked Out Links', when: wholeMap, checked: () => !!screen.get()?.filters.hideInferred, run: () => act().setFilters({ ...screen.get()!.filters, hideInferred: !screen.get()!.filters.hideInferred }) },
  { id: 'lay.map.reset', category: 'Map', title: 'Clear All Filters', when: () => wholeMap() && !!screen.get()?.filtered, run: () => act().resetFilters() },
  { id: 'lay.live.toggle', category: 'Live', title: 'Toggle Live Traffic', when: hasFolder, checked: () => now().liveOn, run: () => setSetting('live.enabled', !now().liveOn) },
  { id: 'lay.security.check', category: 'Security', title: 'Check Now', when: canCheck, run: checkNow },
  { id: 'lay.reload', category: 'lay', title: 'Reload', when: hasFolder, run: reload },

  { id: 'lay.kit.import', category: 'Packs', title: 'Import a Kit...', when: () => !hasFolder(), run: () => openKits('kitImport') },
  { id: 'lay.kit.export', category: 'Packs', title: 'Save a Kit from a Folder...', when: () => !hasFolder(), run: () => openKits('kitExport') },

  { id: 'workbench.action.files.openFolder', category: 'File', title: 'Open Folder...', keys: ['Ctrl+K Ctrl+O'], overBox: true, when: inApp, run: () => askDesktop('open') },
  { id: 'lay.openWith', category: 'File', title: 'Open Folder with a Settings File...', when: inApp, run: () => askDesktop('open-with') },
  { id: 'workbench.action.openRecent', category: 'File', title: 'Open Recent...', keys: ['Ctrl+R'], overBox: true, when: () => !!desktop()?.recent.length, run: pickRecent },
  { id: 'lay.rescan', category: 'File', title: 'Scan Again', when: openInApp, run: () => askDesktop('rescan') },
  { id: 'lay.inBrowser', category: 'File', title: 'Open in Browser', when: () => inApp() && hasFolder(), run: () => askDesktop('browser') },
  { id: 'workbench.action.closeFolder', category: 'File', title: 'Close Folder', keys: ['Ctrl+K F'], overBox: true, when: openInApp, run: () => askDesktop('close-folder') },
  { id: 'workbench.action.quit', category: 'File', title: 'Exit', when: inApp, run: () => askDesktop('exit') },

  { id: 'workbench.action.openWalkthrough', category: 'Help', title: 'Welcome', run: () => openPage({ kind: 'welcome' }) },
  { id: 'workbench.action.keybindingsReference', category: 'Help', title: 'Keyboard Shortcuts Reference', run: () => openBox('keys') },
  { id: 'workbench.action.openDocumentationUrl', category: 'Help', title: 'Guide on GitHub', run: () => void window.open(GUIDE, '_blank', 'noreferrer') },
  { id: 'workbench.actions.menubar.focus', category: 'View', title: 'Focus Application Menu', keys: ['F10', 'Alt+F10'], run: focusMenuBar },
  { id: 'lay.escape', title: 'Close What Is Open', keys: ['Escape'], always: true, hidden: true, overBox: true, run: escape },
];

const byId = new Map(COMMANDS.map((c) => [c.id, c]));

export const applies = (c: Command): boolean => c.when?.() ?? true;
export const nameOf = (c: Command): string => (c.category ? `${c.category}: ${c.title}` : c.title);
export const commandOf = (id: string): Command => {
  const command = byId.get(id);
  if (!command) throw new Error(`no command ${id}`);
  return command;
};
/** The keys that work here. */
export const keysOf = (c: Command): readonly string[] => keysShown(c, { inEditor: host.inEditor, inApp: inApp() });
/** The key that is shown for it, if one works here. */
export const keyFor = (id: string): string | undefined => keysOf(commandOf(id))[0];

export function run(id: string): void {
  const command = commandOf(id);
  if (applies(command)) command.run();
}

// ------------------------------------------------------------------ keys

const WAIT_MS = 5000;
let waiting: string | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

/** A short word in the status bar. */
export function say(keyNote: string | null, ms?: number): void {
  clearTimeout(timer);
  store.set({ keyNote });
  if (ms)
    timer = setTimeout(() => {
      waiting = undefined;
      store.set({ keyNote: null });
    }, ms);
}

export const onMac = (): boolean => /^Mac/.test(navigator.platform);

/** True: the key was lay's, and nobody else should get it. */
export function keyDown(e: Press, at: { typing?: boolean }): boolean {
  const s = now();
  const over = s.search !== null || !!s.box || !!s.menuAt;
  const result = keyResult(COMMANDS.filter(applies), e, { typing: !!at.typing, over, inEditor: host.inEditor, mac: onMac(), waiting });
  if (!result) return false;
  waiting = undefined;
  if ('wait' in result) {
    waiting = result.wait;
    say(`(${result.wait}) was pressed. Waiting for second key of chord...`, WAIT_MS);
  } else if ('none' in result) {
    const keys = result.none?.split(' ').map((k) => (k.length === 1 ? k.toUpperCase() : k));
    say(keys ? `The key combination (${keys.join(', ')}) is not a command.` : null, 3000);
  } else {
    if (s.keyNote) say(null);
    // what is behind the open settings stays as it is
    if (!s.box || commandOf(result.run).overBox) run(result.run);
  }
  return true;
}

// ------------------------------------------------------------------ the command list

const LS_RECENT = 'lay.commands';
const MOST_RECENT = 8;

export function recentCommands(): string[] {
  try {
    const list: unknown = JSON.parse(window.localStorage.getItem(LS_RECENT) ?? '[]');
    return Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function runFromList(id: string): void {
  try {
    window.localStorage.setItem(LS_RECENT, JSON.stringify([id, ...recentCommands().filter((x) => x !== id)].slice(0, MOST_RECENT)));
    keepInApp();
  } catch {
    /* not remembered */
  }
  run(id);
}

export interface FoundCommand {
  command: Command;
  /** On the first one of each group. */
  group?: string;
}

/** Those used last first, then by name. Every word must be in the name, in any order. */
export function findCommands(query: string, recent: readonly string[]): FoundCommand[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = COMMANDS.filter((c) => !c.hidden && applies(c) && words.every((w) => nameOf(c).toLowerCase().includes(w)));
  const used = recent.flatMap((id) => found.find((c) => c.id === id) ?? []);
  const rest = found.filter((c) => !used.includes(c)).sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  const first = (list: Command[], group: string): FoundCommand[] => list.map((command, i) => (i || !used.length ? { command } : { command, group }));
  return [...first(used, 'recently used'), ...first(rest, 'other commands')];
}

