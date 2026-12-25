/** What lay asks OSV, Packagist and CISA, word for word, and what it makes of their answers. */
import { describe, expect, it } from 'vitest';
import type { Question } from '../src/security/types.js';
import { askOsv, askPackagist, fetchKev, fetchMalware, fetchRecords } from '../src/security/services.js';
import { DownloadError, type Fetch } from '../src/security/net.js';
import { VERSION } from '../src/version.js';
import { osvRecord, packagistEntry, services, world, type World } from './helpers/security-services.js';

const npm = (name: string, version = '1.0.0'): Question => ({ ecosystem: 'npm', name, version });
const php = (name: string, version = '1.0.0'): Question => ({ ecosystem: 'php', name, version });
const setup = (change?: Partial<World>) => {
  const { fetch, seen } = services(world(change));
  return { ask: { fetch, retryMs: 0 }, seen };
};
/** A service that gives this for every request. */
const always = (body: string, status = 200) => ({ fetch: (async () => new Response(body, { status })) as Fetch, retryMs: 0 });

describe('asking OSV', () => {
  it('sends names and versions, and nothing else', async () => {
    const { ask, seen } = setup({ affected: { 'npm/@acme/a@1.0.0': ['GHSA-aaaa-bbbb-cccc'], 'php/drupal/webform@5.10.0': ['A-1', 'A-2'] } });
    expect(await askOsv([npm('@acme/a'), npm('b', '2.0.0-rc.1'), php('drupal/webform', '5.10.0')], ask)).toEqual([
      [{ id: 'GHSA-aaaa-bbbb-cccc', modified: '2026-12-01T00:00:00Z' }],
      [],
      [{ id: 'A-1', modified: '2026-12-01T00:00:00Z' }, { id: 'A-2', modified: '2026-12-01T00:00:00Z' }],
    ]);
    expect(seen).toEqual([
      {
        method: 'POST',
        url: 'https://api.osv.dev/v1/querybatch',
        headers: { 'user-agent': `lay/${VERSION}`, 'content-type': 'application/json' },
        body: '{"queries":[{"package":{"ecosystem":"npm","name":"@acme/a"},"version":"1.0.0"},{"package":{"ecosystem":"npm","name":"b"},"version":"2.0.0-rc.1"},{"package":{"ecosystem":"Packagist","name":"drupal/webform"},"version":"5.10.0"}]}',
      },
    ]);
  });

  it('asks about at most 1,000 packages at a time, and keeps every answer with its question', async () => {
    const all = Array.from({ length: 2001 }, (_, i) => npm(`p${i}`));
    const { ask, seen } = setup({ affected: { 'npm/p0@1.0.0': ['A-0'], 'npm/p999@1.0.0': ['A-999'], 'npm/p1000@1.0.0': ['A-1000'], 'npm/p2000@1.0.0': ['A-2000'] } });
    const got = await askOsv(all, ask);
    expect(got).toHaveLength(2001);
    expect(got.flatMap((ids, i) => ids.map(({ id }) => [i, id]))).toEqual([[0, 'A-0'], [999, 'A-999'], [1000, 'A-1000'], [2000, 'A-2000']]);
    expect(seen.map((s) => (JSON.parse(s.body!) as { queries: unknown[] }).queries.length).sort((a, b) => b - a)).toEqual([1000, 1000, 1]);
    expect((await askOsv([], ask)).length + seen.length).toBe(3);
  });

  it('follows every page, for the question it belongs to', async () => {
    const ids = Array.from({ length: 7 }, (_, i) => `A-${i}`);
    const { ask, seen } = setup({ page: 3, affected: { 'npm/b@1.0.0': ids, 'npm/d@1.0.0': ['B-0', 'B-1', 'B-2', 'B-3'] } });
    const got = await askOsv([npm('a'), npm('b'), npm('c'), npm('d')], ask);
    expect(got.map((list) => list.map(({ id }) => id))).toEqual([[], ids, [], ['B-0', 'B-1', 'B-2', 'B-3']]);
    expect(seen).toHaveLength(3);
  });

  it('gives up on pages that never end', async () => {
    let asked = 0;
    const fetch = (async () => {
      asked++;
      return new Response('{"results":[{"vulns":[{"id":"A-1","modified":"x"}],"next_page_token":"again"}]}');
    }) as Fetch;
    await expect(askOsv([npm('a')], { fetch, retryMs: 0 })).rejects.toThrow(/^api\.osv\.dev /);
    expect(asked).toBeLessThanOrEqual(51);
  });

  it.each([
    ['another number of answers', '{"results":[{}]}'],
    ['no answers', '{}'],
    ['no list', '{"results":{}}'],
    ['no JSON', '<html>'],
    ['nothing in one place', '{"results":[{},null]}'],
    ['a number that is a path', '{"results":[{},{"vulns":[{"id":"../x","modified":"x"}]}]}'],
    ['a number without a date', '{"results":[{},{"vulns":[{"id":"A-1"}]}]}'],
    ['numbers that are no list', '{"results":[{},{"vulns":"A-1"}]}'],
    ['a strange page', '{"results":[{},{"next_page_token":5}]}'],
  ])('refuses the whole answer when it is %s', async (_what, body) => {
    await expect(askOsv([npm('a'), npm('b')], always(body))).rejects.toThrow(/^api\.osv\.dev gave an answer lay cannot read/);
  });

  it.each([npm('../x'), npm('a', 'latest'), php('Acme/X'), npm('https://example.com/x.tgz'), php('a/b', 'dev-main')])('never asks about what is no public package in a version: %j', async (question) => {
    const { ask, seen } = setup();
    await expect(askOsv([npm('a'), question], ask)).rejects.toThrow(/must not be sent/);
    await expect(askPackagist([question.name === 'a/b' ? 'A B' : question.name], ask).catch((e: Error) => (e.message.includes('must not be sent') ? Promise.reject(e) : undefined))).rejects.toThrow();
    expect(seen).toEqual([]);
  });
});

