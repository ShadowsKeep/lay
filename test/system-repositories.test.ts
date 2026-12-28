/** A folder that holds several repositories: what one of them declares or serves is not the others'. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import env from '../src/system/packs/env/index.js';
import { workspaceCandidates } from '../src/system/packs/http/aliases.js';
import http from '../src/system/packs/http/index.js';
import { runPackOnFixture } from '../src/system/testing.js';
import { definePack, type LayPack, type PackContext, type SystemModel } from '../src/system/types.js';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function folder(files: Record<string, string>): string {
  const base = process.env.LAY_TEST_TMP ?? os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, 'lay-repositories-'));
  made.push(root);
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return root;
}

const pkg = (name: string) => JSON.stringify({ name });
/** A repository: with a ".git" folder, or with the file a worktree and a submodule have. */
const REPOSITORY = { folder: '.git/HEAD', file: '.git' } as const;
const git = (dir: string, kind: keyof typeof REPOSITORY = 'folder') => ({ [`${dir}/${REPOSITORY[kind]}`]: 'ref: refs/heads/main\n' });

describe('the repository of a file', () => {
  it('is the nearest folder above it with a ".git", else the scanned folder', async () => {
    const seen: Record<string, string> = {};
    const probe = definePack({
      name: 'probe',
      detect: () => true,
      extract(ctx) {
        for (const file of ['main.ts', 'shop/main.ts', 'shop/apps/web/src/main.ts', 'copy/src/main.ts', 'plain/src/main.ts']) seen[file] = ctx.repositoryFor(file);
      },
    });
    const root = folder({ 'main.ts': '', 'shop/main.ts': '', 'shop/apps/web/src/main.ts': '', 'copy/src/main.ts': '', 'plain/src/main.ts': '', ...git('shop'), ...git('copy', 'file') });
    const system = await runPackOnFixture(root, [probe]);
    expect(system.packs.find((p) => p.name === 'probe')!.error).toBeUndefined();
    expect(seen).toEqual({ 'main.ts': '', 'shop/main.ts': 'shop', 'shop/apps/web/src/main.ts': 'shop', 'copy/src/main.ts': 'copy', 'plain/src/main.ts': '' });
  });
});

/** Stands in for the packs that find routes: "METHOD /path" of each file. */
const serves = (routes: Record<string, string[]>): LayPack =>
  definePack({
    name: 'stub',
    detect: () => true,
    extract(_ctx, emit) {
      for (const [file, list] of Object.entries(routes)) {
        for (const route of list) {
          const [method, at] = route.split(' ');
          const nodeId = emit.node({ kind: 'endpoint', key: `${file} ${route}`, name: `${file} ${route}`, file, line: 1, attrs: { method, path: at } });
          emit.endpoint({ nodeId, method, path: at });
        }
      }
    },
  });
const nameOf = (system: SystemModel, id: string) => system.nodes.find((n) => n.id === id)!.name;
const calls = (system: SystemModel) => system.links.filter((l) => l.kind === 'http').flatMap((l) => l.evidence.map((e) => `${e.file}:${e.line} -> ${nameOf(system, l.to)}`)).sort();

const SITE = 'site/app/api/[...slug]/route.ts';
const FILES = {
  'site/package.json': pkg('site'),
  [SITE]: 'export const GET = 1;\n',
  'office/package.json': pkg('office'),
  'office/src/calls.ts': [
    "export const a = () => fetch('/api/people/1');",
    'export const b = () => fetch(`${process.env.CRM_URL}/api/3/contacts`);',
    "export const c = () => fetch('http://localhost:9000/api/jobs');",
    'export const d = () => fetch(`${process.env.SHOP_URL}/api/orders/latest`);',
    '',
  ].join('\n'),
  'shop/package.json': pkg('shop'),
  'shop/app/api/orders/latest/route.ts': 'export const GET = 1;\n',
};
const ROUTES = { [SITE]: ['GET /api/[...slug]'], 'shop/app/api/orders/latest/route.ts': ['GET /api/orders/latest'] };

