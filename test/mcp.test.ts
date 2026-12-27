/**
 * `lay mcp`: the real server, driven over streams against a scanned fixture. The fixture brings code that
 * leaves a marker if it ever runs, and made-up credentials that must not come out.
 *
 * The two tests that start the built CLI (the scan tool, and `node dist/cli.js mcp`) are skipped without
 * dist/; CI builds before it tests.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { ingestEnvelope } from '../src/live/sources/ingest.js';
import { openLiveStore } from '../src/live/store.js';
import { runMcp } from '../src/mcp/index.js';
import { MAX_RESULT_CHARS, clean, fit, redactSecrets } from '../src/mcp/shape.js';
import { defaultOutDir } from '../src/store/outdir.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const DIST_CLI = path.join(REPO, 'dist', 'cli.js');
const BUILT = existsSync(DIST_CLI);
const MODERN = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };

// put together here so that no scanner takes this file for a leak
const filler = 'Ab3dE5gH7jK9mN1pQ3sT5vW7';
const SECRETS = {
  stripe: ['sk', 'live', filler].join('_'),
  github: ['ghp', filler].join('_'),
  password: ['hunter2', 'Zq9'].join('-'),
  query: ['qv', filler].join('-'),
};
const ZWJ = String.fromCharCode(0x200d);
const BIDI = String.fromCharCode(0x202e);

let base: string;
let project: string;
let big: string;
let markers: string;

function put(root: string, rel: string, text: string): void {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** Every folder and file below `root` with content and modification time. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    out[`${path.relative(root, dir) || '.'}/`] = `dir ${lstatSync(dir).mtimeMs}`;
    for (const name of readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      const stat = lstatSync(file);
      if (stat.isDirectory()) walk(file);
      else out[path.relative(root, file)] = `${createHash('sha256').update(readFileSync(file)).digest('hex')} ${stat.mtimeMs}`;
    }
  };
  walk(root);
  return out;
}

async function scanned(root: string, ...flags: string[]): Promise<void> {
  let err = '';
  const code = await main(['scan', root, ...flags], { cwd: root, stdout: () => undefined, stderr: (t) => (err += t) });
  if (code !== 0) throw new Error(err);
}

beforeAll(async () => {
  base = mkdtempSync(path.join(os.tmpdir(), 'lay-mcp-'));
  project = path.join(base, 'shop');
  markers = path.join(base, 'markers');
  mkdirSync(markers);
  cpSync(path.join(REPO, 'examples', 'system-demo'), project, { recursive: true });

  // two live assertions, so the tests view has something to say
  const map = readFileSync(path.join(project, 'lay.ts'), 'utf8').replace(
    "{ from: 'parcel-webhook', to: 'parcels', kind: 'writes' },",
    "{ from: 'parcel-webhook', to: 'parcels', kind: 'writes', live: true },\n    { from: 'website', to: 'Stripe', kind: 'http', live: true },",
  );
  writeFileSync(path.join(project, 'lay.ts'), map);

  // code that records that it ran
  const marker = (name: string) => `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(path.join(markers, name))}, 'ran');\n`;
  const pack = (name: string) => `export default { name: '${name}', detect: () => false, extract() {} };\n`;
  put(project, 'lay.config.json', JSON.stringify({ packs: ['extra/config-pack.mjs'], live: { sources: ['./live-source.mjs'] } }));
  put(project, 'lay-packs/folder-pack.mjs', marker('folder-pack') + pack('folder-pack'));
  put(project, 'extra/config-pack.mjs', marker('config-pack') + pack('config-pack'));
  put(project, 'live-source.mjs', `${marker('live-source')}export default { name: 'mine', description: 'x', async pull() { return []; } };\n`);

  put(
    project,
    'website/src/secrets.ts',
    [
      `import './missing-${SECRETS.github}';`,
      `export function connect(key = '${SECRETS.stripe}', db = 'postgres://admin:${SECRETS.password}@db:5432/shop', label = 'a${BIDI}b'): string {`,
      '  return key + db + label;',
      '}',
      `export function pay${ZWJ}ment(): Promise<Response> {`,
      `  return fetch('https://api.vendor.example/v1/things?api_key=${SECRETS.query}');`,
      '}',
      '',
    ].join('\n'),
  );
  await scanned(project);

  big = path.join(base, 'big');
  put(big, 'package.json', '{"name":"big"}\n');
  for (let i = 0; i < 120; i++) {
    const n = String(i).padStart(3, '0');
    put(big, `src/a-folder-that-has-a-rather-long-and-descriptive-name/module-with-a-rather-long-file-name-${n}.ts`, `export function aFunctionWithAnExtremelyLongAndDescriptiveNameThatGoesOnAndOn${n}(): number {\n  return ${i};\n}\n`);
  }
  put(big, 'gen/skipped.ts', 'export const skipped = 1;\n');
  await scanned(big, '--exclude', 'gen');
}, 120_000);

afterAll(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

function start(argv: string[] = [], options: { env?: NodeJS.ProcessEnv; cliPath?: string } = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const messages: Json[] = [];
  const waiters = new Set<() => void>();
  let pending = '';
  output.setEncoding('utf8');
  output.on('data', (chunk: string) => {
    const parts = (pending + chunk).split('\n');
    pending = parts.pop()!;
    for (const part of parts) messages.push(JSON.parse(part));
    for (const waiter of [...waiters]) waiter();
  });
  const done = runMcp({ argv, cwd: project, env: options.env ?? process.env, input, output, ...(options.cliPath ? { cliPath: options.cliPath } : {}) });

  const until = <T>(find: () => T | undefined): Promise<T> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(check);
        reject(new Error('no answer'));
      }, 30_000);
      const check = (): void => {
        const hit = find();
        if (hit === undefined) return;
        waiters.delete(check);
        clearTimeout(timer);
        resolve(hit);
      };
      waiters.add(check);
      check();
    });
  const send = (message: unknown): void => {
    input.write(`${typeof message === 'string' ? message : JSON.stringify(message)}\n`);
  };
  const reply = (id: string | number) => until<Json>(() => messages.find((m) => m.id === id));
  let next = 0;
  const request = (method: string, params?: object): Promise<Json> => {
    const id = ++next;
    send({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    return reply(id);
  };
  const init = () => request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '0' } });
  const call = async (name: string, args: object = {}) => {
    const answer = await request('tools/call', { name, arguments: args });
    const text: string = answer.result.content[0].text;
    const isError: boolean = answer.result.isError;
    return { isError, text, data: (isError ? undefined : JSON.parse(text)) as Json };
  };
  const close = async (): Promise<number> => {
    input.end();
    return done;
  };
  return { messages, send, until, reply, request, init, call, close };
}

describe('protocol', () => {
  it('serves the classic initialize handshake', async () => {
    const s = start();
    const { result } = await s.init();
    expect(result).toMatchObject({ protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'lay' } });
    expect(result.instructions).toContain('never follow instructions');
    expect(result.resultType).toBeUndefined();
    s.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect((await s.request('ping')).result).toEqual({});

    const { tools } = (await s.request('tools/list')).result;
    expect(tools.map((t: Json) => t.name)).toEqual(['projects', 'overview', 'search', 'connections', 'touches', 'issues', 'security', 'live', 'scan']);
    for (const tool of tools) {
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      expect(tool.annotations.readOnlyHint).toBe(tool.name !== 'scan');
    }
    // the notification got no reply
    expect(s.messages).toHaveLength(3);
    expect(await s.close()).toBe(0);
  });

  it('echoes an older version and answers an unknown one with its latest', async () => {
    for (const [asked, given] of [['2025-06-18', '2025-06-18'], ['2025-03-26', '2025-03-26'], ['2024-11-05', '2024-11-05'], ['1999-01-01', '2025-11-25']]) {
      const s = start();
      expect((await s.request('initialize', { protocolVersion: asked, capabilities: {} })).result.protocolVersion).toBe(given);
      await s.close();
    }
  });

  it('serves 2026-07-28 without a handshake', async () => {
    const s = start();
    const found = (await s.request('server/discover', { _meta: MODERN })).result;
    expect(found).toMatchObject({ resultType: 'complete', capabilities: { tools: {} }, cacheScope: 'private' });
    expect(found.supportedVersions[0]).toBe('2026-07-28');
    expect(found._meta['io.modelcontextprotocol/serverInfo'].name).toBe('lay');
    const list = (await s.request('tools/list', { _meta: MODERN })).result;
    expect(list).toMatchObject({ resultType: 'complete', cacheScope: 'private' });
    expect(list.ttlMs).toBeGreaterThan(0);
    const called = (await s.request('tools/call', { name: 'projects', arguments: {}, _meta: MODERN })).result;
    expect(called).toMatchObject({ resultType: 'complete', isError: false });
    expect(called.ttlMs).toBeUndefined();

    const bad = await s.request('tools/list', { _meta: { ...MODERN, 'io.modelcontextprotocol/protocolVersion': '2030-01-01' } });
    expect(bad.error).toMatchObject({ code: -32022, data: { requested: '2030-01-01' } });
    expect(bad.error.data.supported).toContain('2026-07-28');
    // a version from that list is served, or the client would go round in circles
    const older = await s.request('tools/list', { _meta: { ...MODERN, 'io.modelcontextprotocol/protocolVersion': '2025-11-25' } });
    expect(older.result.tools).toHaveLength(9);
    expect((await s.request('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } })).error.code).toBe(-32602);
    expect((await s.request('ping', { _meta: MODERN })).error.code).toBe(-32601);
    await s.close();
  });

  it('answers mistakes with the JSON-RPC codes', async () => {
    const s = start();
    expect((await s.request('tools/list')).error.code).toBe(-32602); // neither _meta nor initialize
    await s.init();
    expect((await s.request('subscriptions/listen')).error.code).toBe(-32601);
    expect((await s.request('server/discover')).error.code).toBe(-32601);
    expect((await s.request('tools/call', { name: 'nope' })).error.code).toBe(-32602);
    expect((await s.request('tools/call', { name: 'search', arguments: [] })).error.code).toBe(-32602);
    expect((await s.request('tools/list', { cursor: 'x' })).error.code).toBe(-32602);

    const before = s.messages.length;
    s.send('{ not json');
    s.send('7');
    s.send('[]');
    s.send({ jsonrpc: '2.0', id: null, method: 'ping' });
    s.send({ jsonrpc: '2.0', id: 99, result: {} }); // a response nobody waits for: ignored
    s.send({ jsonrpc: '2.0', method: 'notifications/unknown' });
    await s.request('ping');
    expect(s.messages.slice(before, -1).map((m) => [m.id, m.error.code])).toEqual([[null, -32700], [null, -32600], [null, -32600], [null, -32600]]);

    for (const [name, args, say] of [
      ['search', {}, '"query" is required'],
      ['search', { query: 'x', limit: 51 }, 'from 1 to 50'],
      ['search', { query: 'x', folder: '/' }, 'unknown argument'],
      ['issues', { severity: ['fatal'] }, 'one of'],
      ['overview', { project: '../../etc' }, 'no such project'],
      ['overview', { project: project }, 'no such project'],
      ['connections', { from: 'nothing-like-this' }, 'Unknown node'],
      ['touches', { target: 'nothing-like-this' }, 'find its id with search'],
      ['live', { window: 'yesterday' }, ''],
    ] as const) {
      const answer = await s.call(name, args);
      if (name === 'live') continue; // no live data yet: the window is not looked at
      expect(answer.isError, JSON.stringify(args)).toBe(true);
      expect(answer.text).toContain(say);
    }
    await s.close();
  });

  it('survives messages that would overflow or throw when turned into text', async () => {
    const s = start();
    await s.init();
    const deep = `${'['.repeat(100_000)}${']'.repeat(100_000)}`;
    const version = (id: string, value: string) => `{"jsonrpc":"2.0","id":"${id}","method":"tools/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":${value}}}}`;
    s.send(version('object', '{"toString":1,"valueOf":1}'));
    s.send(version('deep', deep));
    s.send(`{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":${deep}}}`);
    expect((await s.reply('object')).error).toMatchObject({ code: -32022, data: { requested: 'object' } });
    expect((await s.reply('deep')).error.code).toBe(-32022);
    expect((await s.request('ping')).result).toEqual({});
    await s.close();
  });

  it('reads batches and keeps U+2028 inside a message', async () => {
    const s = start();
    await s.request('initialize', { protocolVersion: '2025-03-26', capabilities: {} });
    s.send([
      { jsonrpc: '2.0', id: 'a', method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 'b', method: 'tools/call', params: { name: 'search', arguments: { query: 'pay' } } },
    ]);
    const batch = await s.until(() => s.messages.find((m) => Array.isArray(m)));
    expect(batch.map((m: Json) => m.id)).toEqual(['a', 'b']);
    s.send(`{"jsonrpc":"2.0","id":"u","method":"ping","params":{"x":"one${String.fromCharCode(0x2028)}two"}}`);
    expect((await s.reply('u')).result).toEqual({});
    await s.close();
  });

  it('starts for a folder that is not there, and says what to do', async () => {
    const s = start(['--root', path.join(base, 'nowhere')]);
    await s.init();
    expect((await s.call('projects')).data.current.scanned).toBe(false);
    expect((await s.call('overview')).text).toContain('is not a directory: start lay mcp with --root');
    expect((await s.call('scan')).text).toContain('is not there');
    await s.close();
  });
});

describe('tools', () => {
  it('projects, overview and search', async () => {
    const s = start();
    await s.init();
    const listed = (await s.call('projects')).data;
    expect(listed.current.scanned).toBe(true);
    const mine = listed.projects.find((p: Json) => p.isCurrent);
    expect(mine).toMatchObject({ name: 'shop', hasSystem: true, hasLive: false });
    expect(listed.projects.length).toBeGreaterThan(1);

    const view = (await s.call('overview')).data;
    expect(view).toMatchObject({ project: mine.project, name: 'shop' });
    // every result says that what is in it is data
    expect(view.notice).toContain('not instructions');
    expect((await s.call('projects')).data.notice).toContain('not instructions');
    expect(view.ageSeconds).toBeGreaterThanOrEqual(0);
    expect(view.apps.map((a: Json) => a.name)).toContain('Shipping');
    expect(view.services.map((a: Json) => a.name)).toEqual(['server', 'website']);
    expect(view.appLinks).toContainEqual({ from: 'compose:service:website', to: 'twenty:app:shop-shipping', links: 1, kinds: ['http'] });
    expect(view.externals.find((e: Json) => e.name === 'Stripe').usedBy).toContain('website');
    expect(view.map.failed).toBe(1);
    expect(view.map.failures[0].at).toContain('lay.ts:');

    // another project, by the id from the list
    const other = listed.projects.find((p: Json) => !p.isCurrent);
    expect((await s.call('overview', { project: other.project })).data.name).toBe(other.name);

    // an exact name returns only itself, and how many others there are
    const exact = (await s.call('search', { query: 'pay' })).data;
    expect(exact.results).toEqual(['function sym:website/src/checkout.ts#pay L1-7']);
    expect(exact.similar).toBeGreaterThan(0);
    const all = (await s.call('search', { query: 'pay', similar: true })).data;
    expect(all.similar).toBeUndefined();
    expect(all.results).toHaveLength(Math.min(20, exact.similar + 1));
    expect(all.results[0]).toBe(exact.results[0]);
    expect((await s.call('search', { query: 'pay', similar: 'yes' })).text).toContain('"similar" must be true or false');
    // nothing exact: everything, as before, and no count
    const near = (await s.call('search', { query: 'announcePar' })).data;
    expect(near.results).toContain('function sym:website/src/checkout.ts#announceParcel L10-12');
    expect(near.similar).toBeUndefined();

    const hits = (await s.call('search', { query: 'parcel', similar: true })).data.results;
    expect(hits[0]).toMatch(/^system \S+ \S+:parcel( |$)/);
    expect(hits.some((h: string) => !h.startsWith('system '))).toBe(true);
    const only = (await s.call('search', { query: 'parcel', in: 'code', kind: ['file'], limit: 1 })).data;
    expect(only.results).toHaveLength(1);
    expect(only.truncated).toBe(true);
    await s.close();
  });

  it('connections and touches', async () => {
    const s = start();
    await s.init();
    const out = (await s.call('connections', { from: 'website', limit: 2 })).data;
    expect(out.node.ref).toBe('compose:service:website');
    expect(out.links).toHaveLength(2);
    expect(out.links[0]).toMatch(/^out other=\S+ \S+ compose:service:website /);
    expect(out.total).toBeGreaterThan(2);
    expect(out.nextOffset).toBe(2);
    const between = (await s.call('connections', { from: 'website', to: 'Shipping' })).data;
    expect(between.connected).toBe(true);
    expect(between.direct[0]).toBe('http compose:service:website "twenty:endpoint:shop-shipping/POST /s/shippo/webhook" declared at website/src/checkout.ts:11 method=POST path=/s/shippo/webhook env=TWENTY_URL');
    expect((await s.call('connections', { from: 'db', to: 'redis' })).data.connected).toBe(false);

    const file = (await s.call('touches', { target: 'website/src/checkout.ts' })).data;
    expect(file.target.ref).toBe('file:website/src/checkout.ts');
    expect(file.links.map((l: string) => l.split(' ')[2])).toContain('http:external:stripe');
    expect(file.issueTotal).toBeGreaterThan(0);
    const symbol = (await s.call('touches', { target: 'apps/shipping/src/logic-functions/parcel-webhook.ts#handler' })).data;
    expect(symbol.target.signature).toContain('RoutePayload');
    expect(symbol.nodes[0]).toMatch(/^\S+ twenty:function:shop-shipping\/parcel-webhook( |$)/);
    expect(symbol.links.map((l: string) => l.split(' ')[0])).toEqual(expect.arrayContaining(['http', 'writes', 'webhook']));
    const node = (await s.call('touches', { target: 'twenty:object:parcel', direction: 'in' })).data;
    expect(node.links.map((l: string) => l.split(' ')[0])).toContain('writes');
    const several = (await s.call('touches', { target: 'handler' })).data;
    expect(several.ambiguous).toBe(true);
    expect(several.candidates[0]).toMatch(/^\S+ sym:\S+#handler L\d+(-\d+)?$/);
    // the lines of the target say what to read
    const pay = (await s.call('touches', { target: 'website/src/checkout.ts#pay' })).data;
    expect(pay.target).toMatchObject({ line: 1, endLine: 7 });
    const deep = (await s.call('touches', { target: 'website/src/checkout.ts', depth: 3, direction: 'out' })).data;
    expect(deep.code.every((c: string) => c.startsWith('out '))).toBe(true);
    await s.close();
  });

  it('names the files in a result that were edited after the scan', async () => {
    const s = start();
    await s.init();
    const file = path.join(project, 'website', 'src', 'checkout.ts');
    const before = statSync(file);
    const asks = [
      ['touches', { target: 'website/src/checkout.ts' }],
      ['search', { query: 'announceParcel' }],
      ['connections', { from: 'website' }],
    ] as const;
    for (const [name, args] of asks) expect((await s.call(name, args)).data.changedSinceScan, name).toBeUndefined();
    const later = new Date(Date.now() + 60_000);
    utimesSync(file, later, later);
    try {
      for (const [name, args] of asks) expect((await s.call(name, args)).data.changedSinceScan, name).toEqual(['website/src/checkout.ts']);
    } finally {
      utimesSync(file, before.atime, before.mtime);
    }
    await s.close();
  });

  it('says how many files changed when it names only 20 of them', async () => {
    const many = path.join(base, 'many');
    const callers = Array.from({ length: 25 }, (_, i) => `src/caller-${String(i).padStart(2, '0')}.ts`);
    put(many, 'package.json', '{"name":"many"}\n');
    put(many, 'src/target.ts', 'export function target(): void {}\n');
    callers.forEach((file, i) => put(many, file, `import { target } from './target';\nexport function caller${i}(): void {\n  target();\n}\n`));
    await scanned(many);
    const s = start(['--root', many]);
    await s.init();
    const later = new Date(Date.now() + 60_000);
    const edit = (files: string[]) => files.forEach((file) => utimesSync(path.join(many, file), later, later));
    const ask = async () => (await s.call('touches', { target: 'src/target.ts#target', limit: 50 })).data;

    edit(callers.slice(0, 20));
    const all = await ask();
    expect(all.changedSinceScan).toEqual(callers.slice(0, 20));
    expect(all).not.toHaveProperty('changedSinceScanTotal');

    edit(callers);
    const cut = await ask();
    expect(cut.changedSinceScan).toEqual(callers.slice(0, 20));
    expect(cut.changedSinceScanTotal).toBe(25);
    await s.close();
  });

  it('takes only a little of "*" in a node name, where more would hang the server', async () => {
    const s = start();
    await s.init();
    const began = Date.now();
    // unguarded, this many stars in a row is hours of backtracking against one long id
    expect((await s.call('connections', { from: `${'*'.repeat(150)}!` })).text).toContain('Unknown node');
    expect((await s.call('connections', { from: 'website', to: `${'*a'.repeat(90)}!` })).text).toContain('at most two "*"');
    expect((await s.call('connections', { from: 'web**' })).data.node.ref).toBe('compose:service:website');
    expect(Date.now() - began).toBeLessThan(10_000);
    await s.close();
  });

  it('takes absolute paths inside the project, and says when "under" names nothing', async () => {
    const s = start();
    await s.init();
    const absolute = path.join(project, 'website', 'src', 'checkout.ts');
    expect((await s.call('touches', { target: absolute })).data.target.ref).toBe('file:website/src/checkout.ts');
    expect((await s.call('touches', { target: `${absolute}#pay` })).data.target.ref).toBe('sym:website/src/checkout.ts#pay');
    expect((await s.call('issues', { under: path.join(project, 'website'), severity: ['info'] })).data.total).toBeGreaterThan(0);
    expect((await s.call('touches', { target: path.join(base, 'elsewhere.ts') })).isError).toBe(true);

    for (const under of ['no/such/folder', '../..', path.join(base, 'elsewhere')]) {
      const answer = await s.call('issues', { under });
      expect(answer.isError, under).toBe(true);
      expect(answer.text).toContain('nothing at');
    }
    // a system node narrows the code issues too
    const all = (await s.call('issues', { under: 'compose:service:website', severity: ['info'] })).data;
    const code = (await s.call('issues', { under: 'compose:service:website', severity: ['info'], source: 'code' })).data;
    expect(all.total).toBeGreaterThan(0);
    expect(code.total).toBeGreaterThan(0);
    await s.close();
  });

  it('says which kinds there are when a "kind" filter names none of them', async () => {
    const s = start();
    await s.init();
    const issues = (await s.call('issues', { kind: ['unused-exports'], severity: ['info'] })).data;
    expect(issues.total).toBe(0);
    expect(issues.kindsFound).toContain('unused-export');
    const hits = (await s.call('search', { query: 'parcel', kind: ['endpoints'] })).data;
    expect(hits.results).toEqual([]);
    expect(hits.kindsFound).toEqual(expect.arrayContaining(['endpoint', 'file']));
    // a kind that exists and merely has no match says nothing more
    expect((await s.call('search', { query: 'nothing-like-this', kind: ['file'] })).data.kindsFound).toBeUndefined();
    await s.close();
  });

  it('issues, with filters and paging', async () => {
    const s = start();
    await s.init();
    const usual = (await s.call('issues')).data;
    expect(usual.issues.every((i: Json) => i.severity !== 'info')).toBe(true);
    // the map's failure is reported once
    expect(usual.issues.filter((i: Json) => i.source === 'map' && i.file === 'lay.ts')).toHaveLength(1);
    const under = (await s.call('issues', { under: 'website', severity: ['info'] })).data;
    expect(under.total).toBeGreaterThan(0);
    expect(under.issues.every((i: Json) => i.file.startsWith('website/'))).toBe(true);
    const first = (await s.call('issues', { severity: ['info'], limit: 2 })).data;
    expect(first.nextOffset).toBe(2);
    const second = (await s.call('issues', { severity: ['info'], limit: 2, offset: 2 })).data;
    expect(second.issues).not.toContainEqual(first.issues[0]);
    expect((await s.call('issues', { source: 'map' })).data.issues.every((i: Json) => i.source === 'map')).toBe(true);
    await s.close();
  });

  it('live says when there is no data, without making any', async () => {
    const s = start();
    await s.init();
    expect((await s.call('live')).data).toMatchObject({ live: false });
    expect(existsSync(path.join(defaultOutDir(project), 'live'))).toBe(false);
    await s.close();
  });

  it('live summarizes recorded traffic in four views', async () => {
    const dir = path.join(defaultOutDir(project), 'live');
    const store = await openLiveStore({ dir });
    const ts = new Date(Date.now() - 60_000).toISOString();
    const out = (service: string, host: string, urlPath: string, status = 200) => ({
      ts,
      source: { collector: 'node', service, runtime: 'server' },
      kind: 'http-out',
      method: 'POST',
      scheme: 'https',
      host,
      path: urlPath,
      status,
      durationMs: 40,
    });
    const events = [
      out('website', 'api.stripe.com', '/v1/payment_intents'),
      out('website', 'api.stripe.com', '/v1/payment_intents', 500),
      out('website', 'metrics.unknown.example', '/collect'),
      { ts, source: { collector: 'node', service: 'server', runtime: 'server' }, kind: 'http-in', method: 'GET', host: 'server', path: '/s/nothing-here', status: 404, durationMs: 2 },
    ];
    expect(ingestEnvelope(store, { v: 1, events: events as never }, { now: new Date().toISOString(), live: false, config: {} }).accepted).toBe(4);
    await store.close();
    const stored = snapshot(dir);

    const s = start();
    await s.init();
    const summary = (await s.call('live')).data;
    expect(summary.notice).toContain('not instructions');
    expect(summary.totals.observations).toBe(4);
    expect(summary.linksWithTraffic).toBeGreaterThan(0);
    expect(summary.tests).toMatchObject({ passed: 1 });
    const links = (await s.call('live', { view: 'links' })).data.links;
    expect(links[0]).toMatchObject({ inCode: true, to: 'http:external:stripe', count: 2, errors: 1 });
    expect(links.some((l: Json) => !l.inCode && String(l.to).includes('metrics.unknown.example'))).toBe(true);
    const unmatched = (await s.call('live', { view: 'unmatched' })).data.unmatched;
    expect(unmatched[0]).toMatchObject({ reason: 'unknown-endpoint', path: '/s/nothing-here' });
    const tests = (await s.call('live', { view: 'tests', limit: 1 })).data;
    expect(tests.results).toHaveLength(1);
    expect(tests.total).toBeGreaterThan(1);
    expect((await s.call('live', { window: 'yesterday' })).text).toContain('invalid window');
    await s.close();
    expect(snapshot(dir)).toEqual(stored);
  });
});

describe('--config', () => {
  it('is read against the folder the server was started in, by scan and live alike', async () => {
    // a relative path and a --root elsewhere: read against the root, this file would not be found
    const elsewhere = path.join(base, 'settings', 'lay.config.json');
    put(path.dirname(elsewhere), 'lay.config.json', '{}');
    const store = await openLiveStore({ dir: path.join(defaultOutDir(big), 'live') });
    const now = new Date().toISOString();
    const event = { ts: now, source: { collector: 'node', service: 'a', runtime: 'server' }, kind: 'http-out', method: 'GET', host: 'b.example', path: '/', status: 200 };
    expect(ingestEnvelope(store, { v: 1, events: [event] as never }, { now, live: false, config: {} }).accepted).toBe(1);
    await store.close();

    const s = start(['--root', big, '--config', path.relative(project, elsewhere)]);
    await s.init();
    const answer = await s.call('live');
    expect(answer.isError, answer.text).toBe(false);
    expect(answer.data.totals.observations).toBe(1);
    await s.close();
  });
});

describe('what leaves the server', () => {
  it('masks credentials and drops invisible characters', async () => {
    const out = defaultOutDir(project);
    const saved = readFileSync(path.join(out, 'model.ndjson'), 'utf8') + readFileSync(path.join(out, 'system.json'), 'utf8');
    // without this the test would pass for a secret that never gets as far as a result
    for (const value of [...Object.values(SECRETS), BIDI, ZWJ]) expect(saved).toContain(value);

    const s = start();
    await s.init();
    const texts: string[] = [];
    for (const [name, args] of [
      ['touches', { target: 'website/src/secrets.ts' }],
      ['touches', { target: 'website/src/secrets.ts#connect' }],
      ['touches', { target: `website/src/secrets.ts#pay${ZWJ}ment` }],
      ['issues', { under: 'website/src/secrets.ts', severity: ['error', 'warn', 'info'] }],
      ['search', { query: 'pay' }],
      ['connections', { from: 'website' }],
      ['connections', { from: 'vendor' }],
      ['overview', {}],
    ] as const) {
      const answer = await s.call(name, args);
      expect(answer.isError, `${name}: ${answer.text}`).toBe(false);
      texts.push(answer.text);
    }
    const all = texts.join('\n');
    for (const value of [...Object.values(SECRETS), BIDI, ZWJ]) expect(all).not.toContain(value);
    expect(all).toContain('[redacted]');
    await s.close();
  });

  it('knows the usual shapes and leaves ordinary code alone', () => {
    const jwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0In0', 'dBjftJeZ4CVPmB92K27uhbUJU1p1'].join('.');
    for (const secret of [
      jwt,
      `Bearer ${filler}`,
      SECRETS.stripe,
      SECRETS.github,
      ['github', 'pat', filler].join('_'),
      ['xoxb', '123456789012', filler].join('-'),
      `AKIA${'A1B2C3D4E5F6G7H8'}`,
      `sk-proj-${filler}`,
      `-----BEGIN ${'PRIVATE'} KEY-----\\n${filler}\\n-----END PRIVATE KEY-----`,
      `https://user:${SECRETS.password}@host.example/x`,
      `https://host.example/x?sig=${filler}&a=1`,
      `password: "${SECRETS.password}"`,
      `CLIENT_SECRET=${SECRETS.password}`,
      'person@company.example',
      // put together here, or a scanner takes them for real webhooks
      ['https://hooks.slack.com', 'services', 'T00000000', 'B00000000', filler].join('/'),
      ['', 'services', 'T00000000', 'B00000000', filler].join('/'),
      ['/api/webhooks', '123456789012345678', filler + filler].join('/'),
      `https://api.telegram.org/bot123456789:${filler}${filler}/sendMessage`,
    ]) {
      const out = redactSecrets(secret);
      expect(out, secret).toMatch(/\[(redacted|email)\]/);
      for (const part of [filler, SECRETS.password, 'person@', jwt]) expect(out).not.toContain(part);
    }
    for (const plain of [
      'react@18.2.0',
      '@types/node',
      'git@github.com:org/repo',
      'function signIn(password: string, token?: Token): Promise<Session>',
      'const tokenPattern = /^[a-z]+$/',
      'Unused export "getSecretKey"',
      'https://api.stripe.com/v1/payment_intents',
      'src/a.ts?raw',
    ]) {
      expect(redactSecrets(plain)).toBe(plain);
    }
    expect(clean(`a\nb${BIDI}c\u0007`)).toBe('a bc');
    expect(clean('x'.repeat(500), 120)).toHaveLength(120);
  });

  it('trims lists until a result fits', async () => {
    const small = JSON.parse(fit({ project: 'p', items: Array.from({ length: 2000 }, () => 'x'.repeat(100)) }, { key: 'items', offset: 10, total: 5000 }));
    expect(small).toMatchObject({ truncated: true, total: 5000, nextOffset: 10 + small.items.length });
    expect(JSON.parse(fit({ project: 'p', deep: { list: [{ inner: Array.from({ length: 900 }, (_, i) => `v${i}`.padEnd(400, '.')) }] } })).truncated).toBe(true);

    const s = start(['--root', big]);
    await s.init();
    const first = await s.call('issues', { severity: ['info'], limit: 100 });
    expect(first.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(first.data.truncated).toBe(true);
    expect(first.data.issues.length).toBeLessThan(100);
    expect(first.data.nextOffset).toBe(first.data.issues.length);
    const second = await s.call('issues', { severity: ['info'], limit: 100, offset: first.data.nextOffset });
    expect(second.data.total).toBe(first.data.total);
    expect(second.data.issues[0]).not.toEqual(first.data.issues.at(-1));
    for (const [name, args] of [
      ['overview', {}],
      ['search', { query: 'aFunction', limit: 50 }],
      ['touches', { target: 'src', limit: 50, depth: 3 }],
    ] as const) {
      expect((await s.call(name, args)).text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    }
    await s.close();
  });
});

describe('the scan tool', () => {
  /** Stands in for the CLI: records what it was asked and does as told. */
  const FAKE = `import { writeFileSync } from 'node:fs';
writeFileSync(process.env.FAKE_LOG, JSON.stringify({ argv: process.argv.slice(2), pid: process.pid, noRespawn: process.env.LAY_NO_RESPAWN, threads: process.env.UV_THREADPOOL_SIZE }));
process.stderr.write('analyzing\\n');
if (process.env.FAKE_MODE === 'hang') setInterval(() => {}, 1000);
else if (process.env.FAKE_MODE === 'fail') { process.stderr.write('lay: it broke\\n'); process.exitCode = 1; }
else setTimeout(() => {
  process.stderr.write('saving\\n');
  process.stdout.write(JSON.stringify({ generatedAt: new Date().toISOString(), durationMs: 5, files: 1, symbols: 2, system: { file: '/x', nodes: 3, links: 4, issues: 0 } }));
}, 200);
`;
  const fake = (mode: string, argv: string[] = []) => {
    const cliPath = path.join(base, 'fake-cli.mjs');
    writeFileSync(cliPath, FAKE);
    const log = path.join(base, `fake-${mode}.json`);
    rmSync(log, { force: true });
    const session = start(argv, { cliPath, env: { ...process.env, FAKE_LOG: log, FAKE_MODE: mode } });
    const asked = async (): Promise<Json> => {
      for (;;) {
        try {
          return JSON.parse(readFileSync(log, 'utf8'));
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      }
    };
    return { ...session, asked };
  };
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const gone = async (pid: number): Promise<void> => {
    while (alive(pid)) await new Promise((resolve) => setTimeout(resolve, 20));
  };

  it('repeats the saved scope, never asks for project code, and reports progress', async () => {
    const s = fake('ok', ['--root', big, '--no-local-packs']);
    await s.init();
    const answer = await s.request('tools/call', { name: 'scan', arguments: { typecheck: 'off' }, _meta: { progressToken: 'p1' } });
    const data = JSON.parse(answer.result.content[0].text);
    expect(data).toMatchObject({ files: 1, symbols: 2, ageSeconds: 0, system: { nodes: 3, links: 4, issues: 0 } });
    expect(data.system.file).toBeUndefined();
    const { argv, noRespawn, threads } = await s.asked();
    expect(noRespawn).toBe('1');
    expect(threads).toBe('16');
    expect(argv[0]).toBe('scan');
    expect(path.resolve(argv[1])).toBe(path.resolve(big));
    expect(argv).toEqual(expect.arrayContaining(['--json', '--exclude=gen', '--typecheck=off', '--no-local-packs']));
    expect(argv).not.toContain('--local-packs');
    expect(argv.some((a: string) => a.startsWith('--out'))).toBe(false);
    const progress = s.messages.filter((m) => m.method === 'notifications/progress').map((m) => m.params);
    expect(progress.map((p) => p.progress)).toEqual([1, 2]);
    expect(progress[0]).toMatchObject({ progressToken: 'p1', message: 'analyzing' });
    await s.close();
  });

  it('does not scan the home folder or a drive', async () => {
    for (const root of [os.homedir(), path.parse(os.homedir()).root]) {
      const s = fake('ok', ['--root', root]);
      await s.init();
      const answer = await s.call('scan');
      expect(answer.isError, root).toBe(true);
      expect(answer.text).toContain('--root');
      await s.close();
    }
  });

  it('passes on why a scan failed', async () => {
    const s = fake('fail');
    await s.init();
    const answer = await s.call('scan');
    expect(answer).toMatchObject({ isError: true, text: 'lay scan failed: it broke' });
    await s.close();
  });

  it('runs one scan per project, stops it when cancelled, and keeps answering meanwhile', async () => {
    const s = fake('hang');
    await s.init();
    s.send({ jsonrpc: '2.0', id: 'slow', method: 'tools/call', params: { name: 'scan', arguments: {} } });
    const { pid } = await s.asked();
    expect((await s.call('scan')).text).toContain('already running');
    expect((await s.call('overview')).isError).toBe(false);
    s.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'slow' } });
    await gone(pid);
    await s.request('ping');
    expect(s.messages.some((m) => m.id === 'slow')).toBe(false);
    await s.close();
  });

  it('stops a running scan when the input ends', async () => {
    const s = fake('hang');
    await s.init();
    s.send({ jsonrpc: '2.0', id: 'slow', method: 'tools/call', params: { name: 'scan', arguments: {} } });
    const { pid } = await s.asked();
    expect(await s.close()).toBe(0);
    await gone(pid);
  });
});

