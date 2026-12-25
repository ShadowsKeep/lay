/** What is new, what is gone and why, and what a person put off: how one check after the other changes it. */
import { describe, expect, it } from 'vitest';
import { type History, addSnooze, dayOf, goneBy, mergeHistory, removeSnooze, snoozeOf, unseen, whyNew } from '../src/security/history.js';
import { matchInstalled } from '../src/security/match.js';
import { SERVICES } from '../src/security/saved.js';
import type { Installed, InstalledPackage, SavedCheck, ServiceId } from '../src/security/types.js';
import { type Said, checkOf, pkg } from './helpers/security-check.js';
import { osvRecord, packagistEntry } from './helpers/security-services.js';

const DAY = 86_400_000;
/** Noon of a day counted from 1 January 2027, in the time of this computer. */
const at = (day: number, ms = 0): Date => new Date(new Date(2027, 0, 1, 12).getTime() + day * DAY + ms);

interface Change {
  installed?: Partial<Installed>;
  /** Services that did not answer this time: the answer of that check stays. */
  kept?: { from?: SavedCheck; services: ServiceId[] };
}
/** The check of a day. Every service answered on it, but those in `kept`. */
function check(day: number, packages: InstalledPackage[], said: Said = {}, change: Change = {}): SavedCheck {
  const iso = at(day).toISOString();
  const made = checkOf(packages, said, { at: iso });
  for (const answer of Object.values(made.answers)) answer.at = iso;
  Object.assign(made.installed, change.installed);
  for (const id of change.kept?.services ?? []) {
    delete made.answers[id];
    const old = change.kept?.from?.answers[id];
    if (old) Object.assign(made.answers, { [id]: old });
    made.failed[id] = { at: iso, why: 'could not be reached' };
  }
  return made;
}
/** One check after the other, from nothing. */
const after = (...checks: SavedCheck[]): History => checks.reduce<History | undefined>((h, c) => mergeHistory(h, c), undefined)!;

/** "a@1.0.0": why it is new on that day, for every row of the check that is. */
const news = (h: History, c: SavedCheck, now: Date): Record<string, string> =>
  Object.fromEntries(matchInstalled(c).rows.flatMap((row) => {
    const why = whyNew(h, row, now);
    return why ? [[`${row.name}@${row.version}`, why.why]] : [];
  }));
const gone = (h: History, now: Date): string[] => goneBy(h, now).map((g) => `${g.package} ${g.id} ${g.why}`);
const seen = (h: History): string[] => h.seen.map((s) => `${s.package} ${s.id} since ${Math.round((Date.parse(s.first) - at(0).getTime()) / DAY)}`);

/** OSV knows A-1 of package a, in every version named. */
const osvA = (...versions: string[]): Said => ({ osv: Object.fromEntries(versions.map((v) => [`npm/a@${v}`, ['A-1']])), records: { 'A-1': osvRecord('A-1', 'a') } });
const a1 = pkg('npm/a@1.0.0');
const a2 = pkg('npm/a@2.0.0');

