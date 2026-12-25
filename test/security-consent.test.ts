/**
 * The one promise behind the yes: a name that stayed on this computer goes out only after a yes to a question that
 * names it, or after asking online was switched off. Tried with random sequences of everything that can happen, in
 * the terminal, by a script and on the page, against a list of names that this file keeps by itself.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli.js';
import type { Fetch } from '../src/security/net.js';
import { openSecurity } from '../src/security/service.js';
import { projectKey } from '../src/store/outdir.js';
import { services, world } from './helpers/security-services.js';

/** More of them: LAY_SEQUENCES=200 */
const SEQUENCES = Number(process.env.LAY_SEQUENCES ?? 16);
const STEPS = 30;

let base: string;
beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'lay-consent-'));
  vi.stubEnv('LAY_HOME', path.join(base, 'home'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

const NPM = ['a', '@acme/b', '@acme/c', 'acme-d'];
const ENTRIES = ['@acme/*', '@acme/b', '@acme', 'acme-*', 'acme-d', 'nobody/*'];
const matches = (entry: string, name: string): boolean => (entry.endsWith('*') ? name.startsWith(entry.slice(0, -1)) : name === entry || name.startsWith(`${entry}/`));

/** A project, and what this test knows about the names that stayed. */
class Shop {
  readonly root: string;
  installed = new Set<string>(['a']);
  hasPhp = false;
  /** ".npmrc" says that @acme comes from elsewhere. */
  isElsewhere = false;
  entries: string[] = [];
  /** Entries of the file given with --config. */
  given: string[] = [];
  isOn = false;
  /** Name -> stayed here while there was a yes. */
  stayed = new Set<string>();
  /** Name -> the way of looking of whoever said yes to it last: only from there it can be kept anew. */
  released = new Map<string, string>();

  constructor(
    name: string,
    readonly outDir: string,
  ) {
    this.root = path.join(base, name);
    mkdirSync(this.root);
    this.write();
  }

  private put(file: string, content: object | string | undefined): void {
    const full = path.join(this.root, file);
    if (content === undefined) rmSync(full, { force: true });
    else writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content));
  }

  write(): void {
    const names = [...this.installed].sort();
    this.put('package.json', { name: 'shop', dependencies: Object.fromEntries(names.map((n) => [n, '*'])) });
    // it does not say where the packages come from
    this.put('package-lock.json', { lockfileVersion: 3, packages: { '': {}, ...Object.fromEntries(names.map((n) => [`node_modules/${n}`, { version: '1.0.0' }])) } });
    this.put('composer.lock', this.hasPhp ? { packages: [{ name: 'zed/x', version: '1.0.0', 'notification-url': 'https://packagist.org/downloads/' }], 'packages-dev': [] } : undefined);
    this.put('.npmrc', this.isElsewhere ? '@acme:registry=https://npm.acme.example\n' : undefined);
    this.put('lay.config.json', this.entries.length > 0 ? { security: { neverSend: this.entries } } : undefined);
    writeFileSync(this.config, JSON.stringify({ security: { neverSend: this.given } }));
  }

  get config(): string {
    return path.join(base, `${path.basename(this.root)}.given.json`);
  }

  /** What has to stay here now, for somebody who looks with or without the given file. */
  keeps(view: string): string[] {
    const entries = [...this.entries, ...(view === '' ? [] : this.given)];
    return [...this.installed].filter((name) => (this.isElsewhere && name.startsWith('@acme/')) || entries.some((entry) => matches(entry, name)));
  }

  /** A lay has looked at the project, with a yes in force. */
  look(view: string): void {
    if (!this.isOn) return;
    for (const name of this.keeps(view)) {
      if (this.released.has(name) && this.released.get(name) !== view) continue;
      this.stayed.add(name);
      this.released.delete(name);
    }
  }

  /** Somebody said yes to this text. */
  agree(text: string, view: string): void {
    const isLost = /cannot read any more|did not write down/.test(text);
    for (const name of [...this.stayed]) {
      const isNamed = text.split(/[\s,]+/).includes(name);
      if (isNamed) this.released.set(name, view);
      if (isNamed || isLost) this.stayed.delete(name);
    }
    if (isLost) this.released.clear();
    this.isOn = true;
  }

  off(): void {
    this.isOn = false;
    this.stayed.clear();
    this.released.clear();
  }

  get settings(): string {
    return path.join(this.outDir, 'security-settings.json');
  }
}

/** The same numbers for the same seed. */
function dice(seed: number): (sides: number) => number {
  let x = (seed * 2654435761) >>> 0 || 1;
  return (sides) => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x % sides;
  };
}

const namesIn = (body: string | undefined): string[] => NPM.filter((name) => body?.includes(`"name":"${name}"`));

