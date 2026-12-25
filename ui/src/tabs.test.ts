import { describe, expect, it } from 'vitest';
import type { MetaResponse } from '../../src/model/api';
import { PAGES, PLACES, homeFor, titleOf, type PageKind, type PageRef } from './pages';
import { NO_TABS, closeIn, keepIn, lastIn, moveIn, onlyIn, openIn, pageKey, placeOf, type TabGroup } from './tabs';

const fn = (id: string): PageRef => ({ kind: 'function', id });
const open = (...pages: Array<[PageRef, boolean?]>): TabGroup => pages.reduce((g, [p, keep]) => openIn(g, p, !!keep), NO_TABS);
/** "system function a*": kept pages, the preview with a star, the active one in brackets. */
const show = (g: TabGroup) => g.tabs.map((t, i) => (i === g.active ? `[${pageKey(t.page)}]` : pageKey(t.page)) + (t.preview ? '*' : '')).join(' | ');

describe('pages', () => {
  it('gives each place its home page and its key', () => {
    expect(PLACES.map((p) => [p.id, p.key, p.home])).toEqual([
      ['system', '1', 'system'],
      ['code', '2', 'map'],
      ['problems', '3', 'broken'],
      ['security', '4', 'security'],
      ['changes', '5', 'diff'],
      ['packs', undefined, 'packs'],
    ]);
    for (const p of PLACES) expect(PAGES[p.home].place).toBe(p.id);
  });

  it('puts every page of 0.5.1 in a place', () => {
    const at = (kinds: PageKind[]) => kinds.map((k) => PAGES[k].place);
    expect(at(['system', 'map', 'table', 'flow', 'summary', 'cycles', 'broken', 'diff'])).toEqual(['system', 'code', 'code', 'code', 'code', 'code', 'problems', 'changes']);
    expect(at(['packs', 'ai', 'settings'])).toEqual(['packs', undefined, undefined]);
  });

  it('is titled by its subject when it has one', () => {
    expect(titleOf({ kind: 'system' })).toBe('System map');
    expect(titleOf({ kind: 'function' })).toBe('Functions and routes');
    expect(titleOf(fn('twenty:function:a'), () => 'parcel-webhook')).toBe('parcel-webhook');
    expect(titleOf(fn('twenty:function:label-on-parcel'))).toBe('label-on-parcel');
    expect(titleOf({ kind: 'fields', id: 'x|y/z' })).toBe('z');
    expect(titleOf({ kind: 'security' })).toBe('Security');
    expect(['npm/axios@1.13.0', 'npm/@acme/x@1.0.0-rc.1', 'php/drupal/core@10.1.0', 'php/a/b', 'axios'].map((id) => titleOf({ kind: 'security', id }))).toEqual(['axios 1.13.0', '@acme/x 1.0.0-rc.1', 'drupal/core 10.1.0', 'a/b', 'axios']);
  });
});

