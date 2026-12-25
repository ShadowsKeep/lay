/** `lay serve`: it follows the lockfiles without asking anyone, and an open page hears of it. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AnalyzeOptions } from '../src/analyze/index.js';
import { type ServeSession, main, runServe } from '../src/cli.js';
import type { Model } from '../src/model/types.js';
import type { Fetch } from '../src/security/net.js';
import type { SecurityAnswer } from '../src/security/types.js';
import { sampleModel } from './helpers/sample-model.js';
import { osvRecord, services, world } from './helpers/security-services.js';

let base: string;
let project: string;
let session: ServeSession | undefined;
beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'lay-follow-'));
  project = path.join(base, 'shop');
  mkdirSync(project);
});
afterEach(async () => {
  await session?.stop();
  session = undefined;
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

const put = (file: string, content: object | string): void => {
  mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
  writeFileSync(path.join(project, file), typeof content === 'string' ? content : JSON.stringify(content));
};
const npm = (...names: string[]): object => ({ lockfileVersion: 3, packages: { '': {}, ...Object.fromEntries(names.map((n) => [`node_modules/${n}`, { version: '1.0.0', resolved: `https://registry.npmjs.org/${n}/-/x.tgz` }])) } });
const composer = { packages: [{ name: 'acme/x', version: '1.0.0', 'notification-url': 'https://packagist.org/downloads/' }], 'packages-dev': [] };

class Incremental {
  constructor(readonly options: AnalyzeOptions) {}
  init = (): Promise<Model> => Promise.resolve(sampleModel());
  isRelevant = (abs: string): boolean => abs.endsWith('.ts');
  update = (): Promise<{ model: Model; changedFiles: string[] }> => Promise.resolve({ model: sampleModel(), changedFiles: [] });
  dispose(): void {}
}
async function serve(fetch: Fetch, change: { host?: string; exclude?: string[]; watch?: boolean } = {}): Promise<ServeSession> {
  session = await runServe({ root: project, outDir: path.join(base, 'out'), uiDir: path.join(base, 'no-ui'), port: 0, watch: true, debounceMs: 30, log: () => undefined, fetch, analyzer: { analyze: () => Promise.resolve(sampleModel()), IncrementalAnalyzer: Incremental }, ...change });
  await session.idle();
  return session;
}
const read = async (): Promise<SecurityAnswer> => (await fetch(`${session!.url}/api/security`)).json() as Promise<SecurityAnswer>;
const press = (button: string, body: object): Promise<Response> => fetch(`${session!.url}/api/security/${button}`, { method: 'POST', headers: { origin: session!.url, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const revision = async (): Promise<number> => ((await (await fetch(`${session!.url}/api/meta`)).json()) as { security: { revision: number } }).security.revision;

describe('lay serve --watch', () => {
  it('reads a lockfile that is new, changed or gone again, and asks nobody', async () => {
    put('package-lock.json', npm('a'));
    const { fetch: made, seen } = services(world({ affected: { 'npm/a@1.0.0': ['A-1'] }, records: { 'A-1': osvRecord('A-1', 'a') } }));
    await serve(made);
    await press('check', { yes: (await read()).offer!.mark });
    await session!.idle();
    expect((await read()).totals).toMatchObject({ installed: 1, asked: 1, packages: 1 });
    seen.length = 0;

    const hears = async (change: () => void): Promise<SecurityAnswer> => {
      const before = await revision();
      change();
      await expect.poll(revision, { timeout: 10_000 }).toBeGreaterThan(before);
      return read();
    };
    const more = await hears(() => put('package-lock.json', npm('a', 'b')));
    expect(more.notChecked).toEqual([expect.objectContaining({ what: 'b', reason: 'not-asked' })]);
    const both = await hears(() => put('api/composer.lock', composer));
    expect(both.totals.installed).toBe(3);
    expect(both.offer!.title).toBe('Ask Packagist as well?');
    const less = await hears(() => rmSync(path.join(project, 'package-lock.json')));
    expect(less.totals).toMatchObject({ installed: 1, packages: 0 });
    // what is in node_modules is no lockfile of the project
    const calm = await revision();
    put('node_modules/a/package.json', '{}');
    put('node_modules/.package-lock.json', '{}');
    put('vendor/acme/x/composer.json', '{}');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await revision()).toBe(calm);
    expect(seen).toEqual([]);
  }, 30_000);

  it('reads the settings of the project again as well', async () => {
    put('package-lock.json', npm('a', '@acme/b'));
    await serve(() => Promise.reject(new Error('nobody')));
    expect((await read()).offer!.lines.join('\n')).toContain('names and versions of 2 installed packages');
    const before = await revision();
    put('lay.config.json', '{"security":{"neverSend":["@acme/*"]}}');
    await expect.poll(revision, { timeout: 10_000 }).toBeGreaterThan(before);
    expect((await read()).offer!.lines.join('\n')).toContain('names and versions of 1 installed package,');
  });
});

describe('lay serve', () => {
  it('notices the same without --watch when it is asked, and uses its own options', async () => {
    put('package-lock.json', npm('a'));
    put('old/package-lock.json', npm('z', 'y'));
    await serve(() => Promise.reject(new Error('nobody')), { watch: false, exclude: ['old'] });
    expect((await read()).totals.installed).toBe(1);
    put('package-lock.json', npm('a', 'b'));
    expect((await read()).totals.installed).toBe(2);
  });

  it('listening on the network, it has no buttons, and says at the start what others can read', async () => {
    put('package-lock.json', npm('a'));
    await serve(() => Promise.reject(new Error('nobody')), { host: '0.0.0.0', watch: false });
    expect(await read()).toMatchObject({ canChange: false });
    expect((await press('settings', { online: false })).status).toBe(403);
    await session!.stop();

    let err = '';
    const stop = new AbortController();
    await main(['serve', project, '--port', '0', '--host', '0.0.0.0', '--out', path.join(base, 'out2')], { stdout: () => undefined, stderr: (t) => (err += t), cwd: base, signal: stop.signal, onServe: () => stop.abort() });
    expect(err).toMatch(/can read the project's source and its list of known vulnerabilities here, with no password/);
  });

  it('ends while a check is running, and saves nothing of it', async () => {
    put('package-lock.json', npm('a'));
    let asked = 0;
    await serve((_url, init) => {
      asked++;
      return new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('broken off'))));
    });
    await press('check', { yes: (await read()).offer!.mark });
    await expect.poll(() => asked).toBeGreaterThan(0);
    const start = performance.now();
    await session!.stop();
    expect(performance.now() - start).toBeLessThan(3000);
    session = undefined;
  });
});
