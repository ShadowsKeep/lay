/** What the buttons of the page do: a yes covers what the question said, nothing else is sent, and once a day by itself. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dayOf } from '../src/security/history.js';
import type { Fetch } from '../src/security/net.js';
import { readCheck, readHistory, readSettings, writeSettings } from '../src/security/saved.js';
import { type SecurityService, openSecurity } from '../src/security/service.js';
import { askAll, readState } from '../src/security/state.js';
import type { SavedCheck, SecurityAnswer } from '../src/security/types.js';
import { projectKey } from '../src/store/outdir.js';
import { type World, osvRecord, services, world } from './helpers/security-services.js';

const HOUR = 3_600_000;
const MINUTE = 60_000;
const START = new Date('2026-12-25T10:00:00Z');

let base: string;
let project: string;
let out: string;
let open: SecurityService[];
beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'lay-service-'));
  project = path.join(base, 'shop');
  mkdirSync(project);
  out = path.join(base, 'home', 'projects', projectKey(project));
  open = [];
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: START });
});
afterEach(async () => {
  await Promise.all(open.map((s) => s.close()));
  vi.useRealTimers();
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

const put = (file: string, content: string | object): void => {
  mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
  writeFileSync(path.join(project, file), typeof content === 'string' ? content : JSON.stringify(content, null, 1));
};
const lock = (...names: string[]): void => {
  put('package.json', { name: 'shop', dependencies: Object.fromEntries(names.map((n) => [n, '*'])) });
  put('package-lock.json', { lockfileVersion: 3, packages: { '': {}, ...Object.fromEntries(names.map((n) => [`node_modules/${n}`, { version: '1.0.0', resolved: `https://registry.npmjs.org/${n}/-/x.tgz` }])) } });
};
const php = (): void => put('composer.lock', { packages: [{ name: 'acme/x', version: '1.0.0', 'notification-url': 'https://packagist.org/downloads/' }], 'packages-dev': [] });
const settings = () => readSettings(out, projectKey(project));
const nobody: Fetch = () => Promise.reject(new Error('nobody may be asked here'));

interface Made {
  service: SecurityService;
  /** How often a page was told to read again. */
  told: () => number;
  pages: { n: number };
}
function make(fetch: Fetch = nobody, change: { canChange?: boolean; exclude?: string[]; config?: string } = {}): Made {
  const pages = { n: 1 };
  let told = 0;
  const { canChange = true, ...place } = change;
  const service = openSecurity({ place: { root: project, outDir: out, ...place }, canChange, fetch, pages: () => pages.n, changed: () => void told++, log: () => undefined });
  open.push(service);
  return { service, told: () => told, pages };
}
/** Presses the button of the question, and waits for the end. */
async function yes(service: SecurityService): Promise<SecurityAnswer> {
  await service.check({ yes: service.answer().offer!.mark });
  await service.idle();
  return service.answer();
}
/** Time passes: the timers of the last five minutes run. */
const later = async (service: SecurityService, ms: number): Promise<void> => {
  vi.setSystemTime(Date.now() + ms - 5 * MINUTE);
  vi.advanceTimersByTime(5 * MINUTE);
  await service.idle();
};
const refused = (work: Promise<unknown>): Promise<{ status: number; message: string }> => work.then(() => expect.unreachable('it was done'), (err: { status: number; message: string }) => ({ status: err.status, message: err.message }));
const hosts = (seen: Array<{ url: string }>): string[] => [...new Set(seen.map((s) => new URL(s.url).host))].sort();
const affected: Partial<World> = { affected: { 'npm/a@1.0.0': ['A-1'] }, records: { 'A-1': osvRecord('A-1', 'a', { fixed: ['1.0.1'] }) } };

