/** The finished words of `lay security`: whole outputs, and the words that never appear. */
import { describe, expect, it } from 'vitest';
import { type History, addSnooze, mergeHistory } from '../src/security/history.js';
import { matchInstalled } from '../src/security/match.js';
import { type ReportInput, buildReport } from '../src/security/report.js';
import { formatReport } from '../src/security/text.js';
import type { NotCheckedReason, SavedCheck } from '../src/security/types.js';
import { type Said, checkOf, installedOf, pkg } from './helpers/security-check.js';
import { osvRecord, packagistEntry } from './helpers/security-services.js';

// dates are shown in the time of this computer, whichever that is
const AT = new Date(2026, 11, 24, 14, 5);
const EARLIER = new Date(2026, 11, 20, 9, 0);
const dated = (check: SavedCheck, at = AT): SavedCheck => ({ ...check, at: at.toISOString(), answers: Object.fromEntries(Object.entries(check.answers).map(([id, a]) => [id, { ...a, at: at.toISOString() }])) });
const report = (input: Partial<ReportInput>) => buildReport({ check: undefined, now: AT, ...input });
const text = (input: Partial<ReportInput>): string => formatReport(report(input), 'text');
const ofPackages = (packages: ReturnType<typeof pkg>[], said?: Said): SavedCheck => dated(checkOf(packages, said));

const example = (): SavedCheck => {
  const check = ofPackages(
    [
      pkg('npm/axios@1.13.0', { line: 120, direct: false, parents: ['package-a', 'package-b', 'package-c', 'package-d', 'package-e'] }),
      pkg('npm/axios@1.13.0', { line: 7, lockfile: 'web/yarn.lock', direct: false, parents: ['package-a'] }),
      pkg('npm/builder@2.0.0', { dev: true }),
      pkg('npm/fine@1.0.0'),
      pkg('npm/odd@1.0.0'),
      pkg('npm/@acme/a@1.0.0', { notSent: { reason: 'other-registry', detail: 'npm.example.com' } }),
      pkg('php/intercom/intercom-php@5.0.2', { dev: true }),
      pkg('php/old/thing@1.0.0'),
    ],
    {
      osv: {
        'npm/axios@1.13.0': ['GHSA-aaaa-bbbb-cccc', 'GHSA-dddd-eeee-ffff'],
        'npm/axios@2.0.0': [],
        'npm/builder@2.0.0': ['GHSA-gggg-hhhh-iiii'],
        'npm/builder@2.0.1': [],
        'npm/odd@1.0.0': ['GHSA-jjjj-kkkk-llll'],
      },
      records: {
        'GHSA-aaaa-bbbb-cccc': osvRecord('GHSA-aaaa-bbbb-cccc', 'axios', { severity: 'MODERATE', fixed: ['1.13.5'] }),
        'GHSA-dddd-eeee-ffff': osvRecord('GHSA-dddd-eeee-ffff', 'axios', { severity: 'HIGH', aliases: ['CVE-2026-1111'], summary: 'Sends a password to another host', fixed: ['2.0.0'] }),
        'GHSA-gggg-hhhh-iiii': osvRecord('GHSA-gggg-hhhh-iiii', 'builder', { severity: 'LOW', summary: 'Reads files', fixed: ['2.0.1'] }),
        'GHSA-jjjj-kkkk-llll': undefined,
      },
      packagist: { 'old/thing': [packagistEntry('PKSA-1', '<2.0', { cve: 'CVE-2020-2222', title: 'Runs commands' }), packagistEntry('PKSA-2', 'nonsense here')] },
      malware: { 'intercom/intercom-php': '5.0.2' },
      exploited: ['CVE-2020-2222'],
    },
  );
  check.answers.osv!.asked.push(['npm', 'axios', '1.13.5', ['GHSA-dddd-eeee-ffff']]);
  check.installed.notChecked = [
    { what: 'api/Cargo.lock', file: 'api/Cargo.lock', reason: 'other-language', detail: 'Rust' },
    { what: 'old/yarn.lock', file: 'old/yarn.lock', line: 12, reason: 'unreadable', detail: 'merge conflict' },
  ];
  return check;
};