describe('new', () => {
  it('is nothing at the first check', () => {
    const first = check(0, [a1], osvA('1.0.0'));
    expect(news(after(first), first, at(0))).toEqual({});
  });

  it('is a finding of a later check, with the reason', () => {
    const fine = pkg('npm/b@1.0.0');
    const second = check(1, [a1, fine, pkg('npm/c@1.0.0')], { osv: { 'npm/a@1.0.0': ['A-1'], 'npm/b@1.0.0': ['B-1'], 'npm/c@1.0.0': ['C-1'] }, records: { 'A-1': osvRecord('A-1', 'a'), 'B-1': osvRecord('B-1', 'b'), 'C-1': osvRecord('C-1', 'c') } });
    const h = after(check(0, [a1, fine], osvA('1.0.0')), second);
    expect(news(h, second, at(1))).toEqual({ 'b@1.0.0': 'advisory', 'c@1.0.0': 'package' });
  });

  it('lasts 7 days and not 8', () => {
    const second = check(1, [a1], osvA('1.0.0'));
    const h = after(check(0, [a1]), second);
    expect(news(h, second, at(8))).toEqual({ 'a@1.0.0': 'advisory' });
    expect(news(h, second, at(8, 1))).toEqual({});
  });

  it('is nothing that a service says when it is asked for the first time', () => {
    const php = pkg('php/a/b@1.0.0');
    const said: Said = { osv: { 'npm/a@1.0.0': ['A-1'], 'php/a/b@1.0.0': ['B-1'] }, records: { 'A-1': osvRecord('A-1', 'a'), 'B-1': osvRecord('B-1', 'a/b', { ecosystem: 'Packagist' }) }, packagist: { 'a/b': [packagistEntry('PKSA-9', '<2.0')] } };
    // PHP comes later than npm
    const second = check(1, [a1, php], said);
    expect(news(after(check(0, [a1], osvA('1.0.0')), second), second, at(1))).toEqual({});
    // Packagist failed the first time
    const without = check(0, [a1, php], { ...said, packagist: false }, { kept: { services: ['packagist'] } });
    expect(news(after(without, second), second, at(1))).toEqual({});
  });

  it('is said when OSV has something new, although Packagist answers for the first time', () => {
    const php = pkg('php/a/b@1.0.0');
    const first = check(0, [php], {}, { kept: { services: ['packagist'] } });
    const second = check(1, [php], { osv: { 'php/a/b@1.0.0': ['B-1'] }, records: { 'B-1': osvRecord('B-1', 'a/b', { ecosystem: 'Packagist' }) } });
    expect(news(after(first, second), second, at(1))).toEqual({ 'a/b@1.0.0': 'advisory' });
  });

  it('is not said again for the same finding under another number', () => {
    const php = pkg('php/a/b@1.0.0');
    const entry = (change: object): Said => ({ packagist: { 'a/b': [packagistEntry('PKSA-1', '<2.0', change)] } });
    const second = check(20, [php], entry({ cve: 'CVE-2027-1' }));
    const third = check(40, [php], { osv: { 'php/a/b@1.0.0': ['CVE-2027-1'] }, records: { 'CVE-2027-1': osvRecord('CVE-2027-1', 'a/b', { ecosystem: 'Packagist' }) } });
    const h = after(check(0, [php], entry({ ghsa: 'GHSA-aaaa-bbbb-cccc' })), second);
    expect([news(h, second, at(20)), h.seen.length]).toEqual([{}, 1]);
    const later = mergeHistory(h, third);
    expect([news(later, third, at(40)), seen(later), gone(later, at(40))]).toEqual([{}, ['a/b CVE-2027-1 since 0'], []]);
  });

  it('keeps the first date when two numbers turn out to be one finding', () => {
    const php = pkg('php/a/b@1.0.0');
    const two = { 'a/b': [packagistEntry('PKSA-1', '<2.0', { cve: 'CVE-2027-1' })] };
    const osv: Said = { osv: { 'php/a/b@1.0.0': ['GHSA-aaaa-bbbb-cccc'] }, records: { 'GHSA-aaaa-bbbb-cccc': osvRecord('GHSA-aaaa-bbbb-cccc', 'a/b', { ecosystem: 'Packagist' }) } };
    const joined: Said = { ...osv, records: { 'GHSA-aaaa-bbbb-cccc': osvRecord('GHSA-aaaa-bbbb-cccc', 'a/b', { ecosystem: 'Packagist', aliases: ['CVE-2027-1'] }) } };
    const h = after(check(0, [php], { packagist: two }), check(3, [php], { ...osv, packagist: two }), check(5, [php], { ...joined, packagist: two }));
    expect([seen(h), gone(h, at(5))]).toEqual([['a/b GHSA-aaaa-bbbb-cccc since 0'], []]);
  });

  it('is not said for another version that has the same finding', () => {
    const second = check(5, [a2], osvA('2.0.0'));
    const h = after(check(0, [a1], osvA('1.0.0')), second);
    expect([news(h, second, at(5)), seen(h), gone(h, at(5))]).toEqual([{}, ['a A-1 since 0'], []]);
  });

  it('is said as a package that was added when its service failed at the check in between', () => {
    const waiting = check(1, [a1, pkg('npm/b@1.0.0')], { unasked: ['npm/b@1.0.0'] }, { kept: { services: ['osv'] } });
    const third = check(2, [a1, pkg('npm/b@1.0.0')], { osv: { 'npm/b@1.0.0': ['B-1'] }, records: { 'B-1': osvRecord('B-1', 'b') } });
    expect(news(after(check(0, [a1]), waiting, waiting, third), third, at(2))).toEqual({ 'b@1.0.0': 'package' });
  });

  it('is nothing in a place lay had not looked at before, and nothing that was not sent before', () => {
    const web = pkg('npm/a@1.0.0', { lockfile: 'web/package-lock.json' });
    const second = check(1, [pkg('npm/b@1.0.0'), web], osvA('1.0.0'));
    expect(news(after(check(0, [pkg('npm/b@1.0.0')]), second), second, at(1))).toEqual({});
    const private_ = check(0, [pkg('npm/a@1.0.0', { notSent: { reason: 'never-send' } })], { osv: {} });
    const sent = check(1, [a1], osvA('1.0.0'));
    expect(news(after(private_, sent), sent, at(1))).toEqual({});
  });

  it('is the advisory in a lockfile that could not be read for a while', () => {
    const broken = check(1, [], {}, { installed: { notChecked: [{ what: 'package-lock.json', file: 'package-lock.json', reason: 'unreadable' }] } });
    const third = check(2, [a1, pkg('npm/c@1.0.0')], { osv: { 'npm/a@1.0.0': ['A-1'], 'npm/c@1.0.0': ['C-1'] }, records: { 'A-1': osvRecord('A-1', 'a'), 'C-1': osvRecord('C-1', 'c') } });
    expect(news(after(check(0, [a1]), broken, third), third, at(2))).toEqual({ 'a@1.0.0': 'advisory', 'c@1.0.0': 'package' });
  });

  it('is a row that came with a lockfile since the last check, although nothing is written', () => {
    const php = pkg('php/a/b@1.0.0');
    const first = check(0, [php], { packagist: { 'a/b': [packagistEntry('PKSA-1', '>=2.0')] } });
    const later = { ...first, installed: check(0, [pkg('php/a/b@2.0.0')]).installed };
    const h = after(first);
    expect([news(h, first, at(1)), news(h, later, at(1))]).toEqual([{}, { 'a/b@2.0.0': 'package' }]);
  });

  it('is not new for longer because a clock was wrong', () => {
    const second = check(20, [a1], osvA('1.0.0'));
    const third = check(2, [a1], osvA('1.0.0'));
    const h = after(check(0, [a1]), second, third);
    expect([news(h, third, at(9)), news(h, third, at(10))]).toEqual([{ 'a@1.0.0': 'advisory' }, {}]);
  });

  it('changes nothing when the same check is put in twice', () => {
    const second = check(1, [a1], osvA('1.0.0'));
    const h = after(check(0, [a1]), second);
    expect(mergeHistory(h, second)).toBe(h);
  });

  it('works for packages named like parts of JavaScript', () => {
    const odd = pkg('npm/__proto__@1.0.0');
    const second = check(1, [odd], { osv: { 'npm/__proto__@1.0.0': ['A-1'] }, records: { 'A-1': osvRecord('A-1', '__proto__') } });
    const h = JSON.parse(JSON.stringify(after(check(0, [odd]), second))) as History;
    expect(news(h, second, at(1))).toEqual({ '__proto__@1.0.0': 'advisory' });
  });
});

