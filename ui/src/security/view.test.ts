import { describe, expect, it } from 'vitest';
import type { GoneRow, ReportRow, SecurityAnswer } from '../../../src/security/types';
import { dayAfter, firstNames, goneKey, inSentence, packageAt, sentence, sideLists, toneOf } from './view';

const row = (name: string, change: Partial<ReportRow> = {}): ReportRow => ({
  key: `npm/${name}@1.0.0`,
  ecosystem: 'npm',
  package: name,
  version: '1.0.0',
  severity: 'high',
  malware: false,
  exploited: false,
  dev: false,
  ids: [{ id: `GHSA-${name}`, url: `https://github.com/advisories/GHSA-${name}`, title: `About ${name}`, severity: 'high', rating: 'high' }],
  numbers: [`GHSA-${name}`],
  sites: [{ file: 'package-lock.json', line: 7 }],
  head: { severity: 'high', fix: '1.0.1 fixes it' },
  lines: [`About ${name} (GHSA-${name})`],
  isNew: false,
  mark: `mark of ${name}`,
  ...change,
});
const goneRow = (name: string, versions: string[], change: Partial<GoneRow> = {}): GoneRow => ({
  ecosystem: 'npm',
  package: name,
  versions,
  keys: versions.map((v) => `npm/${name}@${v}`),
  numbers: ['GHSA-old'],
  why: 'removed',
  at: '2026-12-20T10:00:00Z',
  text: 'the package was removed, 20 Dec 2026',
  ...change,
});
const answer = (change: Partial<SecurityAnswer>): SecurityAnswer => ({
  v: 1, ran: true, first: [], services: [], sources: [], groups: [], snoozed: { title: 'SNOOZED', rows: [] }, gone: { title: 'GONE', rows: [] }, notChecked: [], missing: { title: 'NOT CHECKED', groups: [] },
  totals: { installed: 0, asked: 0, rows: 0, packages: 0 }, notes: [], canChange: true, canCheck: true, online: 'on', daily: false, days: { first: '2026-12-26', last: '2027-12-25' },
  ...change,
});

/** z before a, on purpose: nothing on the page may put them in another order. */
const full = answer({
  groups: [
    { id: 'exploited', title: 'KNOWN TO BE EXPLOITED', rows: [row('zed', { badge: 'NEW', isNew: true })] },
    { id: 'used', title: 'USED IN YOUR CODE, OR LAY CANNOT TELL', rows: [row('mid', { head: { severity: 'not rated', fix: 'no fixed version known' } }), row('abc')] },
  ],
  snoozed: { title: 'SNOOZED', rows: [{ row: row('later'), until: '2027-01-01', reason: 'not used', text: 'until 1 Jan 2027: not used' }] },
  gone: { title: 'GONE', rows: [goneRow('left', ['1.0.0', '2.0.0']), goneRow('abc', ['1.0.0'], { why: 'withdrawn', text: 'its advisory was withdrawn, 21 Dec 2026' })] },
});

describe('the lists of the side bar', () => {
  it('are those of the report, in its order and with its words', () => {
    expect(sideLists(full)).toEqual([
      { id: 'exploited', title: 'Known to be exploited', rows: [{ key: 'npm/zed@1.0.0', name: 'zed', version: '1.0.0', severity: 'high', tone: 'error', text: '1.0.1 fixes it', badge: 'NEW' }] },
      {
        id: 'used',
        title: 'Used in your code, or lay cannot tell',
        rows: [
          { key: 'npm/mid@1.0.0', name: 'mid', version: '1.0.0', severity: 'not rated', tone: 'error', text: 'no fixed version known' },
          { key: 'npm/abc@1.0.0', name: 'abc', version: '1.0.0', severity: 'high', tone: 'error', text: '1.0.1 fixes it' },
        ],
      },
      { id: 'snoozed', title: 'Snoozed', rows: [{ key: 'npm/later@1.0.0', name: 'later', version: '1.0.0', severity: 'high', tone: 'error', text: 'until 1 Jan 2027: not used' }] },
      {
        id: 'gone',
        title: 'Gone',
        rows: [
          { key: 'npm/left@1.0.0', name: 'left', version: '1.0.0, 2.0.0', text: 'the package was removed, 20 Dec 2026' },
          { key: 'npm/abc@1.0.0', name: 'abc', version: '1.0.0', text: 'its advisory was withdrawn, 21 Dec 2026' },
        ],
      },
    ]);
  });

  it('leave out what has nothing in it', () => {
    expect(sideLists(answer({}))).toEqual([]);
  });

  it('are named as the report names them, only not in capitals', () => {
    expect(inSentence('KNOWN TO BE EXPLOITED')).toBe('Known to be exploited');
    expect(inSentence('')).toBe('');
  });
});