describe('calls between repositories', () => {
  it("never lands in another repository's catch-all, which would fit every call", async () => {
    const root = folder({ ...FILES, ...git('site'), ...git('office'), ...git('shop', 'file') });
    const system = await runPackOnFixture(root, [http, serves(ROUTES)], { dependencies: false });
    expect(calls(system)).toEqual([
      'office/src/calls.ts:2 -> $CRM_URL',
      'office/src/calls.ts:3 -> localhost:9000',
      // written out, so it can be found in another repository
      'office/src/calls.ts:4 -> shop/app/api/orders/latest/route.ts GET /api/orders/latest',
    ]);
    // the catch-all may answer the first one after all: no warning
    expect(system.issues).toEqual([]);
  });

  it("still finds the catch-all of the caller's own repository, and one its address is known to be", async () => {
    const own = folder({ ...FILES });
    expect(calls(await runPackOnFixture(own, [http, serves(ROUTES)], { dependencies: false }))).toEqual([
      `office/src/calls.ts:1 -> ${SITE} GET /api/[...slug]`,
      `office/src/calls.ts:2 -> ${SITE} GET /api/[...slug]`,
      `office/src/calls.ts:3 -> ${SITE} GET /api/[...slug]`,
      'office/src/calls.ts:4 -> shop/app/api/orders/latest/route.ts GET /api/orders/latest',
    ]);
    const bound = definePack({
      name: 'bound',
      detect: () => true,
      extract(_ctx, emit) {
        const service = emit.node({ kind: 'service', key: 'site', name: 'site' });
        const nodeId = emit.node({ kind: 'endpoint', key: 'any', name: 'any', file: SITE, line: 1, parent: service });
        emit.endpoint({ nodeId, method: 'GET', path: '/api/[...slug]' });
        emit.bindEnv('CRM_URL', service);
      },
    });
    const known = folder({ ...FILES, ...git('site'), ...git('office'), ...git('shop') });
    expect(calls(await runPackOnFixture(known, [http, bound], { dependencies: false }))).toContain('office/src/calls.ts:2 -> any');
  });
});

/** A folder of repositories: each with a package.json, one file of calls, and the routes the stub serves for it. */
async function linked(repositories: Record<string, { calls?: string[]; routes?: string[] }>): Promise<string[]> {
  const files: Record<string, string> = {};
  const routes: Record<string, string[]> = {};
  for (const [name, repository] of Object.entries(repositories)) {
    Object.assign(files, git(name), { [`${name}/package.json`]: pkg(name) });
    if (repository.calls) files[`${name}/src/calls.ts`] = repository.calls.map((call, i) => `export const c${i} = (id: string) => ${call};\n`).join('');
    if (!repository.routes) continue;
    files[`${name}/src/server.ts`] = 'export const server = 1;\n';
    routes[`${name}/src/server.ts`] = repository.routes;
  }
  const system = await runPackOnFixture(folder(files), [http, serves(routes)], { dependencies: false });
  // "shop:1 -> stock GET /api/x" for a route, else the name of the outside node
  return calls(system).map((line) => line.replace('/src/calls.ts', '').replace('/src/server.ts', ''));
}