describe('gone', () => {
  const first = check(0, [a1], osvA('1.0.0'));

  it('when the version changed', () => {
    const h = after(first, check(1, [a2]));
    expect([gone(h, at(1)), h.gone[0].versions, h.seen]).toEqual([['a A-1 version'], ['1.0.0'], []]);
  });

  it('when the package was removed, whatever the services say', () => {
    const h = after(first, check(1, [pkg('npm/b@1.0.0')], {}, { kept: { from: first, services: ['osv'] } }));
    expect(gone(h, at(1))).toEqual(['a A-1 removed']);
  });

  it('when OSV took its advisory back', () => {
    const h = after(first, check(1, [a1], { records: { 'A-1': osvRecord('A-1', 'a', { withdrawn: '2027-01-01T00:00:00Z' }) } }));
    expect(gone(h, at(1))).toEqual(['a A-1 withdrawn']);
  });

  it('when the advisory is there and is not about this version any more', () => {
    const h = after(first, check(1, [a1], { records: { 'A-1': osvRecord('A-1', 'a', { fixed: ['0.9.0'] }) } }));
    expect(gone(h, at(1))).toEqual(['a A-1 not-covered']);
  });

  it('when OSV does not have its advisory any more', () => {
    const missing = { modified: 'x', advisories: [], unreadable: true as const, missing: true as const };
    const second = check(1, [a1]);
    second.answers.osv!.records.push(['A-1', missing]);
    expect(gone(after(first, second), at(1))).toEqual(['a A-1 withdrawn']);
    second.answers.osv!.records = [['A-1', { modified: 'x', advisories: [], unreadable: true }]];
    expect(gone(after(first, second), at(1))).toEqual([]);
  });

  it('when another lockfile took the place of the one it was in', () => {
    const second = check(1, [pkg('npm/b@1.0.0', { lockfile: 'pnpm-lock.yaml' })], {}, { installed: { notChecked: [{ what: 'old/package.json', file: 'old/package.json', reason: 'no-lockfile' }] } });
    expect(gone(after(first, second), at(1))).toEqual(['a A-1 removed']);
  });

  it('when Packagist took its entry back, or changed its rule', () => {
    const php = pkg('php/a/b@1.0.0');
    const before = check(0, [php], { packagist: { 'a/b': [packagistEntry('PKSA-1', '<2.0'), packagistEntry('PKSA-2', '<2.0')] }, malware: { 'a/b': '1.0.0' } });
    const h = after(before, check(1, [php], { packagist: { 'a/b': [packagistEntry('PKSA-2', '<0.9')] } }));
    expect(gone(h, at(1)).sort()).toEqual(['a/b PKSA-1 withdrawn', 'a/b PKSA-2 not-covered', 'a/b packagist-malware withdrawn']);
  });

  it('is listed for 30 days and not for 31, and then forgotten', () => {
    const h = after(first, check(1, [a2]));
    expect([gone(h, at(31)).length, gone(h, at(31, 1)).length]).toEqual([1, 0]);
    expect(mergeHistory(h, check(40, [a2])).gone).toEqual([]);
  });

  it('is not malware that another service names now', () => {
    const php = pkg('php/a/b@1.0.0');
    const one = check(0, [php], { malware: { 'a/b': '1.0.0' } });
    const two = check(9, [php], { malware: { 'a/b': '1.0.0' }, osv: { 'php/a/b@1.0.0': ['MAL-2027-1'] }, records: { 'MAL-2027-1': osvRecord('MAL-2027-1', 'a/b', { ecosystem: 'Packagist' }) } });
    const three = check(12, [php], { osv: { 'php/a/b@1.0.0': ['MAL-2027-1'] }, records: { 'MAL-2027-1': osvRecord('MAL-2027-1', 'a/b', { ecosystem: 'Packagist' }) } });
    const h = after(one, two, three);
    expect([gone(h, at(12)), seen(h), news(h, three, at(12))]).toEqual([[], ['a/b MAL-2027-1 since 0'], {}]);
  });

  it('and back again is new, and not gone any more', () => {
    const third = check(3, [a1], osvA('1.0.0'));
    const h = after(first, check(1, [a2]), third);
    expect([news(h, third, at(3)), gone(h, at(3))]).toEqual([{ 'a@1.0.0': 'package' }, []]);
  });
});