describe('the whole text', () => {
  it('of a full example', () => {
    expect(text({ check: example() })).toBe(`Asked about 6 packages on 24 Dec 2026, 14:05.
Where your code uses these packages is not worked out yet.

MALWARE (1)
  critical   intercom/intercom-php 5.0.2   no fixed version known
             Packagist lists this version as malware
             This version was published with malicious code. Removing the package is not enough: passwords and keys on a computer that installed it may have been taken.
             Only needed while developing.
             at composer.lock:10

KNOWN TO BE EXPLOITED (1)
  high       old/thing 1.0.0   no checked fix found
             Runs commands (PKSA-1, CVE-2020-2222)
             at composer.lock:10

USED IN YOUR CODE, OR LAY CANNOT TELL (2)
  high       axios 1.13.0   -> 2.0.0 fixes both (major version)
             Sends a password to another host (GHSA-dddd-eeee-ffff, CVE-2026-1111), and 1 more
             Installed by package-a, package-b, package-c and 2 more.
             at package-lock.json:120
             at web/yarn.lock:7
  not rated  odd 1.0.0   no fixed version known
             lay could not read the details of GHSA-jjjj-kkkk-llll
             at package-lock.json:10

DEVELOPMENT ONLY (1)
  low        builder 2.0.0   -> 2.0.1 fixes it
             Reads files (GHSA-gggg-hhhh-iiii)
             at package-lock.json:10

NOT CHECKED (4)
  Files and folders lay cannot read: old/yarn.lock:12 (merge conflict)
  From another registry, so not sent: @acme/a
  Languages lay does not check: api/Cargo.lock (Rust)
  With a rule about versions that lay cannot read: old/thing (PKSA-2)
`);
  });

  it('when nothing is known', () => {
    expect(text({ check: ofPackages([pkg('npm/a@1.0.0'), pkg('npm/b@1.0.0')]) })).toBe('Asked about 2 packages on 24 Dec 2026, 14:05.\nNone known for these packages on 24 Dec 2026, 14:05.\n');
  });

  it('without any answer, with a lost one, and without a lockfile', () => {
    const installed = installedOf([pkg('npm/a@1.0.0')]);
    expect(text({ installed })).toBe('No answer yet.\nTo ask, run: lay security\n');
    expect(text({})).toBe('No answer yet.\nTo ask, run: lay security\n');
    expect(text({ check: 'damaged', installed })).toBe('The last check cannot be read, so what it said is lost.\nTo ask again, run: lay security\n');
    expect(text({ installed: installedOf([], { notChecked: [{ what: 'package.json', file: 'package.json', reason: 'no-lockfile' }] }) })).toBe('No lockfile lay can read was found here, so nothing was checked.\n\nNOT CHECKED (1)\n  Projects without a lockfile: package.json\n');
    expect([report({ installed }), report({ check: 'damaged', installed }), report({ installed: installedOf([]) })].map((r) => r.ran)).toEqual([false, false, false]);
  });

  it('when every package is private', () => {
    const notSent = { reason: 'other-registry' as const, detail: 'npm.example.com' };
    const check = ofPackages(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n) => pkg(`npm/@acme/${n}@1.0.0`, { notSent })));
    expect(text({ check })).toBe('No package was asked about: all 7 are private, or cannot be looked up.\n\nNOT CHECKED (7)\n  From another registry, so not sent: @acme/a, @acme/b, @acme/c, @acme/d, @acme/e, and 2 more\n');
    expect(report({ check })).toMatchObject({ ran: true, totals: { installed: 7, asked: 0, rows: 0, packages: 0 } });
  });

  it('when nothing is installed', () => {
    expect(text({ check: dated({ ...checkOf([]), installed: { lockfiles: [{ file: 'yarn.lock', ecosystem: 'npm', format: 'yarn 1' }], packages: [], notChecked: [] } }) })).toBe('No package is in the lockfiles, so there was nothing to ask.\n');
  });

  it('when a service could not be asked, with and without an earlier answer', () => {
    const check = ofPackages([pkg('npm/a@1.0.0')]);
    check.answers.osv!.at = EARLIER.toISOString();
    check.failed = { osv: { at: AT.toISOString(), why: 'api.osv.dev could not be reached (ENOTFOUND)' } };
    expect(text({ check })).toBe(`Asked about 1 package on 20 Dec 2026, 09:00.
OSV could not be asked: api.osv.dev could not be reached (ENOTFOUND). Its answer of 20 Dec 2026, 09:00 is used.
None known for these packages on 20 Dec 2026, 09:00.
`);
    delete check.answers.kev;
    check.failed.kev = { at: AT.toISOString(), why: 'www.cisa.gov answered 503' };
    expect(text({ check })).toContain("CISA's list could not be asked: www.cisa.gov answered 503. None of its answers are here yet.\nNothing was found in the answers that are here.\n");
    delete check.answers.osv;
    expect(text({ check })).toBe(`No answer yet.
OSV could not be asked: api.osv.dev could not be reached (ENOTFOUND). None of its answers are here yet.
CISA's list could not be asked: www.cisa.gov answered 503. None of its answers are here yet.
To ask, run: lay security
`);
    expect(report({ check }).ran).toBe(false);
    const php = ofPackages([pkg('php/a/b@1.0.0')], { packagist: false });
    php.failed = { packagist: { at: AT.toISOString(), why: 'packagist.org answered 500' } };
    expect(text({ check: php })).toBe(`Asked about 1 package on 24 Dec 2026, 14:05.
Packagist could not be asked: packagist.org answered 500. None of its answers are here yet.
Nothing was found in the answers that are here.

NOT CHECKED (1)
  Not asked about yet: a/b (Packagist)
`);
  });

  it('when the check is old, but not at 7 days', () => {
    const check = ofPackages([pkg('npm/a@1.0.0')]);
    const later = (days: number): Date => new Date(AT.getTime() + days * 86_400_000);
    expect(text({ check, now: later(7) })).not.toContain('days old');
    expect(text({ check, now: later(9) })).toContain('This check is 9 days old.\nNone known for these packages on 24 Dec 2026, 14:05.\nTo ask again, run: lay security\n');
    expect(report({ check, now: later(9) }).services.map((s) => s.state)).toEqual(['old', 'old']);
  });

  it('when something was installed after the check', () => {
    const check = ofPackages([pkg('npm/a@1.0.0')]);
    const got = report({ check, installed: installedOf([pkg('npm/a@1.0.0'), pkg('npm/new@1.0.0')]) });
    expect(got.totals).toEqual({ installed: 2, asked: 1, rows: 0, packages: 0 });
    expect(got.notChecked).toMatchObject([{ what: 'new', reason: 'not-asked' }]);
  });
});