describe('before anybody said yes', () => {
  it('the question names who gets what and the daily check, and nothing is sent or written', async () => {
    lock('a', 'b');
    const { service, told } = make();
    const got = service.answer();
    expect(got).toMatchObject({ ran: false, first: ['No answer yet.'], wants: 'ask', online: 'never', daily: false, canChange: true, canCheck: false });
    expect(got).not.toHaveProperty('busy');
    expect(got.offer).toMatchObject({ title: 'Look up known vulnerabilities online?', button: 'Ask OSV and CISA' });
    const text = got.offer!.lines.join('\n');
    expect(text).toContain('OSV (api.osv.dev): 2 names with their versions');
    expect(text).toContain("CISA's list of exploited vulnerabilities (www.cisa.gov)");
    expect(text).toContain('once a day while its page is open');
    expect(text).toContain('neverSend');
    service.pageOpened();
    await later(service, 48 * HOUR);
    expect(existsSync(out)).toBe(false);
    expect(told()).toBe(0);
  });

  it('"check now" is no yes', async () => {
    lock('a');
    const { service } = make();
    expect(await refused(service.check({}))).toEqual({ status: 409, message: expect.stringContaining('answer') as string });
    expect(settings()).toEqual({});
  });

  it('a yes sends, saves what was agreed, and shows what was found', async () => {
    lock('a', 'b');
    const { fetch, seen } = services(world(affected));
    const { service, told } = make(fetch);
    const { mark } = service.answer().offer!;
    const at_once = await service.check({ yes: mark });
    expect(at_once.busy).toBe(true);
    expect(at_once).not.toHaveProperty('offer');
    await service.idle();
    const got = service.answer();
    expect(got).toMatchObject({ ran: true, online: 'on', daily: true, canCheck: true, totals: { packages: 1 } });
    expect(got).not.toHaveProperty('busy');
    expect(got).not.toHaveProperty('offer');
    expect(got.groups[0].rows[0]).toMatchObject({ key: 'npm/a@1.0.0', isNew: false });
    expect(hosts(seen)).toEqual(['api.osv.dev', 'www.cisa.gov']);
    expect(settings()).toEqual({ online: { at: START.toISOString(), services: ['osv', 'kev'], neverSend: [], kept: [] }, daily: true });
    expect(told()).toBeGreaterThanOrEqual(2);
    expect(service.brief()).toMatchObject({ checked: true });
  });

  it('a yes to another question than the one that would be asked now sends nothing', async () => {
    lock('a');
    const { service } = make();
    const { mark } = service.answer().offer!;
    php();
    expect(await refused(service.check({ yes: mark }))).toEqual({ status: 409, message: expect.stringContaining('question has changed') as string });
    expect(settings()).toEqual({});
    expect(service.answer().offer!.lines.join()).toContain('Packagist (packagist.org): 1 PHP name');
    expect(service.answer().offer!.mark).not.toBe(mark);
  });

  it('settings that cannot be read stop everything, and the page says so', async () => {
    lock('a');
    const { service } = make();
    const { mark } = service.answer().offer!;
    put('lay.config.json', '{"security":');
    expect(await refused(service.check({ yes: mark }))).toMatchObject({ status: 409, message: expect.stringContaining('lay.config.json') as string });
    const got = service.answer();
    expect(got).not.toHaveProperty('offer');
    expect(got).toMatchObject({ canCheck: false, problem: expect.stringContaining('lay.config.json') as string });
    put('lay.config.json', '{}');
    expect(service.answer()).toHaveProperty('offer');
    expect(service.answer()).not.toHaveProperty('problem');
  });

  it('without a lockfile there is no question', () => {
    const got = make().service.answer();
    expect(got).toMatchObject({ ran: false, canCheck: false, first: ['No lockfile lay can read was found here, so nothing was checked.'] });
    expect(got).not.toHaveProperty('offer');
  });

  it.each([null, [], 'x', { yes: 5 }, { yes: true }, { services: ['osv'] }])('a body like %j is refused', async (body) => {
    lock('a');
    expect(await refused(make().service.check(body))).toMatchObject({ status: 400 });
  });
});

