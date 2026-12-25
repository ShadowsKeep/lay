/** Which installed packages have a known vulnerability, and which version is free of all of them. */
import { describe, expect, it } from 'vitest';
import { matchInstalled } from '../src/security/match.js';
import type { InstalledPackage } from '../src/security/types.js';
import { checkOf, pkg, type Said } from './helpers/security-check.js';
import { osvRecord, packagistEntry } from './helpers/security-services.js';

const run = (packages: InstalledPackage[], said?: Said) => matchInstalled(checkOf(packages, said));
/** "npm/a@1.0.0 high A-1+A-2 | B-1 -> 1.2.0" */
const rows = (packages: InstalledPackage[], said?: Said): string[] =>
  run(packages, said).rows.map((r) => {
    const found = r.advisories.map((j) => `${j.best.id}${j.ids.length > 1 ? `(${j.ids.filter((id) => id !== j.best.id).join(' ')})` : ''} ${j.severity}${j.malware ? ' malware' : ''}${j.exploited ? ' exploited' : ''}${j.unreadable ? ' unreadable' : ''}`);
    const fix = r.fix.kind === 'found' ? `${r.fix.version}${r.fix.major ? ' major' : ''}` : r.fix.kind;
    return `${r.ecosystem}/${r.name}@${r.version}: ${found.join(', ')} -> ${fix}`;
  });
const missed = (packages: InstalledPackage[], said?: Said): string[] => run(packages, said).notChecked.map((n) => `${n.what} ${n.reason}${n.detail === undefined ? '' : ` (${n.detail})`}`);
const wanted = (packages: InstalledPackage[], said?: Said): string[] => run(packages, said).wanted.map((q) => `${q.ecosystem}/${q.name}@${q.version}`);