/** Findings that are neither a row nor gone: they are kept with their first date, and `unseen` names them. */
describe('not gone, because lay cannot tell', () => {
  const first = check(0, [a1], osvA('1.0.0'));
  const kept = (...checks: SavedCheck[]) => {
    const h = after(first, ...checks);
    const last = checks.at(-1)!;
    return [seen(h), gone(h, at(9)), unseen(h, last.installed, matchInstalled(last), SERVICES).open.map((s) => s.id)];
  };

  it.each<[string, SavedCheck]>([
    ['its service did not answer and its last answer is lost', check(1, [a1], {}, { kept: { services: ['osv'] } })],
    ['the version changed and its service did not answer', check(1, [a2], { unasked: ['npm/a@2.0.0'] }, { kept: { from: first, services: ['osv'] } })],
    ['OSV stopped naming it and its record could not be read again', check(1, [a1])],
    ['its lockfile cannot be read', check(1, [], {}, { installed: { notChecked: [{ what: 'package-lock.json', file: 'package-lock.json', reason: 'unreadable' }] } })],
    ['its lockfile was left out', check(1, [], {}, { installed: { notChecked: [{ what: 'package-lock.json', file: 'package-lock.json', reason: 'left-out' }] } })],
    ['there are more files than lay looks through', check(1, [], {}, { installed: { notChecked: [{ what: '.', reason: 'too-many-files' }] } })],
    ['its lockfile is gone and nothing says what is installed instead', check(1, [], {}, { installed: { notChecked: [{ what: 'package.json', file: 'package.json', reason: 'no-lockfile' }] } })],
    ['a lockfile of an unknown kind took its place', check(1, [], {}, { installed: { notChecked: [{ what: 'bun.lockb', file: 'bun.lockb', reason: 'unknown-format' }] } })],
    ['the lockfile lost a package that is still asked for', check(1, [a2], {}, { installed: { notChecked: [{ what: 'a', file: 'package.json', reason: 'not-locked', detail: 'package.json' }] } })],
    ['its name is not sent any more', check(1, [pkg('npm/a@1.0.0', { notSent: { reason: 'never-send' } })], { osv: {} })],
  ])('when %s', (_, second) => {
    expect(kept(second)).toEqual([['a A-1 since 0'], [], ['A-1']]);
  });

  it('when only one of the services that named it has answered', () => {
    const php = pkg('php/a/b@1.0.0');
    const osv: Said = { osv: { 'php/a/b@1.0.0': ['CVE-2027-1'] }, records: { 'CVE-2027-1': osvRecord('CVE-2027-1', 'a/b', { ecosystem: 'Packagist' }) } };
    const one = check(0, [php], { ...osv, packagist: { 'a/b': [packagistEntry('PKSA-1', '<2.0', { cve: 'CVE-2027-1' })] } });
    // a version that Packagist's old rule does not name, and Packagist is down
    const two = check(1, [pkg('php/a/b@2.0.0')], {}, { kept: { from: one, services: ['packagist'] } });
    const h = after(one, two);
    expect([seen(h).length, gone(h, at(1))]).toEqual([1, []]);
    expect(gone(mergeHistory(h, check(2, [pkg('php/a/b@2.0.0')])), at(2))).toEqual(['a/b CVE-2027-1 version']);
  });

  it('when a service that named it was not asked about the version it moved to', () => {
    const osv = (v: string): Said => ({ osv: { [`php/a/b@${v}`]: ['CVE-2027-1'] }, records: { 'CVE-2027-1': osvRecord('CVE-2027-1', 'a/b', { ecosystem: 'Packagist' }) } });
    const packagist = { 'a/b': [packagistEntry('PKSA-1', '<3.0', { cve: 'CVE-2027-1' })] };
    const v2 = pkg('php/a/b@2.0.0');
    const one = check(0, [pkg('php/a/b@1.0.0')], { ...osv('1.0.0'), packagist });
    const two = check(1, [v2], { packagist, unasked: ['php/a/b@2.0.0'] }, { kept: { from: one, services: ['osv'] } });
    const three = check(2, [v2], { unasked: ['php/a/b@2.0.0'] }, { kept: { from: one, services: ['osv'] } });
    const h = after(one, two, three);
    expect([seen(h).length, gone(h, at(2))]).toEqual([1, []]);
  });

  it('when Packagist has a rule about it that lay cannot read', () => {
    const php = pkg('php/a/b@1.0.0');
    const one = check(0, [php], { packagist: { 'a/b': [packagistEntry('PKSA-1', '<2.0')] } });
    for (const entry of [packagistEntry('PKSA-1', 'nonsense here'), 'no entry']) {
      const h = after(one, check(1, [php], { packagist: { 'a/b': [entry] } }));
      expect([seen(h), gone(h, at(1))]).toEqual([['a/b PKSA-1 since 0'], []]);
    }
  });

  it('and with its first date when it is found again', () => {
    const second = check(1, [], {}, { installed: { notChecked: [{ what: 'package-lock.json', file: 'package-lock.json', reason: 'unreadable' }] } });
    const third = check(20, [a1], osvA('1.0.0'));
    const h = after(first, second, third);
    expect([news(h, third, at(20)), seen(h)]).toEqual([{}, ['a A-1 since 0']]);
  });

  it('when one of two lockfiles with it cannot be read, also after the other lost it', () => {
    const both = check(0, [a1, pkg('npm/a@1.0.0', { lockfile: 'web/yarn.lock' })], osvA('1.0.0'));
    // the lockfile of the first is upgraded while the other cannot be read
    const broken = { installed: { notChecked: [{ what: 'web/yarn.lock', file: 'web/yarn.lock', reason: 'unreadable' as const }] } };
    const h = after(both, check(1, [a1], osvA('1.0.0'), broken), check(2, [pkg('npm/b@1.0.0')], {}, broken));
    expect([seen(h), gone(h, at(2))]).toEqual([['a A-1 since 0'], []]);
    // the lockfile is deleted: now it can be told
    expect(gone(mergeHistory(h, check(3, [pkg('npm/b@1.0.0')])), at(3))).toEqual(['a A-1 removed']);
  });
});