describe('an address that only a variable names', () => {
  const through = (variable: string, at: string, method = 'GET') => `fetch(\`\${process.env.${variable}}${at}\`, { method: '${method}' })`;
  const own = ['* /api/[...slug]'];

  it('is not another repository that serves no more than half of what is asked through it', async () => {
    expect(
      await linked({
        sync: { calls: [through('CATALOG_URL', '/api/v1/books'), through('CATALOG_URL', '/api/v1/shelves')] },
        stock: { routes: ['GET /api/v1/books'] },
      }),
    ).toEqual(['sync:1 -> $CATALOG_URL', 'sync:2 -> $CATALOG_URL']);
  });

  it('is the repository that serves most of it', async () => {
    expect(
      await linked({
        sync: { calls: [through('CATALOG_URL', '/api/v1/books'), through('CATALOG_URL', '/api/v1/shelves'), through('CATALOG_URL', '/api/v1/gone')] },
        stock: { routes: ['GET /api/v1/books', 'GET /api/v1/shelves'] },
      }),
    ).toEqual(['sync:1 -> stock GET /api/v1/books', 'sync:2 -> stock GET /api/v1/shelves', 'sync:3 -> $CATALOG_URL']);
  });

  it('is not outvoted by a call whose path is not known', async () => {
    expect(
      await linked({
        sync: { calls: [through('CATALOG_URL', '/api/v1/books'), through('CATALOG_URL', '/api/${id}')] },
        stock: { routes: ['GET /api/v1/books'] },
      }),
    ).toEqual(['sync:1 -> stock GET /api/v1/books', 'sync:2 -> $CATALOG_URL']);
  });

  it('is judged for each repository that uses the name', async () => {
    expect(
      await linked({
        till: { calls: [through('API_URL', '/api/orders')] },
        sync: { calls: [through('API_URL', '/api/orders'), through('API_URL', '/api/tables'), through('API_URL', '/api/chairs')] },
        stock: { routes: ['GET /api/orders'] },
      }),
    ).toEqual(['sync:1 -> $API_URL', 'sync:2 -> $API_URL', 'sync:3 -> $API_URL', 'till:1 -> stock GET /api/orders']);
  });

  it("is the caller's own app when most of what is asked is only its own", async () => {
    expect(
      await linked({
        shop: { calls: [through('SITE_URL', '/api/carts', 'POST'), through('SITE_URL', '/api/carts/mine'), through('SITE_URL', '/api/wines')], routes: own },
        stock: { routes: ['POST /api/carts'] },
      }),
    ).toEqual(['shop:1 -> shop * /api/[...slug]', 'shop:2 -> shop * /api/[...slug]', 'shop:3 -> shop * /api/[...slug]']);
  });

  it("is neither when the one path asked through it is the caller's own and another's as well", async () => {
    const shop = { calls: [through('SITE_URL', '/api/health')] };
    expect(await linked({ shop: { ...shop, routes: own }, stock: { routes: ['GET /api/health'] } })).toEqual(['shop:1 -> $SITE_URL']);
    expect(await linked({ shop: { ...shop, routes: ['GET /api/health'] }, stock: { routes: ['GET /api/health'] } })).toEqual(['shop:1 -> $SITE_URL']);
  });

  it('leaves only the call for that one path open, not one that ends in a value', async () => {
    const calls = [through('SITE_URL', '/api/health'), through('SITE_URL', '/api/carts/${id}')];
    const health = 'GET /api/health';
    const cart = 'GET /api/carts/[id]';
    expect(await linked({ shop: { calls, routes: [health, cart] }, stock: { routes: [health] } })).toEqual(['shop:1 -> $SITE_URL', 'shop:2 -> shop GET /api/carts/[id]']);
    expect(await linked({ shop: { calls, routes: [health] }, stock: { routes: [health, cart] } })).toEqual(['shop:1 -> $SITE_URL', 'shop:2 -> stock GET /api/carts/[id]']);
    expect(await linked({ shop: { calls, routes: own }, stock: { routes: [health] } })).toEqual(['shop:1 -> $SITE_URL', 'shop:2 -> shop * /api/[...slug]']);
  });

  it("is another repository when that serves several paths the caller's catch-all would also take", async () => {
    expect(
      await linked({
        shop: { calls: [through('STOCK_URL', '/api/v1/books'), through('STOCK_URL', '/api/v1/shelves')], routes: own },
        stock: { routes: ['GET /api/v1/books', 'GET /api/v1/shelves'] },
      }),
    ).toEqual(['shop:1 -> stock GET /api/v1/books', 'shop:2 -> stock GET /api/v1/shelves']);
  });
});

describe('a parameter of a route in another repository', () => {
  const routes = ['GET /api/orders/[id]', 'GET /api/carts/[id]/items'];

  it('does not take a word of a call that names no server', async () => {
    expect(
      await linked({
        kiosk: {
          calls: [
            "fetch(`${process.env.ORDERS_URL || 'https://orders.example.net'}/api/orders/latest`)",
            "fetch('/api/orders/latest')",
            // the word with something unknown glued to it, usually a query string
            'fetch(`/api/orders/latest${location.search}`)',
          ],
        },
        stock: { routes },
      }),
    ).toEqual(['kiosk:1 -> orders.example.net']);
  });

  it('still takes a value: one known only at run time, or a number', async () => {
    expect(
      await linked({
        kiosk: { calls: ['fetch(`${process.env.STOCK_URL}/api/carts/${id}/items`)', "fetch('/api/orders/42')", 'fetch(`/api/orders/item-${location.hash}`)'] },
        stock: { routes },
      }),
    ).toEqual(['kiosk:1 -> stock GET /api/carts/[id]/items', 'kiosk:2 -> stock GET /api/orders/[id]', 'kiosk:3 -> stock GET /api/orders/[id]']);
  });
});

describe('an address the settings name', () => {
  it('reaches the catch-all of another repository', async () => {
    const root = folder({ ...FILES, ...git('site'), ...git('office'), ...git('shop') });
    const config = { packOptions: { http: { apiEnv: ['CRM_URL'] } } };
    expect(calls(await runPackOnFixture(root, [http, serves(ROUTES)], { dependencies: false, config }))).toEqual([
      `office/src/calls.ts:2 -> ${SITE} GET /api/[...slug]`,
      'office/src/calls.ts:3 -> localhost:9000',
      // named by nobody, so it is no address of this folder
      'office/src/calls.ts:4 -> $SHOP_URL',
    ]);
  });
});