/** Two checks: on 20 December only what is in `before`, and then the check that is shown. */
const EARLY = new Date(2026, 11, 20, 14, 5);
const twice = (before: SavedCheck, check: SavedCheck): Pick<ReportInput, 'check' | 'history'> => ({ check, history: mergeHistory(mergeHistory(undefined, dated(before, EARLY)), check) });
const two: Said = { osv: { 'npm/a@1.0.0': ['A-1', 'A-2'], 'npm/b@1.0.0': ['B-1'] }, records: { 'A-1': osvRecord('A-1', 'a', { severity: 'CRITICAL' }), 'A-2': osvRecord('A-2', 'a', { severity: 'LOW' }), 'B-1': osvRecord('B-1', 'b', { severity: 'LOW' }) } };
const ab = [pkg('npm/a@1.0.0'), pkg('npm/b@1.0.0')];
const snoozed = (history: History, check: SavedCheck, name: string, until = '2027-03-01'): History =>
  addSnooze(history, matchInstalled(check).rows.find((r) => r.name === name)!, { until, reason: 'waits for\nthe new checkout', at: AT.toISOString() });

describe('what is new', () => {
  it('has a mark, the day and the reason, and is counted by package', () => {
    const both = [...ab, pkg('npm/a@1.1.0'), pkg('npm/c@1.0.0')];
    const said: Said = { osv: { ...two.osv, 'npm/a@1.1.0': ['A-1'], 'npm/c@1.0.0': ['C-1'] }, records: { ...two.records, 'C-1': osvRecord('C-1', 'c', { severity: 'LOW' }) } };
    const input = twice(checkOf([pkg('npm/a@1.0.0'), pkg('npm/a@1.1.0'), pkg('npm/b@1.0.0')], { osv: { 'npm/b@1.0.0': ['B-1'] }, records: two.records }), ofPackages(both, said));
    expect(text(input)).toBe(`Asked about 4 packages on 24 Dec 2026, 14:05.
2 packages new in the last 7 days.
Where your code uses these packages is not worked out yet.

USED IN YOUR CODE, OR LAY CANNOT TELL (4)
  critical   a 1.0.0 NEW   no fixed version known
             Something about a (A-1), and 1 more
             New since 24 Dec 2026: a new advisory.
             at package-lock.json:10
  critical   a 1.1.0 NEW   no fixed version known
             Something about a (A-1)
             New since 24 Dec 2026: a new advisory.
             at package-lock.json:10
  low        b 1.0.0   no fixed version known
             Something about b (B-1)
             at package-lock.json:10
  low        c 1.0.0 NEW   no fixed version known
             Something about c (C-1)
             New since 24 Dec 2026: the package was added or changed.
             at package-lock.json:10
`);
    expect(report(input).groups[0].rows.map((r) => [r.key, r.isNew, r.badge])).toEqual([['npm/a@1.0.0', true, 'NEW'], ['npm/a@1.1.0', true, 'NEW'], ['npm/b@1.0.0', false, undefined], ['npm/c@1.0.0', true, 'NEW']]);
    expect(formatReport(report(input), 'md')).toContain('| critical | a (NEW) | 1.0.0 |');
  });
});