describe('after a yes', () => {
  it('a new service is asked about first, and only the daily check waits meanwhile', async () => {
    lock('a');
    const { fetch, seen } = services(world(affected));
    const { service } = make(fetch);
    await yes(service);
    php();
    seen.length = 0;
    const got = service.answer();
    expect(got).toMatchObject({ canCheck: false, online: 'on', daily: true, offer: { title: 'Ask Packagist as well?' } });
    expect(got.notes).toContain('The daily check waits for your answer about Packagist.');
    await later(service, 25 * HOUR);
    expect(await refused(service.check({}))).toMatchObject({ status: 409 });
    expect(seen).toEqual([]);
    await yes(service);
    expect(hosts(seen)).toEqual(['api.osv.dev', 'packagist.org', 'repo.packagist.org', 'www.cisa.gov']);
    expect(service.answer().notes).toEqual([]);
  });

  it('a name that was kept here and would be sent now is a new question', async () => {
    lock('a', '@acme/b');
    put('lay.config.json', { security: { neverSend: ['@acme/*'] } });
    const { fetch, seen } = services(world());
    const { service } = make(fetch);
    await yes(service);
    seen.length = 0;
    rmSync(path.join(project, 'lay.config.json'));
    expect(service.answer()).toMatchObject({ canCheck: false, offer: { title: 'Send names that were held back until now?' } });
    expect(service.answer().offer!.lines.join('\n')).toContain('@acme/*');
    await later(service, 25 * HOUR);
    expect(seen).toEqual([]);
  });

  describe('a name that stayed on this computer is asked about before it is sent', () => {
    /** Every name that was sent. */
    const namesSent = (seen: Array<{ body?: string }>): string => seen.map((s) => s.body ?? '').join('\n');
    const question = 'Send names that were held back until now?';
    /** Once the reason is gone, neither the page nor the daily check sends it, and the question names it. */
    const isAsked = async (service: SecurityService, seen: Array<{ body?: string }>, what: string): Promise<void> => {
      seen.length = 0;
      expect(service.answer()).toMatchObject({ canCheck: false, offer: { title: question } });
      expect(service.answer().offer!.lines.join('\n')).toContain(what);
      service.pageOpened();
      await later(service, 25 * HOUR);
      expect(await refused(service.check({}))).toMatchObject({ status: 409 });
      expect(seen).toEqual([]);
      await yes(service);
      expect(namesSent(seen)).toContain('@acme/b');
      // that was the yes to it
      expect(service.answer()).not.toHaveProperty('offer');
    };

    it('when a registry file kept it back', async () => {
      put('pnpm-lock.yaml', "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      '@acme/b': { specifier: ^1.0.0, version: 1.0.0 }\n      a: { specifier: ^1.0.0, version: 1.0.0 }\npackages:\n  '@acme/b@1.0.0':\n    resolution: { integrity: sha512-x }\n  a@1.0.0:\n    resolution: { integrity: sha512-x }\nsnapshots:\n  '@acme/b@1.0.0': {}\n  a@1.0.0: {}\n");
      put('package.json', { name: 'shop', dependencies: { '@acme/b': '^1.0.0', a: '^1.0.0' } });
      put('.npmrc', '@acme:registry=https://npm.acme.example\n');
      const { fetch, seen } = services(world());
      const { service } = make(fetch);
      await yes(service);
      expect(namesSent(seen)).not.toContain('@acme/b');
      expect(settings()).toMatchObject({ online: { kept: ['npm/@acme/b'] } });
      rmSync(path.join(project, '.npmrc'));
      await isAsked(service, seen, 'Held back until now, and sent with your yes: @acme/b');
    });

    it('when the entry came after the yes, and was seen by a check or only by the page', async () => {
      for (const isChecked of [true, false]) {
        lock('a');
        const { fetch, seen } = services(world());
        const { service } = make(fetch);
        if (service.answer().offer) await yes(service);
        put('lay.config.json', { security: { neverSend: ['@acme/*'] } });
        if (isChecked) {
          await service.check({});
          await service.idle();
        } else {
          service.answer();
          await vi.waitFor(() => expect(settings()).toMatchObject({ online: { neverSend: ['@acme/*'] } }));
        }
        lock('a', '@acme/b');
        rmSync(path.join(project, 'lay.config.json'));
        await isAsked(service, seen, 'No longer in "neverSend": @acme/*');
        await service.close();
        rmSync(out, { recursive: true, force: true });
      }
    });

    it('when the yes is one of lay 0.6, which did not write down what stayed here', async () => {
      lock('a', '@acme/b');
      put('lay.config.json', { security: { neverSend: ['@acme/*'] } });
      const { fetch, seen } = services(world());
      const { service } = make(fetch);
      await yes(service);
      await writeSettings(out, projectKey(project), { online: { at: START.toISOString(), services: ['osv', 'kev'] }, daily: true });
      rmSync(path.join(project, 'lay.config.json'));
      seen.length = 0;
      const got = service.answer();
      // it does not count any more, and the names that the last check knows are named
      expect(got).toMatchObject({ canCheck: false, online: 'never', offer: { title: 'Look up known vulnerabilities online?' }, notes: ['The daily check waits for your answer.'] });
      expect(got.offer!.lines).toEqual(expect.arrayContaining([expect.stringContaining('lay 0.6, which did not write down'), 'Held back until now, and sent with your yes: @acme/b']));
      service.pageOpened();
      await later(service, 25 * HOUR);
      expect(await refused(service.check({}))).toMatchObject({ status: 409 });
      expect(seen).toEqual([]);
      await yes(service);
      expect(namesSent(seen)).toContain('@acme/b');
      expect(service.answer()).not.toHaveProperty('offer');
    });

    it('also when the yes to the daily check came later', async () => {
      lock('a', '@acme/b');
      put('lay.config.json', { security: { neverSend: ['@acme/*'] } });
      await writeSettings(out, projectKey(project), { online: { at: START.toISOString(), services: ['osv', 'kev'], neverSend: [], kept: [] } });
      const { fetch, seen } = services(world());
      const { service } = make(fetch);
      await service.check({ yes: service.answer().offer!.mark });
      await service.idle();
      expect(settings()).toMatchObject({ online: { neverSend: ['@acme/*'], kept: ['npm/@acme/b'] }, daily: true });
      rmSync(path.join(project, 'lay.config.json'));
      await isAsked(service, seen, '@acme/b');
    });

    it('when it could not be written down at first, and nobody looked again before it changed', async () => {
      lock('a');
      const { fetch, seen } = services(world());
      const { service } = make(fetch);
      await yes(service);
      // another lay is writing the settings
      const held = path.join(out, 'security-settings.json.lock');
      writeFileSync(held, 'another lay');
      utimesSync(held, START, START);
      lock('a', '@acme/b');
      put('.npmrc', '@acme:registry=https://npm.acme.example\n');
      service.answer();
      rmSync(path.join(project, '.npmrc'));
      const pressed = refused(service.check({}));
      rmSync(held);
      expect(await pressed).toMatchObject({ status: 409 });
      await isAsked(service, seen, 'Held back until now, and sent with your yes: @acme/b');
    });

    it('also when that changes while a yes to something else waits for another lay', async () => {
      lock('a');
      const { fetch, seen } = services(world());
      const { service } = make(fetch);
      await yes(service);
      lock('a', '@acme/b');
      php();
      const { offer } = service.answer();
      expect(offer!.title).toBe('Ask Packagist as well?');
      const held = path.join(out, 'security-settings.json.lock');
      writeFileSync(held, 'another lay');
      utimesSync(held, START, START);
      seen.length = 0;
      const pressed = service.check({ yes: offer!.mark });
      await new Promise((resolve) => setTimeout(resolve, 200));
      put('lay.config.json', { security: { neverSend: ['@acme/*'] } });
      expect(service.answer().notChecked.map((n) => n.what)).toContain('@acme/b');
      rmSync(held);
      await pressed;
      await service.idle();
      expect(namesSent(seen)).toContain('acme/x');
      expect(namesSent(seen)).not.toContain('@acme/b');
      await vi.waitFor(() => expect(settings()).toMatchObject({ online: { neverSend: ['@acme/*'], kept: ['npm/@acme/b'] } }));
    });

    it('and writing that down never turns a "no" back into a yes', async () => {
      lock('a');
      const { fetch } = services(world());
      const { service } = make(fetch);
      await yes(service);
      put('lay.config.json', { security: { neverSend: ['@acme/*'] } });
      service.answer();
      await service.settings({ online: false });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(settings()).toEqual({ online: 'off', daily: true });
    });
  });

  it('the answer to a question about other names is none, also when there are as many of them', async () => {
    lock('a', 'b');
    const { fetch, seen } = services(world());
    const { service } = make(fetch);
    const { mark } = service.answer().offer!;
    lock('a', 'c');
    expect(service.answer().offer!.lines).toEqual(expect.arrayContaining([expect.stringContaining('of 2 installed packages')]));
    expect(await refused(service.check({ yes: mark }))).toMatchObject({ status: 409 });
    expect(seen).toEqual([]);
  });

  it('two presses start one check, and a yes in between one more', async () => {
    lock('a');
    const it_ = services(world(affected));
    const { service } = make(it_.fetch);
    await yes(service);
    const batches = (): number => it_.seen.filter((s) => s.url.endsWith('/querybatch') && s.body!.includes('"a"')).length;
    const before = batches();
    await Promise.all([service.check({}), service.check({})]);
    await service.idle();
    const one = batches() - before;
    expect(one).toBeGreaterThan(0);

    // the second yes is about a package that the running check does not know
    let hold: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (hold = resolve));
    const other = make(async (url, init) => {
      await held;
      return it_.fetch(url, init);
    });
    await other.service.check({});
    php();
    await other.service.check({ yes: other.service.answer().offer!.mark });
    hold();
    await other.service.idle();
    expect(settings()).toMatchObject({ online: { services: ['osv', 'packagist', 'packagist-malware', 'kev'] } });
    expect((readCheck(out) as SavedCheck).answers).toHaveProperty('packagist');
    expect(other.service.answer()).not.toHaveProperty('busy');
  });

  it('a check that fails says so, keeps the older answers, and is not "nothing found"', async () => {
    lock('a');
    const it_ = world(affected);
    const { service } = make(services(it_).fetch);
    await yes(service);
    it_.down.add('osv').add('kev');
    vi.setSystemTime(START.getTime() + HOUR);
    await service.check({});
    await service.idle();
    const got = service.answer();
    expect(got.first.join('\n')).toContain('OSV could not be asked');
    expect(got.totals.packages).toBe(1);
  });

  it('answers that cannot be saved are shown, with the reason', async () => {
    lock('a');
    const { service } = make(services(world(affected)).fetch);
    mkdirSync(path.join(out, 'security-history.json'), { recursive: true });
    writeFileSync(path.join(out, '.lay-output'), '');
    const got = await yes(service);
    expect(got.problem).toContain('the answers could not be saved');
    expect(got.totals.packages).toBe(1);
    // the disk is free again: a snooze counts at once, although the check is only here
    rmSync(path.join(out, 'security-history.json'), { recursive: true });
    const [row] = got.groups[0].rows;
    const put_off = await service.snooze({ row: row.key, mark: row.mark, until: '2027-01-05', reason: 'later' });
    expect(put_off).toMatchObject({ totals: { packages: 0 }, snoozed: { rows: [{ row: { key: row.key } }] } });
    expect(await service.unsnooze({ row: row.key })).toMatchObject({ totals: { packages: 1 }, snoozed: { rows: [] } });
  });

  it('"off" stops a check that is running, and nothing of it is kept', async () => {
    lock('a');
    const it_ = services(world(affected));
    let calls = 0;
    const { service } = make(async (url, init) => {
      calls++;
      await service.settings({ online: false });
      return it_.fetch(url, init);
    });
    await yes(service);
    expect(calls).toBeLessThanOrEqual(2);
    expect(existsSync(path.join(out, 'security.json'))).toBe(false);
    const got = service.answer();
    expect(got).toMatchObject({ ran: false, online: 'off', canCheck: false, wants: 'on', offer: { button: 'Ask OSV and CISA' } });
    expect(got.first).toContain('Asking online is off for this project.');
    // it is what the person wanted, not a fault
    expect(got).not.toHaveProperty('problem');
    // the daily check was agreed to, and is still switched on for when asking is
    expect(settings()).toEqual({ online: 'off', daily: true });
  });

  it('the end of lay ends a check: the request is broken off, and nothing is saved', async () => {
    lock('a');
    let signal: AbortSignal | null | undefined;
    const { service } = make((_url, init) => {
      signal = init!.signal;
      return new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(new Error('broken off'))));
    });
    await service.check({ yes: service.answer().offer!.mark });
    await vi.waitFor(() => expect(signal).toBeDefined());
    await service.close();
    expect(signal!.aborted).toBe(true);
    expect(existsSync(path.join(out, 'security.json'))).toBe(false);
  });

  it('a program that is started with options reads and saves with them', async () => {
    lock('a');
    put('old/package-lock.json', { lockfileVersion: 3, packages: { 'node_modules/z': { version: '1.0.0', resolved: 'https://registry.npmjs.org/z/-/z.tgz' } } });
    const { fetch, seen } = services(world());
    const { service } = make(fetch, { exclude: ['old'] });
    await yes(service);
    expect(seen.map((s) => s.body).join()).not.toContain('"z"');
    expect(readCheck(out)).toMatchObject({ scope: { exclude: ['old'] } });
  });
});

