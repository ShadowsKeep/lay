import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MetaResponse } from '../../src/model/api';

type All = { S: typeof import('./state'); C: typeof import('./commands'); M: typeof import('./frame/menus'); screen: typeof import('./system/screen').screen };
let all: All;

async function load(search = '', desktop = false): Promise<void> {
  vi.resetModules();
  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
  const window = { innerWidth: 1400, matchMedia: () => ({ matches: true, addEventListener: () => {} }), localStorage: storage, sessionStorage: storage, addEventListener: () => {}, ...(desktop ? { layDesktop: { recent: ['C:\\work\\shop', 'C:\\work\\old'] } } : {}) };
  vi.stubGlobal('window', window);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('location', { hash: '#tab=system', search, pathname: '/', replace: () => {} });
  const S = await import('./state');
  const C = await import('./commands');
  const M = await import('./frame/menus');
  const { screen } = await import('./system/screen');
  all = { S, C, M, screen };
  S.metaArrived({ root: '/shop', rootName: 'shop', toolVersion: '1', parts: { state: 'ready', parts: 20, links: 21 } } as MetaResponse);
}
const press = (key: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) => ({ key, ctrlKey: !!mods.ctrl, metaKey: false, altKey: !!mods.alt, shiftKey: !!mods.shift });

beforeEach(() => load());
afterEach(() => vi.unstubAllGlobals());

describe('with the settings open over the page', () => {
  const ctrl = (key: string, shift = false) => all.C.keyDown(press(key, { ctrl: true, shift }), {});
  it('keys do not change what is behind them, and are still not the browser\'s', () => {
    const { S } = all;
    S.openPage({ kind: 'map' }, true);
    ctrl(',');
    expect(S.store.state.box).toBe('settings');
    const before = [S.store.state.sizes, S.store.state.main, S.store.state.liveOn];
    for (const key of ['b', 'j']) expect(ctrl(key), key).toBe(true);
    for (const key of ['m', 'e', 'g', 'x']) expect(ctrl(key, true), key).toBe(true);
    expect([S.store.state.sizes, S.store.state.main, S.store.state.liveOn]).toEqual(before);
    expect(S.store.state.box).toBe('settings');
  });

  it('Ctrl+W closes them, and Ctrl+P, Ctrl+Shift+P and Ctrl+K Ctrl+S put something else in their place', () => {
    const { S } = all;
    const tabs = S.store.state.main;
    ctrl(',');
    ctrl('w');
    expect([S.store.state.box, S.store.state.main]).toEqual([null, tabs]);
    ctrl(',');
    ctrl('k');
    ctrl('s');
    expect(S.store.state.box).toBe('keys');
    ctrl('P', true);
    expect([S.store.state.box, S.store.state.search]).toEqual([null, '>']);
    ctrl(',');
    expect([S.store.state.box, S.store.state.search]).toEqual(['settings', null]);
  });
});

describe('the list of themes', () => {
  it('opened by its key a second time goes on, and Escape gives the old theme back', () => {
    const { S, C } = all;
    const open = () => (C.keyDown(press('k', { ctrl: true }), {}), C.keyDown(press('t', { ctrl: true }), {}));
    S.setThemeChoice('dark');
    open();
    S.store.state.pick!.items.find((i) => i.text === 'Light')!.look!();
    open();
    C.keyDown(press('Escape'), {});
    expect([S.store.state.pick, S.store.state.theme]).toEqual([null, 'dark']);
  });
});

describe('the panel', () => {
  it('closes with the key of the list that is shown, also where the details have a column of their own', () => {
    const { S, C } = all;
    S.openPage({ kind: 'map' }, true);
    S.togglePanel();
    C.run('workbench.actions.view.problems');
    expect(S.store.state.sizes.panelOpen).toBe(false);
    C.run('workbench.actions.view.problems');
    expect([S.store.state.sizes.panelOpen, S.panelShown(S.store.state)]).toEqual([true, 'problems']);
  });
});

