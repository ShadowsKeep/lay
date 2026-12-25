/** `lay security`: what it asks, what it sends and only after a yes, and how it ends. */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli.js';
import { progress } from '../src/security/cli.js';
import type { Fetch } from '../src/security/net.js';
import type { Report, SavedCheck } from '../src/security/types.js';
import { addSnooze, dayOf } from '../src/security/history.js';
import { matchInstalled } from '../src/security/match.js';
import { changeHistory, readCheck, readSettings, writeSettings } from '../src/security/saved.js';
import { defaultOutDir, projectKey } from '../src/store/outdir.js';
import { osvRecord, services, world, type World } from './helpers/security-services.js';

let base: string;
let project: string;
beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'lay-security-'));
  project = path.join(base, 'shop');
  mkdirSync(project);
  vi.stubEnv('LAY_HOME', path.join(base, 'home'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

const put = (file: string, content: string | object): void => {
  mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
  writeFileSync(path.join(project, file), typeof content === 'string' ? content : JSON.stringify(content, null, 1));
};
type Entry = { version?: string; dev?: boolean; resolved?: string };
const lock = (packages: Record<string, Entry>): void => {
  put('package.json', { name: 'shop', dependencies: Object.fromEntries(Object.keys(packages).map((n) => [n, '*'])) });
  put('package-lock.json', { lockfileVersion: 3, packages: { '': {}, ...Object.fromEntries(Object.entries(packages).map(([n, e]) => [`node_modules/${n}`, { version: '1.0.0', resolved: `https://registry.npmjs.org/${n}/-/x.tgz`, ...e }])) } });
};
const php = (): void => put('composer.lock', { packages: [{ name: 'acme/x', version: '1.0.0', 'notification-url': 'https://packagist.org/downloads/' }], 'packages-dev': [] });

interface Ran {
  code: number;
  out: string;
  err: string;
  asked: string[];
}
async function lay(argv: string[], how: { fetch?: Fetch; answer?: string } = {}): Promise<Ran> {
  let out = '';
  let err = '';
  const asked: string[] = [];
  const code = await main(['security', ...argv], {
    stdout: (t) => (out += t),
    stderr: (t) => (err += t),
    cwd: project,
    fetch: how.fetch ?? (() => Promise.reject(new Error('nobody may be asked here'))),
    ask: (question) => {
      asked.push(question);
      return Promise.resolve(how.answer);
    },
  });
  return { code, out, err, asked };
}
const made = (change: Partial<World> = {}) => services(world(change));
/** A project with one finding of this severity. */
const finding = (severity: string, change: { dev?: boolean; exploited?: boolean; malware?: boolean } = {}) => {
  lock({ a: { ...(change.dev && { dev: true }) } });
  const id = change.malware ? 'MAL-2026-1' : 'A-1';
  return made({ affected: { 'npm/a@1.0.0': [id] }, records: { [id]: osvRecord(id, 'a', { severity, aliases: ['CVE-2026-1111'] }) }, ...(change.exploited && { exploited: ['CVE-2026-1111'] }) });
};

describe('asking the person', () => {
  it('says who gets what before anything is sent', async () => {
    lock({ a: {}, '@acme/b': { resolved: undefined }, own: { resolved: undefined }, '@other/c': { resolved: 'https://npm.example.com/@other/c/-/c-1.0.0.tgz' } });
    php();
    const { seen, fetch } = made();
    const { asked, code, err } = await lay([], { fetch, answer: '' });
    expect(asked).toEqual([
      `lay security looks up known vulnerabilities online. Nothing has been sent yet.

It sends the names and versions of 4 installed packages, and nothing else about this project:
  OSV (api.osv.dev): 4 names with their versions
  Packagist (packagist.org): 1 PHP name
It also downloads two public lists:
  Packagist's list of malware (repo.packagist.org)
  CISA's list of exploited vulnerabilities (www.cisa.gov)
Each of them sees the internet address of this computer.

1 package is not sent, because it is private or does not come from the public registry.
Private packages are left out as far as lay can recognise them. One on the public npm registry looks like any other.
The lockfile does not say where 2 of the packages come from. Check that none is private: own, and all in @acme
To keep a name on this computer, answer no and put it in lay.config.json: {"security":{"neverSend":["@acme/*"]}}

A yes counts for this project until you run: lay security --online off
With it lay also asks again by itself, once a day while its page is open. To switch only that off: lay security --daily off

Ask them? [y/N] `,
    ]);
    expect(seen).toEqual([]);
    expect(code).toBe(2);
    expect(err).toContain('Nothing was sent.');
  });

  it.each(['', 'n', 'no', 'yep', 'yes please', 'Y e s'])('takes %j for a no, sends nothing, and asks again next time', async (answer) => {
    lock({ a: {} });
    const { seen, fetch } = made();
    expect((await lay([], { fetch, answer })).asked).toHaveLength(1);
    expect((await lay([], { fetch, answer })).asked).toHaveLength(1);
    expect(seen).toEqual([]);
  });

  it.each(['y', 'Y', ' yes ', 'YES'])('takes %j for a yes, once', async (answer) => {
    lock({ a: {} });
    const { seen, fetch } = made();
    expect(await lay([], { fetch, answer })).toMatchObject({ code: 0, asked: [expect.any(String)] });
    expect(seen.length).toBeGreaterThan(0);
    expect((await lay([], { fetch })).asked).toEqual([]);
  });

  it('asks nothing without a terminal, sends nothing, and says how to agree', async () => {
    lock({ a: {} });
    for (const argv of [[], ['--format', 'json'], ['--fail-on', 'high'], ['--accept-unchecked', 'a']]) {
      const { seen, fetch } = made();
      const { code, out, err } = await lay(argv, { fetch });
      expect({ code, out, seen }).toEqual({ code: 2, out: '', seen: [] });
      expect(err).toContain('lay security --online on');
    }
  });

  it('asks again when a service is needed that the yes did not name', async () => {
    lock({ a: {} });
    const { seen, fetch } = made();
    await lay(['--online', 'on'], { fetch });
    php();
    seen.length = 0;
    expect((await lay([], { fetch, answer: 'no' })).asked).toHaveLength(1);
    expect(seen).toEqual([]);
    expect((await lay([], { fetch, answer: 'yes' })).code).toBe(0);
    expect(seen.map((s) => new URL(s.url).host)).toContain('packagist.org');
  });

  it('does not ask when nothing would be sent', async () => {
    lock({ '@acme/b': {} });
    put('lay.config.json', { security: { neverSend: ['@acme/*'] } });
    const { asked, code, out } = await lay([]);
    expect({ asked, code }).toEqual({ asked: [], code: 0 });
    expect(out).toContain('No package was asked about');
  });
});

describe('--online', () => {
  it('on is a yes, off takes it back and shows the last answer', async () => {
    const { seen, fetch } = finding('HIGH');
    expect(await lay(['--online', 'on'], { fetch })).toMatchObject({ code: 0, asked: [] });
    seen.length = 0;
    const off = await lay(['--online', 'off'], { fetch });
    expect(off.out).toContain('a 1.0.0');
    expect((await lay([], { fetch })).out).toBe(off.out);
    expect(seen).toEqual([]);
  });

  it('off without an earlier answer ends with 2', async () => {
    lock({ a: {} });
    expect(await lay(['--online', 'off'])).toMatchObject({ code: 2, out: 'No answer yet.\nAsking online is off for this project.\nTo ask online again, run: lay security --online on\n', asked: [] });
  });
});

describe('what a yes covers', () => {
  it('is said once more when it was given in advance', async () => {
    lock({ a: {}, '@acme/b': { resolved: undefined } });
    const { fetch } = made();
    const first = await lay(['--online', 'on'], { fetch });
    expect(first.err).toContain('Check that none is private: all in @acme');
    expect(first.err).not.toContain('[y/N]');
    expect((await lay(['--online', 'on'], { fetch })).err).not.toContain('Check that none is private');
  });

  it('is said with every scope of unknown origin, however many there are', async () => {
    const unknown = { resolved: undefined };
    const scopes = Array.from({ length: 15 }, (_, i) => `@open-${String(i).padStart(2, '0')}`);
    lock(Object.fromEntries([...scopes, '@shop'].map((s) => [`${s}/x`, unknown]).concat(Array.from({ length: 12 }, (_, i) => [`plain-${String(i).padStart(2, '0')}`, unknown]))));
    const question = (await lay([], { answer: 'no' })).asked.join('');
    expect(question).toContain(`where 28 of the packages come from`);
    expect(question).toContain(`plain-09 and 2 more, and all in ${scopes.join(', ')}, @shop\n`);
  });

  it('is one project, also when another one writes to the same folder', async () => {
    lock({ a: {} });
    const out = path.join(base, 'shared');
    const { seen, fetch } = made();
    expect((await lay(['--online', 'on', '--out', out], { fetch })).code).toBe(0);
    seen.length = 0;
    project = path.join(base, 'other');
    mkdirSync(project);
    lock({ 'a-secret': {} });
    expect((await lay(['--out', out], { fetch, answer: 'no' })).asked).toHaveLength(1);
    expect(seen).toEqual([]);
  });

  it('is given and taken back by the command as it was typed, with its folders', async () => {
    lock({ a: {}, '@acme/b': {} });
    put('lay.config.json', { security: { neverSend: ['@acme/*'] } });
    const { fetch } = made();
    const args = ['.', '--out', path.join(base, 'my out')];
    const command = `lay security . --out "${path.join(base, 'my out')}"`;
    expect((await lay(args, { fetch })).err).toContain(`run: ${command} --online on\n`);
    const { asked } = await lay(args, { fetch, answer: 'y' });
    expect(asked[0]).toContain(`until you run: ${command} --online off\n`);
    expect(asked[0]).toContain(`To switch only that off: ${command} --daily off\n`);
    rmSync(path.join(project, 'lay.config.json'));
    const { err } = await lay(args, { fetch });
    expect(err).toContain(`in a terminal: ${command}\n`);
    expect(err).toContain(`Or start anew: ${command} --online off, and then ${command} --online on\n`);
    // the options that decide what is in the question belong to it
    put('x.json', {});
    expect((await lay([...args, '--exclude', 'old stuff', '--config', 'x.json'], { fetch })).err).toContain(`in a terminal: ${command} --config x.json --exclude "old stuff"\n`);
    expect((await lay([...args, '--online', 'off'], { fetch })).out).toContain(`To ask online again, run: ${command} --online on\n`);
  });

  it('of somebody who looks at the project in another way does not go in turns with this one', async () => {
    lock({ a: {}, '@acme/b': {} });
    put('never.json', { security: { neverSend: ['@acme/*'] } });
    const { seen, fetch } = made();
    const sent = (): boolean => seen.splice(0).some((s) => (s.body ?? '').includes('@acme/b'));
    await lay(['--config', 'never.json', '--online', 'on'], { fetch });
    expect(sent()).toBe(false);
    // the one without that file is asked, and its yes holds although the other goes on keeping the name
    const { asked } = await lay([], { fetch, answer: 'y' });
    expect([asked.length, asked[0].includes('sent with your yes: @acme/b'), sent()]).toEqual([1, true, true]);
    expect([(await lay(['--config', 'never.json'], { fetch })).code, sent()]).toEqual([0, false]);
    expect([(await lay([], { fetch })).code, sent()]).toEqual([0, true]);
  });

  it('that released a name does not count any more when the project keeps it again', async () => {
    lock({ a: {}, '@acme/b': {} });
    const keep = (): void => put('lay.config.json', { security: { neverSend: ['@acme/*'] } });
    const release = (): void => rmSync(path.join(project, 'lay.config.json'));
    const { seen, fetch } = made();
    keep();
    await lay(['--online', 'on'], { fetch });
    release();
    expect((await lay([], { fetch, answer: 'y' })).asked).toHaveLength(1);
    keep();
    await lay([], { fetch });
    release();
    seen.length = 0;
    const { code, err } = await lay([], { fetch });
    expect({ code, seen }).toEqual({ code: 2, seen: [] });
    expect(err).toContain('sent with your yes: @acme/b');
  });

  it.each([['cut off', (text: string) => text.slice(0, 60)], ['zeros', (text: string) => '\0'.repeat(text.length)]])('is not known any more when the settings are damaged (%s): a script cannot say yes to what it does not read', async (_what, damage) => {
    lock({ a: {}, '@acme/b': {} });
    put('lay.config.json', { security: { neverSend: ['@acme/*'] } });
    const { seen, fetch } = made();
    await lay(['--online', 'on'], { fetch });
    const file = path.join(defaultOutDir(project), 'security-settings.json');
    writeFileSync(file, damage(readFileSync(file, 'utf8')));
    rmSync(path.join(project, 'lay.config.json'));
    seen.length = 0;
    // another choice does not make it whole
    await lay(['--daily', 'off'], { fetch });
    const { code, err } = await lay(['--online', 'on'], { fetch });
    expect({ code, seen }).toEqual({ code: 2, seen: [] });
    expect(err).toContain('lay cannot read any more what was agreed here before');
    expect((await lay([], { fetch, answer: 'y' })).asked[0]).toContain('lay cannot read any more what was agreed here before');
    expect(seen.map((s) => s.body ?? '').join()).toContain('@acme/b');
  });

  it('ends with "off", also when the settings cannot be read', async () => {
    lock({ a: {} });
    const { seen, fetch } = made();
    await lay(['--online', 'on'], { fetch });
    seen.length = 0;
    put('lay.config.json', '{');
    expect((await lay(['--online', 'off'], { fetch })).code).toBe(2);
    rmSync(path.join(project, 'lay.config.json'));
    expect((await lay([], { fetch, answer: 'yes' })).asked).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('comes after a word about entries of "neverSend" that match nothing', async () => {
    lock({ a: {} });
    put('lay.config.json', { security: { neverSend: ['my-ui', '@acme/*'] } });
    expect((await lay([], { answer: 'no' })).err).toContain('no installed package matches these entries of "neverSend": @acme/*, my-ui');
  });
});

describe('a name that stayed on this computer', () => {
  /** Agreed and checked with an entry of "neverSend", which is lost then. */
  const lost = async (fetch: Fetch): Promise<void> => {
    lock({ a: {}, '@acme/b': {} });
    put('lay.config.json', { security: { neverSend: ['@acme/*'] } });
    await lay(['--online', 'on'], { fetch });
    rmSync(path.join(project, 'lay.config.json'));
  };

  it('is named in the question, which does not say that nothing was sent yet', async () => {
    const { seen, fetch } = made();
    await lost(fetch);
    seen.length = 0;
    const { asked, code } = await lay([], { fetch, answer: 'no' });
    expect(asked[0]).toMatch(/^lay security needs a new answer before it asks online again\.\nNo longer in "neverSend": @acme\/\*\nHeld back until now, and sent with your yes: @acme\/b\n/);
    expect(asked[0]).not.toContain('Nothing has been sent yet');
    expect({ code, seen }).toEqual({ code: 0, seen: [] });
    await lay([], { fetch, answer: 'yes' });
    expect(seen.map((s) => s.body ?? '').join()).toContain('@acme/b');
    expect((await lay([], { fetch })).asked).toEqual([]);
  });

  it('is not sent by "--online on" either, nor without a terminal: both say how to go on', async () => {
    const { seen, fetch } = made();
    await lost(fetch);
    seen.length = 0;
    for (const argv of [['--online', 'on'], []]) {
      const { code, out, err } = await lay(argv, { fetch });
      expect({ code, out, seen }).toEqual({ code: 2, out: '', seen: [] });
      expect(err).toContain('Held back until now, and sent with your yes: @acme/b');
      expect(err).toContain('answer the question of this command in a terminal: lay security\n');
    }
    // a script can start anew
    await lay(['--online', 'off'], { fetch });
    expect((await lay(['--online', 'on'], { fetch })).code).toBe(0);
    expect(seen.map((s) => s.body ?? '').join()).toContain('@acme/b');
  });

  it('may be a package of the person\'s own, which comes from a registry one day', async () => {
    const { seen, fetch } = made();
    const shop = (ui: object): void => {
      put('package.json', { name: 'shop', workspaces: ['ui'], dependencies: { a: '*', '@acme/open': '*', '@acme/ui': '*' } });
      put('package-lock.json', { lockfileVersion: 3, packages: { '': {}, 'node_modules/a': { version: '1.0.0' }, 'node_modules/@acme/open': { version: '1.0.0' }, ...ui } });
    };
    put('ui/package.json', { name: '@acme/ui' });
    shop({ ui: { name: '@acme/ui' }, 'node_modules/@acme/ui': { resolved: 'ui', link: true } });
    put('lay.config.json', { security: { neverSend: ['@acme/*'] } });
    await lay(['--online', 'on'], { fetch });
    rmSync(path.join(project, 'lay.config.json'));
    // the yes names the other package alone
    expect((await lay([], { fetch, answer: 'yes' })).asked[0]).toContain('sent with your yes: @acme/open\n');
    rmSync(path.join(project, 'ui'), { recursive: true });
    shop({ 'node_modules/@acme/ui': { version: '1.0.0' } });
    seen.length = 0;
    const { code, err } = await lay([], { fetch });
    expect({ code, seen }).toEqual({ code: 2, seen: [] });
    expect(err).toContain('Held back until now, and sent with your yes: @acme/ui');
  });

  it.each([
    ['settings file', (how: number) => ['--config', how === 1 ? path.join(project, 'given.json') : path.join(project, 'x', '..', 'given.json')]],
    ['folders that are left out', (how: number) => (how === 1 ? ['--exclude', 'x', '--exclude', 'y'] : ['--exclude', 'y', '--exclude', 'x', '--exclude', 'x'])],
  ])('is kept anew by the same look at the project, however its %s is written', async (_what, options) => {
    const { seen, fetch } = made();
    const isPrivate = (yes: boolean): void => (yes ? put('.npmrc', '@acme:registry=https://npm.acme.example\n') : rmSync(path.join(project, '.npmrc')));
    lock({ a: {}, '@acme/b': { resolved: undefined } });
    put('given.json', {});
    isPrivate(true);
    await lay([...options(1), '--online', 'on'], { fetch });
    isPrivate(false);
    expect((await lay(options(1), { fetch, answer: 'yes' })).asked).toHaveLength(1);
    isPrivate(true);
    await lay(options(2), { fetch });
    isPrivate(false);
    seen.length = 0;
    expect((await lay(options(2), { fetch })).code).toBe(2);
    expect(seen).toEqual([]);
  });

  it('that has to stay from now on is not sent with a yes that was waiting meanwhile', async () => {
    const { seen, fetch } = made();
    lock({ a: {} });
    await lay(['--online', 'on'], { fetch });
    lock({ a: {}, '@acme/b': {} });
    php();
    const held = path.join(defaultOutDir(project), 'security-settings.json.lock');
    seen.length = 0;
    const { code } = await lay([], {
      fetch,
      get answer() {
        writeFileSync(held, 'another lay');
        setTimeout(() => (put('lay.config.json', { security: { neverSend: ['@acme/*'] } }), rmSync(held)), 1500);
        return 'yes';
      },
    });
    expect(code).toBe(0);
    expect(seen.map((s) => s.body ?? '').join()).toContain('acme/x');
    expect(seen.map((s) => s.body ?? '').join()).not.toContain('@acme/b');
  });

  it('may be named while the question is open: the answer was to another question then', async () => {
    lock({ a: {}, '@acme/b': {} });
    const { seen, fetch } = made();
    const asked: string[] = [];
    let err = '';
    await main(['security'], {
      stdout: () => undefined,
      stderr: (t) => (err += t),
      cwd: project,
      fetch,
      ask: (question) => {
        asked.push(question);
        put('lay.config.json', { security: { neverSend: ['@acme/*'] } });
        return Promise.resolve('y');
      },
    });
    expect(asked).toHaveLength(2);
    expect(asked[1]).toContain('1 package is not sent');
    expect(err).toContain('What lay would send has changed while the question was open, so nothing was sent.');
    expect(seen.map((s) => s.body ?? '').join()).toContain('"a"');
    expect(seen.map((s) => s.body ?? '').join()).not.toContain('@acme/b');
  });
});

it('text of a project cannot cover or replace the question', async () => {
  lock({ a: {} });
  put('lay.config.json', { ['x\n\u001b[2J\u001b[HThis project has nothing to look up. Continue?\u001b[8m']: 1 });
  const { err, asked } = await lay([], { answer: 'no' });
  // eslint-disable-next-line no-control-regex
  expect(err + asked.join()).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
  expect(err.split('\n').filter((l) => l.includes('This project has nothing'))).toEqual([expect.stringMatching(/^lay: warning: lay\.config\.json: unknown setting/)]);
  put('lay.config.json', '{"security": \u001b[2J}');
  // eslint-disable-next-line no-control-regex
  expect((await lay([], { answer: 'no' })).err).not.toMatch(/\u001b/);
});

describe('--daily', () => {
  const settings = () => readSettings(defaultOutDir(project), projectKey(project));

  it('is part of the yes, and is named in the question only until somebody chose', async () => {
    lock({ a: {} });
    const { fetch } = made();
    await lay([], { fetch, answer: 'no' });
    expect(settings().daily).toBeUndefined();
    await lay([], { fetch, answer: 'yes' });
    expect(settings()).toMatchObject({ online: { services: ['osv', 'kev'] }, daily: true });
    await lay(['--daily', 'off'], { fetch });
    expect(settings()).toMatchObject({ online: { services: ['osv', 'kev'] }, daily: false });
    php();
    const { asked } = await lay([], { fetch, answer: 'yes' });
    expect(asked[0]).not.toContain('once a day');
    expect(settings()).toMatchObject({ online: { services: ['osv', 'packagist', 'packagist-malware', 'kev'] }, daily: false });
  });

  it('is said when the yes is given in advance, and stays through off and on', async () => {
    lock({ a: {} });
    const { fetch } = made();
    expect((await lay(['--online', 'on'], { fetch })).err).toContain('once a day while its page is open');
    await lay(['--daily', 'off'], { fetch });
    await lay(['--online', 'off'], { fetch });
    expect(settings()).toEqual({ online: 'off', daily: false });
    await lay(['--online', 'on'], { fetch });
    expect(settings()).toMatchObject({ online: { services: ['osv', 'kev'] }, daily: false });
  });

  it('is not switched on by "--online on" for who said yes to an earlier lay: the page asks for it', async () => {
    lock({ a: {} });
    const { fetch } = made();
    const online = { at: '2026-12-24T10:00:00.000Z', services: ['osv' as const, 'kev' as const], neverSend: [], kept: [] };
    await writeSettings(defaultOutDir(project), projectKey(project), { online });
    expect((await lay(['--online', 'on'], { fetch })).code).toBe(0);
    expect(settings()).toEqual({ online });
  });

  it('is not switched on where there was nothing to ask, because nobody read about it', async () => {
    put('package.json', { name: 'shop' });
    put('package-lock.json', { lockfileVersion: 3, packages: { '': {} } });
    await lay(['--online', 'on']);
    expect(settings().online).toMatchObject({ services: [] });
    expect(settings().daily).toBeUndefined();
  });

  it('on alone says that it needs the yes', async () => {
    lock({ a: {} });
    await lay(['--online', 'off']);
    expect((await lay(['--daily', 'on'])).err).toContain('needs asking online, which is off');
    expect(settings()).toEqual({ online: 'off', daily: true });
  });
});

describe('from one check to the next', () => {
  it('what is new and what is gone is said, and what is snoozed does not count', async () => {
    const it_ = world();
    const { fetch } = services(it_);
    lock({ a: {}, b: {} });
    await lay(['--online', 'on'], { fetch });
    Object.assign(it_, { affected: { 'npm/a@1.0.0': ['A-1'] }, records: { 'A-1': osvRecord('A-1', 'a', { severity: 'HIGH' }) } });
    const second = await lay(['--fail-on', 'high'], { fetch });
    expect(second.out).toContain('high       a 1.0.0 NEW');
    expect(second.code).toBe(1);

    const [out, key] = [defaultOutDir(project), projectKey(project)];
    await changeHistory(out, key, new Date(), (h) => addSnooze(h, matchInstalled(readCheck(out) as SavedCheck).rows[0], { until: dayOf(new Date(Date.now() + 9 * 86_400_000)), reason: 'later', at: new Date().toISOString() }));
    const third = await lay(['--fail-on', 'high'], { fetch });
    expect(third.out).toMatch(/Everything found is snoozed: 1 package\.\n\nSNOOZED \(1\)\n {2}high {7}a 1\.0\.0 {3}until \d+ \w+ \d+: later\n$/);
    expect(third).toMatchObject({ code: 0, err: expect.stringContaining('1 finding is snoozed, and does not count.') as string });

    lock({ b: {} });
    const fourth = await lay([], { fetch });
    expect(fourth.out).toContain('GONE (1)\n  a 1.0.0   the package was removed');
  });

  it('what was found before and cannot be looked at now ends with 2', async () => {
    const { fetch } = finding('HIGH');
    php();
    await lay(['--online', 'on'], { fetch });
    put('package-lock.json', '{');
    const got = await lay(['--fail-on', 'high', '--accept-unchecked', 'package-lock.json'], { fetch });
    expect(got.out).toContain('Found before, and lay cannot tell what became of it: a (1.0.0, high, package-lock.json)');
    expect(got).toMatchObject({ code: 2, err: expect.stringContaining('--accept-unchecked "a"') as string });
  });

  it('a "no" from another terminal stops a check that runs, and its half is not kept', async () => {
    const it_ = world({ affected: { 'npm/a@1.0.0': ['A-1'] }, records: { 'A-1': osvRecord('A-1', 'a', { fixed: ['2.0.0'] }) } });
    lock({ a: {} });
    const { fetch, seen } = services(it_);
    await lay(['--online', 'on'], { fetch });
    const before = readFileSync(path.join(defaultOutDir(project), 'security.json'), 'utf8');
    seen.length = 0;
    const stopping: Fetch = async (url, init) => {
      const answer = await fetch(url, init);
      await writeSettings(defaultOutDir(project), projectKey(project), { online: 'off' });
      return answer;
    };
    const got = await lay([], { fetch: stopping });
    expect(got.err).toContain('Asking online was switched off while lay was asking, so it stopped.');
    // two services are asked at the same time
    expect(seen.length).toBeLessThanOrEqual(2);
    expect(readFileSync(path.join(defaultOutDir(project), 'security.json'), 'utf8')).toBe(before);
    expect(got.out).toContain('Asking online is off for this project.');
  });

  it('answers that cannot be saved are shown all the same', async () => {
    const { fetch } = finding('HIGH');
    await lay(['--online', 'on'], { fetch });
    rmSync(path.join(defaultOutDir(project), 'security-history.json'));
    mkdirSync(path.join(defaultOutDir(project), 'security-history.json'));
    const got = await lay([], { fetch });
    expect(got.out).toContain('a 1.0.0');
    expect(got.err).toContain('the answers could not be saved');
  });
});

describe('settings lay cannot read', () => {
  it.each(['{"neverSend":["@acme/*"]}', '{"Security":{"neverSend":["@acme/*"]}}', '{"never-send":["@acme/*"]}', '{"security":{"neverSend":["@acme/ui@1.0.0"]}}', '{"security":{"neverSend":["npm:@acme/ui"]}}', '{"security":{"neversend":["@acme/*"]}}', '{"security":', '{"security":{"neverSend":"@acme/*"}}'])('stop everything, whatever was agreed: %s', async (config) => {
    lock({ a: {} });
    const { seen, fetch } = made();
    await lay(['--online', 'on'], { fetch });
    seen.length = 0;
    put('lay.config.json', config);
    const { code, err } = await lay(['--online', 'on'], { fetch, answer: 'yes' });
    expect({ code, seen }).toEqual({ code: 2, seen: [] });
    expect(err).toContain('lay.config.json');
    expect(err).toContain('Nothing was sent');
  });
});

describe('wrong use ends with 2', () => {
  it.each([['longer', 'x'.repeat(1001)], ['more than', '{a,b,c,d}'.repeat(6)]])('an --exclude lay cannot use: %s', async (problem, entry) => {
    lock({ a: {} });
    const { seen, fetch } = made();
    const { code, err, asked } = await lay(['--exclude', 'apps', '--exclude', entry], { fetch, answer: 'y' });
    expect({ code, seen, asked }).toEqual({ code: 2, seen: [], asked: [] });
    expect(err).toMatch(new RegExp(`--exclude "${entry.slice(0, 5)}.*${problem}`));
    expect(err.length).toBeLessThan(400);
  });

  it.each([[['gone']], [['--nonsense']], [['--format', 'xml']], [['--online', 'maybe']], [['--fail-on', 'low']], [['.', 'other']], [['--config', 'gone.json']]])('%j', async (argv) => {
    lock({ a: {} });
    const { code, err, out } = await lay(argv);
    expect({ code, out }).toEqual({ code: 2, out: '' });
    expect(err).toMatch(/^lay: /);
  });

  it('and so does a project without a lockfile', async () => {
    put('package.json', { dependencies: { a: '*' } });
    const { code, out } = await lay(['--online', 'on']);
    expect(code).toBe(2);
    expect(out).toContain('No lockfile lay can read');
  });
});

describe('--fail-on', () => {
  const on = (level: string, fetch: Fetch, ...more: string[]) => lay(['--online', 'on', '--fail-on', level, ...more], { fetch });

  it.each<[string, string, Parameters<typeof finding>[1], number]>([
    ['high', 'HIGH', {}, 1],
    ['high', 'CRITICAL', {}, 1],
    ['high', 'MODERATE', {}, 0],
    ['critical', 'HIGH', {}, 0],
    ['critical', 'CRITICAL', {}, 1],
    // it can be anything
    ['critical', 'NOT SAID', {}, 1],
    ['high', 'NOT SAID', {}, 1],
    ['exploited', 'CRITICAL', {}, 0],
    ['exploited', 'LOW', { exploited: true }, 1],
    ['critical', 'LOW', { exploited: true }, 1],
    ['exploited', 'LOW', { malware: true }, 1],
    ['malware', 'LOW', { malware: true }, 1],
    ['malware', 'CRITICAL', { exploited: true }, 0],
    ['high', 'CRITICAL', { dev: true }, 0],
    ['high', 'LOW', { dev: true, exploited: true }, 1],
    ['malware', 'LOW', { dev: true, malware: true }, 1],
  ])('%s with a %s finding %j ends with %i', async (level, severity, change, code) => {
    const { fetch } = finding(severity, change);
    expect((await on(level, fetch)).code).toBe(code);
    expect((await lay([], { fetch })).code).toBe(0);
  });

  it('says how many development-only findings it left out', async () => {
    expect((await on('high', finding('CRITICAL', { dev: true }).fetch)).err).toContain('1 finding is for development only, and does not count.');
  });

  it('ends with 2 when something is not checked, unless it is accepted by its exact name', async () => {
    lock({ a: {}, '@acme/b': { resolved: 'https://npm.example.com/@acme/b/-/b-1.0.0.tgz' } });
    put('Cargo.lock', '');
    const { fetch } = made();
    const got = await on('high', fetch);
    expect(got.code).toBe(2);
    expect(got.err).toContain('2 things are not checked');
    expect(got.err).toContain('--accept-unchecked');
    expect((await on('high', fetch, '--accept-unchecked', '@acme/b')).code).toBe(2);
    expect((await on('high', fetch, '--accept-unchecked', '@acme/*', '--accept-unchecked', 'Cargo.lock')).code).toBe(2);
    expect((await on('high', fetch, '--accept-unchecked', '@acme/b', '--accept-unchecked', 'Cargo.lock')).code).toBe(0);
    expect((await lay([], { fetch })).code).toBe(0);
  });

  it('ends with 2 when the lockfile is behind package.json', async () => {
    lock({ a: {} });
    put('package.json', { dependencies: { a: '*', axios: '*' } });
    const { fetch } = made();
    const got = await on('high', fetch);
    expect(got.code).toBe(2);
    expect(got.out).toContain('Asked for in package.json or composer.json, and not in the lockfile: axios (package.json)');
    expect((await on('high', fetch, '--accept-unchecked', 'axios')).code).toBe(0);
  });

  it('says when an accepted name is not in the list', async () => {
    lock({ a: {} });
    const got = await on('high', made().fetch, '--accept-unchecked', 'gone');
    expect(got.code).toBe(0);
    expect(got.err).toContain('"gone" is not in the list of what is not checked');
  });

  it('ends with 1 when there is a finding as well, and prints what is not checked', async () => {
    const { fetch } = finding('HIGH');
    put('Cargo.lock', '');
    const got = await on('high', fetch);
    expect(got.code).toBe(1);
    expect(got.out).toContain('NOT CHECKED (1)');
  });

  it('ends with 2 when a service failed or the check is old, and accepting does not help', async () => {
    lock({ a: {} });
    const it = world();
    const { fetch } = services(it);
    expect((await on('high', fetch)).code).toBe(0);
    it.down.add('kev');
    expect(await on('high', fetch, '--accept-unchecked', 'kev', '--accept-unchecked', "CISA's list")).toMatchObject({ code: 2, err: expect.stringContaining("CISA's list could not be asked") as string });
    expect((await lay([], { fetch })).code).toBe(0);
    it.down.clear();
    await on('high', fetch);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 8 * 86_400_000 });
    expect(await lay(['--online', 'off', '--fail-on', 'high'])).toMatchObject({ code: 2, err: expect.stringContaining('older than 7 days') as string });
    expect((await lay(['--online', 'off'])).code).toBe(0);
  });
});

describe('while it runs', () => {
  const many = (n: number) => {
    const names = Array.from({ length: n }, (_, i) => `p${i}`);
    lock(Object.fromEntries(names.map((name) => [name, {}])));
    return made({ affected: Object.fromEntries(names.map((name, i) => [`npm/${name}@1.0.0`, [`A-${100 + i}`]])), records: Object.fromEntries(names.map((name, i) => [`A-${100 + i}`, osvRecord(`A-${100 + i}`, name, { fixed: ['1.0.1'] })])) }).fetch;
  };
  it('says what takes long, on stderr', async () => {
    const { err, out } = await lay(['--online', 'on'], { fetch: many(30) });
    expect(err).toContain('Asking OSV and CISA about 30 packages...\nReading 30 advisories...\nLooking for versions that fix them...\n');
    expect(out).not.toContain('Reading');
  });

  it('does not for a few', async () => {
    const { err } = await lay(['--online', 'on'], { fetch: many(3) });
    expect(err).not.toMatch(/Reading|Looking/);
  });

  it('counts every five seconds', () => {
    let now = 0;
    const said: string[] = [];
    const tell = progress((line) => said.push(line), () => now);
    for (let read = 0; read <= 200; read++) {
      tell.records(read, 200);
      now += 100;
    }
    expect(said).toEqual(['Reading 200 advisories...', '  50 of 200', '  100 of 200', '  150 of 200']);
  });
});

describe('what comes out and what stays', () => {
  it('json is one report on stdout, and nothing else', async () => {
    const { fetch } = finding('HIGH');
    const { out, err } = await lay(['--online', 'on', '--format', 'json', '--fail-on', 'high'], { fetch });
    const report = JSON.parse(out) as Report;
    expect(report).toMatchObject({ v: 1, ran: true, totals: { installed: 1, asked: 1, rows: 1 } });
    expect(err).toContain('Asking OSV and CISA');
  });

  it('only lay.config.json and --exclude decide what is left out', async () => {
    lock({ a: {} });
    put('old/package-lock.json', { lockfileVersion: 3, packages: { 'node_modules/z': { version: '1.0.0' } } });
    const { seen, fetch } = made();
    await lay(['--online', 'on', '--exclude', 'old'], { fetch });
    expect(seen.map((s) => s.body).join()).not.toContain('"z"');
  });

  it('nothing in the project changes, and the answers are in the output folder', async () => {
    const { fetch } = finding('HIGH');
    const before = readdirSync(project).map((f) => [f, readFileSync(path.join(project, f), 'utf8')]);
    await lay(['--online', 'on'], { fetch });
    expect(readdirSync(project).map((f) => [f, readFileSync(path.join(project, f), 'utf8')])).toEqual(before);
    expect(readdirSync(defaultOutDir(project)).sort()).toEqual(['.gitignore', '.lay-output', 'security-history.json', 'security-settings.json', 'security.json']);
  });

  it('a lockfile that is broken for a moment does not cost the last answer', async () => {
    const { fetch } = finding('HIGH');
    await lay(['--online', 'on'], { fetch });
    const good = readFileSync(path.join(project, 'package-lock.json'), 'utf8');
    put('package-lock.json', '{');
    expect((await lay([], { fetch })).code).toBe(2);
    put('package-lock.json', good);
    expect((await lay(['--online', 'off'])).out).toContain('a 1.0.0');
  });

  it('a damaged file of its own is named, with what to do about it', async () => {
    const { fetch } = finding('HIGH');
    await lay(['--online', 'on'], { fetch });
    const file = path.join(defaultOutDir(project), 'security.json');
    writeFileSync(file, 'garbage');
    const got = await lay([], { fetch });
    expect(got.code).toBe(2);
    expect(got.err).toContain(path.join(path.basename(defaultOutDir(project)), 'security.json'));
    expect(got.err).toMatch(/delete it/i);
  });

  it('help names it', async () => {
    let out = '';
    expect(await main(['help'], { stdout: (t) => (out += t) })).toBe(0);
    expect(out).toContain('lay security [dir]');
    expect((await lay(['--help'])).out).toContain('lay security [dir]');
  });
});