describe('what is found', () => {
  it('is every number OSV gives for a package', () => {
    const said = { osv: { 'npm/a@1.0.0': ['A-1', 'A-2'], 'npm/b@1.0.0': [] }, records: { 'A-1': osvRecord('A-1', 'a', { severity: 'LOW' }), 'A-2': osvRecord('A-2', 'a', { severity: 'MODERATE' }) } };
    expect(rows([pkg('npm/a@1.0.0'), pkg('npm/b@1.0.0')], said)).toEqual(['npm/a@1.0.0: A-2 moderate, A-1 low -> none-known']);
  });

  it('is said also when its record cannot be read, is missing, or names another package', () => {
    const said = { osv: { 'npm/a@1.0.0': ['A-1', 'GHSA-aaaa-bbbb-cccc', 'MAL-2026-1'], 'npm/b@1.0.0': ['A-4'] }, records: { 'A-1': undefined, 'A-4': osvRecord('A-4', 'other') } };
    expect(rows([pkg('npm/a@1.0.0'), pkg('npm/b@1.0.0')], said)).toEqual([
      'npm/a@1.0.0: MAL-2026-1 unrated malware unreadable, A-1 unrated unreadable, GHSA-aaaa-bbbb-cccc unrated unreadable -> none-known',
      'npm/b@1.0.0: A-4 unrated unreadable -> none-known',
    ]);
    expect(run([pkg('npm/a@1.0.0')], said).rows[0].advisories.map((j) => j.best.url)).toEqual(['https://osv.dev/vulnerability/MAL-2026-1', 'https://osv.dev/vulnerability/A-1', 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc']);
  });

  it('is nothing that was withdrawn', () => {
    const said = { osv: { 'npm/a@1.0.0': ['A-1'] }, records: { 'A-1': osvRecord('A-1', 'a', { withdrawn: '2026-01-01T00:00:00Z' }) } };
    expect(rows([pkg('npm/a@1.0.0')], said)).toEqual([]);
  });

  it('is one row for a version, with every place it is installed', () => {
    const said = { osv: { 'npm/a@1.0.0': ['A-1'], 'npm/a@2.0.0': ['A-1'] }, records: { 'A-1': osvRecord('A-1', 'a') } };
    const got = run([pkg('npm/a@1.0.0', { lockfile: 'x/yarn.lock' }), pkg('npm/a@1.0.0', { lockfile: 'y/yarn.lock' }), pkg('npm/a@2.0.0')], said);
    expect(got.rows.map((r) => [r.version, r.packages.map((p) => p.lockfile)])).toEqual([['1.0.0', ['x/yarn.lock', 'y/yarn.lock']], ['2.0.0', ['package-lock.json']]]);
  });

  it('works for packages named like parts of JavaScript', () => {
    const said = { osv: { 'npm/__proto__@1.0.0': ['A-1'], 'npm/constructor@1.0.0': [], 'npm/toString@1.0.0': [] }, records: { 'A-1': osvRecord('A-1', '__proto__') } };
    expect(rows([pkg('npm/__proto__@1.0.0'), pkg('npm/constructor@1.0.0'), pkg('npm/toString@1.0.0')], said)).toEqual(['npm/__proto__@1.0.0: A-1 high -> none-known']);
  });

  it('is exploited when CISA lists one of its CVE numbers', () => {
    const said = { osv: { 'npm/a@1.0.0': ['A-1', 'A-2'] }, records: { 'A-1': osvRecord('A-1', 'a', { aliases: ['CVE-2026-1111'], severity: 'LOW' }), 'A-2': osvRecord('A-2', 'a', { severity: 'CRITICAL' }) }, exploited: ['CVE-2026-1111'] };
    expect(rows([pkg('npm/a@1.0.0')], said)).toEqual(['npm/a@1.0.0: A-1(CVE-2026-1111) low exploited, A-2 critical -> none-known']);
  });
});

describe('PHP packages', () => {
  it('are compared with the rules of Packagist', () => {
    const said = { packagist: { 'a/b': [packagistEntry('PKSA-1', '>=1.0,<1.5'), packagistEntry('PKSA-2', '<1.0')] } };
    expect(rows([pkg('php/a/b@1.2.0'), pkg('php/a/b@1.5.0')], said)).toEqual(['php/a/b@1.2.0: PKSA-1 high -> none-checked']);
  });

  it('are one finding when both services know it, with the worst severity and the title of OSV', () => {
    const said = {
      osv: { 'php/a/b@1.0.0': ['GHSA-aaaa-bbbb-cccc'] },
      records: { 'GHSA-aaaa-bbbb-cccc': osvRecord('GHSA-aaaa-bbbb-cccc', 'A/B', { ecosystem: 'Packagist', aliases: ['CVE-2026-1111'], severity: 'MODERATE', summary: 'From OSV' }) },
      packagist: { 'a/b': [packagistEntry('PKSA-1', '<2.0', { cve: 'CVE-2026-1111', severity: 'critical', title: 'From Packagist' })] },
    };
    expect(rows([pkg('php/a/b@1.0.0')], said)).toEqual(['php/a/b@1.0.0: GHSA-aaaa-bbbb-cccc(CVE-2026-1111 PKSA-1) critical -> none-checked']);
    expect(run([pkg('php/a/b@1.0.0')], said).rows[0].advisories[0].best.title).toBe('From OSV');
  });

  it('are one finding when a third record ties two together', () => {
    const entries = [packagistEntry('PKSA-1', '*', { cve: 'CVE-2026-1111' }), packagistEntry('PKSA-2', '*', { ghsa: 'GHSA-aaaa-bbbb-cccc' }), packagistEntry('PKSA-3', '*', { cve: 'CVE-2026-1111', ghsa: 'GHSA-aaaa-bbbb-cccc' })];
    expect(run([pkg('php/a/b@1.0.0')], { packagist: { 'a/b': entries } }).rows[0].advisories.map((j) => j.ids)).toEqual([['CVE-2026-1111', 'GHSA-aaaa-bbbb-cccc', 'PKSA-1', 'PKSA-2', 'PKSA-3']]);
  });

  it('are malware by version, by branch and altogether, also when they were not sent', () => {
    const malware = { 'a/one': '1.0.0|dev-main', 'a/all': '*' };
    const git = { notSent: { reason: 'version' as const } };
    expect(rows([pkg('php/a/one@1.0.0'), pkg('php/a/one@1.0.1'), pkg('php/a/one@dev-main', git), pkg('php/a/one@dev-other', git), pkg('php/a/all@7.0.0')], { malware })).toEqual([
      'php/a/all@7.0.0: packagist-malware critical malware -> none-known',
      'php/a/one@1.0.0: packagist-malware critical malware -> none-known',
      'php/a/one@dev-main: packagist-malware critical malware -> none-known',
    ]);
  });

  it('are malware once when both services say so', () => {
    const said = { osv: { 'php/a/b@1.0.0': ['MAL-2026-1'] }, records: { 'MAL-2026-1': osvRecord('MAL-2026-1', 'a/b', { ecosystem: 'Packagist' }) }, malware: { 'a/b': '*' } };
    expect(rows([pkg('php/a/b@1.0.0')], said)).toEqual(['php/a/b@1.0.0: MAL-2026-1 critical malware -> none-known']);
  });

  it('with a rule lay cannot read are said to be not checked, unless OSV has the same advisory', () => {
    const said = { packagist: { 'a/b': [packagistEntry('PKSA-1', 'nonsense here', { ghsa: 'GHSA-aaaa-bbbb-cccc' }), packagistEntry('PKSA-2', null), null] } };
    expect(rows([pkg('php/a/b@1.0.0')], said)).toEqual([]);
    expect(missed([pkg('php/a/b@1.0.0')], said)).toEqual(['a/b advisory-rule', 'a/b advisory-rule (PKSA-1)', 'a/b advisory-rule (PKSA-2)']);
    const known = { ...said, osv: { 'php/a/b@1.0.0': ['GHSA-aaaa-bbbb-cccc'] }, records: { 'GHSA-aaaa-bbbb-cccc': osvRecord('GHSA-aaaa-bbbb-cccc', 'a/b', { ecosystem: 'Packagist' }) } };
    expect(missed([pkg('php/a/b@1.0.0')], known)).toEqual(['a/b advisory-rule', 'a/b advisory-rule (PKSA-2)']);
  });
});

describe('what is not checked', () => {
  it('is every package that is not sent, once', () => {
    const notSent = { reason: 'other-registry' as const, detail: 'npm.example.com' };
    expect(missed([pkg('npm/@acme/a@1.0.0', { notSent, lockfile: 'a/yarn.lock' }), pkg('npm/@acme/a@1.0.0', { notSent, lockfile: 'b/yarn.lock' }), pkg('npm/b@1.0.0')])).toEqual(['@acme/a other-registry (npm.example.com)']);
  });

  it('is every package the answer in use does not know', () => {
    expect(missed([pkg('npm/a@1.0.0'), pkg('npm/b@1.0.0')], { unasked: ['npm/b@1.0.0'] })).toEqual(['b not-asked (osv)']);
    expect(missed([pkg('php/a/b@1.0.0')], { packagist: false })).toEqual(['a/b not-asked (packagist)']);
    expect(missed([pkg('php/a/b@1.0.0')], { osv: false, packagist: false, malware: false })).toEqual(['a/b not-asked (osv, packagist, packagist-malware)']);
  });

  it('is what the lockfiles could not say', () => {
    const check = checkOf([]);
    check.installed.notChecked = [{ what: 'x/yarn.lock', file: 'x/yarn.lock', reason: 'unreadable', line: 3 }];
    expect(matchInstalled(check).notChecked).toEqual([{ what: 'x/yarn.lock', file: 'x/yarn.lock', reason: 'unreadable', line: 3 }]);
  });
});

describe('the version that fixes it', () => {
  const axios = (id: string, fixed: string[], from?: string) => osvRecord(id, 'axios', { fixed, ...(from !== undefined && { from }) });

  it('is asked about first, and named only when nothing is known for it', () => {
    const records = { 'A-1': axios('A-1', ['1.2.0']) };
    expect(wanted([pkg('npm/axios@1.0.0')], { osv: { 'npm/axios@1.0.0': ['A-1'] }, records })).toEqual(['npm/axios@1.2.0']);
    expect(rows([pkg('npm/axios@1.0.0')], { osv: { 'npm/axios@1.0.0': ['A-1'] }, records })).toEqual(['npm/axios@1.0.0: A-1 high -> none-checked']);
    const answered = { osv: { 'npm/axios@1.0.0': ['A-1'], 'npm/axios@1.2.0': [] }, records };
    expect(rows([pkg('npm/axios@1.0.0')], answered)).toEqual(['npm/axios@1.0.0: A-1 high -> 1.2.0']);
    expect(wanted([pkg('npm/axios@1.0.0')], answered)).toEqual([]);
  });

  it('is never an older one', () => {
    const said = { osv: { 'npm/axios@1.13.0': ['A-1'], 'npm/axios@1.13.5': [], 'npm/axios@0.36.0': [] }, records: { 'A-1': axios('A-1', ['0.36.0', '1.13.5']) } };
    expect(rows([pkg('npm/axios@1.13.0')], said)).toEqual(['npm/axios@1.13.0: A-1 high -> 1.13.5']);
    expect(rows([pkg('npm/axios@1.13.0')], { ...said, records: { 'A-1': axios('A-1', ['0.36.0']) } })).toEqual(['npm/axios@1.13.0: A-1 high -> none-known']);
  });

  it('is not one with a hole of its own, whose fix is looked at too', () => {
    const records = { 'A-1': axios('A-1', ['1.2.0']), 'A-2': axios('A-2', ['1.3.0'], '1.2.0') };
    const second = { 'npm/axios@1.0.0': ['A-1'], 'npm/axios@1.2.0': ['A-2'] };
    expect(wanted([pkg('npm/axios@1.0.0')], { osv: second, records })).toEqual(['npm/axios@1.3.0']);
    expect(rows([pkg('npm/axios@1.0.0')], { osv: second, records })).toEqual(['npm/axios@1.0.0: A-1 high -> none-checked']);
    expect(rows([pkg('npm/axios@1.0.0')], { osv: { ...second, 'npm/axios@1.3.0': [] }, records })).toEqual(['npm/axios@1.0.0: A-1 high -> 1.3.0']);
  });

  it('is the lowest that is free of all of them', () => {
    const records = { 'A-1': axios('A-1', ['1.2.0']), 'A-2': axios('A-2', ['1.10.0', '2.0.0']) };
    const osv = { 'npm/axios@1.0.0': ['A-1', 'A-2'], 'npm/axios@1.2.0': ['A-2'], 'npm/axios@1.10.0': [], 'npm/axios@2.0.0': [] };
    expect(rows([pkg('npm/axios@1.0.0')], { osv, records })).toEqual(['npm/axios@1.0.0: A-1 high, A-2 high -> 1.10.0']);
  });

  it('says when it may break things', () => {
    const said = (from: string, to: string): Said => ({ osv: { [`npm/axios@${from}`]: ['A-1'], [`npm/axios@${to}`]: [] }, records: { 'A-1': axios('A-1', [to]) } });
    expect(rows([pkg('npm/axios@1.0.0')], said('1.0.0', '2.0.0'))).toEqual(['npm/axios@1.0.0: A-1 high -> 2.0.0 major']);
    expect(rows([pkg('npm/axios@0.4.0')], said('0.4.0', '0.5.0'))).toEqual(['npm/axios@0.4.0: A-1 high -> 0.5.0 major']);
  });

  it('is unknown when nobody says where it was fixed', () => {
    const record = { id: 'A-1', modified: 'x', affected: [{ package: { ecosystem: 'npm', name: 'axios' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { last_affected: '1.5.0' }] }] }] };
    expect(rows([pkg('npm/axios@1.0.0')], { osv: { 'npm/axios@1.0.0': ['A-1'] }, records: { 'A-1': record } })).toEqual(['npm/axios@1.0.0: A-1 unrated -> none-known']);
  });

  it('is a test version only for someone who has one, or when there is no other', () => {
    const records = { 'A-1': axios('A-1', ['2.0.0-beta.1', '2.0.0']), 'A-2': axios('A-2', ['3.0.0-rc.1']) };
    const osv = { 'npm/axios@1.0.0': ['A-1'], 'npm/axios@2.0.0-alpha.1': ['A-1'], 'npm/axios@2.5.0': ['A-2'], 'npm/axios@2.0.0-beta.1': [], 'npm/axios@2.0.0': [], 'npm/axios@3.0.0-rc.1': [] };
    expect(rows([pkg('npm/axios@1.0.0')], { osv, records })).toEqual(['npm/axios@1.0.0: A-1 high -> 2.0.0 major']);
    expect(rows([pkg('npm/axios@2.0.0-alpha.1')], { osv, records })).toEqual(['npm/axios@2.0.0-alpha.1: A-1 high -> 2.0.0-beta.1']);
    expect(rows([pkg('npm/axios@2.5.0')], { osv, records })).toEqual(['npm/axios@2.5.0: A-2 high -> 3.0.0-rc.1 major']);
  });

  it('is never something that is no version', () => {
    const said = { osv: { 'npm/axios@1.0.0': ['A-1'] }, records: { 'A-1': axios('A-1', ['../../x', '1.2', '^2.0.0']) } };
    expect(wanted([pkg('npm/axios@1.0.0')], said)).toEqual([]);
    expect(rows([pkg('npm/axios@1.0.0')], said)).toEqual(['npm/axios@1.0.0: A-1 high -> none-known']);
  });

  it('of a PHP package comes from both services, and both must have nothing on it', () => {
    const packagist = { 'a/b': [packagistEntry('PKSA-1', '<1.5|>=2.0,<2.1'), packagistEntry('PKSA-2', '>=1.5,<1.6')] };
    const base = { 'php/a/b@1.0.0': [] };
    // 1.5 has a hole that only Packagist knows, so OSV need not be asked about it
    expect(wanted([pkg('php/a/b@1.0.0')], { osv: base, packagist })).toEqual(['php/a/b@1.6']);
    expect(rows([pkg('php/a/b@1.0.0')], { osv: { ...base, 'php/a/b@1.6': [] }, packagist })).toEqual(['php/a/b@1.0.0: PKSA-1 high -> 1.6']);
  });

  it('is never asked about for a package that was not sent', () => {
    const packages = [pkg('php/secret/b@1.0.0', { notSent: { reason: 'other-source' } })];
    expect(wanted(packages, { malware: { 'secret/b': '<2.0' } })).toEqual([]);
    expect(rows(packages, { malware: { 'secret/b': '<2.0' } })).toEqual(['php/secret/b@1.0.0: packagist-malware critical malware -> none-checked']);
  });

  it('is not named for a PHP package while something about it is unknown', () => {
    const osv = { 'php/a/b@1.0.0': [], 'php/a/b@1.5': [] };
    const fine = { 'a/b': [packagistEntry('PKSA-1', '<1.5')] };
    expect(rows([pkg('php/a/b@1.0.0')], { osv, packagist: fine })).toEqual(['php/a/b@1.0.0: PKSA-1 high -> 1.5']);
    expect(rows([pkg('php/a/b@1.0.0')], { osv, packagist: { 'a/b': [...fine['a/b'], packagistEntry('PKSA-2', null)] } })).toEqual(['php/a/b@1.0.0: PKSA-1 high -> none-checked']);
    expect(rows([pkg('php/a/b@1.0.0')], { osv, packagist: fine, malware: false })).toEqual(['php/a/b@1.0.0: PKSA-1 high -> none-checked']);
    expect(rows([pkg('php/a/b@1.0.0')], { osv, packagist: fine, malware: { 'a/b': '1.5.0' } })).toEqual(['php/a/b@1.0.0: PKSA-1 high -> none-checked']);
  });
});