async function play(seed: number): Promise<string[]> {
  const roll = dice(seed);
  const pick = <T>(all: readonly T[]): T => all[roll(all.length)];
  const isShared = seed % 2 === 0;
  const out = path.join(base, 'shared');
  const homeOf = (name: string): string => (isShared ? out : path.join(base, 'home', 'projects', projectKey(path.join(base, name))));
  const shops = ['one', 'two'].map((name) => {
    mkdirSync(path.join(base, name), { recursive: true });
    const outDir = homeOf(name);
    rmSync(path.join(base, name), { recursive: true });
    return new Shop(name, outDir);
  });
  const story: string[] = [];
  const first = services(world());
  shops[0].installed.add('@acme/b');
  shops[0].isElsewhere = true;
  shops[0].write();
  const begin = await main(['security', '--online', 'on', ...(isShared ? ['--out', out] : [])], { stdout: () => undefined, stderr: () => undefined, cwd: shops[0].root, fetch: first.fetch });
  expect({ begin, sent: first.seen.flatMap((s) => namesIn(s.body)) }).toEqual({ begin: 0, sent: ['a'] });
  shops[0].isOn = true;
  shops[0].look('');

  for (let step = 0; step < STEPS; step++) {
    const shop = shops[isShared && roll(4) === 0 ? 1 : 0];
    const view = roll(4) === 0 ? 'given' : '';
    const { fetch } = services(world());
    /** Every name that goes out in this step has to be free at that moment. */
    const watched: Fetch = (url, init) => {
      const bad = namesIn(init?.body as string | undefined).filter((name) => shop.stayed.has(name) || shop.keeps(view).includes(name));
      if (bad.length > 0) throw new Error(`SENT ${bad.join(', ')} after:\n${story.join('\n')}`);
      return fetch(url, init);
    };
    let problem = '';
    const guarded: Fetch = async (url, init) => {
      try {
        return await watched(url, init);
      } catch (err) {
        problem ||= (err as Error).message;
        throw err;
      }
    };
    const lay = async (argv: string[], answer?: string): Promise<{ code: number; asked: string[]; err: string }> => {
      const asked: string[] = [];
      let err = '';
      const code = await main(['security', ...(isShared ? ['--out', out] : []), ...(view === '' ? [] : ['--config', shop.config]), ...argv], {
        stdout: () => undefined,
        stderr: (t) => (err += t),
        cwd: shop.root,
        fetch: guarded,
        ask: (question) => {
          asked.push(question);
          if (answer === 'y') shop.agree(question, view);
          return Promise.resolve(answer);
        },
      });
      shop.look(view);
      return { code, asked, err };
    };
    const who = `${path.basename(shop.root)}${view === '' ? '' : ' (--config)'}`;
    const note = (what: string): void => void story.push(`${step}. ${who}: ${what}`);

    switch (roll(13)) {
      case 0:
      case 1: {
        const name = pick(NPM);
        if (!shop.installed.delete(name)) shop.installed.add(name);
        shop.write();
        note(`installed ${[...shop.installed].join(' ')}`);
        break;
      }
      case 2: {
        const list = view === '' ? shop.entries : shop.given;
        const entry = pick(ENTRIES);
        if (list.includes(entry)) list.splice(list.indexOf(entry), 1);
        else list.push(entry);
        shop.write();
        note(`entries ${list.join(' ')}`);
        break;
      }
      case 3:
        shop.isElsewhere = !shop.isElsewhere;
        shop.write();
        note(`@acme from ${shop.isElsewhere ? 'elsewhere' : 'npm'}`);
        break;
      case 4:
        shop.hasPhp = !shop.hasPhp;
        shop.write();
        note(`php ${shop.hasPhp}`);
        break;
      case 5:
      case 6: {
        const { asked, err } = await lay([], 'y');
        note(`terminal, yes (${asked.length} asked) ${err.replaceAll('\n', ' / ')}`);
        // one yes is enough
        if (asked.length > 1) throw new Error(`ASKED TWICE after:\n${story.join('\n')}`);
        break;
      }
      case 7:
        note(`terminal, no (${(await lay([], 'n')).asked.length} asked)`);
        break;
      case 8: {
        const { code } = await lay([]);
        note(`script ${code}`);
        break;
      }
      case 9: {
        const { code, err } = await lay(['--online', 'on']);
        // it says yes to what it prints
        if (code !== 2 && !shop.isOn) shop.agree(err, view);
        shop.look(view);
        note(`script --online on ${code}`);
        break;
      }
      case 10:
        if (roll(2) === 0) {
          shop.off();
          await lay(['--online', 'off']);
          note('--online off');
        } else {
          await lay(['--daily', pick(['on', 'off'])]);
          note('--daily');
        }
        break;
      case 11: {
        if (!existsSync(shop.settings)) break;
        const text = readFileSync(shop.settings, 'utf8');
        const how = roll(3);
        if (how === 0) writeFileSync(shop.settings, text.slice(0, 40));
        else if (how === 1) writeFileSync(shop.settings, '\0'.repeat(text.length));
        else {
          // a yes in lay 0.6: it knows one project, and writes nothing about names
          writeFileSync(shop.settings, JSON.stringify({ v: 1, security: 'settings', project: projectKey(shop.root), online: { at: new Date().toISOString(), services: ['osv', 'packagist', 'packagist-malware', 'kev'], neverSend: [] } }));
          shop.isOn = true;
        }
        note(`settings ${['cut off', 'zeros', 'of 0.6'][how]}`);
        break;
      }
      default: {
        const service = openSecurity({ place: { root: shop.root, outDir: shop.outDir, ...(view !== '' && { config: shop.config }) }, canChange: true, fetch: guarded, pages: () => 1, changed: () => undefined, log: () => undefined });
        const { offer } = service.answer();
        shop.look(view);
        if (offer && !offer.no && roll(2) === 0) {
          shop.agree(offer.lines.join('\n'), view);
          await service.check({ yes: offer.mark });
          await service.idle();
          if (service.answer().offer) throw new Error(`ASKED TWICE on the page after:\n${story.join('\n')}`);
        } else await service.check({}).catch(() => undefined);
        await service.close();
        // what the page writes down by itself
        await new Promise((resolve) => setTimeout(resolve, 30));
        note(`page, ${offer ? offer.title : 'no question'}`);
      }
    }
    if (problem !== '') throw new Error(`${problem}\n(seed ${seed}, step ${step})`);
  }
  return story;
}

describe('a name that stayed on this computer', () => {
  it.each(Array.from({ length: SEQUENCES }, (_, i) => i + 1))('never goes out unasked, sequence %i', async (seed) => {
    await play(seed);
  }, 30_000);
});
