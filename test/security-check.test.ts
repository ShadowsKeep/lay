/** A whole check against made-up services: what is asked, what is kept when one fails. */
import { describe, expect, it } from 'vitest';
import { runCheck } from '../src/security/check.js';
import { type History, goneBy, mergeHistory } from '../src/security/history.js';
import { matchInstalled } from '../src/security/match.js';
import type { Fetch } from '../src/security/net.js';
import type { InstalledPackage, SavedCheck, ServiceId } from '../src/security/types.js';
import { installedOf, pkg } from './helpers/security-check.js';
import { osvRecord, packagistEntry, services, world, type World } from './helpers/security-services.js';

const FIRST = '2026-12-20T09:00:00.000Z';
const SECOND = '2026-12-24T14:05:00.000Z';
const run = (packages: InstalledPackage[], fetch: Fetch, change: { before?: SavedCheck; at?: string; seen?: History['seen'] } = {}): Promise<SavedCheck> =>
  runCheck({ installed: installedOf(packages), fetch, now: () => new Date(change.at ?? FIRST), retryMs: 0, ...(change.before && { before: change.before }), ...(change.seen && { seen: change.seen }) });
const fixes = (check: SavedCheck): string[] => matchInstalled(check).rows.map((r) => `${r.name}@${r.version} ${r.fix.kind === 'found' ? r.fix.version : r.fix.kind}`);

const made = (change?: Partial<World>) =>
  world({
    affected: { 'npm/axios@1.0.0': ['A-1'], 'npm/axios@1.2.0': ['A-2'], 'php/a/b@1.0.0': ['A-3'] },
    records: { 'A-1': osvRecord('A-1', 'axios', { fixed: ['1.2.0'] }), 'A-2': osvRecord('A-2', 'axios', { from: '1.2.0', fixed: ['1.3.0'] }), 'A-3': osvRecord('A-3', 'a/b', { ecosystem: 'Packagist', fixed: ['1.1.0'] }) },
    packagist: { 'a/b': [packagistEntry('PKSA-1', '<1.1.0')] },
    malware: { 'a/c': '*' },
    exploited: ['CVE-2026-1111'],
    ...change,
  });
const both = [pkg('npm/axios@1.0.0'), pkg('npm/fine@1.0.0'), pkg('php/a/b@1.0.0')];