describe('for the history', () => {
  it('a finding says which service names it, and by which number', () => {
    const said = {
      osv: { 'php/a/b@1.0.0': ['GHSA-aaaa-bbbb-cccc'] },
      records: { 'GHSA-aaaa-bbbb-cccc': osvRecord('GHSA-aaaa-bbbb-cccc', 'a/b', { ecosystem: 'Packagist' }) },
      packagist: { 'a/b': [packagistEntry('PKSA-1', '<2.0', { ghsa: 'GHSA-aaaa-bbbb-cccc' }), packagistEntry('PKSA-2', '<2.0')] },
    };
    expect(run([pkg('php/a/b@1.0.0')], said).rows[0].advisories.map((j) => j.said)).toEqual([
      [{ service: 'osv', id: 'GHSA-aaaa-bbbb-cccc' }, { service: 'packagist', id: 'PKSA-1' }],
      [{ service: 'packagist', id: 'PKSA-2' }],
    ]);
  });

  it('what a service could not say about a version is kept with the version', () => {
    const packages = [pkg('npm/a@1.0.0'), pkg('npm/b@1.0.0'), pkg('php/a/b@1.0.0'), pkg('php/own/c@1.0.0', { notSent: { reason: 'never-send' } }), pkg('php/a/d@1.0.0')];
    const { open } = run(packages, { unasked: ['npm/b@1.0.0', 'php/own/c@1.0.0'], packagist: { 'a/b': [packagistEntry('PKSA-1', 'nonsense here', { cve: 'CVE-2026-1' }), 'no entry'] }, malware: false });
    expect(Object.fromEntries(open)).toEqual({
      'npm/b@1.0.0': { silent: ['osv'], rules: [], unnamed: false },
      'php/a/b@1.0.0': { silent: ['packagist-malware'], rules: [['PKSA-1', 'CVE-2026-1']], unnamed: true },
      'php/own/c@1.0.0': { silent: ['osv', 'packagist', 'packagist-malware'], rules: [], unnamed: false },
      'php/a/d@1.0.0': { silent: ['packagist-malware'], rules: [], unnamed: false },
    });
  });
});