describe('fetching records', () => {
  const at = (id: string, modified = '2026-12-01T00:00:00Z') => ({ id, modified });

  it('fetches each once, by its number only', async () => {
    const { ask, seen } = setup({ records: { 'A-1': osvRecord('A-1', 'a'), 'A-2': osvRecord('A-2', 'b') } });
    const got = await fetchRecords([at('A-1'), at('A-2'), at('A-1')], new Map(), ask);
    expect([...got].map(([id, r]) => [id, r.modified, r.advisories.map((a) => a.name)])).toEqual([['A-1', '2026-12-01T00:00:00Z', ['a']], ['A-2', '2026-12-01T00:00:00Z', ['b']]]);
    expect(seen).toEqual(['A-1', 'A-2'].map((id) => ({ method: 'GET', url: `https://api.osv.dev/v1/vulns/${id}`, headers: { 'user-agent': `lay/${VERSION}` } })));
  });

  it('fetches again only what changed, and what it could not read', async () => {
    const it = world({ records: { 'A-1': osvRecord('A-1', 'a'), 'A-2': osvRecord('A-2', 'b'), 'A-3': 404 } });
    const { fetch, seen } = services(it);
    const ask = { fetch, retryMs: 0 };
    const first = await fetchRecords([at('A-1'), at('A-2'), at('A-3')], new Map(), ask);
    expect(first.get('A-3')).toEqual({ modified: '2026-12-01T00:00:00Z', advisories: [], unreadable: true, missing: true });
    seen.length = 0;
    it.records['A-3'] = osvRecord('A-3', 'c');
    const second = await fetchRecords([at('A-1'), at('A-2', 'later'), at('A-3')], first, ask);
    expect(seen.map((s) => s.url.split('/').pop())).toEqual(['A-2', 'A-3']);
    expect(second.get('A-1')).toBe(first.get('A-1'));
    expect(second.get('A-2')!.modified).toBe('later');
    expect(second.get('A-3')!.unreadable).toBeUndefined();
  });

  it('fetches one again that 0.6.0 saved without a title', async () => {
    const { ask, seen } = setup({ records: { 'A-1': osvRecord('A-1', 'a') } });
    const first = await fetchRecords([at('A-1')], new Map(), ask);
    const [advisory] = first.get('A-1')!.advisories;
    seen.length = 0;
    const second = await fetchRecords([at('A-1')], new Map([['A-1', { ...first.get('A-1')!, advisories: [{ ...advisory, title: '' }] }]]), ask);
    expect([seen.length, second.get('A-1')!.advisories[0].title]).toEqual([1, 'Something about a']);
  });

  it('tells how far it is, and counts only what it has to fetch', async () => {
    const { ask } = setup({ records: { 'A-1': osvRecord('A-1', 'a'), 'A-2': osvRecord('A-2', 'b'), 'A-3': osvRecord('A-3', 'c') } });
    const first = await fetchRecords([at('A-1')], new Map(), ask);
    const told: string[] = [];
    await fetchRecords([at('A-1'), at('A-2'), at('A-3')], first, ask, (read, of) => told.push(`${read}/${of}`));
    expect(told).toEqual(['0/2', '1/2', '2/2']);
    told.length = 0;
    await fetchRecords([at('A-1')], first, ask, (read, of) => told.push(`${read}/${of}`));
    expect(told).toEqual([]);
  });

  it.each([
    ['no JSON', '<html>'],
    ['another record', osvRecord('A-9', 'a')],
  ])('keeps %s as unreadable', async (_what, record) => {
    const { ask } = setup({ records: { 'A-1': record } });
    expect((await fetchRecords([at('A-1')], new Map(), ask)).get('A-1')).toEqual({ modified: '2026-12-01T00:00:00Z', advisories: [], unreadable: true });
  });

  it('says that a record was withdrawn', async () => {
    const { ask } = setup({ records: { 'A-1': osvRecord('A-1', 'a', { withdrawn: '2026-12-02T00:00:00Z' }) } });
    expect((await fetchRecords([at('A-1')], new Map(), ask)).get('A-1')).toEqual({ modified: '2026-12-01T00:00:00Z', advisories: [], withdrawn: true });
  });

  it('fails as a whole when the service does', async () => {
    const { ask } = setup({ records: { 'A-1': osvRecord('A-1', 'a'), 'A-2': 500 } });
    await expect(fetchRecords([at('A-1'), at('A-2')], new Map(), ask)).rejects.toBeInstanceOf(DownloadError);
  });
});