describe('what is snoozed', () => {
  it('stands at the end with its day and reason, and is counted in the first lines', () => {
    const { check, history } = twice(checkOf(ab, two), ofPackages(ab, two)) as { check: SavedCheck; history: History };
    const one = { check, history: snoozed(history, check, 'a') };
    expect(text(one)).toBe(`Asked about 2 packages on 24 Dec 2026, 14:05.
1 package is snoozed.
Where your code uses these packages is not worked out yet.

USED IN YOUR CODE, OR LAY CANNOT TELL (1)
  low        b 1.0.0   no fixed version known
             Something about b (B-1)
             at package-lock.json:10

SNOOZED (1)
  critical   a 1.0.0   until 1 Mar 2027: waits for the new checkout
`);
    const got = report(one);
    expect(got.totals).toEqual({ installed: 2, asked: 2, rows: 2, packages: 1 });
    expect(got.snoozed).toMatchObject({ title: 'SNOOZED', rows: [{ row: { key: 'npm/a@1.0.0' }, until: '2027-03-01', reason: 'waits for the new checkout', text: 'until 1 Mar 2027: waits for the new checkout' }] });
    expect(formatReport(got, 'md')).toContain('## SNOOZED (1)\n\n- a 1.0.0 (critical): until 1 Mar 2027: waits for the new checkout\n');
    expect(report({ ...one, now: new Date(2027, 2, 1, 0, 1) }).snoozed.rows).toEqual([]);
  });

  it('is never "none known", also when it is everything', () => {
    const { check, history } = twice(checkOf(ab, two), ofPackages(ab, two)) as { check: SavedCheck; history: History };
    const all = text({ check, history: snoozed(snoozed(history, check, 'a'), check, 'b') });
    expect(all).toContain('Everything found is snoozed: 2 packages.\n\nSNOOZED (2)\n');
    expect(all).not.toContain('None known');
  });

  it('is not counted as new', () => {
    const { check, history } = twice(checkOf(ab), ofPackages(ab, two)) as { check: SavedCheck; history: History };
    expect(report({ check, history: snoozed(history, check, 'a') }).first).toContain('1 package new in the last 7 days.');
  });
});

