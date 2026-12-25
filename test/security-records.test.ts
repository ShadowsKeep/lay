/** What lay takes from a record of each list. The records here are made up, in the real lists' shapes. */
import { describe, expect, it } from 'vitest';
import { parseKev, parseOsv, parsePackagist } from '../src/security/records.js';

const range = (...events: object[]) => ({ type: 'SEMVER', events });

/** A record as OSV publishes it for npm. */
function osv(change: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: '1.7.3',
    id: 'GHSA-aaaa-bbbb-cccc',
    modified: '2026-12-01T00:00:00Z',
    published: '2026-11-30T00:00:00Z',
    aliases: ['CVE-2026-1234'],
    summary: 'Something can go wrong in package-a',
    details: '### Impact\nA long text.',
    severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' }],
    affected: [{ package: { ecosystem: 'npm', name: 'package-a', purl: 'pkg:npm/package-a' }, ranges: [range({ introduced: '0' }, { fixed: '1.2.3' })] }],
    references: [{ type: 'WEB', url: 'https://example.invalid/a' }],
    database_specific: { cwe_ids: ['CWE-79'], severity: 'HIGH', github_reviewed: true },
    ...change,
  };
}
const npm = (change?: Record<string, unknown>) => parseOsv(JSON.stringify(osv(change)));
const affected = (name: string, rest: Record<string, unknown>, ecosystem = 'npm') => ({ package: { ecosystem, name }, ...rest });