describe('asking Packagist', () => {
  it('sends names, and nothing else', async () => {
    const { ask, seen } = setup({ packagist: { 'acme/a': [packagistEntry('PKSA-1', '<2.0')] } });
    const got = await askPackagist(['acme/a', 'acme/b'], ask);
    expect(got.advisories.map((a) => [a.id, a.name])).toEqual([['PKSA-1', 'acme/a']]);
    expect(got.unreadable).toEqual([]);
    expect(seen).toEqual([
      { method: 'POST', url: 'https://packagist.org/api/security-advisories/', headers: { 'user-agent': `lay/${VERSION}`, 'content-type': 'application/x-www-form-urlencoded' }, body: 'packages%5B%5D=acme%2Fa&packages%5B%5D=acme%2Fb' },
    ]);
  });

  it('takes an empty answer for what it is, and asks nothing about nothing', async () => {
    const { ask, seen } = setup();
    expect(await askPackagist(['acme/b'], ask)).toEqual({ advisories: [], unreadable: [] });
    expect(await askPackagist([], ask)).toEqual({ advisories: [], unreadable: [] });
    expect(seen).toHaveLength(1);
  });

  it('asks about at most 500 names at a time', async () => {
    const { ask, seen } = setup({ packagist: { 'acme/p0': [packagistEntry('PKSA-1', '*')], 'acme/p500': [packagistEntry('PKSA-2', '*')] } });
    expect((await askPackagist(Array.from({ length: 501 }, (_, i) => `acme/p${i}`), ask)).advisories).toHaveLength(2);
    expect(seen.map((s) => new URLSearchParams(s.body).getAll('packages[]').length).sort((a, b) => b - a)).toEqual([500, 1]);
  });

  it('leaves out packages nobody asked about', async () => {
    const answer = always(JSON.stringify({ advisories: { 'acme/a': [packagistEntry('PKSA-1', '*'), null], 'acme/other': [packagistEntry('PKSA-2', '*'), null] } }));
    expect(await askPackagist(['acme/a'], answer)).toMatchObject({ advisories: [{ id: 'PKSA-1' }], unreadable: ['acme/a'] });
  });
});