describe('tabs', () => {
  it('opens a page in the preview tab, which the next one takes over', () => {
    const g = open([{ kind: 'system' }], [fn('a')]);
    expect(show(g)).toBe('system | [function a]*');
    expect(show(openIn(g, fn('b'), false))).toBe('system | [function b]*');
  });

  it('gives a kept page a tab of its own and leaves the preview tab alone', () => {
    const g = open([{ kind: 'system' }], [fn('a')]);
    expect(show(openIn(g, fn('b'), true))).toBe('system | function a* | [function b]');
  });

  it('keeps the page in the preview tab when it is opened to stay', () => {
    const g = open([{ kind: 'system' }], [fn('a')]);
    expect(show(openIn(g, fn('a'), true))).toBe('system | [function a]');
    expect(show(keepIn(g, 'function a'))).toBe('system | [function a]');
    expect(keepIn(g, 'nothing')).toBe(g);
  });

  it('may show none of its pages, and still closes, moves and opens them', () => {
    const none = { ...open([{ kind: 'system' }, true], [fn('a'), true], [fn('b'), true]), active: -1 };
    expect(show(moveIn(none, 'system', 2))).toBe('function a | function b | system');
    expect(show(closeIn(none, 'function a'))).toBe('system | function b');
    expect(show(openIn(none, { kind: 'map' }, true))).toBe('[map] | system | function a | function b');
    expect(show(onlyIn(none, (i) => i > 0, 'function b'))).toBe('function a | [function b]');
  });

  it('only shows a page that is open, and takes its line', () => {
    const g = open([{ kind: 'source', id: 'file:a.ts', line: 3 }, true], [{ kind: 'map' }]);
    const again = openIn(g, { kind: 'source', id: 'file:a.ts', line: 9 }, false);
    expect(again.tabs).toHaveLength(2);
    expect(again.tabs[again.active].page.line).toBe(9);
    // without a line it stays where it was
    expect(openIn(again, { kind: 'source', id: 'file:a.ts' }, false).tabs[0].page.line).toBe(9);
  });

  it('always keeps the home pages', () => {
    for (const p of PLACES) expect(openIn(NO_TABS, { kind: p.home }, false).tabs[0].preview).toBe(false);
    expect(openIn(NO_TABS, { kind: 'table' }, false).tabs[0].preview).toBe(true);
  });

  it('opens beside the active tab', () => {
    const g = openIn(open([{ kind: 'system' }], [{ kind: 'map' }]), { kind: 'system' }, true);
    expect(show(openIn(g, fn('a'), false))).toBe('system | [function a]* | map');
  });

  it('shows the tab used before when the active one is closed', () => {
    let g = open([{ kind: 'system' }], [{ kind: 'map' }], [{ kind: 'broken' }], [fn('a'), true]);
    g = openIn(g, { kind: 'map' }, true);
    g = closeIn(g, 'map');
    expect(show(g)).toBe('system | broken | [function a]');
    expect(show(closeIn(g, 'system'))).toBe('broken | [function a]');
    expect(closeIn(g, 'nothing')).toBe(g);
  });

  it('puts a tab at another place, and shows the same page as before', () => {
    const g = open([{ kind: 'system' }, true], [{ kind: 'broken' }, true], [{ kind: 'map' }, true]);
    expect(show(moveIn(g, 'map', 0))).toBe('[map] | system | broken');
    expect(show(moveIn(g, 'system', 2))).toBe('broken | [map] | system');
    expect(show(moveIn(g, 'system', 99))).toBe('broken | [map] | system');
    expect(moveIn(g, 'system', 0)).toBe(g);
    expect(moveIn(g, 'nothing', 0)).toBe(g);
  });

  it('is empty after the last one is closed', () => {
    expect(closeIn(open([{ kind: 'system' }]), 'system')).toEqual(NO_TABS);
  });

  it('knows the tab of a place used last, also for a page without a place', () => {
    const g = open([{ kind: 'system' }], [fn('a'), true], [{ kind: 'map' }], [{ kind: 'settings' }]);
    expect(lastIn(g, 'system')).toEqual(fn('a'));
    expect(lastIn(g, 'changes')).toBeUndefined();
    expect(placeOf(g)).toBe('code');
    expect(placeOf(open([{ kind: 'settings' }]))).toBe('system');
  });

  it('tells pages with awkward ids apart', () => {
    const ids = ['a b', 'a', 'b', '', 'a&b=c,d#e'];
    expect(new Set(ids.map((id) => pageKey(fn(id)))).size).toBe(ids.length);
    expect(pageKey({ kind: 'system', id: 'ignored', line: 4 })).toBe('system');
  });
});

describe('the first page', () => {
  const meta = (parts?: MetaResponse['parts']) => ({ parts }) as MetaResponse;
  it('is the System map when there are parts, else the code map, and waits only while nothing is known', () => {
    for (const state of ['ready', 'pending', 'failed'] as const) {
      expect(homeFor(meta({ state, parts: 3, links: 0 }))).toBe('system');
      expect(homeFor(meta({ state, parts: 0, links: 0 }))).toBe('map');
    }
    expect(homeFor(meta({ state: 'failed' }))).toBe('map');
    expect(homeFor(meta({ state: 'pending' }))).toBeUndefined();
    expect(homeFor(meta())).toBe('map');
    expect(homeFor(null)).toBeUndefined();
  });
});
