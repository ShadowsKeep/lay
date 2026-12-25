/** What the commands say and answer when something is asked in a way they cannot use. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readArgs } from '../src/args.js';
import { analyze } from '../src/analyze/index.js';
import { buildCheckReport, formatCheck, main } from '../src/cli.js';
import { memorySettingProblem } from '../src/guards.js';
import { importLogFile } from '../src/live/sources/logfile.js';
import { openLiveStore } from '../src/live/store.js';
import { parseRules } from '../src/query/rules.js';
import { loadConfigDetailed } from '../src/system/runtime/config.js';
import { runSystem } from '../src/system/runtime/run.js';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'lay-words-')));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

function project(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(tmp, 'p-'));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
}

async function run(args: string[], cwd = tmp): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(args, { cwd, stdout: (t) => (out += t), stderr: (t) => (err += t) });
  return { code, out, err };
}

describe('readArgs', () => {
  const read = (args: string[], help?: string) => readArgs({ args, allowPositionals: false, options: { out: { type: 'string', short: 'o' }, json: { type: 'boolean' } } }, help);

  it('says in plain words what is wrong with an option', () => {
    expect(() => read(['--nosuch'])).toThrow(/^unknown option --nosuch \(run "lay help"\)$/);
    expect(() => read(['-x'], 'lay kit help')).toThrow(/^unknown option -x \(run "lay kit help"\)$/);
    expect(() => read(['--out'])).toThrow(/^--out needs a value \(run "lay help"\)$/);
    expect(() => read(['--out', '--json'])).toThrow(/^--out needs a value/);
    expect(() => read(['--json=yes'])).toThrow(/^--json takes no value/);
    expect(() => read(['here'])).toThrow(/^unexpected argument "here"/);
  });

  it('gives what was asked', () => {
    expect(read(['--out', 'x', '--json']).values).toEqual({ out: 'x', json: true });
  });
});

describe('a command that could not run', () => {
  it('ends with 2, whatever the command', async () => {
    const codes = await Promise.all(['scan', 'check', 'serve', 'system', 'packs', 'test', 'security', 'live'].map(async (name) => `${name} ${(await run([name, 'nowhere'])).code}`));
    expect(codes.filter((c) => !c.endsWith(' 2'))).toEqual([]);
    expect((await run(['diff', 'HEAD', 'nowhere'])).code).toBe(2);
    expect((await run(['query', 'cycles', 'nowhere'])).code).toBe(2);
    expect((await run(['nosuch'])).code).toBe(2);
  });
});

describe('LAY_MAX_MEMORY_MB', () => {
  it('is told when lay cannot use it', () => {
    expect(memorySettingProblem({ LAY_MAX_MEMORY_MB: 'lots' })).toMatch(/LAY_MAX_MEMORY_MB="lots" is not a number/);
    expect(memorySettingProblem({ LAY_MAX_MEMORY_MB: '100' })).toMatch(/LAY_MAX_MEMORY_MB=100 .*256/);
    expect(memorySettingProblem({ LAY_MAX_MEMORY_MB: '3000' })).toBeUndefined();
    expect(memorySettingProblem({})).toBeUndefined();
  });
});

describe('lay.config.json', () => {
  const warnings = (config: object) => loadConfigDetailed(project({ 'lay.config.json': JSON.stringify(config) })).warnings;

  it('names a setting it does not know, and the one that was probably meant', () => {
    expect(warnings({ inclde: ['src'] })).toEqual(['lay.config.json: unknown setting "inclde" (did you mean "include"?)']);
    expect(warnings({ colour: 'red' })).toEqual([expect.stringMatching(/^lay\.config\.json: unknown setting "colour" \(known: .*include/)]);
    expect(warnings({ $schema: 'x', live: {}, include: ['src'], maxFiles: 0 })).toEqual([]);
  });

  it('names an entry of declarativePacks that is no pack', () => {
    expect(warnings({ declarativePacks: ['./two.json', { name: 'one', rules: [] }] })).toEqual([expect.stringMatching(/ignoring declarativePacks\[0\].*"packs"/)]);
  });
});

describe('a pack that does not exist', () => {
  const small = async () => {
    const root = project({ 'a.ts': 'export const a = 1;\n' });
    return { root, model: await analyze({ root }) };
  };

  it('is refused by --only', async () => {
    await expect(runSystem({ ...(await small()), only: ['nosuch'], installedPacks: false })).rejects.toThrow(/^unknown pack "nosuch" \(one of .*compose/);
  });

  it('is told for "disable"', async () => {
    const said: string[] = [];
    await runSystem({ ...(await small()), config: { disable: ['composee', 'compose'] }, installedPacks: false, onProgress: (m) => said.push(m) });
    expect(said.filter((m) => m.includes('disable'))).toEqual(['"disable" names composee, and there is no pack with that name here']);
  });
});

describe('lay.rules.json', () => {
  it('knows when a rule was not checked', () => {
    expect(parseRules('{ "rules": [').incomplete).toBe(true);
    expect(parseRules('{ "rules": [{ "name": "half" }] }').incomplete).toBe(true);
    expect(parseRules('{ "rules": [], "extra": 1 }').incomplete).toBeUndefined();
  });

  it('a check with rules that were not checked does not end as ok, unless it may never fail', () => {
    const base = { rootName: 'x', severity: 'info', typecheck: { enabled: true, files: 1 }, dependenciesInstalled: true, hasRules: true, rulesErrors: ['lay.rules.json: invalid JSON: end'], rulesIncomplete: true } as const;
    const text = formatCheck(buildCheckReport([], { ...base, failOn: 'error' }));
    expect(text).toMatch(/^lay\.rules\.json: invalid JSON/);
    expect(text).toMatch(/FAIL: not every rule was checked\n$/);
    expect(formatCheck(buildCheckReport([], { ...base, failOn: 'none' }))).toMatch(/fail-on none\n$/);
  });
});

describe('typecheck', () => {
  it('is off, with the reason, when there was no tsconfig to check with', async () => {
    const root = project({ 'a.ts': "export const a: number = 'text';\n" });
    expect((await analyze({ root })).typecheck).toEqual({ enabled: false, reason: 'no tsconfig.json; pass --typecheck on to check anyway' });
    expect((await analyze({ root, typecheck: 'on' })).typecheck).toMatchObject({ enabled: true, files: 1 });
  });

  it('is off when the only tsconfig files are in sub folders', async () => {
    const root = project({ 'web/tsconfig.json': '{}', 'web/a.ts': 'export const a = 1;\n' });
    expect((await analyze({ root })).typecheck).toEqual({ enabled: false, reason: 'the apps are in sub folders; pass --typecheck on to check them' });
  });
});

describe('importing a log', () => {
  const at = '10/Oct/2025:13:55:36 +0000';
  const now = () => new Date('2025-10-11T00:00:00Z');

  it('a wrong format does not spoil the file for the right one', async () => {
    const root = project({ 'access.log': `10.0.0.1 - - [${at}] "GET /health HTTP/1.1" 200 5 "-" "x"\n` });
    const file = path.join(root, 'access.log');
    const store = await openLiveStore({ dir: path.join(root, 'live'), now });
    try {
      expect(await importLogFile(file, 'caddy', store, { now, service: 'web' })).toMatchObject({ lines: 1, accepted: 0, read: 0 });
      expect(await importLogFile(file, 'nginx', store, { now, service: 'web' })).toMatchObject({ lines: 1, accepted: 1, read: 1 });
      expect(await importLogFile(file, 'nginx', store, { now, service: 'web' })).toMatchObject({ lines: 0, known: true });
    } finally {
      await store.close();
    }
  });
});