describe('a record of OSV', () => {
  it('becomes one advisory with everything a row needs', () => {
    expect(npm()).toEqual({
      id: 'GHSA-aaaa-bbbb-cccc',
      advisories: [
        {
          source: 'osv',
          ecosystem: 'npm',
          id: 'GHSA-aaaa-bbbb-cccc',
          aliases: ['CVE-2026-1234'],
          name: 'package-a',
          severity: 'high',
          title: 'Something can go wrong in package-a',
          url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc',
          affected: { kind: 'osv', entries: [{ versions: [], ranges: [[{ at: 'introduced', version: '0' }, { at: 'fixed', version: '1.2.3' }]] }] },
        },
      ],
    });
  });

  it('keeps all entries of one package together, and packages apart', () => {
    const { advisories } = npm({
      affected: [
        affected('package-a', { ranges: [range({ introduced: '0' }, { fixed: '1.2.3' })] }),
        affected('package-b', { versions: ['3.0.0'] }),
        affected('package-a', { ranges: [range({ introduced: '2.0.0' }, { last_affected: '2.1.0' })] }),
      ],
    });
    expect(advisories.map((a) => [a.name, a.affected])).toEqual([
      [
        'package-a',
        {
          kind: 'osv',
          entries: [
            { versions: [], ranges: [[{ at: 'introduced', version: '0' }, { at: 'fixed', version: '1.2.3' }]] },
            { versions: [], ranges: [[{ at: 'introduced', version: '2.0.0' }, { at: 'last_affected', version: '2.1.0' }]] },
          ],
        },
      ],
      ['package-b', { kind: 'osv', entries: [{ versions: ['3.0.0'], ranges: [] }] }],
    ]);
  });

  it('keeps packages named after things every object has', () => {
    const { advisories } = npm({ affected: ['__proto__', 'constructor', 'toString'].map((name) => affected(name, { versions: ['1.0.0'] })) });
    expect(advisories.map((a) => a.name)).toEqual(['__proto__', 'constructor', 'toString']);
  });

  it('gives npm and PHP packages of one record', () => {
    const { advisories } = npm({ affected: [affected('package-a', { versions: ['1.0.0'] }), affected('vendor/a', { versions: ['1.0.0'] }, 'Packagist')] });
    expect(advisories.map((a) => [a.ecosystem, a.name])).toEqual([['npm', 'package-a'], ['php', 'vendor/a']]);
  });

  it('leaves out packages of another kind, and entries that name no package', () => {
    const { advisories, unreadable } = npm({
      affected: [
        affected('package-a', { versions: ['1.0.0'] }),
        affected('Package.A', { versions: ['1.0.0'] }, 'NuGet'),
        { ranges: [{ type: 'GIT', repo: 'https://example.invalid/r', events: [{ introduced: '0' }] }] },
      ],
    });
    expect(advisories.map((a) => a.name)).toEqual(['package-a']);
    expect(unreadable).toBeUndefined();
  });

  it('reads PHP packages of Packagist and of Drupal, in lower case', () => {
    const got = parseOsv(
      JSON.stringify(
        osv({
          id: 'DRUPAL-CONTRIB-2020-011',
          affected: [
            affected('Drupal/Webform', { ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '5.11.0' }] }] }, 'Packagist:https://packages.drupal.org/8'),
            affected('Vendor/Package', { versions: ['1.0.0'] }, 'Packagist'),
            affected('vendor/package', { versions: ['1.0.0'] }, 'PackagistOther'),
          ],
        }),
      ),
      'php',
    );
    expect(got.advisories.map((a) => [a.ecosystem, a.name, a.url])).toEqual([
      ['php', 'drupal/webform', 'https://osv.dev/vulnerability/DRUPAL-CONTRIB-2020-011'],
      ['php', 'vendor/package', 'https://osv.dev/vulnerability/DRUPAL-CONTRIB-2020-011'],
    ]);
  });

  it('is empty when the record was withdrawn', () => {
    expect(npm({ withdrawn: '2026-12-02T00:00:00Z' })).toEqual({ id: 'GHSA-aaaa-bbbb-cccc', advisories: [], withdrawn: true });
  });

  it.each([
    ['its own number', { id: 'MAL-2026-3637', aliases: [] }],
    ['another number', { aliases: ['MAL-2026-3637'] }],
  ])('is malware by %s', (_how, change) => {
    expect(npm(change).advisories[0].malware).toBe(true);
  });

  it.each([
    ['CRITICAL', 'critical'],
    ['HIGH', 'high'],
    ['MODERATE', 'moderate'],
    ['medium', 'moderate'],
    ['LOW', 'low'],
    ['constructor', 'unrated'],
    [undefined, 'unrated'],
    [7, 'unrated'],
  ])('with severity %s is %s', (severity, expected) => {
    expect(npm({ database_specific: { severity } }).advisories[0].severity).toBe(expected);
  });

  it('keeps only the numbers other lists use, sorted and once', () => {
    expect(npm({ aliases: ['SNYK-JS-1', 'MAL-2026-1', 'CVE-2026-2', 'CVE-2026-2', 'GHSA-aaaa-bbbb-cccc', 'GHSA-../../x', 3] }).advisories[0].aliases).toEqual(['CVE-2026-2', 'MAL-2026-1']);
  });

  it('has a title of one line, without control characters, of at most 200 characters', () => {
    const title = (summary: unknown) => npm({ summary, details: undefined }).advisories[0].title;
    expect(title('  one\r\ntwo\t\u001b[31mthree\u2028four\u202efive\u200b ')).toBe('one two [31mthree four five');
    expect([...title('é'.repeat(500))]).toHaveLength(200);
    expect(title(undefined)).toBe('');
    expect(title({ a: 1 })).toBe('');
  });

  describe('without a title', () => {
    const title = (details: unknown, id = 'GHSA-aaaa-bbbb-cccc') => npm({ id, summary: undefined, details }).advisories[0].title;
    const DRUPAL = 'DRUPAL-CONTRIB-2026-001';
    it('takes the first paragraph of its text', () => {
      expect(title('### Impact\r\nThe [parser](https://example.invalid) reads \\_too\\_ far.\n\nUpdate now.')).toBe('Impact The parser reads _too_ far.');
      expect(title('\n\n***\n\nOne.')).toBe('One.');
    });
    it('takes what is wrong from a Drupal module, not what the module does', () => {
      expect(title("This module enables you to build forms.\n\nThe module doesn't check who asks.\n\nThis vulnerability is mitigated by a role.", DRUPAL)).toBe("The module doesn't check who asks.");
      expect(title("The module doesn't check who asks.\n\nThis vulnerability is mitigated by a role.", DRUPAL)).toBe("The module doesn't check who asks.");
      expect(title("The module doesn't check who asks.", DRUPAL)).toBe("The module doesn't check who asks.");
    });
    it('finds what is wrong behind a heading, a second description and an unfinished line', () => {
      expect(title("### Access Bypass:\n\nThis module enables you to build forms.\n\nThe module doesn't check who asks.", DRUPAL)).toBe("The module doesn't check who asks.");
      expect(title('The module builds forms.\n\nIt has a part that imports files.\n\nThat part did not check who asks.', DRUPAL)).toBe('That part did not check who asks.');
      expect(title("The module builds a toolbar.\n\nThe search of this module\n\n* doesn't clean its input.\n* is slow.", DRUPAL)).toBe("doesn't clean its input. * is slow.");
    });
    it('does not take what makes it less bad, and falls back on the second paragraph', () => {
      expect(title('The module sends mail.\n\nAnyone can send to any address.\n\nThe issue is mitigated: an attacker needs a role.', DRUPAL)).toBe('Anyone can send to any address.');
      expect(title('### Access bypass', DRUPAL)).toBe('Access bypass');
    });
    it('cuts a long one between words, and says so', () => {
      const long = title('word '.repeat(5000));
      expect([[...long].length <= 200, long.endsWith('word…')]).toEqual([true, true]);
    });
    it('has none when there is no text either', () => {
      expect([title(undefined), title(''), title({ a: 1 }), title(' \n\n ')]).toEqual(['', '', '', '']);
    });
  });

  describe('with a rule about versions that lay cannot read', () => {
    it.each([
      ['only a git range', { ranges: [{ type: 'GIT', repo: 'https://example.invalid/r', events: [{ introduced: '0' }] }] }],
      ['no range and no version', {}],
      ['an unknown kind of range', { ranges: [{ type: 'CALENDAR', events: [{ introduced: '0' }] }] }],
      ['a range that starts nowhere', { ranges: [range({ fixed: '1.0.0' })] }],
      ['a range without events', { ranges: [range()] }],
      ['an unknown event', { ranges: [range({ introduced: '0' }, { until: '3' })] }],
      ['an event that is no text', { ranges: [range({ introduced: 0 })] }],
      ['ranges that are no list', { ranges: { type: 'SEMVER' } }],
      ['versions that are no texts', { versions: [1, 2] }],
    ])('says so for the package: %s', (_what, rest) => {
      const got = npm({ affected: [affected('package-a', rest)] });
      expect(got.advisories.map((a) => [a.name, a.affected])).toEqual([['package-a', { kind: 'unreadable' }]]);
    });

    it('keeps the entries of that package it can read', () => {
      const got = npm({ affected: [affected('package-a', { versions: ['1.0.0'] }), affected('package-a', {})] });
      expect(got.advisories.map((a) => a.affected)).toEqual([{ kind: 'osv', entries: [{ versions: ['1.0.0'], ranges: [] }] }, { kind: 'unreadable' }]);
    });

    it('skips a git range next to one it can read', () => {
      const got = npm({ affected: [affected('package-a', { ranges: [{ type: 'GIT', events: [{ introduced: '0' }] }, range({ introduced: '1.0.0' })] })] });
      expect(got.advisories.map((a) => a.affected)).toEqual([{ kind: 'osv', entries: [{ versions: [], ranges: [[{ at: 'introduced', version: '1.0.0' }]] }] }]);
    });
  });

  describe('that names no package lay can read', () => {
    it.each([
      ['no JSON', '{"id":'],
      ['a list', '[]'],
      ['nothing', 'null'],
      ['no number', JSON.stringify(osv({ id: undefined }))],
      ['a number that is a path', JSON.stringify(osv({ id: '../../etc' }))],
      ['no packages', JSON.stringify(osv({ affected: undefined }))],
      ['packages that are no list', JSON.stringify(osv({ affected: 'package-a' }))],
      ['an empty entry', JSON.stringify(osv({ affected: [null] }))],
      ['only packages of another kind', JSON.stringify(osv({ affected: [affected('a', { versions: ['1'] }, 'PyPI')] }))],
      ['a name with a tab', JSON.stringify(osv({ affected: [affected('a\tb', { versions: ['1'] })] }))],
      ['a name with a line break', JSON.stringify(osv({ affected: [affected('a\nb', { versions: ['1'] })] }))],
      ['a name that is no text', JSON.stringify(osv({ affected: [{ package: { ecosystem: 'npm', name: 5 }, versions: ['1'] }] }))],
      ['an empty name', JSON.stringify(osv({ affected: [affected('', { versions: ['1'] })] }))],
    ])('is counted, and does not throw: %s', (_what, text) => {
      const got = parseOsv(text);
      expect(got.advisories).toEqual([]);
      expect(got.unreadable).toMatch(/\w/);
    });

    it('is counted when only one of its packages is unreadable, and the others are kept', () => {
      const got = npm({ affected: [affected('a\tb', { versions: ['1'] }), affected('package-a', { versions: ['1'] })] });
      expect(got.advisories.map((a) => a.name)).toEqual(['package-a']);
      expect(got.unreadable).toMatch(/\w/);
    });
  });
});

