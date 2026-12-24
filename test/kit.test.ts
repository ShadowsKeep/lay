/**
 * `lay kit`: the --json keys the desktop app reads, a kit's way from one project into the scan of
 * another, what lay refuses, and that the code in an imported kit does not run before "lay kit trust".
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli.js';
import { preloadPath } from '../src/live/cli.js';
import { loadSource } from '../src/live/sources/index.js';
import { UNTRUSTED_CODE_PREFIX } from '../src/system/runtime/load.js';
import type { PackRunInfo, SystemNode } from '../src/system/types.js';

let base: string;
/** The project that brings the packs, and another one that gets them. */
let author: string;
let consumer: string;
/** Each test has its own LAY_HOME and its own file for the code pack to write when it runs. */
let home: string;
let marker: string;
let tests = 0;

const forward = (file: string): string => file.replace(/\\/g, '/');

function put(root: string, rel: string, text: string): string {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

const codePack = (): string =>
  [
    "import { appendFileSync } from 'node:fs';",
    `appendFileSync(${JSON.stringify(marker)}, 'ran');`,
    'export default {',
    "  name: 'marker',",
    "  version: '2.0.0',",
    "  description: 'leaves a mark when it runs',",
    '  detect: () => true,',
    '  extract(ctx, emit) {',
    "    emit.node({ kind: 'function', key: 'mark', name: JSON.stringify(ctx.options()) });",
    '  },',
    '};',
    '',
  ].join('\n');

const SUPA = {
  name: 'supa',
  version: '1.0.0',
  description: 'Supabase tables',
  detect: { dependency: '@supabase/supabase-js' },
  rules: [{ call: '*.from', arg: 0, node: { kind: 'table', key: '{arg0}', name: '{arg0}' }, link: { kind: 'reads' } }],
};

const SETTINGS = { disable: ['compose'], packOptions: { marker: { from: 'kit' } } };

const kitText = (packs: unknown[], extra: Record<string, unknown> = {}): string => JSON.stringify({ format: 'lay-kit-1', name: 'mine', packs, ...extra });

const rulesPack = (name: string) => ({ name, type: 'declarative', definition: { name, rules: [{ import: 'x', link: { kind: 'uses', to: 'a:b:c' } }] } });

interface Result {
  code: number;
  out: string;
  err: string;
}

async function lay(...argv: string[]): Promise<Result> {
  let out = '';
  let err = '';
  const code = await main(argv, { stdout: (t) => (out += t), stderr: (t) => (err += t), cwd: base });
  return { code, out, err };
}

/** `lay kit ... --json`: stdout has to be exactly one object. */
async function kit(...argv: string[]): Promise<{ code: number; body: any }> {
  const result = await lay('kit', ...argv, '--json');
  return { code: result.code, body: JSON.parse(result.out) };
}

async function ok(...argv: string[]): Promise<any> {
  const result = await kit(...argv);
  expect(result.body.ok, `lay kit ${argv.join(' ')}: ${JSON.stringify(result.body)}`).toBe(true);
  expect(result.code).toBe(0);
  return result.body;
}

async function refused(code: string, ...argv: string[]): Promise<string> {
  const result = await kit(...argv);
  expect(result.body, `lay kit ${argv.join(' ')}`).toEqual({ ok: false, error: { code, message: expect.any(String) } });
  expect(result.code).toBe(2);
  return result.body.error.message;
}

async function scan(dir: string, ...flags: string[]): Promise<{ pack(name: string): PackRunInfo | undefined; err: string }> {
  const result = await lay('packs', dir, '--json', ...flags);
  expect(result.code, result.err).toBe(0);
  const { packs } = JSON.parse(result.out) as { packs: PackRunInfo[] };
  return { pack: (name) => packs.find((p) => p.name === name), err: result.err };
}

/** The name the code pack gave its node: the options it was handed. */
async function optionsSeen(): Promise<string | undefined> {
  const result = await lay('system', consumer, '--json', '--only', 'marker');
  expect(result.code, result.err).toBe(0);
  return (JSON.parse(result.out) as { nodes: SystemNode[] }).nodes.find((n) => n.pack === 'marker')?.name;
}

/** The author's two packs and settings, exported to a file outside both projects. */
async function exported(): Promise<string> {
  const file = path.join(home, 'my-stack.laykit.json');
  mkdirSync(home, { recursive: true });
  put(author, 'lay-packs/marker.mjs', codePack());
  await ok('export', '--from', author, '--name', 'my-stack', '--settings', '--out', file);
  return file;
}

const listed = async (name = 'marker'): Promise<any> => (await ok('list')).kits[0]?.packs.find((p: { name: string }) => p.name === name);

beforeAll(() => {
  base = mkdtempSync(path.join(realpathSync.native(os.tmpdir()), 'lay kit '));
  author = path.join(base, 'author');
  put(author, 'package.json', '{"name":"author","type":"module"}\n');
  put(author, 'lay.config.json', JSON.stringify(SETTINGS) + '\n');
  put(author, 'lay-packs/supa.json', JSON.stringify(SUPA) + '\n');
  consumer = path.join(base, 'consumer');
  put(consumer, 'package.json', '{"name":"consumer","type":"module","dependencies":{"@supabase/supabase-js":"2.0.0"}}\n');
  put(
    consumer,
    'src/a.ts',
    "import { createClient } from '@supabase/supabase-js';\nconst supabase = createClient('', '');\nexport async function load() {\n  return supabase.from('users').select();\n}\n",
  );
});

beforeEach(() => {
  tests += 1;
  home = path.join(base, `home ${tests}`);
  marker = path.join(base, `marker ${tests}`);
  vi.stubEnv('LAY_HOME', home);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

describe('a kit from one project to the next', () => {
  it('gives the desktop app its keys for export, dry run, import, list and show', async () => {
    const file = path.join(base, 'contract.laykit.json');
    const code = codePack();
    put(author, 'lay-packs/marker.mjs', code);
    expect(await ok('export', '--from', author, '--name', 'my-stack', '--settings', '--out', file)).toEqual({
      ok: true,
      file: forward(file),
      name: 'my-stack',
      packs: ['marker', 'supa'],
      code: ['marker'],
    });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      format: 'lay-kit-1',
      name: 'my-stack',
      version: '1.0.0',
      description: '',
      packs: [
        { name: 'marker', type: 'code', source: code },
        { name: 'supa', type: 'declarative', definition: SUPA },
      ],
      settings: SETTINGS,
    });

    const sha256 = expect.stringMatching(/^[0-9a-f]{64}$/);
    const about = { name: 'my-stack', version: '1.0.0', description: '', settings: SETTINGS };
    const preview = await ok('import', file, '--dry-run');
    expect(preview).toMatchObject({ ok: true, dryRun: true, replaced: false, needsTrust: ['my-stack/marker'] });
    expect(preview.kit).toEqual({
      ...about,
      packs: [
        { name: 'marker', type: 'code', sha256, source: code },
        { name: 'supa', type: 'declarative', definition: SUPA },
      ],
    });
    // a dry run writes nothing
    expect(existsSync(path.join(home, 'packs'))).toBe(false);

    expect(await ok('import', file)).toMatchObject({ ok: true, dryRun: false, replaced: false, needsTrust: ['my-stack/marker'] });
    expect(await ok('import', file, '--dry-run')).toMatchObject({ replaced: true });

    const list = await ok('list');
    expect(list.builtin).toEqual(expect.arrayContaining(['http', 'map']));
    expect(list.problems).toEqual([]);
    expect(list.kits).toEqual([
      {
        ...about,
        packs: [
          { name: 'marker', type: 'code', sha256, trusted: false, active: false },
          { name: 'supa', type: 'declarative', active: true },
        ],
      },
    ]);

    const shown = await ok('show', 'my-stack');
    expect(shown.kit.packs).toMatchObject([
      { name: 'marker', source: code },
      { name: 'supa', definition: SUPA },
    ]);
    expect(existsSync(marker)).toBe(false);
  });

  it('applies to the scan of another project, and goes out again as it came in', async () => {
    const file = await exported();
    await ok('import', file);

    const scanned = await scan(consumer);
    expect(scanned.pack('supa')).toMatchObject({ source: 'installed', origin: 'my-stack/supa', applied: true });
    expect(scanned.pack('supa')!.nodes).toBeGreaterThan(0);
    expect(scanned.pack('compose')).toMatchObject({ applied: false, reason: 'disabled by kit my-stack' });
    expect(scanned.pack('marker')).toBeUndefined();
    expect(scanned.err).toContain(`${UNTRUSTED_CODE_PREFIX}my-stack/marker`);

    const without = await scan(consumer, '--no-installed-packs');
    expect(without.pack('supa')).toBeUndefined();
    expect(without.pack('compose')!.reason).not.toBe('disabled by kit my-stack');
    expect(without.err).not.toContain('my-stack');

    const again = await lay('kit', 'export', 'my-stack');
    expect(again.code, again.err).toBe(0);
    expect(JSON.parse(again.out)).toEqual(JSON.parse(readFileSync(file, 'utf8')));
    const one = await lay('kit', 'export', 'my-stack/supa');
    expect(JSON.parse(one.out)).toMatchObject({ name: 'supa', packs: [{ name: 'supa', type: 'declarative' }] });
    expect(JSON.parse(one.out).settings).toBeUndefined();
  });

  it('takes a single pack file, also one that has nodes and no rules', async () => {
    const stripe = { name: 'billing', version: 2, nodes: [{ id: 'billing:external:stripe', kind: 'external', name: 'Stripe' }] };
    await ok('import', put(home, 'billing.json', JSON.stringify(stripe)));
    const scanned = await scan(consumer);
    expect(scanned.pack('billing')).toMatchObject({ source: 'installed', applied: true, nodes: 1 });
    expect(scanned.pack('billing')!.error).toBeUndefined();

    expect(await ok('import', put(home, 'marker.mjs', codePack()))).toMatchObject({
      kit: { name: 'marker', version: '2.0.0', description: 'leaves a mark when it runs' },
      needsTrust: ['marker/marker'],
    });
    expect(existsSync(marker)).toBe(false);
  });

  it('exports with the settings file that --config names, and the packs it lists', async () => {
    put(author, 'lay-packs/marker.mjs', codePack());
    const settings = { disable: ['env'], packOptions: { supa: { own: true } } };
    // "packs" is relative to the folder of the file that says it
    const config = put(home, 'elsewhere/other.json', JSON.stringify({ ...settings, packs: ['extra.json'] }));
    put(home, 'elsewhere/extra.json', JSON.stringify({ ...SUPA, name: 'extra' }));
    const file = path.join(home, 'configured.laykit.json');
    expect(await ok('export', '--from', author, '--config', config, '--settings', '--name', 'configured', '--out', file)).toMatchObject({
      packs: ['marker', 'supa', 'extra'],
    });
    expect(JSON.parse(readFileSync(file, 'utf8')).settings).toEqual(settings);
  });

  it('exports a project pack whose version is not a string', async () => {
    const project = path.join(base, 'numbered');
    put(project, 'lay-packs/numbered.json', JSON.stringify({ ...SUPA, name: 'numbered', version: 3, description: ['x'] }));
    const printed = await lay('kit', 'export', '--from', project);
    expect(printed.code, printed.err).toBe(0);
    expect(JSON.parse(printed.out)).toMatchObject({ name: 'numbered', version: '1.0.0', description: '' });
  });
});

describe('code in a kit', () => {
  it('does not run before it is trusted, and then only the bytes that were', async () => {
    const file = await exported();
    await ok('import', file, '--dry-run');
    await ok('import', file);
    await ok('import', file, '--replace');
    await ok('list');
    expect((await lay('kit', 'show', 'my-stack')).code).toBe(0);
    expect((await lay('kit', 'export', 'my-stack')).code).toBe(0);
    await scan(consumer);
    // --local-packs is about the project's own code
    expect((await scan(consumer, '--local-packs')).pack('marker')).toBeUndefined();
    await refused('hash-mismatch', 'trust', 'my-stack/marker', '--sha256', '0'.repeat(64));
    await scan(consumer);
    expect(existsSync(marker)).toBe(false);

    const { sha256 } = await listed();
    expect(await ok('trust', 'my-stack/marker', '--sha256', sha256)).toEqual({ ok: true, kit: 'my-stack', pack: 'marker', sha256, trusted: true });
    expect(await listed()).toMatchObject({ trusted: true, active: true });
    expect(existsSync(marker)).toBe(false);
    const allowed = await scan(consumer);
    expect(existsSync(marker)).toBe(true);
    expect(allowed.pack('marker')).toMatchObject({ source: 'installed', origin: 'my-stack/marker', applied: true, nodes: 1 });

    // the kit's options reach the pack; the project's own entry replaces them
    expect(await optionsSeen()).toBe('{"from":"kit"}');
    const config = put(consumer, 'lay.config.json', '{"packOptions":{"marker":{"own":true}}}\n');
    try {
      expect(await optionsSeen()).toBe('{"own":true}');
    } finally {
      rmSync(config);
    }

    // a changed file is not what was allowed
    rmSync(marker);
    const installed = path.join(home, 'packs', 'my-stack', 'marker.mjs');
    writeFileSync(installed, codePack() + '// changed\n');
    const changed = await scan(consumer);
    expect(changed.pack('marker')).toBeUndefined();
    expect(changed.err).toContain(`${UNTRUSTED_CODE_PREFIX}my-stack/marker`);
    expect(await listed()).toMatchObject({ trusted: false, active: false });
    expect(existsSync(marker)).toBe(false);

    writeFileSync(installed, codePack());
    expect(await ok('untrust', 'my-stack/marker')).toEqual({ ok: true, kit: 'my-stack', pack: 'marker', trusted: false });
    expect((await scan(consumer)).pack('marker')).toBeUndefined();
  });

  it('gets no options from a name every object has', async () => {
    const source = "export default { name: 'constructor', detect: () => true, extract(ctx, emit) { emit.node({ kind: 'function', key: 'o', name: JSON.stringify(ctx.options()) }); } };\n";
    const kit = await importCode({ constructor: source });
    await kit.allow('constructor');
    const result = await lay('system', consumer, '--json', '--only', 'constructor');
    expect(result.code, result.err).toBe(0);
    expect((JSON.parse(result.out) as { nodes: SystemNode[] }).nodes.map((n) => n.name)).toEqual(['{}']);
  });

  it('cannot run under another name than the one it was read by', async () => {
    // the name lay reads without running the code is "marker"; the code then calls itself "http"
    const source = "export default { name: 'marker', ...{ name: 'http' }, detect: () => true, extract() {} };\n";
    await ok('import', put(home, 'spread.mjs', source));
    await ok('trust', 'marker/marker', '--sha256', (await listed()).sha256);
    const scanned = await scan(consumer);
    expect(scanned.pack('http')).toMatchObject({ source: 'builtin' });
    expect(scanned.pack('marker')).toMatchObject({ source: 'installed', applied: false, error: expect.stringContaining('"marker"') });
  });

  it('keeps its permission only while the code stays the same', async () => {
    const file = await exported();
    await ok('import', file);
    const { sha256 } = await listed();
    await ok('trust', 'my-stack/marker', '--sha256', sha256);

    expect(await ok('import', file, '--replace')).toMatchObject({ replaced: true, needsTrust: [] });
    expect(await listed()).toMatchObject({ trusted: true });

    const other = JSON.parse(readFileSync(file, 'utf8'));
    other.packs[0].source += '// another version\n';
    expect(await ok('import', put(home, 'other.laykit.json', JSON.stringify(other)), '--replace')).toMatchObject({ needsTrust: ['my-stack/marker'] });
    expect(await listed()).toMatchObject({ trusted: false });
    // going back does not bring the permission back
    expect(await ok('import', file, '--replace')).toMatchObject({ needsTrust: ['my-stack/marker'] });

    await ok('trust', 'my-stack/marker', '--sha256', sha256);
    expect(await ok('remove', 'my-stack')).toEqual({ ok: true, kit: 'my-stack', removed: true });
    expect((await ok('list')).kits).toEqual([]);
    expect(JSON.parse(readFileSync(path.join(home, 'packs', 'trust.json'), 'utf8')).trusted).toEqual({});
    expect(await ok('import', file)).toMatchObject({ needsTrust: ['my-stack/marker'] });
    expect(existsSync(marker)).toBe(false);
  });
});

/** A kit of code packs, imported; `sha` allows one of them as `lay kit trust` would. */
async function importCode(packs: Record<string, string>): Promise<{ allow(name: string): Promise<void> }> {
  const entries = Object.entries(packs).map(([name, source]) => ({ name, type: 'code', source }));
  await ok('import', put(home, 'code.laykit.json', kitText(entries)));
  return {
    allow: async (name) => {
      await ok('trust', `mine/${name}`, '--sha256', (await listed(name)).sha256);
    },
  };
}

const silent = (name: string, before = ''): string => `${before}export default { name: '${name}', detect: () => false, extract() {} };\n`;

/** Writes the marker as soon as it is loaded, by whatever way. */
const marking = (name: string): string => silent(name, `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(marker)}, 'ran');\n`);

describe('getting installed code to run without trust', () => {
  it('a project that names the installed files, by a path or a link, even with --local-packs', async () => {
    await importCode({ marker: marking('marker') });
    const installed = path.join(home, 'packs', 'mine');
    const project = path.join(base, `points ${tests}`);
    put(project, 'package.json', '{"name":"points","type":"module"}\n');
    put(project, 'src/a.ts', 'export const a = 1;\n');
    symlinkSync(installed, path.join(project, 'linked'), 'junction');

    const entries = [installed, path.join(installed, 'marker.mjs'), forward(path.relative(project, path.join(installed, 'marker.mjs'))), 'linked', 'linked/marker.mjs'];
    for (const entry of entries) {
      put(project, 'lay.config.json', JSON.stringify({ packs: [entry] }));
      for (const flags of [['--local-packs'], []]) {
        const result = await lay('packs', project, '--json', ...flags);
        expect(result.code, result.err).toBe(0);
        const { packs } = JSON.parse(result.out) as { packs: PackRunInfo[] };
        expect(packs.find((p) => p.source === 'local' && p.error?.includes('installed kit')), entry).toBeDefined();
        expect(existsSync(marker), entry).toBe(false);
      }
    }
    // the same as a live traffic source of the project
    for (const name of [path.join(installed, 'marker.mjs'), 'linked/marker.mjs']) {
      await expect(loadSource(name, project)).rejects.toThrow('installed kit');
    }
    expect(existsSync(marker)).toBe(false);
  });

  it('a project whose "lay-map" resolves to an installed file', async () => {
    await importCode({ marker: marking('marker') });
    const project = path.join(base, `preloads ${tests}`);
    put(project, 'package.json', '{"name":"lay-map","exports":{"./register":"./linked/marker.mjs"}}\n');
    symlinkSync(path.join(home, 'packs', 'mine'), path.join(project, 'linked'), 'junction');
    const notes: string[] = [];
    // lay's own preload instead, also where the project's is asked for
    expect(path.basename(preloadPath(project, true, (line) => notes.push(line)))).toBe('register.cjs');
    expect(notes).toEqual([expect.stringContaining('installed kit')]);
  });

  it('a trusted pack that imports its neighbour by a computed name', async () => {
    const opener = `await import('./' + 'marker' + '.mjs');\n${silent('opener')}`;
    const kit = await importCode({ opener, marker: marking('marker') });
    await kit.allow('opener');
    const scanned = await scan(consumer);
    expect(existsSync(marker)).toBe(false);
    // and the report does not carry the code around
    // loaded from memory, it has no folder to look in (vitest words its own failure for a file otherwise)
    expect(scanned.pack('opener')!.error).toContain('the installed code');
    expect(scanned.pack('opener')!.error).not.toContain('base64');
    expect(scanned.err).not.toContain('base64');
  });

  it('runs the bytes it hashed, not what the file holds by then', async () => {
    const source = "export default { name: 'where', detect: () => true, extract(ctx, emit) { emit.node({ kind: 'function', key: 'url', name: import.meta.url.slice(0, 5) }); } };\n";
    const kit = await importCode({ where: source });
    await kit.allow('where');
    const result = await lay('system', consumer, '--json', '--only', 'where');
    expect(result.code, result.err).toBe(0);
    // loaded from memory: there is no file that could be swapped between the hash and the load
    expect((JSON.parse(result.out) as { nodes: SystemNode[] }).nodes.map((n) => n.name)).toEqual(['data:']);
  });

  it('a trust file that cannot be read is not rewritten as an empty one', async () => {
    const kit = await importCode({ marker: marking('marker') });
    await kit.allow('marker');
    const { sha256 } = await listed();
    const trust = path.join(home, 'packs', 'trust.json');
    const granted = readFileSync(trust, 'utf8');
    const broken = granted.slice(0, -5);
    writeFileSync(trust, broken);

    // "switched off" would be a lie: the permission is still in there
    await refused('refused', 'untrust', 'mine/marker');
    await refused('refused', 'trust', 'mine/marker', '--sha256', sha256);
    await refused('refused', 'remove', 'mine');
    await refused('refused', 'import', path.join(home, 'code.laykit.json'), '--replace');
    expect(readFileSync(trust, 'utf8')).toBe(broken);
    expect((await ok('list')).kits).toHaveLength(1);

    writeFileSync(trust, granted);
    await ok('untrust', 'mine/marker');
    expect((await scan(consumer)).pack('marker')).toBeUndefined();
    expect(existsSync(marker)).toBe(false);
  });
});

describe('what is read is what is installed', () => {
  it('keeps the code as written in a kit file that needs the lenient JSON reader', async () => {
    const source = "export default { name: 'marker', detect: () => ['a, ]', 'b, }', '/* c */', '// d'], extract() {} };\n";
    const text = `// a comment\n{"format":"lay-kit-1","name":"mine",/* and another */"packs":[${JSON.stringify({ name: 'marker', type: 'code', source })},],}`;
    await ok('import', put(home, 'loose.laykit.json', text));
    expect(readFileSync(path.join(home, 'packs', 'mine', 'marker.mjs'), 'utf8')).toBe(source);
    expect((await ok('show', 'mine')).kit.packs[0].source).toBe(source);
  });

  it('spells out what a terminal would not show, and breaks lines where JavaScript does', async () => {
    const hidden = 'ㅤᅟﾠ­᠎️‮​';
    const source = `// ${hidden}\u{e0041} fine\revil() more()\n${silent('marker')}`;
    await importCode({ marker: source });
    const { out } = await lay('kit', 'show', 'mine');
    for (const c of `${hidden}\u{e0041}\r `) expect(out).not.toContain(c);
    expect(out).toContain('\\u3164');
    expect(out).toContain('\\u{e0041}');
    expect(out).toContain('fine\\u000d\nevil()\\u2028\nmore()');
  });
});

describe('what lay refuses', () => {
  it('a file that is not a kit it can take, and stores nothing', async () => {
    const code = (source: string, name = 'c') => kitText([{ name, type: 'code', source }]);
    const fine = "export default { name: 'c', detect: () => false, extract() {} };\n";
    const cases: Array<[string, string, string | Buffer]> = [
      ['invalid', 'kit name', kitText([rulesPack('a')], { name: 'My Stack' })],
      ['invalid', 'pack name', kitText([rulesPack('../a')])],
      ['reserved-name', 'device name', kitText([rulesPack('con')])],
      ['reserved-name', 'device name zero', kitText([rulesPack('com0')])],
      ['invalid', 'nested too deeply', kitText([{ name: 'a', type: 'declarative', definition: { name: 'a', nodes: [{ id: 'a:b:c', kind: 'b', attrs: { d: JSON.parse('['.repeat(40) + ']'.repeat(40)) } }] } }])],
      ['reserved-name', 'builtin name', kitText([rulesPack('http')])],
      ['invalid', 'two of a name', kitText([rulesPack('a'), rulesPack('a')])],
      ['invalid', 'no packs', kitText([])],
      ['invalid', 'unknown key', kitText([rulesPack('a')], { trusted: true })],
      ['invalid', 'other format', kitText([rulesPack('a')], { format: 'lay-kit-9' })],
      ['invalid', 'map off', kitText([rulesPack('a')], { settings: { disable: ['map'] } })],
      ['invalid', 'paths in settings', kitText([rulesPack('a')], { settings: { packs: ['x.mjs'] } })],
      ['invalid', 'prototype key', `{"format":"lay-kit-1","name":"mine","packs":[${JSON.stringify(rulesPack('a'))}],"settings":{"packOptions":{"__proto__":{}}}}`],
      ['invalid', 'long regex', kitText([{ name: 'a', type: 'declarative', definition: { name: 'a', rules: [{ import: `/${'x'.repeat(200)}/`, link: { kind: 'uses', to: 'a:b:c' } }] } }])],
      ['invalid', 'another name in the code', code(fine, 'd')],
      ['not-portable', 'no literal name', code('export default makePack();\n')],
      ['not-portable', 'relative import', code(`import './helper.js';\n${fine}`)],
      ['not-portable', 'package import', code(`const x = await import('left-pad');\n${fine}`)],
      ['invalid', 'does not parse', code('export default {')],
      ['invalid', 'not JSON', '{"format":'],
      ['invalid', 'too large', kitText([rulesPack('a')], { description: 'x'.repeat(2 * 1024 * 1024) })],
      ['invalid', 'UTF-16', Buffer.from('﻿' + kitText([rulesPack('a')]), 'utf16le')],
    ];
    for (const [expected, what, content] of cases) {
      const file = path.join(home, `${what}.laykit.json`);
      mkdirSync(home, { recursive: true });
      writeFileSync(file, content);
      const message = await refused(expected, 'import', file);
      if (what === 'UTF-16') expect(message).toContain('UTF-16');
    }
    await refused('not-found', 'import', path.join(home, 'nothing.json'));
    await refused('invalid', 'import', put(home, 'pack.ts', fine));
    expect(existsSync(path.join(home, 'packs'))).toBe(false);
  });

  it('a second kit of a name, unknown names and wrong use', async () => {
    const file = put(home, 'two.laykit.json', kitText([rulesPack('a'), rulesPack('b')]));
    await ok('import', file);
    await refused('exists', 'import', file);
    await refused('not-found', 'show', 'nothing');
    await refused('not-found', 'remove', 'nothing');
    await refused('not-found', 'untrust', 'nothing/a');
    await refused('not-found', 'trust', 'mine/c', '--sha256', '0'.repeat(64));
    await refused('refused', 'trust', 'mine/a', '--sha256', '0'.repeat(64));
    await refused('usage', 'trust', 'mine/a');
    await refused('usage', 'trust', 'mine', '--sha256', '0'.repeat(64));
    await refused('usage', 'export', 'mine/a', 'mine/b');
    await refused('usage', 'export');
    await refused('usage', 'list', '--replace');
    await refused('usage', 'list', '--nonsense');
    await refused('usage', 'install', file);
  });

  it('an --out that would write into the project or over another file', async () => {
    put(author, 'lay-packs/marker.mjs', codePack());
    const from = ['export', '--from', author, '--name', 'mine'];
    const before = readdirSync(author, { recursive: true }).sort();
    await refused('refused', ...from, '--out', path.join(author, 'mine.laykit.json'));
    await refused('refused', ...from, '--out', path.join(author, 'lay-packs', 'supa.json'));
    expect(readdirSync(author, { recursive: true }).sort()).toEqual(before);
    expect(readFileSync(path.join(author, 'lay-packs', 'supa.json'), 'utf8')).toBe(JSON.stringify(SUPA) + '\n');

    const notes = put(home, 'notes.json', '{"mine":true}\n');
    await refused('refused', ...from, '--out', notes);
    expect(readFileSync(notes, 'utf8')).toBe('{"mine":true}\n');
    // through a folder that is a link into the project
    const link = path.join(base, `out link ${tests}`);
    symlinkSync(path.join(author, 'lay-packs'), link, 'junction');
    await refused('refused', ...from, '--out', path.join(link, 'through.laykit.json'));
    // and onto a link itself: a folder's, or one that stands for a kit file elsewhere
    await refused('refused', ...from, '--out', link);
    const kept = put(base, `linked to ${tests}.laykit.json`, '{"format":"lay-kit-1"}');
    const shortcut = path.join(base, `shortcut ${tests}.laykit.json`);
    let linked = true;
    try {
      symlinkSync(kept, shortcut, 'file');
    } catch (err) {
      // Windows asks for a permission to link a file
      if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err;
      linked = false;
    }
    if (linked) {
      await refused('refused', ...from, '--out', shortcut);
      expect(readFileSync(kept, 'utf8')).toBe('{"format":"lay-kit-1"}');
    }
    expect(readdirSync(author, { recursive: true }).sort()).toEqual(before);

    // a kit file may be written again
    const out = path.join(home, 'mine.laykit.json');
    await ok(...from, '--out', out);
    await ok(...from, '--out', out);
  });
});

describe('the store', () => {
  it('reports a broken kit or trust file and allows nothing from it', async () => {
    const file = await exported();
    await ok('import', file);
    await ok('trust', 'my-stack/marker', '--sha256', (await listed()).sha256);

    const trust = path.join(home, 'packs', 'trust.json');
    writeFileSync(trust, 'not json');
    expect((await ok('list')).problems).toEqual([expect.stringContaining('trust.json')]);
    expect((await scan(consumer)).pack('marker')).toBeUndefined();

    put(home, 'packs/my-stack/kit.json', '{}');
    const list = await ok('list');
    expect(list.kits).toEqual([]);
    expect(list.problems).toEqual(expect.arrayContaining([expect.stringContaining('kit my-stack: ')]));
    const scanned = await scan(consumer);
    expect(scanned.pack('supa')).toBeUndefined();
    expect(scanned.err).toContain('kit my-stack: ');
    expect(existsSync(marker)).toBe(false);
  });

  it('is not read when it lies inside the scanned project', async () => {
    const project = path.join(base, 'poses');
    put(project, 'package.json', '{"name":"poses"}\n');
    put(project, 'src/a.ts', 'export const a = 1;\n');
    vi.stubEnv('LAY_HOME', path.join(project, '.lay'));
    await ok('import', put(home, 'a.laykit.json', kitText([rulesPack('a')])));
    vi.stubEnv('LAY_HOME', path.join(project, '.lay'));
    const result = await lay('test', project);
    expect(result.err).toContain('installed packs are not loaded');
  });
});

it('takes --no-installed-packs on every command that scans', async () => {
  const missing = path.join(base, 'not there');
  const commands = [
    ['scan', missing],
    ['serve', missing],
    ['watch', missing],
    ['system', missing],
    ['packs', missing],
    ['test', missing],
    ['test', '--live', missing],
    ['live', missing],
    ['live', 'pull', missing],
    ['ingest', missing, missing],
  ];
  for (const argv of commands) {
    const result = await lay(...argv, '--no-installed-packs');
    expect(result.code, argv.join(' ')).not.toBe(0);
    expect(result.err, argv.join(' ')).not.toMatch(/unknown option/i);
  }
});

describe('the desktop app shows kit code', () => {
  const unseen = (file: string): string => /const UNSEEN = (\/.+\/gu);/.exec(readFileSync(new URL(file, import.meta.url), 'utf8'))![1]!;

  it('spells out the same hidden characters as "kit show"', () => {
    expect(unseen('../ui/src/start/model.ts')).toBe(unseen('../src/system/kit/cli.ts'));
  });
});
