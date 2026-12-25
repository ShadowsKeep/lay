import { describe, expect, it } from 'vitest';
import type { MetaResponse } from '../../../src/model/api';
import { agoText, oldParts, stateItem, statusItems, statusWithoutFolder } from './status';

const now = Date.parse('2026-12-24T12:00:00Z');
const meta = (m: Partial<MetaResponse> = {}): MetaResponse =>
  ({
    rootName: 'my-shop',
    root: '/my-shop',
    generatedAt: '2026-12-24T11:55:00Z',
    toolVersion: '0.5.1',
    revision: 3,
    watching: true,
    hasDiff: false,
    refreshing: false,
    counts: { file: 1204, relations: 9000, function: 30, external: 12 },
    relationCounts: {},
    diagnostics: [],
    issueCounts: { error: 0, warn: 0, info: 0 },
    typecheck: { enabled: true },
    dependenciesInstalled: true,
    hasRules: false,
    parts: { state: 'ready', parts: 20, links: 21, packs: ['compose', 'http', 'map'] },
    ...m,
  }) as MetaResponse;
const items = (m: Partial<MetaResponse> = {}, live: Parameters<typeof statusItems>[1] = 'live', error?: string) => statusItems(meta(m), live, now, error);
const texts = (...a: Parameters<typeof items>) => items(...a).map((i) => i.text);
const one = (id: string, ...a: Parameters<typeof items>) => items(...a).find((i) => i.id === id);