describe('a check', () => {
  it('asks every service once, then OSV about the fixing versions', async () => {
    const { fetch, seen } = services(made());
    const check = await run(both, fetch);
    expect(check).toMatchObject({ v: 1, at: FIRST, failed: {} });
    expect(Object.entries(check.answers).map(([id, a]) => [id, a.at])).toEqual(expect.arrayContaining([['osv', FIRST], ['packagist', FIRST], ['packagist-malware', FIRST], ['kev', FIRST]]));
    expect(fixes(check)).toEqual(['axios@1.0.0 1.3.0', 'a/b@1.0.0 1.1.0']);
    const asked = seen.filter((s) => s.url.endsWith('/querybatch')).map((s) => (JSON.parse(s.body!) as { queries: Array<{ package: { name: string }; version: string }> }).queries.map((q) => `${q.package.name}@${q.version}`));
    expect(asked).toEqual([['axios@1.0.0', 'fine@1.0.0', 'a/b@1.0.0'], ['axios@1.2.0', 'a/b@1.1.0'], ['axios@1.3.0']]);
    expect(seen.filter((s) => s.url.includes('/vulns/')).map((s) => s.url.split('/').pop()).sort()).toEqual(['A-1', 'A-2', 'A-3']);
  });

  it('asks Packagist nothing for a project without PHP, and nobody anything for one without packages', async () => {
    const npmOnly = services(made());
    await run([pkg('npm/fine@1.0.0')], npmOnly.fetch);
    expect(npmOnly.seen.map((s) => new URL(s.url).host).sort()).toEqual(['api.osv.dev', 'www.cisa.gov']);
    const none = services(made());
    expect(await run([], none.fetch)).toMatchObject({ answers: {}, failed: {} });
    expect(none.seen).toEqual([]);
  });

  it('never sends a name that must not be sent', async () => {
    const reasons = ['not-from-registry', 'other-registry', 'other-source', 'never-send', 'version', 'name'] as const;
    const kept = reasons.flatMap((reason, i) => [pkg(`npm/secret-n${i}@1.0.0`, { notSent: { reason }, parents: ['secret-parent'], lockfile: 'secret-folder/yarn.lock' }), pkg(`php/secret/p${i}@1.0.0`, { notSent: { reason } })]);
    const { fetch, seen } = services(made());
    const check = await run([...kept, pkg('npm/axios@1.0.0', { lockfile: 'secret-folder/yarn.lock', parents: ['secret-parent'] }), pkg('php/a/b@1.0.0')], fetch);
    expect(check.failed).toEqual({});
    expect(seen.length).toBeGreaterThan(4);
    expect(JSON.stringify(seen)).not.toContain('secret');
  });

  it('asks about a version once, whatever number of lockfiles have it', async () => {
    const { fetch, seen } = services(world());
    await run([pkg('npm/a@1.0.0', { lockfile: 'x/yarn.lock' }), pkg('npm/a@1.0.0', { lockfile: 'y/yarn.lock' })], fetch);
    expect(seen.find((s) => s.body)!.body).toBe('{"queries":[{"package":{"ecosystem":"npm","name":"a"},"version":"1.0.0"}]}');
  });

  it('stops looking for a fix after three rounds', async () => {
    // every version has a hole that the next one fixes
    const ids = Array.from({ length: 9 }, (_, i) => i);
    const { fetch, seen } = services(world({ affected: Object.fromEntries(ids.map((i) => [`npm/a@1.${i}.0`, [`A-${i}`]])), records: Object.fromEntries(ids.map((i) => [`A-${i}`, osvRecord(`A-${i}`, 'a', { from: `1.${i}.0`, fixed: [`1.${i + 1}.0`] })])) }));
    expect(fixes(await run([pkg('npm/a@1.0.0')], fetch))).toEqual(['a@1.0.0 none-checked']);
    expect(seen.filter((s) => s.url.endsWith('/querybatch'))).toHaveLength(4);
  });
});

describe('a second check', () => {
  it('fetches only the records that changed', async () => {
    const it = made();
    const { fetch, seen } = services(it);
    const before = await run(both, fetch);
    seen.length = 0;
    it.modified['A-3'] = '2026-12-22T00:00:00Z';
    const check = await run(both, fetch, { before, at: SECOND });
    expect(seen.filter((s) => s.url.includes('/vulns/')).map((s) => s.url.split('/').pop())).toEqual(['A-3']);
    expect(check.answers['packagist-malware']).toEqual({ ...before.answers['packagist-malware'], at: SECOND });
    expect(fixes(check)).toEqual(fixes(before));
  });

  const downs: Array<[string, ServiceId, RegExp]> = [
    ['osv', 'osv', /^api\.osv\.dev could not be reached/],
    ['packagist', 'packagist', /^packagist\.org could not be reached/],
    ['malware', 'packagist-malware', /^repo\.packagist\.org could not be reached/],
    ['kev', 'kev', /^www\.cisa\.gov could not be reached/],
  ];
  it.each(downs)('keeps the last answer of %s when it cannot be reached, and says so', async (what, id, why) => {
    const it = made();
    const { fetch } = services(it);
    const before = await run(both, fetch);
    it.down.add(what);
    const check = await run(both, fetch, { before, at: SECOND });
    expect(Object.keys(check.failed)).toEqual([id]);
    expect(check.failed[id]).toMatchObject({ at: SECOND, why: expect.stringMatching(why) as string });
    expect(check.answers[id]).toEqual(before.answers[id]);
    expect(Object.values(check.answers).filter((a) => a.at === SECOND)).toHaveLength(3);
    expect(fixes(check)).toEqual(fixes(before));
    it.down.clear();
    expect((await run(both, fetch, { before: check, at: SECOND })).failed).toEqual({});
  });

  it('that cannot be reached the first time has no answer at all', async () => {
    const { fetch } = services(made({ down: new Set(['osv', 'kev']) }));
    const check = await run([pkg('npm/axios@1.0.0')], fetch);
    expect(check.answers).toEqual({});
    expect(Object.keys(check.failed).sort()).toEqual(['kev', 'osv']);
  });

  it('keeps the last answer when OSV breaks off after the first of three requests, or before its records', async () => {
    const many = Array.from({ length: 2100 }, (_, i) => pkg(`npm/p${i}@1.0.0`));
    const it = made({ affected: { 'npm/p5@1.0.0': ['A-1'] }, records: { 'A-1': osvRecord('A-1', 'p5') } });
    const { fetch } = services(it);
    const before = await run(many, fetch);
    let asked = 0;
    const breaks: Fetch = async (url, init) => (String(url).endsWith('/querybatch') && ++asked > 1 ? new Response('', { status: 503 }) : fetch(url, init));
    const check = await run(many, breaks, { before, at: SECOND });
    expect(check.failed.osv?.why).toBe('api.osv.dev answered 503');
    expect(check.answers.osv).toEqual(before.answers.osv);
    it.down.add('records');
    it.modified['A-1'] = 'later';
    expect((await run(many, fetch, { before, at: SECOND })).answers.osv).toEqual(before.answers.osv);
  });

  it('keeps what was found when only the question about fixing versions fails', async () => {
    const { fetch } = services(made());
    let asked = 0;
    const breaks: Fetch = async (url, init) => (String(url).endsWith('/querybatch') && ++asked > 1 ? new Response('', { status: 503 }) : fetch(url, init));
    const check = await run([pkg('npm/axios@1.0.0')], breaks);
    expect(check.failed).toEqual({});
    expect(fixes(check)).toEqual(['axios@1.0.0 none-checked']);
  });
});