describe('two copies of one project', () => {
  it('each take a package from their own copy', async () => {
    const copy = (dir: string, host: string) => ({
      ...git(dir),
      [`${dir}/packages/links/package.json`]: pkg('@shop/links'),
      [`${dir}/packages/links/src/index.ts`]: `export const HOST = 'https://${host}';\n`,
      [`${dir}/app/package.json`]: pkg('app'),
      [`${dir}/app/src/main.ts`]: "import { HOST } from '@shop/links';\nexport const a = () => fetch(`${HOST}/prices`);\n",
    });
    // the third one has no copy of its own: any will do, the first by name
    const third = { ...git('third'), 'third/package.json': pkg('third'), 'third/main.ts': "import { HOST } from '@shop/links';\nexport const a = () => fetch(`${HOST}/prices`);\n" };
    const system = await runPackOnFixture(folder({ ...copy('one', 'one.example.net'), ...copy('two', 'two.example.net'), ...third }), [http], { dependencies: false });
    expect(system.links.filter((l) => l.kind === 'http').map((l) => `${l.evidence[0].file} -> ${l.to}`).sort()).toEqual([
      'one/app/src/main.ts -> http:external:one.example.net',
      'third/main.ts -> http:external:one.example.net',
      'two/app/src/main.ts -> http:external:two.example.net',
    ]);
  });
});

describe('the names of packages, in a pack that was copied into a project', () => {
  it('are still found by an older lay, which cannot tell the repository of a file', () => {
    const packages = ['one', 'two'].map((dir) => ({ dir: `${dir}/links`, name: '@shop/links', json: {} }));
    expect(workspaceCandidates({ packages } as unknown as PackContext, 'two/app/main.ts', '@shop/links')[0]).toBe('one/links/index');
  });
});

describe('variables of several repositories', () => {
  const uses = (system: SystemModel) => system.links.filter((l) => l.kind === 'uses').flatMap((l) => l.evidence.map((e) => `${e.file}:${e.line} -> ${l.to.replace('env:config:', '')}`)).sort();
  const FILES = {
    // no package.json: another language
    'rails/.env.example': 'DATABASE_URL=\n',
    'web/package.json': pkg('web'),
    'web/deploy/.env.example': 'QUEUE_URL=\n',
    'web/apps/admin/package.json': pkg('admin'),
    'web/apps/admin/.env.example': 'ADMIN_TOKEN=\n',
    'web/apps/site/package.json': pkg('site'),
    'web/apps/site/src/main.ts': 'export const v = [process.env.DATABASE_URL,\n  process.env.QUEUE_URL,\n  process.env.ADMIN_TOKEN,\n  process.env.SHARED_KEY];\n',
    'docker-compose.yml': 'services:\n  web:\n    image: web\n    environment:\n      SHARED_KEY: x\n',
  };

  it("are not taken from another repository, only from the caller's own and from the top of the folder", async () => {
    const root = folder({ ...FILES, ...git('rails'), ...git('web') });
    expect(uses(await runPackOnFixture(root, [env], { dependencies: false }))).toEqual([
      'web/apps/site/src/main.ts:2 -> web/deploy/.env.example',
      'web/apps/site/src/main.ts:4 -> docker-compose.yml',
    ]);
  });

  it('are found like in a scan of that repository alone', async () => {
    const root = folder({ ...FILES, ...git('rails'), ...git('web') });
    expect(uses(await runPackOnFixture(path.join(root, 'web'), [env], { dependencies: false }))).toEqual(['apps/site/src/main.ts:2 -> deploy/.env.example']);
  });
});

describe('an env example', () => {
  it('declares an optional variable that has a remark behind it', async () => {
    const root = folder({
      '.env.example': ['# REGION=eu-1            # or "auto"', '# ENDPOINT=               # leave out for the usual one', '# Set MODE=fast to go faster', '# NOTE=this is a sentence', ''].join('\n'),
      'main.ts': 'export const v = [process.env.REGION, process.env.ENDPOINT, process.env.MODE, process.env.NOTE];\n',
    });
    const system = await runPackOnFixture(root, [env], { dependencies: false });
    expect(system.nodes.find((n) => n.kind === 'config')!.attrs!.keys).toEqual(['ENDPOINT', 'REGION']);
    expect(system.issues.filter((i) => i.kind === 'env/undeclared').map((i) => i.message.split(' ')[0])).toEqual(['MODE', 'NOTE']);
  });
});