describe('the status bar', () => {
  it('says what was found, how old it is, with which packs and which lay', () => {
    expect(texts()).toEqual(['No problems', '20 parts, 21 links', 'Watching', 'Scanned 5 minutes ago', 'compose, http, map', 'lay 0.5.1']);
    expect(items().filter((i) => i.right).map((i) => i.id)).toEqual(['watching', 'age', 'packs', 'version']);
  });

  it('counts files and functions while a page about the code is open', () => {
    expect(statusItems(meta(), 'live', now, undefined, undefined, true).find((i) => i.id === 'counts')!.text).toBe('1,204 files, 30 functions');
    expect(statusItems(meta({ counts: { file: 1 } } as Partial<MetaResponse>), 'live', now, undefined, undefined, true).find((i) => i.id === 'counts')!.text).toBe('1 file');
  });

  it('says so when this is not the code as it is on disk', () => {
    expect(one('source', { source: 'working tree' })).toBeUndefined();
    expect(one('source')).toBeUndefined();
    expect(one('source', { source: 'main~3' })).toMatchObject({ text: 'main~3' });
  });

  it('counts errors and warnings, of the code and of the parts, and opens the list of them', () => {
    const issueCounts = { error: 1, warn: 2, info: 9 };
    expect(one('problems', { issueCounts })).toMatchObject({ text: '1 error, 2 warnings', found: { error: 1, warn: 2 }, open: 'problems' });
    expect(one('problems')).toMatchObject({ text: 'No problems', found: { error: 0, warn: 0 }, open: 'problems' });
    const all = statusItems(meta({ issueCounts }), 'live', now, undefined, { error: 1, warn: 0 });
    expect(all[0]).toMatchObject({ text: '2 errors, 2 warnings', found: { error: 2, warn: 2 } });
  });

  it('says what was not looked at', () => {
    const off = one('types', { typecheck: { enabled: false, reason: 'no packages' } as MetaResponse['typecheck'] })!;
    expect(off.text).toBe('Types not checked');
    expect(off.hover).toContain('no packages');
    expect(one('packages', { dependenciesInstalled: false })!.text).toBe('Packages not installed');
    expect(texts()).not.toContain('Types not checked');
  });

  it('says that it is being read again, or why that failed', () => {
    expect(one('updating', { refreshing: true })!.text).toBe('Updating');
    const failed = one('notUpdated', { refreshFailed: 'the disk is full' })!;
    expect(failed).toMatchObject({ text: 'Not updated', tone: 'warn' });
    expect(failed.hover).toContain('the disk is full');
  });

  it('says how the parts are doing', () => {
    expect(texts({ parts: { state: 'pending' } })).toContain('Reading your parts');
    expect(texts({ parts: { state: 'pending' } })).toContain('1,204 files');
    const again = texts({ parts: { state: 'pending', parts: 20, links: 21 } });
    expect(again).toContain('Updating');
    expect(again).toContain('20 parts, 21 links');
    // one word for the scan and the parts being read again
    expect(texts({ refreshing: true, parts: { state: 'pending', parts: 20, links: 21 } }).filter((t) => t === 'Updating')).toHaveLength(1);
    expect(one('parts', { parts: { state: 'failed' } })).toMatchObject({ text: 'Could not read your parts', tone: 'warn', open: { kind: 'system' } });
    // no parts: the files, and nothing about parts
    expect(texts({ parts: { state: 'ready', parts: 0, links: 0, packs: [] } })).toEqual(['No problems', '1,204 files', 'Watching', 'Scanned 5 minutes ago', 'lay 0.5.1']);
    expect(texts({ parts: undefined })).toContain('1,204 files');
    expect(texts({ parts: { state: 'ready', parts: 1, links: 1 }, counts: { file: 1, relations: 0 } })).toContain('1 part, 1 link');
  });

  it('says why the parts could not be read, and that those shown are old', () => {
    const none = one('parts', { parts: { state: 'failed', failed: 'my.json: not JSON' } })!;
    expect(none).toMatchObject({ text: 'Could not read your parts' });
    expect(none.hover).toContain('my.json: not JSON');
    const old = one('parts', { parts: { state: 'failed', failed: 'my.json: not JSON', parts: 20, links: 21 } })!;
    expect(old).toMatchObject({ text: 'Old parts', tone: 'warn', open: { kind: 'system' } });
    expect(old.hover).toContain('my.json: not JSON');
  });

  it('has the messages next to the problems, so that they are the last to go in a small window', () => {
    const m = { diagnostics: [{ level: 'info', message: 'm' }], typecheck: { enabled: false }, dependenciesInstalled: false, source: 'main~3' } as Partial<MetaResponse>;
    expect(items(m).filter((i) => !i.right).map((i) => i.id)).toEqual(['problems', 'messages', 'types', 'packages', 'source', 'counts']);
    // everything that can be clicked comes first
    expect(items(m).filter((i) => !i.right && i.open).map((i) => i.id)).toEqual(['problems', 'messages']);
  });

  it('says whether the page follows the files', () => {
    expect(texts({ watching: false })).toContain('Reload');
    expect(one('reload', { watching: false })!.open).toBe('reload');
    expect(one('offline', {}, 'offline')).toMatchObject({ text: 'Offline', tone: 'warn' });
    expect(one('offline', { watching: false }, 'reconnecting')).toMatchObject({ text: 'Offline' });
    expect(texts({}, 'reconnecting')).not.toContain('Watching');
    // the first moments say nothing yet
    expect(texts({}, 'connecting')).not.toContain('Offline');
  });

  it('has the messages of the scan with their number', () => {
    const d = (level: string) => ({ level, message: 'm' });
    expect(one('messages', { diagnostics: [d('info'), d('warn')] as MetaResponse['diagnostics'] })).toMatchObject({ text: '2 messages', tone: 'warn', open: 'messages' });
    expect(one('messages', { diagnostics: [d('info')] as MetaResponse['diagnostics'] })).toEqual(expect.objectContaining({ text: '1 message' }));
    expect(one('messages', { diagnostics: [d('info')] as MetaResponse['diagnostics'] })!.tone).toBeUndefined();
  });

  it('has the revision, the time and all counts in the hover text', () => {
    expect(one('age')!.hover).toContain('revision 3');
    expect(one('counts')!.hover).toContain('1,204 files');
    expect(one('counts')!.hover).toContain('30 functions');
  });

  it('shortens a long list of packs', () => {
    const packs = ['compose', 'eslint', 'http', 'map', 'twenty'];
    const item = one('packs', { parts: { state: 'ready', parts: 2, links: 0, packs } })!;
    expect(item.text).toBe('compose, eslint, http +2');
    expect(item.hover).toContain('twenty');
    expect(item.open).toEqual({ kind: 'packs' });
  });

  it('says that the scan could not be loaded, with and without one from before', () => {
    expect(statusItems(null, 'live', now, 'network error')).toEqual([{ id: 'error', text: 'Could not load the scan', hover: 'network error', tone: 'error', open: 'reload' }]);
    expect(texts({}, 'live', 'network error')).toEqual(expect.arrayContaining(['Could not load the scan', '20 parts, 21 links']));
    expect(statusItems(null, 'connecting', now).map((i) => i.text)).toEqual(['Loading']);
    expect(statusItems(null, 'offline', now).map((i) => i.text)).toEqual(['Offline']);
  });

  it('gives VS Code\'s one row the state that matters most, never a count', () => {
    const state = (...a: Parameters<typeof items>) => stateItem(items(...a))?.text;
    expect(state()).toBeUndefined();
    expect(state({ issueCounts: { error: 4, warn: 0, info: 0 } })).toBeUndefined();
    expect(state({ typecheck: { enabled: false } as MetaResponse['typecheck'], refreshing: true })).toBe('Updating');
    expect(state({ typecheck: { enabled: false } as MetaResponse['typecheck'] })).toBe('Types not checked');
    expect(state({ refreshFailed: 'x', dependenciesInstalled: false })).toBe('Not updated');
    expect(state({ refreshing: true }, 'offline')).toBe('Offline');
    expect(state({ watching: false })).toBe('Reload');
  });
});