describe('what is gone', () => {
  it('is listed by package with the reason, and counted', () => {
    const php = (v: string) => pkg(`php/x/y@${v}`);
    const before = checkOf([...ab, pkg('npm/c@1.0.0'), php('1.0.0')], { ...two, osv: { ...two.osv, 'npm/c@1.0.0': ['C-1', 'C-2'] }, records: { ...two.records, 'C-1': osvRecord('C-1', 'c'), 'C-2': osvRecord('C-2', 'c') }, packagist: { 'x/y': [packagistEntry('PKSA-1', '<2.0')] } });
    const check = ofPackages([pkg('npm/a@2.0.0'), pkg('npm/c@1.0.0'), php('1.0.0')], { records: { 'C-1': osvRecord('C-1', 'c', { withdrawn: '2026-12-22T00:00:00Z' }), 'C-2': osvRecord('C-2', 'c', { withdrawn: '2026-12-22T00:00:00Z' }) }, packagist: { 'x/y': [packagistEntry('PKSA-1', '<0.5')] } });
    const input = twice(before, check);
    expect(text(input)).toBe(`Asked about 3 packages on 24 Dec 2026, 14:05.
4 packages gone in the last 30 days.
None known for these packages on 24 Dec 2026, 14:05.

GONE (4)
  a 1.0.0   this version is not installed any more, 24 Dec 2026 (A-1, A-2)
  b 1.0.0   the package was removed, 24 Dec 2026 (B-1)
  c 1.0.0   its advisories were withdrawn, 24 Dec 2026 (C-1, C-2)
  x/y 1.0.0   its advisory is not about this version any more, 24 Dec 2026 (PKSA-1)
`);
    const [a] = report(input).gone.rows;
    expect(a).toEqual({ ecosystem: 'npm', package: 'a', versions: ['1.0.0'], keys: ['npm/a@1.0.0'], numbers: ['A-1', 'A-2'], why: 'version', at: AT.toISOString(), text: 'this version is not installed any more, 24 Dec 2026' });
    expect(formatReport(report(input), 'md')).toContain('## GONE (4)\n\n- a 1.0.0: this version is not installed any more, 24 Dec 2026 (A-1, A-2)\n');
  });

  it('is said at once when a package is removed, before the next check', () => {
    const { check, history } = twice(checkOf(ab, two), ofPackages(ab, two));
    const got = report({ check, history, installed: installedOf([ab[1]]) });
    expect(got.gone.rows.map((g) => `${g.package}: ${g.text}`)).toEqual(['a: the package was removed, since the check of 24 Dec 2026']);
    expect(got.first).toContain('1 package gone in the last 30 days.');
    // nobody knows on which day it went
    const later = report({ check, history, installed: installedOf([ab[1]]), now: new Date(2027, 2, 24, 14, 5) });
    expect(later.first).toContain('1 package gone since the check of 24 Dec 2026.');
    expect(later.first.join()).not.toContain('30 days');
  });
});

describe('what was found before and cannot be told now', () => {
  const lost = { installed: installedOf([ab[1]], { notChecked: [{ what: 'web/yarn.lock', file: 'web/yarn.lock', reason: 'unreadable' }] }) };
  const web = [pkg('npm/a@1.0.0', { lockfile: 'web/yarn.lock' }), ab[1]];
  const said: Said = { ...two, osv: { ...two.osv, 'npm/b@1.0.0': [] } };

  it('is named under what is not checked, and is never "none known"', () => {
    const { check, history } = twice(checkOf(web, said), ofPackages(web, said));
    const got = report({ check, history, ...lost });
    expect(formatReport(got, 'text')).toBe(`Asked about 1 package on 24 Dec 2026, 14:05.
1 package that was found before cannot be looked at now. It is under NOT CHECKED.
Nothing was found in the answers that are here.

NOT CHECKED (2)
  Files and folders lay cannot read: web/yarn.lock
  Found before, and lay cannot tell what became of it: a (1.0.0, critical, web/yarn.lock)
`);
    expect(got.notChecked.find((n) => n.reason === 'found-before')).toMatchObject({ what: 'a', file: 'web/yarn.lock', text: 'was found before with a known problem (1.0.0, critical, web/yarn.lock), and lay cannot tell what became of it' });
  });

  it('is there also when the last check is lost', () => {
    const { history } = twice(checkOf(web, said), ofPackages(web, said));
    expect(text({ check: 'damaged', history, installed: installedOf(web) })).toContain('Found before, and lay cannot tell what became of it: a (');
  });

  it('nothing that was ever found is left out without a word', () => {
    const { check, history } = twice(checkOf(ab, two), ofPackages(ab, two)) as { check: SavedCheck; history: History };
    const states: Array<Partial<ReportInput>> = [
      {}, { installed: installedOf([]) }, { installed: installedOf([ab[0]]) }, lost, { check: 'damaged' }, { history: snoozed(history, check, 'a') },
      { installed: installedOf([pkg('npm/a@3.0.0'), ab[1]]) }, { installed: installedOf([pkg('npm/a@1.0.0', { notSent: { reason: 'never-send' } }), ab[1]]) },
    ];
    for (const state of states) {
      const got = report({ check, history, ...state });
      const said_ = [...got.groups.flatMap((g) => g.rows), ...got.snoozed.rows.map((s) => s.row), ...got.gone.rows].map((r) => r.package).concat(got.notChecked.filter((n) => n.reason === 'found-before').map((n) => n.what));
      expect([JSON.stringify(state).slice(0, 80), [...new Set(said_)].sort()]).toEqual([expect.any(String), ['a', 'b']]);
      if (got.groups.length === 0) expect(got.first.join()).not.toContain('None known');
    }
  });
});