describe('a folder with packages that changes its lockfile', () => {
  const web = 'web/package-lock.json';
  const inWeb = pkg('npm/a@1.0.0', { lockfile: web });
  const b = pkg('npm/b@1.0.0');
  const lockfile = (file: string, members?: string[]) => ({ file, ecosystem: 'npm' as const, format: 'made up', ...(members && { members }) });
  const kept = (h: History, last: SavedCheck) => [seen(h), gone(h, at(9)), unseen(h, last.installed, matchInstalled(last), SERVICES).open.map((s) => s.id)];
  const isKept = [['a A-1 since 0'], [], ['A-1']];

  it('and joins a workspace whose lockfile cannot be read: nobody knows, until it can', () => {
    const joined = { lockfiles: [], notChecked: [{ what: 'bun.lockb', file: 'bun.lockb', reason: 'unknown-format' as const }], unheld: ['web/package.json'] };
    const second = check(1, [], {}, { installed: joined });
    const h = after(check(0, [inWeb], osvA('1.0.0')), second, check(2, [], {}, { installed: joined }));
    expect(kept(h, second)).toEqual(isKept);
    // read, and "a" is not in it
    expect(gone(mergeHistory(h, check(3, [b], {}, { installed: { lockfiles: [lockfile('package-lock.json', ['web'])] } })), at(3))).toEqual(['a A-1 removed']);
    // the folder is deleted: what the other lockfile holds is another matter
    expect(gone(mergeHistory(h, check(3, [], {}, { installed: { ...joined, unheld: [] } })), at(3))).toEqual(['a A-1 removed']);
  });

  describe('and leaves a workspace whose lockfile is read', () => {
    const first = check(0, [a1, b], osvA('1.0.0'), { installed: { lockfiles: [lockfile('package-lock.json', ['api', 'web'])] } });
    const left = (what: string, reason: 'unknown-format' | 'unreadable' | 'not-in-lockfile' | 'no-lockfile') => ({ lockfiles: [lockfile('package-lock.json', ['api'])], notChecked: [{ what, file: what, reason }] });

    it.each([
      ['for a lockfile of an unknown kind', left('web/bun.lockb', 'unknown-format')],
      ['for one that cannot be read', left('web/package-lock.json', 'unreadable')],
      ['without a lockfile of its own', left('web/package.json', 'not-in-lockfile')],
    ])('%s: nobody knows, for as long as that lasts', (_, installed) => {
      const second = check(1, [b], {}, { installed });
      const h = after(first, second, check(2, [b], {}, { installed }));
      expect(kept(h, second)).toEqual(isKept);
      // the page sees it before the next check does
      expect(unseen(after(first), second.installed, matchInstalled(second), SERVICES).open.map((s) => s.id)).toEqual(['A-1']);
      // it has its own lockfile now
      const own = { lockfiles: [lockfile('package-lock.json', ['api']), lockfile('web/yarn.lock')], notChecked: [] };
      expect(gone(mergeHistory(h, check(3, [b, pkg('npm/c@1.0.0', { lockfile: 'web/yarn.lock' })], {}, { installed: own })), at(3))).toEqual(['a A-1 removed']);
      const back = check(3, [b, pkg('npm/a@1.0.0', { lockfile: 'web/yarn.lock' })], osvA('1.0.0'), { installed: own });
      expect([news(mergeHistory(h, back), back, at(3)), seen(mergeHistory(h, back))]).toEqual([{}, ['a A-1 since 0']]);
      // the folder is deleted
      expect(gone(mergeHistory(h, check(3, [b], {}, { installed: { lockfiles: own.lockfiles.slice(0, 1) } })), at(3))).toEqual(['a A-1 removed']);
    });

    it('while the others still have it: later that is not the end of it', () => {
      const installed = left('web/bun.lockb', 'unknown-format');
      const h = after(first, check(1, [a1, b], osvA('1.0.0'), { installed }), check(2, [a2, b], {}, { installed }));
      expect([seen(h), gone(h, at(2))]).toEqual([['a A-1 since 0'], []]);
    });

    it('and another thing cannot be read since: that says nothing about it', () => {
      const installed = { lockfiles: [lockfile('package-lock.json', ['api', 'web'])], notChecked: [{ what: 'tools/bun.lockb', file: 'tools/bun.lockb', reason: 'unknown-format' as const }] };
      expect(gone(after(first, check(1, [b], {}, { installed })), at(1))).toEqual(['a A-1 removed']);
    });

    it('while the lockfile of all cannot be read for a check', () => {
      const broken = { lockfiles: [], notChecked: [{ what: 'package-lock.json', file: 'package-lock.json', reason: 'unreadable' as const }], unheld: ['api/package.json', 'web/package.json'] };
      const h = after(first, check(1, [], {}, { installed: broken }), check(2, [b], {}, { installed: left('web/bun.lockb', 'unknown-format') }));
      expect([seen(h), gone(h, at(2))]).toEqual([['a A-1 since 0'], []]);
    });
  });

  it('is not known to be without a finding that came while its lockfile could not be read', () => {
    const both = check(0, [a1, inWeb]);
    const broken = { lockfiles: [lockfile(web)], notChecked: [{ what: 'package-lock.json', file: 'package-lock.json', reason: 'unreadable' as const }] };
    const h = after(both, check(1, [inWeb], osvA('1.0.0'), { installed: broken }), check(2, [pkg('npm/a@2.0.0', { lockfile: web })], {}, { installed: broken }));
    expect([seen(h), gone(h, at(2))]).toEqual([['a A-1 since 1'], []]);
    expect(gone(mergeHistory(h, check(3, [a2, pkg('npm/a@2.0.0', { lockfile: web })])), at(3))).toEqual(['a A-1 version']);
  });
});

