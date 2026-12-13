/** The System layer wired into `lay` (commands, --config, exit codes) and the server. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type CliIO, type ServeSession, main, runServe } from '../src/cli.js';
import { startServer } from '../src/server/index.js';
import type { SystemModel, SystemNodeDetail } from '../src/system/types.js';

const TMP_BASE = process.env.LAY_TEST_TMP || os.tmpdir();
let tmp: string;
let shop: string;

function write(dir: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(dir, ...rel.split('/'));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

const COMPOSE = `services:
  api:
    build: ./api
    depends_on: [db]
  db:
    image: postgres:16
`;

const MAP = (to: string) => `import { defineMap } from 'lay-map';
export default defineMap({
  links: [
    { from: 'api', to: 'db', kind: 'depends-on' },
    { from: 'api', to: '${to}', kind: 'http' },
  ],
});
`;

const SHOP = {
  'package.json': JSON.stringify({ name: 'shop', devDependencies: { 'lay-map': '*' } }),
  'docker-compose.yml': COMPOSE,
  'api/package.json': '{"name":"shop-api"}',
  'api/src/billing.ts': "export async function charge(): Promise<void> {\n  await fetch('https://api.stripe.com/v1/charges', { method: 'POST' });\n}\n",
  'lay.ts': MAP('Shippo'),
};

async function run(argv: string[], cwd = tmp): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const io: Partial<CliIO> = { stdout: (t) => (out += t), stderr: (t) => (err += t), cwd };
  const code = await main(argv, io);
  return { code, out, err };
}

async function until<T>(what: string, probe: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const getJson = async <T>(url: string): Promise<{ status: number; body: T }> => {
  const res = await fetch(url);
  return { status: res.status, body: (await res.json()) as T };
};

beforeAll(() => {
  tmp = mkdtempSync(path.join(TMP_BASE, 'lay sys '));
  shop = path.join(tmp, 'shop');
  write(shop, SHOP);
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

describe('lay system / packs / test', () => {
  it('system --json prints the model and writes system.json to --out only', async () => {
    const out = path.join(tmp, 'out');
    const r = await run(['system', 'shop', '--out', out, '--json']);
    expect(r.code, r.err).toBe(0);
    const system = JSON.parse(r.out) as SystemModel;
    expect(system.nodes.map((n) => n.name)).toEqual(expect.arrayContaining(['api', 'db']));
    expect(system.links.some((l) => l.kind === 'depends-on')).toBe(true);
    expect(system.links.some((l) => l.kind === 'http' && l.from === 'compose:service:api' && l.to === 'http:external:stripe')).toBe(true);
    expect((JSON.parse(readFileSync(path.join(out, 'system.json'), 'utf8')) as SystemModel).links).toEqual(system.links);
    expect(existsSync(path.join(shop, '.lay'))).toBe(false);

    const text = await run(['system', 'shop', '--out', out]);
    expect(text.out).toMatch(/^system · shop · \d+ nodes · \d+ links · \d+ issues\n/);
    expect(text.out).toMatch(/wrote .*system\.json\n$/);
  });

  it('packs lists what applies and why', async () => {
    const r = await run(['packs', 'shop']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/^pack\s+source\s+applied\s+nodes\s+links\s+issues\s+why\n/);
    expect(r.out).toMatch(/^compose\s+builtin\s+yes/m);
    expect(r.out).toMatch(/^twenty\s+builtin\s+no/m);
  });

  it('test exits 1 on a failing assertion, 0 when all pass, 1 without a map and 2 when it cannot run', async () => {
    const failing = await run(['test', 'shop']);
    expect(failing.code, failing.err).toBe(1);
    expect(failing.out).toMatch(/✓ 4 {2}api/);
    expect(failing.out).toMatch(/✗ 5 {2}api/);
    expect(failing.out).toMatch(/1 passed · 1 failed\n$/);

    const fixed = path.join(tmp, 'fixed');
    write(fixed, { ...SHOP, 'lay.ts': MAP('api.stripe.com') });
    const passing = await run(['test', 'fixed']);
    expect(passing.code, passing.out + passing.err).toBe(0);
    expect(passing.out).toMatch(/2 passed · 0 failed\n$/);

    const json = await run(['test', 'fixed', '--json']);
    expect(JSON.parse(json.out)).toMatchObject({ passed: 2, failed: 0, noMapFiles: false });

    const none = path.join(tmp, 'no map');
    write(none, { 'package.json': '{"name":"x"}', 'a.ts': 'export const a = 1;\n' });
    const noMap = await run(['test', 'no map']);
    expect(noMap.code).toBe(1);
    expect(noMap.out).toMatch(/nothing was tested/);

    for (const args of [['test', 'does-not-exist'], ['test', 'shop', '--bogus'], ['test', 'shop', '--config', 'missing.json'], ['system', 'does-not-exist'], ['packs', 'a', 'b']]) {
      const r = await run(args);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.out).toBe('');
      expect(r.err).toMatch(/^lay: /);
    }
    const disabled = path.join(tmp, 'disabled');
    write(disabled, { ...SHOP, 'lay.config.json': '{"disable":["map"]}' });
    expect((await run(['test', 'disabled'])).code).toBe(2);
  });

  it('check exits 2 when it cannot run', async () => {
    for (const args of [['check', 'does-not-exist'], ['check', 'shop', '--config', 'missing.json'], ['check', 'shop', '--bogus']]) {
      const r = await run(args);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.out).toBe('');
    }
  });

  it('--config from outside the root scopes both the code model and the System layer', async () => {
    const multi = path.join(tmp, 'multi');
    write(multi, {
      'apps/a/package.json': '{"name":"a"}',
      'apps/a/src/a.ts': "export const a = () => fetch('https://a.example.com/x');\n",
      'apps/b/package.json': '{"name":"b"}',
      'apps/b/src/b.ts': "export const b = () => fetch('https://b.example.com/x');\n",
      'deploy/docker-compose.yml': COMPOSE,
    });
    write(tmp, { 'cfg/only-a.json': JSON.stringify({ include: ['apps/a'], packInclude: ['deploy'] }) });
    const out = path.join(tmp, 'multi-out');
    const scan = await run(['scan', 'multi', '--config', 'cfg/only-a.json', '--out', out, '--json']);
    expect(scan.code, scan.err).toBe(0);
    expect((JSON.parse(scan.out) as { files: number }).files).toBe(1);
    const system = JSON.parse(readFileSync(path.join(out, 'system.json'), 'utf8')) as SystemModel;
    const names = system.nodes.map((n) => n.name);
    expect(names).toContain('a.example.com');
    expect(names).not.toContain('b.example.com');
    expect(names).toContain('db'); // packInclude: readable by packs, not part of the code model
  });
});

describe('server', () => {
  let session: ServeSession;
  let watched: string;

  beforeAll(async () => {
    watched = path.join(tmp, 'watched');
    write(watched, SHOP);
    session = await runServe({ root: watched, outDir: path.join(tmp, 'watched-out'), uiDir: path.join(tmp, 'no-ui'), port: 0, watch: true, debounceMs: 40, log: () => undefined });
  });

  afterAll(async () => {
    await session.stop();
  });

  it('serves the System model and node detail', async () => {
    const { status, body } = await getJson<SystemModel>(session.url + '/api/system');
    expect(status).toBe(200);
    const api = body.nodes.find((n) => n.name === 'api')!;
    const detail = await getJson<SystemNodeDetail>(`${session.url}/api/system/node?id=${encodeURIComponent(api.id)}`);
    expect(detail.status).toBe(200);
    expect(detail.body.node.id).toBe(api.id);
    expect(detail.body.outgoing.some((o) => o.link.kind === 'depends-on' && o.other.name === 'db')).toBe(true);
    expect(detail.body.ancestors.map((n) => n.id)).toEqual(api.parent ? [api.parent] : []);
    expect((await getJson(session.url + '/api/system/node?id=nope')).status).toBe(404);
    expect((await getJson(session.url + '/api/system/node')).status).toBe(400);
    expect(existsSync(path.join(tmp, 'watched-out', 'system.json'))).toBe(true);
  });

  it('updates when a file only packs read changes, and when code changes', async () => {
    const before = session.revision();
    writeFileSync(path.join(watched, 'docker-compose.yml'), COMPOSE + '  cache:\n    image: redis:7\n');
    await until('the compose edit', async () => {
      const { body } = await getJson<SystemModel>(session.url + '/api/system');
      return body.nodes.some((n) => n.name === 'cache') ? true : undefined;
    });
    expect(session.revision()).toBeGreaterThan(before);

    const revision = session.revision();
    writeFileSync(path.join(watched, 'api', 'src', 'billing.ts'), "export async function ship(): Promise<void> {\n  await fetch('https://api.goshippo.com/shipments', { method: 'POST' });\n}\n");
    await until('the new revision', async () => (session.revision() > revision ? true : undefined));
    // the UI fetches once when the revision changes: that one answer must already hold the new scan
    const { body } = await getJson<SystemModel>(session.url + '/api/system');
    expect(body.links.map((l) => l.to)).toContain('http:external:shippo');
    await session.idle();
  });

  it('answers 404 without a System model', async () => {
    const server = await startServer({ root: shop, uiDir: path.join(tmp, 'no-ui'), port: 0, getIndex: () => { throw new Error('unused'); } });
    try {
      const r = await getJson<{ error: string }>(server.url + '/api/system');
      expect(r.status).toBe(404);
      expect(r.body.error).toMatch(/no System model/);
    } finally {
      await server.close();
    }
  });
});