describe('the words above the list', () => {
  it('say that asking is off, and what to run', () => {
    const check = ofPackages([pkg('npm/a@1.0.0')]);
    expect(text({ check, off: true })).toBe('Asked about 1 package on 24 Dec 2026, 14:05.\nAsking online is off for this project.\nNone known for these packages on 24 Dec 2026, 14:05.\nTo ask online again, run: lay security --online on\n');
    expect([report({ check, off: true }).wants, report({ check }).wants, report({}).wants, report({ check, now: new Date(2027, 1, 1) }).wants]).toEqual(['on', undefined, 'ask', 'again']);
  });

  it('say for 7 days that a history was lost', () => {
    const { check, history } = twice(checkOf(ab, two), ofPackages(ab, two)) as { check: SavedCheck; history: History };
    const input = { check, history: { ...history, damaged: AT.toISOString() } };
    expect(text(input)).toContain('The file with what was new, gone and snoozed could not be read. lay started again on 24 Dec 2026, and kept the old one as security-history.json.bad.\n');
    expect(text({ ...input, now: new Date(2027, 0, 5) })).not.toContain('.bad');
    // another project in the same folder has not heard it yet
    expect(text({ ...input, history: { ...input.history, isUnheard: true }, now: new Date(2027, 0, 5) })).toContain('lay started again on 24 Dec 2026, and kept the old one');
    // until something is written the old one is where it was
    expect(text({ check, history: { ...history, unread: 'aside' } })).toContain('The file with what was new, gone and snoozed (security-history.json) cannot be read. lay starts again with the next check, and keeps the old one as security-history.json.bad.\n');
    expect(text({ check, history: { ...history, unread: 'left' } })).toContain('(security-history.json) cannot be read. It does not look like one lay wrote, so lay does not replace it, and cannot check before it is moved or deleted.\n');
  });

  it('say for each service when it was asked, and why its answer is old', () => {
    const check = ofPackages([pkg('php/a/b@1.0.0')], { packagist: false });
    check.answers.kev!.at = EARLIER.toISOString();
    check.failed = { kev: { at: AT.toISOString(), why: 'www.cisa.gov answered 503' } };
    expect(report({ check }).services.map((s) => s.text)).toEqual([
      'asked on 24 Dec 2026, 14:05', 'not asked yet', 'asked on 24 Dec 2026, 14:05', 'could not be asked on 24 Dec 2026, 14:05: www.cisa.gov answered 503. Its answer of 20 Dec 2026, 09:00 is used',
    ]);
    expect(report({ check, now: new Date(2027, 0, 5) }).services[0].text).toBe('asked on 24 Dec 2026, 14:05, which is 11 days ago');
  });

  it('name where the answers come from', () => {
    expect(report({ check: ofPackages(ab) }).sources).toEqual(['OSV (osv.dev)', 'GitHub Advisory Database (CC BY 4.0)', "CISA's list of exploited vulnerabilities"]);
    expect(report({ check: ofPackages([pkg('php/a/b@1.0.0')]) }).sources).toContain('Packagist (packagist.org)');
  });
});

describe('the mark of a row', () => {
  it('changes with everything a person decides by, and with nothing else', () => {
    const mark = (said: Said, id = 'npm/a@1.0.0', change = {}): string => report({ check: ofPackages([pkg(id, change)], said) }).groups[0].rows[0].mark;
    const one = (record: object, more: Said = {}): Said => ({ osv: { 'npm/a@1.0.0': ['A-1'] }, records: { 'A-1': osvRecord('A-1', 'a', { aliases: ['CVE-2026-1'], severity: 'LOW', ...record }) }, ...more });
    const plain = mark(one({}));
    expect(plain).toMatch(/^[0-9a-f]{16}$/);
    expect([mark(one({ severity: 'HIGH' })), mark(one({}, { exploited: ['CVE-2026-1'] })), mark(one({ aliases: ['CVE-2026-1', 'MAL-2026-1'] })), mark(one({ aliases: ['CVE-2026-2'] }))].includes(plain)).toBe(false);
    expect(mark(one({ summary: 'Other words' }), 'npm/a@1.0.0', { line: 99 })).toBe(plain);
  });
});