describe('a package', () => {
  it('is found by the key in the address: in a group, snoozed, gone, or both here and gone', () => {
    expect(packageAt(full, 'npm/zed@1.0.0')).toMatchObject({ row: { package: 'zed' }, gone: [] });
    expect(packageAt(full, 'npm/zed@1.0.0')?.snooze).toBeUndefined();
    // the title of its group says what the row itself does not: that it is used in attacks, for one
    expect([packageAt(full, 'npm/zed@1.0.0')?.group, packageAt(full, 'npm/later@1.0.0')?.group]).toEqual(['KNOWN TO BE EXPLOITED', undefined]);
    expect(packageAt(full, 'npm/later@1.0.0')).toMatchObject({ row: { package: 'later' }, snooze: { text: 'until 1 Jan 2027: not used' }, gone: [] });
    // any version it had leads to its line
    expect(packageAt(full, 'npm/left@2.0.0')).toEqual({ gone: [full.gone.rows[0]] });
    expect(packageAt(full, 'npm/abc@1.0.0')).toMatchObject({ row: { package: 'abc' }, gone: [{ why: 'withdrawn' }] });
    expect(packageAt(full, 'npm/nobody@1.0.0')).toBeUndefined();
  });

  it('that is gone without a version has a line and no address', () => {
    expect(goneKey(goneRow('x', []))).toBeUndefined();
    expect(goneKey(goneRow('x', ['2.0.0']))).toBe('npm/x@2.0.0');
  });

  it('has the colour of its rating beside the word: one that nobody rated can be anything', () => {
    expect((['critical', 'high', 'unrated', 'moderate', 'low'] as const).map(toneOf)).toEqual(['error', 'error', 'error', 'warn', undefined]);
  });
});

describe('small things of the page', () => {
  it('makes a sentence of what the server says about a button', () => {
    expect(sentence('nothing was sent: the question has changed')).toBe('Nothing was sent: the question has changed.');
    expect(sentence('The last check did not work.')).toBe('The last check did not work.');
    expect(sentence('choose another day?')).toBe('Choose another day?');
    expect(sentence('')).toBe('');
    // a file keeps its name
    expect(sentence('lay.config.json: "security" can only have "neverSend"')).toBe('lay.config.json: "security" can only have "neverSend".');
    expect(sentence('apps/web/lay.config.json cannot be read')).toBe('apps/web/lay.config.json cannot be read.');
    expect(sentence('api.osv.dev could not be reached')).toBe('api.osv.dev could not be reached.');
  });

  it('counts days in the calendar', () => {
    expect(dayAfter('2026-12-26', 29)).toBe('2027-01-24');
    expect(dayAfter('2028-02-28', 1)).toBe('2028-02-29');
    // clocks change in between, in many places
    expect(dayAfter('2026-03-01', 60)).toBe('2026-04-30');
    expect(dayAfter('nonsense', 1)).toBe('');
  });

  it('shows the first names of a long list and says how many more there are', () => {
    const names = Array.from({ length: 13 }, (_, i) => `n${i}`);
    expect(firstNames(names, 10)).toEqual({ shown: names.slice(0, 10), more: 3 });
    // one more is as long as the button for it
    expect(firstNames(names.slice(0, 11), 10)).toEqual({ shown: names.slice(0, 11), more: 0 });
    expect(firstNames([], 10)).toEqual({ shown: [], more: 0 });
  });
});