describe('between two checks', () => {
  const first = check(0, [a1], { osv: { 'npm/a@1.0.0': ['A-1'], 'npm/a@3.0.0': [] }, records: { 'A-1': osvRecord('A-1', 'a', { fixed: ['3.0.0'] }) } });
  const now = (packages: InstalledPackage[]) => {
    const later = { ...first, installed: check(0, packages).installed };
    const { gone: left, open } = unseen(after(first), later.installed, matchInstalled(later), ['osv']);
    return [left.map((g) => `${g.id} ${g.why} ${g.at === first.at}`), open.map((s) => s.id)];
  };

  it('a finding that is still there is neither gone nor open', () => {
    expect(now([a1])).toEqual([[], []]);
  });
  it('one of a removed package is gone', () => {
    expect(now([pkg('npm/b@1.0.0')])).toEqual([['A-1 removed true'], []]);
  });
  it('one of a package in a version the services were asked about is gone', () => {
    expect(now([pkg('npm/a@3.0.0')])).toEqual([['A-1 version true'], []]);
  });
  it('one of a package in a version nobody was asked about is open', () => {
    expect(now([a2])).toEqual([[], ['A-1']]);
  });
  it('one that only an answer from before the last check calls fixed is open: the rule may be another one since', () => {
    const [old, fixed] = [pkg('php/acme/x@1.0.0'), pkg('php/acme/x@2.0.0')];
    const said: Said = { packagist: { 'acme/x': [packagistEntry('PKSA-1', '<2.0')] } };
    const begin = check(0, [old], said);
    const last = check(1, [old], said, { kept: { from: begin, services: ['packagist'] } });
    const h = after(begin, last);
    const state = { ...last, installed: check(1, [fixed]).installed };
    const shown = (answered: ServiceId[]) => {
      const { gone: left, open } = unseen(h, state.installed, matchInstalled(state), answered);
      return [left.map((g) => `${g.id} ${g.why}`), open.map((s) => s.id)];
    };
    expect(shown(['osv', 'packagist-malware', 'kev'])).toEqual([[], ['PKSA-1']]);
    expect(shown(['osv', 'packagist', 'packagist-malware', 'kev'])).toEqual([['PKSA-1 version'], []]);
  });
});