describe('once a day', () => {
  /** A project with a yes, checked at START, and a page that is open. */
  async function checked(change: Partial<World> = affected) {
    lock('a');
    const it_ = world(change);
    const { fetch, seen } = services(it_);
    const made = make(fetch);
    await yes(made.service);
    seen.length = 0;
    return { ...made, seen, it_ };
  }
  it('comes 24 hours after the last one, as long as a page is open', async () => {
    const { service, seen, pages } = await checked();
    await later(service, 23 * HOUR);
    expect(seen).toEqual([]);
    pages.n = 0;
    await later(service, 5 * HOUR);
    expect(seen).toEqual([]);
    pages.n = 1;
    service.pageOpened();
    await service.idle();
    expect(seen.length).toBeGreaterThan(0);
    seen.length = 0;
    await later(service, 23 * HOUR);
    expect(seen).toEqual([]);
    await later(service, 2 * HOUR);
    expect(seen.length).toBeGreaterThan(0);
  });

  it('comes for each of two projects that share a folder, and what one found stays in sight when the other one checks', async () => {
    lock('a');
    const { service, pages } = make(services(world(affected)).fetch);
    await yes(service);
    const other = path.join(base, 'other');
    mkdirSync(other);
    writeFileSync(path.join(other, 'package-lock.json'), readFileSync(path.join(project, 'package-lock.json'), 'utf8').replaceAll('/a', '/b'));
    const it_ = services(world());
    const second = openSecurity({ place: { root: other, outDir: out }, canChange: true, fetch: it_.fetch, pages: () => 1, changed: () => undefined, log: () => undefined });
    open.push(second);
    await yes(second);
    // the last check in the folder is the one of the other project: this one has none that counts
    expect(service.answer()).toMatchObject({ ran: false, first: ['No answer yet.', expect.stringContaining('1 package that was found before cannot be looked at now')] });
    pages.n = 1;
    for (let day = 0; day < 3; day++) {
      vi.setSystemTime(Date.now() + 24 * HOUR);
      vi.advanceTimersByTime(5 * MINUTE);
      await second.idle();
      await service.idle();
      expect(readHistory(out, projectKey(project))).toMatchObject({ check: expect.stringContaining(new Date().toISOString().slice(0, 10)) as string });
    }
  });

  it('does not come when it is switched off, when asking is off, or when lay listens on the network', async () => {
    const { service, seen, it_ } = await checked();
    await service.settings({ daily: false });
    await later(service, 48 * HOUR);
    await service.settings({ online: false });
    await service.settings({ daily: true });
    await later(service, 48 * HOUR);
    expect(seen).toEqual([]);
    await writeSettings(out, projectKey(project), { online: { at: START.toISOString(), services: ['osv', 'kev'] }, daily: true });
    const far = services(it_);
    await service.close();
    const network = make(far.fetch, { canChange: false });
    network.service.pageOpened();
    await later(network.service, 48 * HOUR);
    expect(far.seen).toEqual([]);
  });

  it('counts a check that was made in a terminal', async () => {
    const { service, seen, it_ } = await checked();
    vi.setSystemTime(START.getTime() + 20 * HOUR);
    const now = new Date();
    await askAll(readState({ root: project, outDir: out }), { fetch: services(it_).fetch, now: () => now });
    await later(service, 5 * HOUR);
    expect(seen).toEqual([]);
  });

  it('tries again after an hour when nobody answered, and after a day when somebody did', async () => {
    const { service, seen, it_ } = await checked();
    it_.down.add('osv').add('kev');
    await later(service, 24 * HOUR + 5 * MINUTE);
    const first = seen.length;
    expect(first).toBeGreaterThan(0);
    await later(service, 50 * MINUTE);
    expect(seen.length).toBe(first);
    it_.down.delete('kev');
    await later(service, 15 * MINUTE);
    const second = seen.length;
    expect(second).toBeGreaterThan(first);
    await later(service, 20 * HOUR);
    expect(seen.length).toBe(second);
  });

  it('a yes from before there was a daily check is not one to it: the page asks for that alone', async () => {
    lock('a');
    const { fetch, seen } = services(world(affected));
    const online = { at: START.toISOString(), services: ['osv' as const, 'kev' as const], neverSend: [], kept: [] };
    await writeSettings(out, projectKey(project), { online });
    const { service } = make(fetch);
    service.pageOpened();
    await later(service, 48 * HOUR);
    expect(seen).toEqual([]);
    const got = service.answer();
    expect(got).toMatchObject({ canCheck: true, daily: false, offer: { title: 'Ask again once a day?', button: 'Yes, once a day', no: 'No' } });
    // the answer to the first question is still the yes for a check
    await service.check({});
    await service.idle();
    expect(settings().daily).toBeUndefined();
    await service.check({ yes: got.offer!.mark });
    expect(settings()).toEqual({ online, daily: true });
    expect(service.answer()).not.toHaveProperty('offer');
    await service.settings({ daily: false });
    expect(service.answer()).not.toHaveProperty('offer');
  });
});