describe('an advisory that OSV stops naming', () => {
  const axios = pkg('npm/axios@1.0.0');
  const read = (seen: Array<{ url: string }>): string[] => seen.filter((s) => s.url.includes('/vulns/')).map((s) => s.url.split('/').pop()!).sort();
  /** Two checks: the first with everything, the second with `change`. */
  const twice = async (change: Partial<World>, packages = [axios]) => {
    const before = await run([axios], services(made()).fetch);
    const history = mergeHistory(undefined, before);
    const { fetch, seen } = services(made(change));
    const check = await run(packages, fetch, { before, at: SECOND, seen: history.seen });
    return { check, asked: read(seen), history: mergeHistory(history, check) };
  };
  const why = (h: History): string[] => goneBy(h, new Date(SECOND)).map((g) => `${g.id} ${g.why}`);

  it('is read once more, to tell why it is gone', async () => {
    const taken = await twice({ affected: {}, records: { 'A-1': osvRecord('A-1', 'axios', { withdrawn: '2026-12-23T00:00:00Z' }) } });
    expect([taken.asked, why(taken.history)]).toEqual([['A-1'], ['A-1 withdrawn']]);
    const other = await twice({ affected: {}, records: { 'A-1': osvRecord('A-1', 'axios', { fixed: ['0.9.0'] }) } });
    expect([other.asked, why(other.history)]).toEqual([['A-1'], ['A-1 not-covered']]);
    const deleted = await twice({ affected: {}, records: {} });
    expect([deleted.asked, why(deleted.history)]).toEqual([['A-1'], ['A-1 withdrawn']]);
  });

  it('is not read when its package has another version now, or none', async () => {
    expect((await twice({ affected: {} }, [pkg('npm/axios@2.0.0')])).asked).toEqual([]);
    expect((await twice({ affected: {} }, [pkg('npm/fine@1.0.0')])).asked).toEqual([]);
  });

  it('stays when its record cannot be read, and is asked for again the next time', async () => {
    const down = await twice({ affected: {}, down: new Set(['records']) });
    expect([down.check.failed, why(down.history), down.history.seen.map((s) => s.id)]).toEqual([{}, [], ['A-1']]);
    const { fetch, seen } = services(made({ affected: {}, records: { 'A-1': osvRecord('A-1', 'axios', { withdrawn: '2026-12-23T00:00:00Z' }) } }));
    const third = await run([axios], fetch, { before: down.check, at: '2026-12-25T00:00:00.000Z', seen: down.history.seen });
    expect([read(seen), goneBy(mergeHistory(down.history, third), new Date(third.at)).map((g) => g.why)]).toEqual([['A-1'], ['withdrawn']]);
  });

  it('never counts as found', async () => {
    const { check } = await twice({ affected: {} });
    expect(matchInstalled(check).rows).toEqual([]);
  });
});