/** An advisory as Packagist publishes it. */
function php(change: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    advisoryId: 'PKSA-1234-abcd-5678',
    packageName: 'vendor/package',
    remoteId: 'GHSA-aaaa-bbbb-cccc',
    title: 'Something can go wrong',
    link: 'javascript:alert(1)',
    cve: 'CVE-2026-1234',
    affectedVersions: '>=13.0.0,<13.46.0|<12.77.0',
    source: 'GitHub',
    reportedAt: '2026-11-30 00:00:00',
    composerRepository: 'https://packagist.org',
    severity: 'medium',
    sources: [
      { name: 'GitHub', remoteId: 'GHSA-aaaa-bbbb-cccc' },
      { name: 'FriendsOfPHP/security-advisories', remoteId: 'vendor/package/CVE-2026-1234.yaml' },
    ],
    ...change,
  };
}
const packagist = (change?: Record<string, unknown>, name = 'vendor/package') => parsePackagist(JSON.stringify({ advisories: { [name]: [php(change)] } }));

describe('the list of Packagist', () => {
  it('gives one advisory for each entry, linked by its number and not by the address in the list', () => {
    expect(packagist()).toEqual({
      unreadable: [],
      advisories: [
        {
          source: 'packagist',
          ecosystem: 'php',
          id: 'PKSA-1234-abcd-5678',
          aliases: ['CVE-2026-1234', 'GHSA-aaaa-bbbb-cccc'],
          name: 'vendor/package',
          severity: 'moderate',
          title: 'Something can go wrong',
          url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc',
          affected: { kind: 'composer', constraint: '>=13.0.0,<13.46.0|<12.77.0' },
        },
      ],
    });
  });

  it('links to Packagist when GitHub does not know it', () => {
    const { advisories } = packagist({ sources: [], remoteId: 'x', cve: null, severity: null });
    expect(advisories[0]).toMatchObject({ aliases: [], severity: 'unrated', url: 'https://packagist.org/security-advisories/PKSA-1234-abcd-5678' });
  });

  it('writes names in lower case', () => {
    expect(packagist({ packageName: 'Vendor/Package' }, 'Vendor/Package').advisories[0].name).toBe('vendor/package');
  });

  it.each([null, '', 5, 'x'.repeat(20_001)])('says so when it cannot read which versions are meant (%#)', (affectedVersions) => {
    expect(packagist({ affectedVersions }).advisories[0].affected).toEqual({ kind: 'unreadable' });
  });

  it('names the entries it cannot read, and keeps the others', () => {
    const text = JSON.stringify({ advisories: { 'vendor/a': [php({ packageName: 'vendor/a' }), null, php({ advisoryId: '../x' })], 'vendor/b': 'nothing', 'a\tb': [php()] } });
    const got = parsePackagist(text);
    expect(got.advisories.map((a) => a.name)).toEqual(['vendor/a']);
    expect(got.unreadable).toHaveLength(4);
  });

  it('is empty for packages without any, and may number its entries', () => {
    expect(parsePackagist('{"advisories":[]}')).toEqual({ advisories: [], unreadable: [] });
    expect(parsePackagist('{"advisories":{"vendor/a":[]}}')).toEqual({ advisories: [], unreadable: [] });
    expect(parsePackagist(JSON.stringify({ advisories: { 'vendor/a': { 1: php(), 3: php() } } })).advisories).toHaveLength(2);
  });

  it.each(['{', '[]', '{}', '{"advisories":null}', '{"advisories":[1]}'])('throws when it is no such list at all: %s', (text) => {
    expect(() => parsePackagist(text)).toThrow(/Packagist/);
  });
});

