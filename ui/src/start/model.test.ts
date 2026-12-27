import { describe, expect, it } from 'vitest';
import { folderName } from '../desktop';
import { STAGES, aboutScan, kitRows, openingOf, packState, printable, scanCounts, sideGroups, stageOf, type Kit, type LibraryKit, type Status } from './model';

const status = (s: Partial<Status>): Status => ({ state: 'idle', project: null, seconds: 0, log: [], error: null, ...s });
const shop = { folder: 'C:\\work\\shop', config: null };

describe('a folder that is being opened', () => {
  it('is one that is scanned, waited for, or failed', () => {
    expect(openingOf(status({}))).toBeNull();
    expect(openingOf(status({ project: shop }))).toBeNull();
    expect(openingOf(status({ state: 'scanning', project: shop, seconds: 12, log: ['a'] }))).toEqual({ folder: shop.folder, phase: 'scanning', seconds: 12, log: ['a'] });
    expect(openingOf(status({ state: 'opening', project: shop }))).toMatchObject({ phase: 'opening' });
    expect(openingOf(status({ project: shop, error: 'No Node' }))).toMatchObject({ folder: shop.folder, phase: 'failed', error: 'No Node' });
    expect(openingOf(status({ error: 'No Node' }))).toMatchObject({ folder: '', phase: 'failed' });
  });

  it('is as far as the last step that lay spoke of', () => {
    expect(stageOf([], 'scanning')).toBe(0);
    expect(stageOf(['discovering programs in /shop'], 'scanning')).toBe(0);
    expect(stageOf(['discovering programs in /shop', 'building 3 programs'], 'scanning')).toBe(1);
    // a folder that is read one program at a time, when the first lines are out of the log
    expect(stageOf(['read 40 of 149 programs'], 'scanning')).toBe(1);
    expect(stageOf(['extracted facts', 'building 3 programs'], 'scanning')).toBe(2);
    expect(stageOf(['scanned in 3 s'], 'scanning')).toBe(3);
    expect(stageOf([], 'opening')).toBe(STAGES.length - 1);
  });
});

describe('a folder that was opened before', () => {
  it('is named by its last part', () => {
    expect(['C:\\work\\shop', '/home/a/shop/', 'C:\\'].map(folderName)).toEqual(['shop', 'shop', 'C:']);
  });

  it('says what the last scan found, the worst first', () => {
    expect(scanCounts({ ...shop, counts: { nodes: 20, links: 1, errors: 2, warnings: 3 } })).toEqual({ tone: 'error', state: '2 errors', size: '20 parts, 1 link' });
    expect(scanCounts({ ...shop, counts: { nodes: 1, links: 0, errors: 0, warnings: 1 } })).toEqual({ tone: 'warn', state: '1 warning', size: '1 part, 0 links' });
    expect(scanCounts({ ...shop, counts: { nodes: 1, links: 0, errors: 0, warnings: 0 } })).toMatchObject({ tone: 'ok', state: 'No problems' });
    expect(scanCounts({ ...shop, missing: true })).toEqual({ tone: 'warn', state: 'The folder is not there' });
    expect(scanCounts(shop)).toBeUndefined();
  });

  it('is explained on hover', () => {
    const now = Date.parse('2026-01-02T12:00:00Z');
    expect(aboutScan({ ...shop, config: 'C:\\lay.json', scannedAt: '2026-01-02T09:00:00Z', counts: { nodes: 20, links: 21, errors: 0, warnings: 0 } }, now)).toBe('C:\\work\\shop\n20 parts, 21 links. No problems\nScanned 3 hours ago\nSettings file: C:\\lay.json');
    expect(aboutScan(shop, now)).toBe('C:\\work\\shop');
  });
});

const code = { name: 'laravel', type: 'code', sha256: 'f'.repeat(64) };
const mine: Kit = { name: 'mine', version: '1.0.0', description: 'My stack', packs: [{ ...code, trusted: false, active: false }, { name: 'rules', type: 'rules' }] };
const php: LibraryKit = { name: 'php', version: '1.1.0', description: 'PHP and Laravel', packs: [code], state: 'not-added' };

describe('packs', () => {
  it('say whether they run', () => {
    expect(packState({ name: 'a', type: 'rules' })).toEqual({ text: 'Rules only. On', on: true });
    expect(packState({ name: 'a', type: 'rules', active: false })).toEqual({ text: 'Rules only. Not loaded', on: false });
    expect(packState({ ...code, trusted: false, active: false })).toEqual({ text: 'Has code. It is off until you allow it', on: false });
    expect(packState({ ...code, trusted: true, active: false })).toEqual({ text: 'Has code. Allowed, but not loaded', on: false });
    expect(packState({ ...code, trusted: true, active: true })).toEqual({ text: 'Has code. Allowed', on: true });
  });

  it('are listed as installed, to add, and built in', () => {
    const lists = sideGroups([mine], [php, { ...php, name: 'expo', state: 'added' }, { ...php, name: 'mine', state: 'differs' }], ['next', 'env'], '');
    expect(lists.map((g) => [g.title, g.rows.map((r) => [r.id, r.action])])).toEqual([
      ['Installed', [['kit/mine', 'Update']]],
      ['Library', [['library/php', 'Add']]],
      ['Built In', [['built-in/env', undefined], ['built-in/next', undefined]]],
    ]);
    expect(lists[0].rows[0]).toMatchObject({ name: 'mine', version: '1.0.0', about: 'My stack', off: true });
  });

  it('are searched by every word, in name and text', () => {
    const lists = (q: string) => sideGroups([mine], [php], ['env'], q).map((g) => g.rows.map((r) => r.name));
    expect(lists('stack my')).toEqual([['mine']]);
    expect(lists('laravel')).toEqual([['php']]);
    expect(lists('nothing')).toEqual([]);
  });

  it('say what a kit is made of', () => {
    expect(kitRows({ ...mine, settings: { a: 1 } }).map((x) => x.title)).toEqual(['laravel: JavaScript code. It stays off until you allow it.', 'rules: rules only', 'Settings it changes']);
  });
});

describe('text from a kit', () => {
  it('spells out what cannot be seen', () => {
    expect(printable('a\u202Eb\u200Bc\r\nd\re')).toBe('a\\u202eb\\u200bc\nd\\u000d\ne');
    expect(printable('tab\tand space')).toBe('tab\tand space');
  });
});