describe('a snooze', () => {
  const two: Said = { osv: { 'npm/a@1.0.0': ['A-1', 'A-2'] }, records: { 'A-1': osvRecord('A-1', 'a', { severity: 'CRITICAL' }), 'A-2': osvRecord('A-2', 'a', { severity: 'LOW', aliases: ['CVE-2027-1'] }) } };
  const first = check(0, [a1], two);
  const rowOf = (c: SavedCheck) => matchInstalled(c).rows[0];
  const until = dayOf(at(10));
  const snoozed = addSnooze(after(first), rowOf(first), { until, reason: 'waits for the new checkout', at: at(0).toISOString() });
  const hides = (c: SavedCheck, day = 1): boolean => snoozeOf(snoozed, rowOf(c), at(day)) !== undefined;
  const changed = (record: object, id = 'A-2', more: Said = {}): SavedCheck => check(1, [a1], { ...two, records: { ...two.records, [id]: record }, ...more });

  it('hides the row until its day, and says why', () => {
    expect(snoozeOf(snoozed, rowOf(first), at(9))).toMatchObject({ until, reason: 'waits for the new checkout' });
    expect(hides(first, 10)).toBe(false);
  });

  it('starts and ends with the day of this computer', () => {
    const midnight = new Date(2027, 0, 11).getTime();
    expect(snoozeOf(snoozed, rowOf(first), new Date(midnight - 1))).toBeDefined();
    expect(snoozeOf(snoozed, rowOf(first), new Date(midnight))).toBeUndefined();
  });

  it('belongs to the package and what was found, not to the version', () => {
    expect(hides(check(1, [a2], { ...two, osv: { 'npm/a@2.0.0': ['A-1', 'A-2'] } }))).toBe(true);
    expect(hides(check(1, [a2], { ...two, osv: { 'npm/a@2.0.0': ['A-2'] } }))).toBe(true);
    expect(hides(check(1, [pkg('npm/b@1.0.0')], { osv: { 'npm/b@1.0.0': ['A-1'] }, records: { 'A-1': osvRecord('A-1', 'b') } }))).toBe(false);
  });

  it('ends with a new advisory', () => {
    expect(hides(check(1, [a1], { osv: { 'npm/a@1.0.0': ['A-1', 'A-2', 'A-3'] }, records: { ...two.records, 'A-3': osvRecord('A-3', 'a', { severity: 'LOW' }) } }))).toBe(false);
  });

  it('ends when one of them becomes more severe, also beside one that was worse already', () => {
    expect(hides(changed(osvRecord('A-2', 'a', { severity: 'HIGH', aliases: ['CVE-2027-1'] })))).toBe(false);
    expect(hides(changed(osvRecord('A-1', 'a', { severity: 'LOW' }), 'A-1'))).toBe(true);
  });

  it('ends when one of them is known to be exploited, or is malware', () => {
    expect(hides(changed(osvRecord('A-2', 'a', { severity: 'LOW', aliases: ['CVE-2027-1'] }), 'A-2', { exploited: ['CVE-2027-1'] }))).toBe(false);
    expect(hides(changed(osvRecord('A-2', 'a', { severity: 'LOW', aliases: ['MAL-2027-1'] })))).toBe(false);
  });

  it('is replaced by a later one for the same findings, and taken away as a whole', () => {
    const again = addSnooze(snoozed, rowOf(first), { until: dayOf(at(20)), reason: 'longer', at: at(1).toISOString() });
    expect(again.snoozes.map((s) => s.reason)).toEqual(['longer']);
    expect(removeSnooze(again, rowOf(first), first.installed).snoozes).toEqual([]);
  });

  describe('of one version', () => {
    // 1.0.0 has A-1, and 2.0.0 has it as well, beside A-2
    const c = check(0, [a1, a2], { ...two, osv: { 'npm/a@1.0.0': ['A-1'], 'npm/a@2.0.0': ['A-1', 'A-2'] } });
    const [v1, v2] = matchInstalled(c).rows;
    const put = (h: History, row: typeof v1, reason: string, day = 10): History => addSnooze(h, row, { until: dayOf(at(day)), reason, at: at(0).toISOString() });
    const why = (h: History, day = 1) => [v1, v2].map((row) => snoozeOf(h, row, at(day))?.reason);

    it('stays when another version is snoozed, which ends earlier or has more findings', () => {
      const h = put(put(after(c), v1, 'first'), v2, 'second', 3);
      expect([why(h), why(h, 5)]).toEqual([['first', 'second'], ['first', undefined]]);
    });

    it('stays when the one of another version is taken back, which was hidden by both', () => {
      const h = put(put(after(c), v1, 'first'), v2, 'second');
      expect(why(removeSnooze(h, v1, c.installed))).toEqual([undefined, 'second']);
      expect(why(removeSnooze(h, v2, c.installed))).toEqual(['first', undefined]);
      expect(why(removeSnooze(removeSnooze(h, v1, c.installed), v2, c.installed))).toEqual([undefined, undefined]);
      expect(why(put(removeSnooze(h, v1, c.installed), v1, 'again'))).toEqual(['again', 'second']);
    });

    it('goes with the last version it hides: the next one is not hidden by what was taken back', () => {
      // given for 1.0.0, and only 2.0.0 is there by now
      const said: Said = { ...two, osv: { 'npm/a@2.0.0': ['A-1'], 'npm/a@3.0.0': ['A-1'] } };
      const next = check(1, [a2], said);
      const h = mergeHistory(put(after(c), v1, 'first'), next);
      expect(snoozeOf(h, rowOf(next), at(1))?.reason).toBe('first');
      expect(removeSnooze(h, rowOf(next), next.installed).snoozes).toEqual([]);
    });
  });

  it('ends for a finding that is gone, so that it is seen when it comes back', () => {
    const back = check(3, [a1], two);
    const h = [check(2, [a1], { osv: { 'npm/a@1.0.0': ['A-1'], 'npm/a@2.0.0': [] }, records: { ...two.records, 'A-2': osvRecord('A-2', 'a', { withdrawn: '2027-01-02T00:00:00Z' }) } }), back].reduce(mergeHistory, snoozed);
    expect([h.snoozes.map((s) => s.findings.map((f) => f.ids[0])), snoozeOf(h, rowOf(back), at(3))]).toEqual([[['A-1']], undefined]);
    expect(mergeHistory(snoozed, check(2, [a2])).snoozes).toEqual([]);
  });

  it('is forgotten a year after its day: a check with a wrong clock does not take it away', () => {
    const ahead = mergeHistory(snoozed, check(100, [a1], two));
    expect(snoozeOf(ahead, rowOf(first), at(100))).toBeUndefined();
    expect(snoozeOf(mergeHistory(ahead, check(2, [a1], two)), rowOf(first), at(2))).toMatchObject({ until });
    expect(mergeHistory(snoozed, check(374, [a1], two)).snoozes).toHaveLength(1);
    expect(mergeHistory(snoozed, check(376, [a1], two)).snoozes).toHaveLength(0);
  });
});