describe('the list of CISA', () => {
  const kev = (change: Record<string, unknown> = {}) =>
    JSON.stringify({
      title: 'CISA Catalog of Known Exploited Vulnerabilities',
      catalogVersion: '2026.12.23',
      dateReleased: '2026-12-23T18:00:00.1234Z',
      count: 2,
      vulnerabilities: [
        { cveID: 'CVE-2026-1234', vendorProject: 'A', dateAdded: '2026-12-01' },
        { cveID: 'CVE-2021-44228', vendorProject: 'B', dateAdded: '2021-12-10' },
      ],
      ...change,
    });

  it('gives its date and the day each number was added', () => {
    expect(parseKev(kev())).toEqual({
      date: '2026-12-23T18:00:00.123Z',
      cves: new Map([
        ['CVE-2026-1234', '2026-12-01'],
        ['CVE-2021-44228', '2021-12-10'],
      ]),
      unreadable: [],
    });
  });

  it('names the entries it cannot read', () => {
    const got = parseKev(kev({ count: 3, vulnerabilities: [{ cveID: 'CVE-2026-1234', dateAdded: '2026-12-01' }, { cveID: '../x', dateAdded: '2026-12-01' }, null] }));
    expect([...got.cves.keys()]).toEqual(['CVE-2026-1234']);
    expect(got.unreadable).toEqual(['../x', '']);
  });

  it.each([
    ['no JSON', '{'],
    ['a page instead of a list', '<html></html>'],
    ['no entries', kev({ vulnerabilities: undefined })],
    ['fewer entries than it says', kev({ count: 1867 })],
    ['no date', kev({ dateReleased: 'yesterday' })],
  ])('throws when it is no such list at all: %s', (_what, text) => {
    expect(() => parseKev(text)).toThrow(/CISA/);
  });
});