describe('the order of rows', () => {
  it('is severity, with "not rated" beside high, then name, then version', () => {
    const levels = { a: 'LOW', b: 'NONSENSE', c: 'HIGH', d: 'CRITICAL', e: 'MODERATE', f: 'HIGH' };
    const names = Object.keys(levels) as Array<keyof typeof levels>;
    const check = ofPackages(
      names.flatMap((n) => [pkg(`npm/${n}@1.10.0`), pkg(`npm/${n}@1.9.0`)]).slice(0, 11),
      { osv: Object.fromEntries(names.flatMap((n) => [[`npm/${n}@1.10.0`, [`A-${n}`]], [`npm/${n}@1.9.0`, [`A-${n}`]]])), records: Object.fromEntries(names.map((n) => [`A-${n}`, osvRecord(`A-${n}`, n, { severity: levels[n] })])) },
    );
    check.answers.osv!.asked = check.answers.osv!.asked.filter(([, n, v]) => !(n === 'f' && v === '1.9.0'));
    expect(report({ check }).groups.flatMap((g) => g.rows.map((r) => `${r.severity} ${r.package} ${r.version}`))).toEqual([
      'critical d 1.9.0', 'critical d 1.10.0', 'unrated b 1.9.0', 'unrated b 1.10.0', 'high c 1.9.0', 'high c 1.10.0', 'high f 1.10.0', 'moderate e 1.9.0', 'moderate e 1.10.0', 'low a 1.9.0', 'low a 1.10.0',
    ]);
  });
});