describe('how long ago', () => {
  it('is in words', () => {
    const ago = (s: number) => agoText(now - s * 1000, now);
    expect([0, 44, 60, 119, 120, 3599, 3600, 7200, 86400, 86400 * 40].map(ago)).toEqual(['just now', 'just now', '1 minute ago', '1 minute ago', '2 minutes ago', '59 minutes ago', '1 hour ago', '2 hours ago', '1 day ago', '40 days ago']);
    // a clock that is behind
    expect(ago(-500)).toBe('just now');
    expect(agoText(Number.NaN, now)).toBeUndefined();
  });
});

describe('parts from an earlier scan', () => {
  it('are called that, with their age and the reason', () => {
    const parts = { state: 'failed', parts: 20, links: 21, generatedAt: '2026-12-24T10:00:00Z', failed: 'my.json: not JSON' } as const;
    expect(oldParts(parts, now)).toEqual({ text: 'These parts were read 2 hours ago, and could not be read again.', reason: 'my.json: not JSON' });
    expect(oldParts({ ...parts, generatedAt: undefined }, now)!.text).toBe('These parts are from an earlier scan, and could not be read again.');
  });

  it('are not old when they were read, are being read, or are not there', () => {
    expect(oldParts({ state: 'ready', parts: 20, links: 21 }, now)).toBeUndefined();
    expect(oldParts({ state: 'pending', parts: 20, links: 21 }, now)).toBeUndefined();
    expect(oldParts({ state: 'failed', failed: 'x' }, now)).toBeUndefined();
    expect(oldParts(undefined, now)).toBeUndefined();
  });
});

describe('without a folder', () => {
  it('there are no problems, and what is being opened is beside them', () => {
    const of = (phase: 'scanning' | 'opening' | 'failed', error?: string) => statusWithoutFolder({ folder: '/shop', phase, seconds: 12, log: [], error }).map((i) => [i.id, i.text]);
    expect(statusWithoutFolder(null)).toMatchObject([{ id: 'problems', found: { error: 0, warn: 0 } }]);
    expect(of('scanning')).toEqual([['problems', 'No problems'], ['opening', 'Scanning 12 s']]);
    expect(of('opening')[1]).toEqual(['opening', 'Opening the map']);
    expect(statusWithoutFolder({ folder: '', phase: 'failed', seconds: 0, log: [], error: 'No Node' })[1]).toMatchObject({ tone: 'error', hover: 'No Node' });
  });
});