describe('the commands', () => {
  it('have an id, a name and keys of their own', () => {
    const { COMMANDS } = all.C;
    expect(new Set(COMMANDS.map((c) => c.id)).size).toBe(COMMANDS.length);
    const names = COMMANDS.filter((c) => !c.hidden).map((c) => all.C.nameOf(c));
    expect(names.filter((n) => /^(\w+): \1\b/.test(n))).toEqual([]);
    expect(new Set(names).size).toBe(names.length);
    const keys = COMMANDS.flatMap((c) => c.keys ?? []);
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
  });

  it('use the names and the keys of VS Code where it has the same command', () => {
    const of = (id: string) => all.C.COMMANDS.find((c) => c.id === id)!;
    expect(
      ['workbench.action.showCommands', 'workbench.action.quickOpen', 'workbench.action.toggleSidebarVisibility', 'workbench.action.togglePanel', 'workbench.action.toggleAuxiliaryBar', 'workbench.action.openSettings', 'workbench.action.openGlobalKeybindings', 'workbench.action.selectTheme', 'workbench.action.navigateBack', 'workbench.action.closeActiveEditor', 'workbench.action.closeAllEditors', 'workbench.actions.view.problems', 'workbench.view.extensions'].map((id) => [all.C.nameOf(of(id)), of(id).keys?.[0]]),
    ).toEqual([
      ['Show All Commands', 'Ctrl+Shift+P'],
      ['Go to Part, File or Code...', 'Ctrl+P'],
      ['View: Toggle Primary Side Bar Visibility', 'Ctrl+B'],
      ['View: Toggle Panel Visibility', 'Ctrl+J'],
      ['View: Toggle Secondary Side Bar Visibility', 'Ctrl+Alt+B'],
      ['Preferences: Open Settings', 'Ctrl+,'],
      ['Preferences: Open Keyboard Shortcuts', 'Ctrl+K Ctrl+S'],
      ['Preferences: Color Theme', 'Ctrl+K Ctrl+T'],
      ['Go Back', 'Alt+LeftArrow'],
      ['View: Close Editor', 'Ctrl+F4'],
      ['View: Close All Editors', 'Ctrl+K Ctrl+W'],
      ['View: Toggle Problems', 'Ctrl+Shift+M'],
      ['View: Show Packs', 'Ctrl+Shift+X'],
    ]);
  });

  it('are all there in every menu that names one', () => {
    for (const menu of [...all.M.menuBar(), all.M.MANAGE]) {
      const look = (items: ReturnType<typeof menu.items>) => {
        for (const item of items) if (item !== '-') expect(item.text, menu.label).not.toContain('undefined'), item.items && look(item.items());
      };
      look(menu.items());
      expect(menu.items().length).toBeGreaterThan(0);
    }
  });
});

describe('a key', () => {
  it('runs its command', () => {
    expect(all.C.keyDown(press('b', { ctrl: true }), {})).toBe(true);
    expect(all.S.store.state.sizes.sideOpen).toBe(false);
    all.C.keyDown(press('P', { ctrl: true, shift: true }), {});
    expect(all.S.store.state.search).toBe('>');
  });

  it('is left alone when its command does not apply here', () => {
    expect(all.C.keyDown(press('['), {})).toBe(false);
    expect(all.C.keyDown(press('f', { ctrl: true }), {})).toBe(false);
  });

  it('waits for the second of two, and says so', () => {
    all.C.keyDown(press('k', { ctrl: true }), {});
    expect(all.S.store.state.keyNote).toBe('(Ctrl+K) was pressed. Waiting for second key of chord...');
    all.C.keyDown(press('s', { ctrl: true }), {});
    expect([all.S.store.state.box, all.S.store.state.keyNote]).toEqual(['keys', null]);
    all.C.keyDown(press('Escape'), {});
    expect(all.S.store.state.box).toBe(null);
    all.C.keyDown(press('k', { ctrl: true }), {});
    all.C.keyDown(press('q'), {});
    expect(all.S.store.state.keyNote).toBe('The key combination (Ctrl+K, Q) is not a command.');
  });

  it('Escape takes back what is picked in the code only where it is shown', () => {
    const picked = () => all.S.store.state.selection;
    all.S.openPage({ kind: 'map' });
    all.S.selectEntity('file:a.ts');
    for (const kind of ['settings', 'timers', 'packs', 'ai'] as const) {
      all.S.openPage({ kind });
      all.C.keyDown(press('Escape'), {});
      expect(picked(), kind).toEqual({ type: 'entity', id: 'file:a.ts' });
    }
    all.S.openPage({ kind: 'broken' });
    all.C.keyDown(press('Escape'), {});
    expect(picked()).toBe(null);
  });

  it('leaves VS Code its own', async () => {
    await load('?host=vscode');
    expect(all.C.keyDown(press('b', { ctrl: true }), {})).toBe(false);
    expect(all.C.keyDown(press('/'), {})).toBe(true);
    expect(all.S.store.state.search).toBe('');
  });
});

