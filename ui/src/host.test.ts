import { describe, expect, it } from 'vitest';
import script from '../public/theme.js?raw';
import { pickTheme, readHost } from './host';

/** What public/theme.js sets, given what the browser has. */
function firstPaint(getItem: () => string | null, search: string, dark: boolean): string | undefined {
  let set: string | undefined;
  const document = { documentElement: { setAttribute: (_name: string, value: string) => (set = value) } };
  const matchMedia = (q: string) => ({ matches: q.includes('dark') === dark });
  new Function('window', 'localStorage', 'location', 'matchMedia', 'document', script)({}, { getItem }, { search }, matchMedia, document);
  return set;
}

describe('which home the page is in', () => {
  it('is VS Code only when the address says so', () => {
    expect(readHost('?host=vscode&theme=dark')).toEqual({ inEditor: true, theme: 'dark' });
    expect(readHost('?host=vscode&theme=light')).toEqual({ inEditor: true, theme: 'light' });
    expect(readHost('?host=vscode')).toEqual({ inEditor: true });
    expect(readHost('?host=vscode&theme=blue')).toEqual({ inEditor: true });
    for (const s of ['', '?', '?host=other&theme=dark', '?theme=light', '?vscode']) expect(readHost(s)).toEqual({ inEditor: false });
  });
});

describe('dark or light', () => {
  it('is the choice made before, else what the computer says', () => {
    expect(pickTheme('light', {}, true)).toBe('light');
    expect(pickTheme('dark', {}, false)).toBe('dark');
    for (const none of [null, '', 'system', 'junk']) {
      expect(pickTheme(none, {}, true)).toBe('dark');
      expect(pickTheme(none, {}, false)).toBe('light');
    }
  });

  it('is the editor\'s in VS Code, whatever was chosen in a browser', () => {
    expect(pickTheme('light', { theme: 'dark' }, false)).toBe('dark');
  });

  it('is the same before the first paint', () => {
    for (const saved of ['light', 'dark', null, 'junk'])
      for (const search of ['', '?host=vscode&theme=light', '?host=vscode&theme=dark', '?host=vscode', '?theme=light'])
        for (const dark of [true, false]) expect(firstPaint(() => saved, search, dark), `${saved} ${search} ${dark}`).toBe(pickTheme(saved, readHost(search), dark));
  });

  it('comes with the settings that the window of the desktop app hands over', () => {
    const storage = (kept: Map<string, string>) => ({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
    const start = (given: unknown, before: Record<string, string>, inApp = true) => {
      const kept = new Map(Object.entries(before));
      let set = '';
      let address = '';
      const window = inApp ? { layDesktop: {} } : {};
      const location = { search: `?kept=${encodeURIComponent(typeof given === 'string' ? given : JSON.stringify(given))}`, pathname: '/', hash: '#tab=map' };
      const history = { state: null, replaceState: (_s: unknown, _t: string, to: string) => (address = to) };
      new Function('window', 'localStorage', 'location', 'history', 'matchMedia', 'document', script)(window, storage(kept), location, history, () => ({ matches: true }), { documentElement: { setAttribute: (_n: string, v: string) => (set = v) } });
      return { kept: Object.fromEntries(kept), theme: set, address };
    };
    const light = '{"workbench.colorTheme":"light"}';
    expect(start({ 'lay.settings': light, 'lay.sizes': '{"side":300}', 'lay.other': 'x' }, { 'lay.commands': '[]' })).toEqual({ kept: { 'lay.settings': light, 'lay.sizes': '{"side":300}', 'lay.commands': '[]', 'lay.theme': 'light' }, theme: 'light', address: '/#tab=map' });
    // back to the default
    expect(start({ 'lay.settings': '{}' }, { 'lay.theme': 'light' })).toMatchObject({ kept: { 'lay.settings': '{}' }, theme: 'dark' });
    expect(start('{"damaged', { 'lay.theme': 'light' })).toMatchObject({ kept: { 'lay.theme': 'light' }, theme: 'light' });
    // in a browser an address changes nothing
    expect(start({ 'lay.settings': light }, {}, false)).toMatchObject({ kept: {}, theme: 'dark' });
  });

  it('is still set when the browser refuses its storage', () => {
    const refuse = () => {
      throw new Error('refused');
    };
    expect(firstPaint(refuse, '', false)).toBe('light');
    expect(firstPaint(refuse, '?host=vscode&theme=dark', false)).toBe('dark');
  });
});