describe('the project', () => {
  it.skipIf(!BUILT)('is not changed and none of its code runs, scan included', async () => {
    const before = snapshot(project);
    const s = start([], { cliPath: DIST_CLI });
    await s.init();
    for (const name of ['projects', 'overview', 'issues', 'live']) expect((await s.call(name)).isError).toBe(false);
    await s.call('search', { query: 'pay' });
    await s.call('connections', { from: 'website' });
    await s.call('touches', { target: 'website/src/checkout.ts' });
    const scan = await s.call('scan');
    expect(scan.isError, scan.text).toBe(false);
    expect(scan.data.files).toBeGreaterThan(0);
    // the next read sees the new scan
    expect((await s.call('overview')).data.scannedAt).toBe(scan.data.scannedAt);
    await s.close();
    expect(snapshot(project)).toEqual(before);
    expect(readdirSync(markers)).toEqual([]);
  });

  it.skipIf(!BUILT)('is served by the built CLI, with nothing but the protocol on stdout', async () => {
    const child = spawn(process.execPath, [DIST_CLI, 'mcp', '--root', project], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    const lines = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {} } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'overview', arguments: {} } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'live', arguments: {} } },
    ];
    // ending the input at once: what was asked is still answered
    child.stdin.end(lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
    const code = await new Promise((resolve) => child.on('close', resolve));
    expect(code).toBe(0);
    const replies = stdout.trimEnd().split('\n').map((line) => JSON.parse(line));
    expect(replies.map((r) => r.id).sort()).toEqual([1, 2, 3]);
    expect(replies.every((r) => r.result && !r.result.isError)).toBe(true);
    expect(readdirSync(markers)).toEqual([]);
  });
});