describe('snooze', () => {
  const until = (days: number): string => dayOf(new Date(START.getTime() + days * 24 * HOUR));
  async function found() {
    lock('a');
    const it_ = world(structuredClone(affected));
    const made = make(services(it_).fetch);
    const got = await yes(made.service);
    return { ...made, it_, row: got.groups[0].rows[0] };
  }

  it('hides a row until a day, with a reason, and can be taken back', async () => {
    const { service, row, told } = await found();
    const before = told();
    const got = await service.snooze({ row: row.key, mark: row.mark, until: until(1), reason: '  not reachable  ' });
    expect(got.groups).toEqual([]);
    expect(got.snoozed.rows).toEqual([{ row, until: until(1), reason: 'not reachable', text: expect.stringContaining('not reachable') as string }]);
    expect(told()).toBeGreaterThan(before);
    expect(readHistory(out, projectKey(project))).toMatchObject({ snoozes: [{ package: 'a', reason: 'not reachable' }] });
    expect((await service.unsnooze({ row: row.key })).groups[0].rows).toEqual([row]);
    expect(await refused(service.unsnooze({ row: row.key }))).toMatchObject({ status: 409 });
  });

  it.each<[string, Record<string, unknown>, number]>([
    ['no reason', { reason: '' }, 400],
    ['only spaces', { reason: ' \n ' }, 400],
    ['a reason as long as a book', { reason: 'x'.repeat(501) }, 400],
    ['today', { until: until(0) }, 400],
    ['yesterday', { until: until(-1) }, 400],
    ['more than a year', { until: until(366) }, 400],
    ['no day of any month', { until: '2027-02-30' }, 400],
    ['a time', { until: '2027-02-03T00:00:00Z' }, 400],
    ['no day', { until: undefined }, 400],
    ['a row that is not there', { row: 'npm/z@1.0.0' }, 409],
    ['no row', { row: 5 }, 400],
    ['no mark', { mark: undefined }, 400],
    ['another mark', { mark: 'x' }, 409],
  ])('is refused with %s', async (_what, change, status) => {
    const { service, row } = await found();
    expect((await refused(service.snooze({ row: row.key, mark: row.mark, until: until(365), reason: 'later', ...change }))).status).toBe(status);
    expect(service.answer().groups[0].rows).toHaveLength(1);
    await service.snooze({ row: row.key, mark: row.mark, until: until(365), reason: 'later' });
  });

  it('is refused when something was found since the page was read, and never hides malware', async () => {
    const { service, row, it_ } = await found();
    it_.affected['npm/a@1.0.0'] = ['A-1', 'MAL-1'];
    it_.records['MAL-1'] = osvRecord('MAL-1', 'a');
    await service.check({});
    await service.idle();
    expect(await refused(service.snooze({ row: row.key, mark: row.mark, until: until(3), reason: 'later' }))).toMatchObject({ status: 409, message: expect.stringContaining('changed') as string });
    const [now] = service.answer().groups[0].rows;
    expect(now.malware).toBe(true);
    expect(await refused(service.snooze({ row: now.key, mark: now.mark, until: until(3), reason: 'later' }))).toMatchObject({ status: 400, message: expect.stringContaining('malicious') as string });
  });
});