describe('text from strangers', () => {
  const evil = 'Bad\u202e title\u200b\n# Heading | cell <img src=x> [a](https://example.com) with password=hunter2222';
  const check = (): SavedCheck => {
    const made = ofPackages([pkg('npm/a@1.0.0', { lockfile: 'odd|na\nme/yarn.lock' })], { osv: { 'npm/a@1.0.0': ['A-1'] }, records: { 'A-1': osvRecord('A-1', 'a', { summary: evil }) } });
    made.installed.notChecked = [{ what: 'x\u202ey|z/yarn.lock', reason: 'unreadable' }];
    return made;
  };

  it('has nothing invisible in it, no line of its own, and no password, in every format', () => {
    for (const format of ['text', 'md', 'json'] as const) {
      const out = formatReport(report({ check: check() }), format);
      expect(out).not.toMatch(/[\u200b\u202e]|hunter2222|^# Heading/m);
      expect(out).toContain('Bad title');
    }
  });

  it('calls nobody, and links to nothing of its own, where the report is posted', () => {
    const summary = 'See https://evil.example/fix or www.evil.example, thanks @octocat and @acme/team, fixes #12 and acme/x#7';
    const made = ofPackages([pkg('npm/@acme/a@1.0.0', { direct: false, parents: ['@acme/parent'] })], { osv: { 'npm/@acme/a@1.0.0': ['A-1'] }, records: { 'A-1': osvRecord('A-1', '@acme/a', { summary }) } });
    made.installed.notChecked = [{ what: '@acme/web/yarn.lock', file: '@acme/web/yarn.lock', reason: 'unreadable' }];
    const out = formatReport(report({ check: made }), 'md').replaceAll('https://osv.dev/', '');
    expect(out).not.toMatch(/@\w|#\d|https?:\/\/|www\./);
    expect(out.replaceAll('<!-- -->', '')).toContain(summary);
  });

  it('cannot add a cell, a picture or a link to a table', () => {
    const line = formatReport(report({ check: check() }), 'md').split('\n').find((l) => l.includes('Bad title'))!;
    expect(line.match(/(?<!\\)\|/g)).toHaveLength(7);
    expect(line).toContain('\\<img src=x\\> \\[a\\](https');
  });
});

describe('the other formats', () => {
  it('md has every row and everything that was not checked', () => {
    const notSent = { reason: 'never-send' as const };
    const made = example();
    made.installed.packages.push(...Array.from({ length: 9 }, (_, i) => pkg(`npm/own-${i}@1.0.0`, { notSent })));
    const out = formatReport(report({ check: made }), 'md');
    expect(out).toContain('## MALWARE (1)\n\n| Severity | Package | Version | Fix | Known as | Where |\n|---|---|---|---|---|---|\n| critical | intercom/intercom-php | 5.0.2 | no fixed version known |');
    expect(out).toContain('[GHSA-dddd-eeee-ffff](https://github.com/advisories/GHSA-dddd-eeee-ffff) Sends a password to another host');
    for (let i = 0; i < 9; i++) expect(out).toContain(`- own-${i}: `);
  });

  it('json is the report itself', () => {
    const made = report({ check: example() });
    expect(JSON.parse(formatReport(made, 'json'))).toEqual(made);
    expect(made.groups.map((g) => [g.id, g.rows.length])).toEqual([['malware', 1], ['exploited', 1], ['used', 2], ['dev', 1]]);
    expect(made.groups[2].rows[0]).toEqual({
      key: 'npm/axios@1.13.0',
      ecosystem: 'npm',
      package: 'axios',
      version: '1.13.0',
      severity: 'high',
      malware: false,
      exploited: false,
      dev: false,
      ids: [
        { id: 'GHSA-dddd-eeee-ffff', url: 'https://github.com/advisories/GHSA-dddd-eeee-ffff', title: 'Sends a password to another host', severity: 'high', rating: 'high' },
        { id: 'GHSA-aaaa-bbbb-cccc', url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc', title: 'Something about axios', severity: 'moderate', rating: 'moderate' },
      ],
      numbers: ['GHSA-dddd-eeee-ffff', 'CVE-2026-1111', 'GHSA-aaaa-bbbb-cccc'],
      fix: { version: '2.0.0', major: true },
      sites: [{ file: 'package-lock.json', line: 120 }, { file: 'web/yarn.lock', line: 7 }],
      head: { severity: 'high', fix: '2.0.0 fixes both (major version)' },
      lines: ['Sends a password to another host (GHSA-dddd-eeee-ffff, CVE-2026-1111), and 1 more', 'Installed by package-a, package-b, package-c and 2 more.'],
      isNew: false,
      mark: expect.any(String) as string,
    });
    expect(made.groups[2].rows[1].ids[0]).toMatchObject({ severity: 'unrated', rating: 'not rated' });
    const text_ = 'asked on 24 Dec 2026, 14:05';
    expect(made.services).toEqual([
      { id: 'osv', label: 'OSV', at: AT.toISOString(), state: 'ok', text: text_ },
      { id: 'packagist', label: 'Packagist', at: AT.toISOString(), state: 'ok', text: text_ },
      { id: 'packagist-malware', label: "Packagist's list of malware", at: AT.toISOString(), state: 'ok', text: text_ },
      { id: 'kev', label: "CISA's list", at: AT.toISOString(), state: 'ok', text: text_ },
    ]);
  });
});

describe('words that promise too much', () => {
  it('are in none of the texts', () => {
    const reasons: Record<NotCheckedReason, true> = {
      'not-from-registry': true, 'other-registry': true, 'other-source': true, 'never-send': true, version: true, name: true, 'no-lockfile': true, 'not-in-lockfile': true, 'lockfile-above': true,
      unreadable: true, 'linked-folder': true, 'not-locked': true, 'generated-folder': true, 'unknown-format': true, 'left-out': true, 'other-language': true, 'too-many-files': true, 'not-asked': true, 'advisory-rule': true, 'found-before': true,
    };
    const all = example();
    all.installed.notChecked = Object.keys(reasons).flatMap((reason) => [{ what: 'x', reason: reason as NotCheckedReason }, { what: 'y', reason: reason as NotCheckedReason, detail: 'osv', line: 3 }]);
    const history = snoozed(mergeHistory(mergeHistory(undefined, dated(checkOf([...ab, ...example().installed.packages], two), EARLY)), all), all, 'axios');
    const failing = { ...all, failed: { osv: { at: AT.toISOString(), why: 'x' }, kev: { at: AT.toISOString(), why: 'x' } } };
    const inputs: Array<Partial<ReportInput>> = [{}, { check: 'damaged' }, { check: all }, { check: failing }, { check: { ...failing, answers: {} } }, { check: all, now: new Date(2027, 11, 24) }, { check: ofPackages([pkg('npm/a@1.0.0')]) }, { installed: installedOf([]) }, { check: all, history }, { check: 'damaged', history }, { check: all, history, off: true, installed: installedOf([]) }];
    for (const input of inputs) {
      for (const format of ['text', 'md', 'json'] as const) expect(formatReport(report(input), format)).not.toMatch(/\b(?:safe|clean|secure|unaffected|unreachable|undefined|protected)\b|not affected|no (?:known )?vulnerabilit|✓|✔/i);
    }
  });
});