describe('the two small lists', () => {
  it('of malware gives a rule for each package, branches and "*" too', async () => {
    const { ask, seen } = setup({ malware: { 'acme/a': '1.0.0|dev-main', 'acme/b': '*' } });
    const got = await fetchMalware(undefined, ask);
    expect(got.advisories.filter((a) => a.name !== 'made-up/filler').map((a) => [a.source, a.name, a.malware, a.affected])).toEqual([
      ['packagist-malware', 'acme/a', true, { kind: 'composer', constraint: '1.0.0|dev-main' }],
      ['packagist-malware', 'acme/b', true, { kind: 'composer', constraint: '*' }],
    ]);
    expect(got).toMatchObject({ etag: '"one"', unreadable: [] });
    expect(seen).toEqual([{ method: 'GET', url: 'https://repo.packagist.org/lists/all/summary.json', headers: { 'user-agent': `lay/${VERSION}` } }]);
  });

  it('are kept when the server says that nothing changed', async () => {
    const { ask } = setup({ malware: { 'acme/a': '*' } });
    const first = { at: 'then', ...(await fetchMalware(undefined, ask)) };
    expect(await fetchMalware(first, ask)).toEqual({ etag: first.etag, advisories: first.advisories, unreadable: first.unreadable });
  });

  it.each(['{}', '[]', '{"filter":{}}', '{"filter":{"malware":[1]}}', '<html>'])('refuse an answer of another shape: %s', async (body) => {
    await expect(fetchMalware(undefined, always(body))).rejects.toThrow(/Packagist/);
    await expect(fetchKev(undefined, always(body))).rejects.toThrow(/CISA/);
  });

  it('of malware name what they cannot read, and may be empty', async () => {
    expect(await fetchMalware(undefined, always('{"filter":{"malware":{"acme/a":5,"acme/b":"","acme/c":"1.0.0"}}}'))).toMatchObject({ advisories: [{ name: 'acme/c' }], unreadable: ['acme/a', 'acme/b'] });
    // a list that is suddenly empty would take every finding away
    await expect(fetchMalware(undefined, always('{"filter":{"malware":[]}}'))).rejects.toThrow(/Packagist.*empty/);
  });

  it('of CISA give the numbers and the date of the list', async () => {
    const { ask, seen } = setup({ exploited: ['CVE-2026-1234', 'CVE-2021-44228'] });
    expect(await fetchKev(undefined, ask)).toEqual({ date: '2026-12-23T18:00:00.000Z', cves: ['CVE-1999-0001', 'CVE-2021-44228', 'CVE-2026-1234'] });
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([['GET', 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json', undefined]]);
  });

  it.each([
    ['nothing in it', { count: 0, vulnerabilities: [] }],
    ['an entry without its number', { count: 2, vulnerabilities: [{ cveID: 'CVE-2026-1234', dateAdded: '2026-12-01' }, { cveId: 'CVE-2021-44228', dateAdded: '2026-12-01' }] }],
  ])('does not take the list of CISA with %s', async (_what, change) => {
    await expect(fetchKev(undefined, always(JSON.stringify({ dateReleased: '2026-12-23T18:00:00Z', ...change })))).rejects.toThrow(/CISA/);
  });

  it('keeps a package with an entry it cannot read, however its name is written', async () => {
    expect(await askPackagist(['acme/lib'], always('{"advisories":{"Acme/Lib":[{"advisoryId":5}]}}'))).toEqual({ advisories: [], unreadable: ['acme/lib'] });
    expect(await askPackagist(['acme/lib'], always('{"advisories":{"Acme/Lib":5}}'))).toEqual({ advisories: [], unreadable: ['acme/lib'] });
  });
});