describe('what the page is told', () => {
  it('a check in a terminal is noticed while a page is open', async () => {
    lock('a');
    const { service, told, pages } = make();
    service.answer();
    vi.advanceTimersByTime(10_000);
    expect(told()).toBe(0);
    const { revision } = service.brief();
    await writeSettings(out, projectKey(project), { online: 'off' });
    vi.advanceTimersByTime(3000);
    expect(told()).toBe(1);
    expect(service.brief().revision).toBeGreaterThan(revision);
    expect(service.answer().online).toBe('off');
    pages.n = 0;
    await writeSettings(out, projectKey(project), {});
    vi.advanceTimersByTime(10_000);
    expect(told()).toBe(1);
    // and is noticed when one is opened again
    expect(service.brief().revision).toBeGreaterThan(revision + 1);
  });

  it('a lockfile that changed is read again, also a first one of another kind', () => {
    lock('a');
    const { service } = make();
    expect(service.answer().totals.installed).toBe(1);
    lock('a', 'b', 'c');
    expect(service.answer().totals.installed).toBe(3);
    php();
    expect(service.answer().totals.installed).toBe(4);
    rmSync(path.join(project, 'package-lock.json'));
    expect(service.answer().totals.installed).toBe(1);
  });

  it('a lockfile that changed is noticed while a page is open, also when nobody watches the files', () => {
    lock('a');
    const { service, told, pages } = make();
    service.answer();
    vi.advanceTimersByTime(4000);
    const calm = told();
    lock('a', 'b');
    pages.n = 0;
    vi.advanceTimersByTime(4000);
    expect(told()).toBe(calm);
    pages.n = 1;
    vi.advanceTimersByTime(4000);
    expect(told()).toBe(calm + 1);
    expect(service.answer().totals.installed).toBe(2);
    vi.advanceTimersByTime(4000);
    // the time of the file is that of the moment, so it may have been read again once
    const after = told();
    service.answer();
    vi.advanceTimersByTime(20_000);
    expect(told()).toBe(after);
  });

  it('a --config file that breaks and is repaired is noticed both times', () => {
    lock('a');
    const config = path.join(base, 'given.json');
    writeFileSync(config, '{}');
    const { service, told } = make(nobody, { config });
    expect(service.answer()).not.toHaveProperty('problem');
    vi.advanceTimersByTime(4000);
    let before = told();
    writeFileSync(config, '{');
    vi.advanceTimersByTime(4000);
    expect(told()).toBe(before + 1);
    expect(service.answer().problem).toContain('Until that is repaired');
    before = told();
    writeFileSync(config, '{ }');
    vi.advanceTimersByTime(4000);
    expect(told()).toBe(before + 1);
    expect(service.answer()).not.toHaveProperty('problem');
  });

  it('a big project is looked at folder by folder, and every kind of change is seen', async () => {
    const folders = Array.from({ length: 30 }, (_, i) => `apps/p${i}`);
    put('package.json', { workspaces: ['apps/*'] });
    put('package-lock.json', { lockfileVersion: 3, packages: Object.fromEntries([['', { workspaces: ['apps/*'] }], ...folders.map((f, i) => [f, { name: `p${i}` }])]) });
    for (const [i, folder] of folders.entries()) put(`${folder}/package.json`, { name: `p${i}` });
    const { service, told } = make();
    const isSeen = async (what: string, change: () => void): Promise<void> => {
      service.answer();
      // so that nothing was written in the moment it was read
      await new Promise((resolve) => setTimeout(resolve, 20));
      vi.setSystemTime(Date.now() + 60_000);
      service.filesChanged();
      service.answer();
      vi.advanceTimersByTime(4000);
      const calm = told();
      vi.advanceTimersByTime(20_000);
      expect([what, told()]).toEqual([what, calm]);
      change();
      vi.advanceTimersByTime(20_000);
      expect([what, told()]).toEqual([what, calm + 1]);
    };
    await isSeen('a new .npmrc', () => put('apps/p7/.npmrc', 'registry=https://npm.acme.example\n'));
    await isSeen('another one', () => put('apps/p7/.npmrc', 'registry=https://registry.npmjs.org\n\n'));
    await isSeen('one that goes', () => rmSync(path.join(project, 'apps/p7/.npmrc')));
    await isSeen('a new lay.config.json', () => put('apps/p29/lay.config.json', { security: { neverSend: ['a'] } }));
    await isSeen('a folder that goes', () => rmSync(path.join(project, 'apps/p3'), { recursive: true }));
  });

  it('a project in a new folder is found by a page that asks again a while later', () => {
    lock('a');
    const { service } = make();
    expect(service.answer().totals.installed).toBe(1);
    put('apps/web/package.json', { name: 'web', dependencies: { b: '*' } });
    put('apps/web/package-lock.json', { lockfileVersion: 3, packages: { '': {}, 'node_modules/b': { version: '1.0.0', resolved: 'https://registry.npmjs.org/b/-/x.tgz' } } });
    const later = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 15_000);
    expect(service.answer().totals.installed).toBe(2);
    later.mockRestore();
  });

  it('a new day is told: a snooze ends with it, and what was new gets old', async () => {
    lock('a');
    const { service, told } = make(services(world(affected)).fetch);
    const [row] = (await yes(service)).groups[0].rows;
    await service.settings({ daily: false });
    await service.snooze({ row: row.key, mark: row.mark, until: dayOf(new Date(START.getTime() + 24 * HOUR)), reason: 'soon' });
    vi.advanceTimersByTime(4000);
    const before = told();
    vi.setSystemTime(START.getTime() + 24 * HOUR);
    vi.advanceTimersByTime(4000);
    expect(told()).toBe(before + 1);
    expect(service.answer()).toMatchObject({ totals: { packages: 1 }, snoozed: { rows: [] } });
  });

  it('every run of lay has numbers of its own, so that a page that slept through a new start reads again', () => {
    lock('a');
    const one = make().service.brief().revision;
    vi.setSystemTime(Date.now() + 1000);
    expect(make().service.brief().revision).toBeGreaterThan(one);
  });

  it('reads nothing of the project before Security is opened', () => {
    lock('a');
    put('lay.config.json', '{');
    const { service } = make();
    service.pageOpened();
    vi.advanceTimersByTime(5 * MINUTE);
    expect(service.brief()).toEqual({ revision: expect.any(Number) as number, checked: false });
  });

  it('patterns of "neverSend" without a package are named', () => {
    lock('a');
    put('lay.config.json', { security: { neverSend: ['gone/*'] } });
    expect(make().service.answer().notes).toEqual(['No installed package matches these entries of "neverSend": gone/*']);
  });

  it('on the network everything can be read and nothing changed', async () => {
    lock('a');
    const { service } = make(nobody, { canChange: false });
    const got = service.answer();
    expect(got).toMatchObject({ canChange: false, canCheck: false, whyNot: 'the buttons are off while lay listens on the network; use "lay security" in a terminal' });
    expect(got).not.toHaveProperty('offer');
  });

  it('nothing in the project is written', async () => {
    lock('a');
    const before = readFileSync(path.join(project, 'package-lock.json'), 'utf8');
    await yes(make(services(world(affected)).fetch).service);
    expect(readFileSync(path.join(project, 'package-lock.json'), 'utf8')).toBe(before);
    expect(existsSync(path.join(project, '.lay'))).toBe(false);
  });
});
