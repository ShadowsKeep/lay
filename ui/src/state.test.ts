import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MetaResponse } from '../../src/model/api';
import { pageKey } from './tabs';

type State = typeof import('./state');
let S: State;
let session: Map<string, string>;
let local: Map<string, string>;
const storage = (m: Map<string, string>) => ({ getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
let computerDark: boolean;
let went: string[];
let onComputer: (() => void) | undefined;

/** The page as it starts at an address, with what earlier tests or visits left in the storage. */
async function load(hash = '', refuses = false): Promise<void> {
  vi.resetModules();
  const refused = { get sessionStorage(): never { throw new Error('refused'); }, get localStorage(): never { throw new Error('refused'); } };
  const window = {
    innerWidth: 1400,
    matchMedia: () => ({ get matches() { return computerDark; }, addEventListener: (_: string, f: () => void) => (onComputer = f) }),
    ...(refuses ? {} : { sessionStorage: storage(session), localStorage: storage(local) }),
  };
  if (refuses) Object.defineProperties(window, Object.getOwnPropertyDescriptors(refused));
  vi.stubGlobal('window', window);
  went = [];
  vi.stubGlobal('location', { hash, search: '?host=vscode', pathname: '/', replace: (to: string) => void went.push(to) });
  S = await import('./state');
}
const meta = (parts?: MetaResponse['parts'], root = '/shop') => ({ root, parts }) as MetaResponse;
const ready = { state: 'ready', parts: 20, links: 21 } as const;
const page = () => S.activePage(S.store.state);
const key = () => (page() ? pageKey(page()!) : undefined);
const tabs = () => S.store.state.main.tabs.map((t) => pageKey(t.page) + (t.preview ? '*' : ''));

beforeEach(async () => {
  session = new Map();
  local = new Map();
  computerDark = true;
  await load('#tab=system');
  S.metaArrived(meta(ready));
});

it('names the project in the title of the page', () => {
  const document = { title: 'lay' };
  vi.stubGlobal('document', document);
  S.metaArrived({ ...meta(ready), rootName: 'shop' });
  vi.unstubAllGlobals();
  expect(document.title).toBe('shop - lay');
});

describe('moving around', () => {
  it('goes back through picked things and pages together', () => {
    S.openPage({ kind: 'map' });
    S.selectEntity('file:a.ts');
    S.openPage({ kind: 'function', id: 'fn:a' });
    S.setSystemSelection('obj:parcel');
    S.back();
    expect([key(), S.store.state.systemSelection]).toEqual(['function fn:a', 'fn:a']);
    S.back();
    expect([key(), S.store.state.selection]).toEqual(['map', { type: 'entity', id: 'file:a.ts' }]);
    S.back();
    expect([key(), S.store.state.selection]).toEqual(['map', null]);
    S.back();
    expect(key()).toBe('system');
    S.back();
    expect(key()).toBe('system');
    for (let i = 0; i < 4; i++) S.forward();
    expect([key(), S.store.state.systemSelection]).toEqual(['function fn:a', 'obj:parcel']);
  });

  it('a double click is one step: what its first click picked is not a step of its own', () => {
    S.setSystemSelection('app:shop');
    S.setSystemSelection('pick|app:orders');
    S.setSystemSelection('pair|app:shop|app:orders', true);
    S.back();
    expect(S.store.state.systemSelection).toBe('app:shop');
    S.forward();
    expect(S.store.state.systemSelection).toBe('pair|app:shop|app:orders');
  });

  it('first brings back what was cleared', () => {
    expect(S.canGoBack(S.store.state)).toBe(false);
    S.setSystemSelection('obj:parcel');
    S.setSystemSelection(undefined);
    S.back();
    expect(S.store.state.systemSelection).toBe('obj:parcel');
    S.back();
    expect(S.store.state.systemSelection).toBeNull();
    expect(S.canGoBack(S.store.state)).toBe(false);
  });

  it('forgets the way forward when something else is opened', () => {
    S.openPage({ kind: 'map' });
    S.back();
    S.openPage({ kind: 'timers' });
    S.forward();
    expect(key()).toBe('timers');
    S.back();
    expect(key()).toBe('system');
  });

  it('opens a closed page again in the preview tab', () => {
    S.openPage({ kind: 'function', id: 'fn:a' }, true);
    S.closePage('function fn:a');
    expect(tabs()).toEqual(['system']);
    S.back();
    expect(tabs()).toEqual(['system', 'function fn:a*']);
  });

  it('comes back to where the calls started, and stays there when one of them is picked', () => {
    S.startCalls('sym:a.ts#main');
    S.selectEntity('sym:a.ts#one', { keepFlowRoot: true });
    expect([key(), S.store.state.flowRoot]).toEqual(['flow', 'sym:a.ts#main']);
    S.startCalls('sym:a.ts#one');
    expect(S.store.state.flowRoot).toBe('sym:a.ts#one');
    S.back();
    expect([S.store.state.flowRoot, S.store.state.selection]).toEqual(['sym:a.ts#main', { type: 'entity', id: 'sym:a.ts#one' }]);
    S.back();
    expect([S.store.state.flowRoot, S.store.state.selection]).toEqual(['sym:a.ts#main', { type: 'entity', id: 'sym:a.ts#main' }]);
    S.selectEntity('file:b.ts');
    expect(S.store.state.flowRoot).toBe('file:b.ts');
  });

  it('adds the same page with the same pick once', () => {
    const before = S.store.state.history.length;
    S.openPage({ kind: 'map' });
    S.openPage({ kind: 'map' });
    S.selectEntity('file:a.ts');
    S.selectEntity('file:a.ts');
    S.clearSelection();
    S.selectEntity('file:a.ts');
    expect(S.store.state.history).toHaveLength(before + 2);
  });

  it('remembers 200 steps', () => {
    for (let i = 0; i < 230; i++) S.selectEntity(`file:${i}.ts`);
    expect(S.store.state.history).toHaveLength(200);
    expect(S.store.state.history[199].selection).toEqual({ type: 'entity', id: 'file:229.ts' });
    S.back();
    expect(S.store.state.selection).toEqual({ type: 'entity', id: 'file:228.ts' });
  });

  it('goes to the tab of a place that was used last, else to its home page', () => {
    S.openPage({ kind: 'function', id: 'fn:a' });
    S.goPlace('code');
    expect(key()).toBe('map');
    S.goPlace('system');
    expect(key()).toBe('function fn:a');
    S.goPlace('changes');
    expect(key()).toBe('diff');
  });

  describe('closing the last tab', () => {
    it('goes to the Welcome page, and leaves the side bar as it was', () => {
      S.openPage({ kind: 'table' }, true);
      S.closePage('system');
      S.closePage('table');
      expect([tabs(), S.placeShown(S.store.state), S.everyTabClosed(S.store.state)]).toEqual([['welcome*'], 'code', false]);
      S.openPage({ kind: 'timers' });
      S.closePages('all');
      expect([tabs(), S.placeShown(S.store.state)]).toEqual([['welcome*'], 'system']);
    });

    it('leaves the window empty when it is the Welcome page itself', () => {
      S.closePage('system');
      S.closePage('welcome');
      expect([tabs(), key(), S.placeShown(S.store.state), S.everyTabClosed(S.store.state)]).toEqual([[], undefined, 'system', true]);
      // lay has read the code again
      S.metaArrived(meta(ready));
      expect(tabs()).toEqual([]);
      S.back();
      expect(key()).toBe('welcome');
    });

    it('is taken back by Back', () => {
      S.setSystemSelection('obj:parcel');
      S.closePage('system');
      expect(S.canGoBack(S.store.state)).toBe(true);
      S.back();
      expect([key(), S.store.state.systemSelection]).toEqual(['system', 'obj:parcel']);
    });

    it('is not undone by the icon bar hiding its side bar: a click opens the place', () => {
      S.closePage('system');
      S.clickPlace('system');
      expect([key(), S.store.state.sizes.sideOpen]).toEqual(['system', true]);
      S.closePages('all');
      S.closePages('all');
      S.clickPlace('system');
      expect([key(), S.store.state.sizes.sideOpen]).toEqual(['system', true]);
    });

    it('does not bring the closed tabs back after a reload', async () => {
      S.openPage({ kind: 'timers' }, true);
      S.closePages('all');
      await load('#tab=welcome');
      S.metaArrived(meta(ready));
      expect(tabs()).toEqual(['welcome*']);
      S.closePages('all');
      await load('');
      S.metaArrived(meta(ready));
      expect(tabs()).toEqual(['system']);
    });
  });

  it('makes the tab stay when it is asked to', () => {
    S.openPage({ kind: 'timers' });
    S.keepPage('timers');
    S.openPage({ kind: 'checks' });
    expect(tabs()).toEqual(['system', 'timers', 'checks*']);
  });

  it('opens a page with something picked on it, as one step', () => {
    S.openPage({ kind: 'timers' });
    const before = S.store.state.history.length;
    S.openPage({ kind: 'system' }, false, { system: 'svc:api' });
    expect([key(), S.store.state.systemSelection, S.store.state.history.length]).toEqual(['system', 'svc:api', before + 1]);
    S.openPage({ kind: 'system' }, false, { system: 'svc:web' });
    expect([S.store.state.systemSelection, S.store.state.history.length]).toEqual(['svc:web', before + 2]);
    S.openPage({ kind: 'map' }, false, { selection: { type: 'entity', id: 'file:a.ts' } });
    expect([key(), S.store.state.selection]).toEqual(['map', { type: 'entity', id: 'file:a.ts' }]);
  });

  it('knows when what is picked is gone from the scan, and when it is back', () => {
    const known = () => S.store.state.selAncestors;
    S.setSelAncestors('file:a.ts', [], true);
    expect(known()).toEqual({ id: 'file:a.ts', ancestors: [], gone: true });
    S.setSelAncestors('file:a.ts', []);
    expect(known()).toEqual({ id: 'file:a.ts', ancestors: [] });
  });

  it('picks what the page is about', () => {
    S.selectEntity('file:a.ts');
    S.openPage({ kind: 'fields', id: 'obj:parcel' });
    expect(S.store.state.systemSelection).toBe('obj:parcel');
    expect(S.store.state.selection).toEqual({ type: 'entity', id: 'file:a.ts' });
  });
});

describe('the first page', () => {
  beforeEach(() => session.clear());

  it('is chosen once, as soon as it is known whether there are parts', async () => {
    await load('');
    expect(page()).toBeUndefined();
    S.metaArrived(meta({ state: 'pending' }));
    expect(page()).toBeUndefined();
    S.metaArrived(meta(ready));
    expect(key()).toBe('system');
    S.openPage({ kind: 'timers' });
    S.metaArrived(meta({ state: 'ready', parts: 0, links: 0 }));
    expect(tabs()).toEqual(['system', 'timers*']);
  });

  it('is the code map without parts', async () => {
    await load('');
    S.metaArrived(meta({ state: 'failed' }));
    expect(key()).toBe('map');
  });

  it('does not jump when something was opened meanwhile', async () => {
    await load('');
    S.openPage({ kind: 'map' });
    S.metaArrived(meta(ready));
    expect(tabs()).toEqual(['map']);
  });

  it('is what the address says', async () => {
    await load('#tab=function&sys=fn:a');
    expect(page()).toEqual({ kind: 'function', id: 'fn:a' });
    expect(S.store.state.systemSelection).toBe('fn:a');
    await load('#sel=file:a.ts');
    expect(key()).toBe('map');
  });
});

describe('tabs after a reload', () => {
  const visit = async () => {
    S.openPage({ kind: 'function', id: 'fn:a' }, true);
    S.openPage({ kind: 'timers' });
  };

  it('come back, and the address decides which one is shown', async () => {
    await visit();
    await load('#tab=function&sys=fn:a');
    S.metaArrived(meta(ready));
    expect(tabs()).toEqual(['system', 'function fn:a', 'timers*']);
    expect(key()).toBe('function fn:a');
    await load('#tab=map');
    S.metaArrived(meta(ready));
    expect(key()).toBe('map');
    expect(tabs()).toContain('timers*');
  });

  it('show the last one without an address', async () => {
    await visit();
    await load('');
    S.metaArrived(meta(ready));
    expect(key()).toBe('timers');
  });

  it('do not come back for another project on the same port', async () => {
    await visit();
    await load('');
    S.metaArrived(meta(ready, '/other'));
    expect(tabs()).toEqual(['system']);
  });

  it('never get into another project while the page stays open', async () => {
    await visit();
    S.metaArrived(meta(ready));
    expect(went).toEqual([]);
    const before = session.get('lay.tabs');
    S.metaArrived(meta(ready, '/other'));
    // the page starts again, without the address of the first project
    expect(went).toEqual(['/?host=vscode']);
    S.openPage({ kind: 'cycles' });
    expect(session.get('lay.tabs')).not.toContain('/other');
    expect(before).toContain('/shop');
    expect(S.store.state.meta!.root).toBe('/shop');
  });

  it('read back only what makes sense', () => {
    const group = { tabs: [{ page: { kind: 'map' }, preview: false }, { page: { kind: 'function', id: 'a' }, preview: true }], active: 1, recent: ['function a', 'map'] };
    const text = (g: unknown, root = '/shop') => JSON.stringify({ root, main: g });
    expect(S.readTabs(text(group), '/shop')).toEqual(group);
    expect(S.readTabs(S.writeTabs(group as never, '/shop'), '/shop')).toEqual(group);
    for (const bad of [null, '', '{', 'null', '[]', '{}', text(null), text({}), text({ tabs: [] }), text({ tabs: 'x' }), text(group, '/other')]) expect(S.readTabs(bad, '/shop')).toBeUndefined();
    // a kind that is gone, a page listed twice, a second preview tab, an active tab that is not there
    const odd = S.readTabs(text({ tabs: [null, { page: { kind: 'gone' } }, { page: { kind: 'map' } }, { page: { kind: 'map' } }, { page: { kind: 'timers' }, preview: true }, { page: { kind: 'table' }, preview: true }], active: 99, recent: [1, 'gone', 'map'] }), '/shop')!;
    expect(odd.tabs.map((t) => [t.page.kind, t.preview])).toEqual([['map', false], ['timers', true], ['table', false]]);
    expect(odd.active).toBe(0);
    expect(odd.recent).toEqual(['map']);
  });

  it('are not needed: a browser that refuses its storage still works', async () => {
    await load('#tab=system', true);
    S.metaArrived(meta(ready));
    S.openPage({ kind: 'timers' });
    expect(key()).toBe('timers');
    S.setThemeChoice('light');
    expect(S.store.state.theme).toBe('light');
  });
});

describe('the theme', () => {
  it('follows the computer until one is chosen', async () => {
    expect([S.store.state.themeChoice, S.store.state.theme]).toEqual(['system', 'dark']);
    S.followComputer();
    computerDark = false;
    onComputer!();
    expect(S.store.state.theme).toBe('light');
    S.setThemeChoice('dark');
    expect(local.get('lay.theme')).toBe('dark');
    onComputer!();
    expect(S.store.state.theme).toBe('dark');
    await load('#tab=map');
    expect([S.store.state.themeChoice, S.store.state.theme]).toEqual(['dark', 'dark']);
    S.setThemeChoice('system');
    expect(local.has('lay.theme')).toBe(false);
    expect(S.store.state.theme).toBe('light');
  });
});

describe('the settings', () => {
  it('are saved at once, and only where they differ from the default', () => {
    S.setSetting('workbench.editor.enablePreview', false);
    expect(JSON.parse(local.get('lay.settings')!)).toEqual({ 'workbench.editor.enablePreview': false });
    S.setSetting('workbench.editor.enablePreview', undefined);
    expect(JSON.parse(local.get('lay.settings')!)).toEqual({});
  });

  it('decide how the page starts', async () => {
    session.clear();
    local.set('lay.settings', JSON.stringify({ 'codeMap.hideTests': true, 'codeMap.mostParts': 100, 'live.enabled': false, 'workbench.startPage': 'code', 'workbench.colorTheme': 'light' }));
    await load('');
    expect([S.store.state.hideTests, S.store.state.mapLimit, S.store.state.liveOn, S.store.state.theme]).toEqual([true, 100, false, 'light']);
    S.metaArrived(meta(ready));
    expect(key()).toBe('map');
  });

  it('open every page in a tab of its own without the preview tab', () => {
    S.setSetting('workbench.editor.enablePreview', false);
    S.openPage({ kind: 'timers' });
    S.openPage({ kind: 'table' });
    expect(tabs()).toEqual(['system', 'timers', 'table']);
  });
});

describe('tabs', () => {
  const four = () => {
    for (const kind of ['timers', 'table', 'cycles'] as const) S.openPage({ kind }, true);
  };
  it('close all but one, those to the right, and all', () => {
    four();
    S.closePages('others', 'table');
    expect([tabs(), key()]).toEqual([['table'], 'table']);
    S.openPage({ kind: 'cycles' }, true);
    S.openPage({ kind: 'timers' }, true);
    S.closePages('right', 'table');
    expect([tabs(), key()]).toEqual([['table'], 'table']);
    S.closePages('all');
    expect(tabs()).toEqual(['welcome*']);
  });

  it('go to the next and the one before, around the ends', () => {
    four();
    S.stepTab(1);
    expect(key()).toBe('system');
    S.stepTab(-1);
    expect(key()).toBe('cycles');
  });
});

describe('the panel', () => {
  const panel = () => [S.store.state.sizes.panelOpen, S.store.state.panelTab];

  it('gives the page back when one is opened under a panel that fills the window', () => {
    S.showPanel('problems');
    for (const open of [() => S.openPage({ kind: 'map' }), () => S.openPage({ kind: 'map' }), () => S.goPlace('packs'), () => S.back(), () => S.closePage('map')]) {
      S.store.set({ panelFull: true });
      open();
      expect([S.store.state.panelFull, S.store.state.sizes.panelOpen]).toEqual([false, true]);
    }
  });

  it('gives every bar its first size, and no panel that fills the window', () => {
    S.showPanel('problems');
    S.store.set({ panelFull: true });
    S.resetSizes();
    S.showPanel('problems');
    expect(S.store.state.panelFull).toBe(false);
  });

  it('shows the list of the panel that was shown before a reload', async () => {
    S.showPanel('problems');
    await load('#tab=system');
    expect(S.store.state.panelTab).toBe('problems');
    S.setPanelTab('live');
    await load('#tab=system');
    expect(S.store.state.panelTab).toBe('live');
    local.set('lay.panel', 'nonsense');
    await load('#tab=system');
    expect(S.store.state.panelTab).toBe('details');
  });

  it('opens with the details when something is picked', () => {
    expect(panel()).toEqual([false, 'details']);
    S.pickedOnMap();
    expect(panel()).toEqual([true, 'details']);
    S.showPanel('problems');
    S.pickedOnMap();
    expect(panel()).toEqual([true, 'details']);
  });

  it('stays closed when it was closed by hand, until it is opened by hand', () => {
    S.pickedOnMap();
    S.togglePanel();
    S.pickedOnMap();
    expect(panel()[0]).toBe(false);
    S.togglePanel();
    S.togglePanel();
    S.showPanel('live');
    expect(panel()).toEqual([true, 'live']);
    S.setSizes({ panelOpen: false });
    S.pickedOnMap();
    expect(panel()).toEqual([true, 'details']);
  });

  it('does not open by itself when the setting says no', () => {
    S.setSetting('workbench.panel.openOnPick', false);
    S.pickedOnMap();
    expect(panel()[0]).toBe(false);
  });

  it('closes with the key of the list it shows', () => {
    S.showPanel('problems', true);
    expect(panel()).toEqual([true, 'problems']);
    S.showPanel('live', true);
    expect(panel()).toEqual([true, 'live']);
    S.showPanel('live', true);
    expect(panel()[0]).toBe(false);
  });
});

describe('the search box', () => {
  const now = () => S.store.state.search;
  it('goes from the commands to the search and back, also after a typed ">"', () => {
    S.openSearch();
    S.typeSearch('>');
    S.openSearch();
    expect(now()).toBe('');
    S.openSearch('>');
    expect(now()).toBe('>');
  });

  it('keeps what was typed when its own key is pressed again', () => {
    S.openSearch();
    S.typeSearch('pay');
    S.openSearch();
    expect(now()).toBe('pay');
    S.typeSearch('>theme');
    S.openSearch('>');
    expect(now()).toBe('>theme');
    S.closeSearch();
    S.openSearch();
    expect(now()).toBe('');
  });
});

describe('without a folder', () => {
  beforeEach(async () => {
    local.set('lay.sizes', JSON.stringify({ side: 300, panelOpen: true }));
    await load('');
    S.withoutFolder();
  });

  it('starts with the side bar of the last time and no panel, and saves neither as changed', () => {
    expect([S.store.state.sizes.side, S.store.state.sizes.panelOpen]).toEqual([300, false]);
    S.setSizes({ side: 320 });
    S.togglePanel();
    expect(JSON.parse(local.get('lay.sizes')!)).toMatchObject({ side: 320, panelOpen: true });
    S.togglePanel();
    expect(JSON.parse(local.get('lay.sizes')!)).toMatchObject({ side: 320, panelOpen: true });
  });

  it('shows a place in the side bar without opening a page', () => {
    expect(S.placeShown(S.store.state)).toBe('system');
    S.clickPlace('packs');
    expect([S.placeShown(S.store.state), tabs()]).toEqual(['packs', []]);
    S.clickPlace('packs');
    expect(S.store.state.sizes.sideOpen).toBe(false);
    S.goPlace('code');
    expect([S.placeShown(S.store.state), S.store.state.sizes.sideOpen]).toEqual(['code', true]);
  });

  it('goes back to the Welcome page too, and has no page left when that is closed', () => {
    S.openPage({ kind: 'welcome' });
    S.openPage({ kind: 'ai' });
    expect(tabs()).toEqual(['ai*']);
    S.closePage('ai');
    expect(tabs()).toEqual(['welcome*']);
    S.closePage('welcome');
    expect(tabs()).toEqual([]);
    S.openPage({ kind: 'welcome' });
    S.closePages('all');
    expect(tabs()).toEqual([]);
    S.clickPlace('system');
    expect(S.store.state.sizes.sideOpen).toBe(false);
    S.openPage({ kind: 'welcome' });
    expect(tabs()).toEqual(['welcome*']);
  });
});

describe('the icon bar', () => {
  it('opens a place with its side bar, and hides the side bar on a second click', () => {
    S.clickPlace('code');
    expect([key(), S.store.state.sizes.sideOpen]).toEqual(['map', true]);
    S.clickPlace('code');
    expect([key(), S.store.state.sizes.sideOpen]).toEqual(['map', false]);
    S.clickPlace('changes');
    expect([key(), S.store.state.sizes.sideOpen]).toEqual(['diff', true]);
  });
});
