/** The finished words of `lay security`: whole outputs, and the words that never appear. */
import { describe, expect, it } from 'vitest';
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
    expect(text({ installed })).toBe('No answer yet. Run "lay security" to ask.\n');
    expect(text({})).toBe('No answer yet. Run "lay security" to ask.\n');
    expect(text({ check: 'damaged', installed })).toBe('The last check cannot be read, so what it said is lost. Run "lay security" to ask again.\n');
    expect(text({ installed: installedOf([], { notChecked: [{ what: 'package.json', file: 'package.json', reason: 'no-lockfile' }] }) })).toBe('No lockfile lay can read was found here, so nothing was checked.\n\nNOT CHECKED (1)\n  Projects without a lockfile: package.json\n');
    expect([report({ installed }), report({ check: 'damaged', installed }), report({ installed: installedOf([]) })].map((r) => r.ran)).toEqual([false, false, false]);
  });

  it('when every package is private', () => {
    const notSent = { reason: 'other-registry' as const, detail: 'npm.example.com' };
    const check = ofPackages(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n) => pkg(`npm/@acme/${n}@1.0.0`, { notSent })));
    expect(text({ check })).toBe('No package was asked about: all 7 are private, or cannot be looked up.\n\nNOT CHECKED (7)\n  From another registry, so not sent: @acme/a, @acme/b, @acme/c, @acme/d, @acme/e, and 2 more\n');
    expect(report({ check })).toMatchObject({ ran: true, totals: { installed: 7, asked: 0, rows: 0 } });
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
    expect(text({ check })).toBe(`No answer yet. Run "lay security" to ask.
OSV could not be asked: api.osv.dev could not be reached (ENOTFOUND). None of its answers are here yet.
CISA's list could not be asked: www.cisa.gov answered 503. None of its answers are here yet.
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
    expect(text({ check, now: later(9) })).toContain('This check is 9 days old. Run "lay security" to ask again.\n');
    expect(report({ check, now: later(9) }).services.map((s) => s.state)).toEqual(['old', 'old']);
  });

  it('when something was installed after the check', () => {
    const check = ofPackages([pkg('npm/a@1.0.0')]);
    const got = report({ check, installed: installedOf([pkg('npm/a@1.0.0'), pkg('npm/new@1.0.0')]) });
    expect(got.totals).toEqual({ installed: 2, asked: 1, rows: 0 });
    expect(got.notChecked).toMatchObject([{ what: 'new', reason: 'not-asked' }]);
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
        { id: 'GHSA-dddd-eeee-ffff', url: 'https://github.com/advisories/GHSA-dddd-eeee-ffff', title: 'Sends a password to another host', severity: 'high' },
        { id: 'GHSA-aaaa-bbbb-cccc', url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc', title: 'Something about axios', severity: 'moderate' },
      ],
      numbers: ['GHSA-dddd-eeee-ffff', 'CVE-2026-1111', 'GHSA-aaaa-bbbb-cccc'],
      fix: { version: '2.0.0', major: true },
      sites: [{ file: 'package-lock.json', line: 120 }, { file: 'web/yarn.lock', line: 7 }],
      head: { severity: 'high', fix: '2.0.0 fixes both (major version)' },
      lines: ['Sends a password to another host (GHSA-dddd-eeee-ffff, CVE-2026-1111), and 1 more', 'Installed by package-a, package-b, package-c and 2 more.'],
    });
    expect(made.services).toEqual([
      { id: 'osv', label: 'OSV', at: AT.toISOString(), state: 'ok' },
      { id: 'packagist', label: 'Packagist', at: AT.toISOString(), state: 'ok' },
      { id: 'packagist-malware', label: "Packagist's list of malware", at: AT.toISOString(), state: 'ok' },
      { id: 'kev', label: "CISA's list", at: AT.toISOString(), state: 'ok' },
    ]);
  });
});

describe('words that promise too much', () => {
  it('are in none of the texts', () => {
    const reasons: Record<NotCheckedReason, true> = {
      'not-from-registry': true, 'other-registry': true, 'other-source': true, 'never-send': true, version: true, name: true, 'no-lockfile': true, 'not-in-lockfile': true, 'lockfile-above': true,
      unreadable: true, 'linked-folder': true, 'not-locked': true, 'generated-folder': true, 'unknown-format': true, 'left-out': true, 'other-language': true, 'too-many-files': true, 'not-asked': true, 'advisory-rule': true,
    };
    const all = example();
    all.installed.notChecked = Object.keys(reasons).flatMap((reason) => [{ what: 'x', reason: reason as NotCheckedReason }, { what: 'y', reason: reason as NotCheckedReason, detail: 'osv', line: 3 }]);
    const failing = { ...all, failed: { osv: { at: AT.toISOString(), why: 'x' }, kev: { at: AT.toISOString(), why: 'x' } } };
    const inputs: Array<Partial<ReportInput>> = [{}, { check: 'damaged' }, { check: all }, { check: failing }, { check: { ...failing, answers: {} } }, { check: all, now: new Date(2027, 11, 24) }, { check: ofPackages([pkg('npm/a@1.0.0')]) }, { installed: installedOf([]) }];
    for (const input of inputs) {
      for (const format of ['text', 'md', 'json'] as const) expect(formatReport(report(input), format)).not.toMatch(/\b(?:safe|clean|secure|unaffected|unreachable|undefined|protected)\b|not affected|no (?:known )?vulnerabilit|✓|✔/i);
    }
  });
});
