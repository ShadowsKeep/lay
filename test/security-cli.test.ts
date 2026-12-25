/** `lay security`: what it asks, what it sends and only after a yes, and how it ends. */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli.js';
import { progress } from '../src/security/cli.js';
import type { Fetch } from '../src/security/net.js';
import type { Report } from '../src/security/types.js';
import { defaultOutDir } from '../src/store/outdir.js';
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
    expect(await lay(['--online', 'off'])).toMatchObject({ code: 2, out: 'No answer yet. Run "lay security --online on" to ask.\n', asked: [] });
    expect((await lay([])).err).toContain('--online on');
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
    expect(readdirSync(defaultOutDir(project)).sort()).toEqual(['.gitignore', '.lay-output', 'security-settings.json', 'security.json']);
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