describe('the tick at the side bar', () => {
  const tick = () => all.C.COMMANDS.find((c) => c.id === 'workbench.action.toggleSidebarVisibility')!.checked!();
  it('says whether it is there, also in a narrow window, where it lies over the page', () => {
    expect(tick()).toBe(true);
    window.innerWidth = 600;
    expect(tick()).toBe(false);
    all.S.toggleSide();
    expect(tick()).toBe(true);
    all.S.toggleSide();
    expect([tick(), all.S.store.state.sizes.sideOpen]).toEqual([false, true]);
  });
});

describe('the list of commands', () => {
  const names = (q: string, recent: string[] = []) => all.C.findCommands(q, recent).map((f) => all.C.nameOf(f.command));
  it('finds words in any order', () => {
    expect(names('theme color')).toEqual(['Preferences: Color Theme']);
    // the second one is there only beside a page about code
    all.S.openPage({ kind: 'system' });
    expect(names('bar side toggle')).toEqual(['View: Toggle Primary Side Bar Visibility']);
    all.S.openPage({ kind: 'map' });
    expect(names('bar side toggle')).toEqual(['View: Toggle Primary Side Bar Visibility', 'View: Toggle Secondary Side Bar Visibility']);
    expect(names('no such thing')).toEqual([]);
  });

  it('has those used last at the top, and leaves out what does not apply', () => {
    const found = all.C.findCommands('', ['workbench.action.togglePanel', 'gone']);
    expect(found.slice(0, 2).map((f) => [f.command.id, f.group])).toEqual([['workbench.action.togglePanel', 'recently used'], [expect.any(String), 'other commands']]);
    expect(found.some((f) => f.command.id === 'workbench.action.navigateBack')).toBe(false);
    expect(found.some((f) => f.command.id === 'workbench.action.files.openFolder')).toBe(false);
  });
});

describe('without a folder', () => {
  it('there is nothing about a project, and all about folders and packs', async () => {
    await load('', true);
    all.S.withoutFolder();
    const ids = all.C.findCommands('', []).map((f) => f.command.id);
    expect(ids).toEqual(expect.arrayContaining(['workbench.action.files.openFolder', 'workbench.action.openRecent', 'workbench.view.extensions', 'workbench.action.openSettings', 'workbench.action.openWalkthrough', 'lay.kit.import', 'lay.kit.export', 'lay.page.ai']));
    expect(ids.filter((id) => ['lay.rescan', 'lay.inBrowser', 'workbench.action.closeFolder', 'lay.reload', 'lay.page.table', 'lay.live.toggle', 'lay.panel.details', 'lay.map.fit'].includes(id))).toEqual([]);
    all.S.store.set({ opening: { folder: 'C:\\work\\shop', phase: 'failed', seconds: 0, log: [] } });
    const later = all.C.findCommands('', []).map((f) => f.command.id);
    expect(later).toEqual(expect.arrayContaining(['workbench.action.closeFolder', 'lay.rescan']));
  });

  it.each([
    ['lay.kit.import', 'kitImport'],
    ['lay.kit.export', 'kitExport'],
  ])('%s has the packs beside its page', async (id, kind) => {
    await load('', true);
    all.S.withoutFolder();
    all.C.run(id);
    expect(all.S.activePage(all.S.store.state)?.kind).toBe(kind);
    expect(all.S.placeShown(all.S.store.state)).toBe('packs');
    // in a narrow window the side bar would lie over the page that was asked for
    expect(all.S.store.state.sideOver).toBe(false);
  });

  it('those that need its page are not there with one', () => {
    const ids = all.C.findCommands('', []).map((f) => f.command.id);
    expect(ids.filter((id) => id.startsWith('lay.kit.') || id === 'workbench.action.openWalkthrough')).toEqual(['workbench.action.openWalkthrough']);
  });
});

describe('in the desktop app', () => {
  it('there are commands for folders, and a File menu', async () => {
    await load('', true);
    const file = all.M.menuBar()[0];
    expect(file.label).toBe('File');
    const texts = file.items().map((i) => (i === '-' ? '-' : i.text));
    expect(texts.slice(0, 3)).toEqual(['Open Folder...', 'Open Recent', '-']);
    const recent = file.items().find((i) => i !== '-' && i.text === 'Open Recent');
    expect(recent !== '-' && recent!.items!().map((i) => i !== '-' && i.text)).toEqual(['C:\\work\\shop', 'C:\\work\\old']);
  });
});
