import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Model } from '../src/model/types.js';
import { builtinPacks, definePack, orderPacks, runSystem } from '../src/system/index.js';
import { lightModel, runPackOnFixture } from '../src/system/testing.js';
import type { LayPack, PackContext, PackEmitter, SystemModel, SystemSnapshot } from '../src/system/types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.join(here, 'fixtures/system-generic/app');
const SERVER = 'apps/api/src/server.ts';

let model: Model;
beforeAll(async () => {
  model = await lightModel(app);
});

const pack = (name: string, extract: (emit: PackEmitter, ctx: PackContext) => void, more: Partial<LayPack> = {}): LayPack =>
  definePack({ name, detect: () => true, extract: (ctx, emit) => extract(emit, ctx), ...more });
const run = (packs: LayPack[], onProgress?: (m: string) => void) => runPackOnFixture(app, packs, { model, onProgress });
const site = (line: number, file = SERVER) => ({ file, line, col: 1, text: 'x' });
const node = (s: SystemModel, id: string) => s.nodes.find((n) => n.id === id);
const stable = (s: SystemModel) => JSON.stringify({ ...s, generatedAt: '', packs: s.packs.map((p) => ({ ...p, ms: 0 })) });

describe('light model', () => {
  it('has files and symbols with the analyzer ids, and no relations', () => {
    const ids = new Set(model.entities.map((e) => e.id));
    expect(ids.has(`file:${SERVER}`)).toBe(true);
    expect(ids.has(`sym:${SERVER}#addUser`)).toBe(true);
    expect(model.relations.filter((r) => r.kind !== 'contains')).toEqual([]);
  });
});

describe('merge', () => {
  it('keeps the first pack and its values, fills gaps, unions hosts and tags', async () => {
    const s = await run([
      pack('a', (emit) => {
        emit.node({ id: 'x:ext', kind: 'external', name: 'Stripe', attrs: { host: 'api.stripe.com', team: 'a' }, tags: ['one'] });
        emit.link({ kind: 'http', from: 'x:ext', to: 'x:ext', evidence: [site(2)], confidence: 'inferred' });
      }),
      pack('b', (emit) => {
        const id = emit.node({ id: 'x:ext', kind: 'external', name: 'other', file: SERVER, line: 3, attrs: { host: 'files.stripe.com', team: 'b', extra: 1 }, tags: ['two'] });
        expect(id).toBe('x:ext');
        emit.link({ kind: 'http', from: 'x:ext', to: 'x:ext', evidence: [site(1), site(2)] });
      }),
    ]);
    expect(s.nodes).toHaveLength(1);
    expect(s.nodes[0]).toMatchObject({ pack: 'a', name: 'Stripe', file: SERVER, line: 3, tags: ['one', 'two'] });
    expect(s.nodes[0].attrs).toEqual({ extra: 1, host: ['api.stripe.com', 'files.stripe.com'], team: 'a' });
    expect(s.links).toHaveLength(1);
    expect(s.links[0]).toMatchObject({ id: 'http|x:ext|x:ext', pack: 'a', confidence: 'declared' });
    expect(s.links[0].evidence.map((e) => e.line)).toEqual([1, 2]);
    expect(s.packs.map((p) => [p.name, p.nodes, p.links])).toEqual([
      ['a', 1, 1],
      ['b', 0, 0],
    ]);
  });

  it('defaults ids, drops dangling links, unknown parents and parent cycles', async () => {
    const logs: string[] = [];
    const s = await run(
      [
        pack('p', (emit) => {
          emit.node({ kind: 'service', key: 'a', name: 'a', parent: 'p:service:b' });
          emit.node({ kind: 'service', key: 'b', name: 'b', parent: 'p:service:a' });
          emit.node({ kind: 'service', key: 'c', name: 'c', parent: 'p:service:nope' });
          emit.link({ kind: 'connects', from: 'p:service:a', to: 'p:service:nope', evidence: [site(1)] });
          emit.link({ kind: 'connects', from: 'p:service:a', to: 'p:service:b', evidence: [] });
        }),
      ],
      (m) => logs.push(m),
    );
    expect(s.nodes.map((n) => [n.id, n.parent])).toEqual([
      ['p:service:a', undefined],
      ['p:service:b', 'p:service:a'],
      ['p:service:c', undefined],
    ]);
    expect(s.links).toEqual([]);
    expect(logs.join('\n')).toMatch(/left out 1 link with a missing end/);
    expect(logs.join('\n')).toMatch(/parent cycle/);
    expect(logs.join('\n')).toMatch(/dropped link without evidence/);
  });
});

describe('owner resolution', () => {
  it('prefers the innermost anchored symbol, then the file, then the package, then a fallback app', async () => {
    const s = await run([
      pack('owners', (emit) => {
        emit.node({ id: 'f:addUser', kind: 'function', name: 'addUser', entity: `sym:${SERVER}#addUser` });
        // datastores and externals never own code, even when anchored more closely
        emit.node({ id: 'db', kind: 'datastore', name: 'db', entity: `sym:${SERVER}#listUsers` });
        emit.node({ id: 'target', kind: 'external', name: 't' });
      }),
      pack('calls', (emit) => {
        emit.linkFromSite({ kind: 'http', to: 'target', site: site(13), evidence: [site(13)] });
        emit.linkFromSite({ kind: 'uses', to: 'target', site: site(9), evidence: [site(9)] });
        emit.issue({ kind: 'calls/bad', severity: 'warn', message: 'm', file: SERVER, line: 13, col: 1, text: 'x', target: 'y' });
        emit.issue({ kind: 'plain', severity: 'warn', message: 'm', file: SERVER, line: 9, col: 1, text: 'x', target: 'y' });
      }),
    ]);
    expect(s.links.map((l) => `${l.kind} ${l.from}`)).toEqual(['http f:addUser', 'uses code:app:apps/api']);
    expect(s.issues.map((i) => i.scope)).toEqual([`sym:${SERVER}#listUsers`, `sym:${SERVER}#addUser`]);
    expect(node(s, 'code:app:apps/api')).toMatchObject({ kind: 'app', name: '@fx/api', pack: 'code', tags: ['fallback'], file: 'apps/api/package.json' });
    expect(s.issues.map((i) => [i.id, i.node, i.pack])).toEqual([
      [`calls/plain|${SERVER}|y|0`, 'code:app:apps/api', 'calls'],
      [`calls/bad|${SERVER}|y|0`, 'f:addUser', 'calls'],
    ]);
  });

  it('a file anchor owns every site in the file', async () => {
    const s = await run([
      pack('p', (emit) => {
        emit.node({ id: 'whole', kind: 'app', name: 'w', entity: `file:${SERVER}` });
        emit.linkFromSite({ kind: 'uses', to: 'whole', site: site(21), evidence: [site(21)] });
      }),
    ]);
    expect(s.links.map((l) => `${l.from} -> ${l.to}`)).toEqual(['whole -> whole']);
  });
});

describe('cross-pack facts', () => {
  it('finalize sees every binding, endpoint and node, whatever the order', async () => {
    let seen: SystemSnapshot | undefined;
    const binds = pack('z-binds', (emit) => {
      const id = emit.node({ kind: 'datastore', key: 'db', name: 'db' });
      emit.bindEnv('SUPABASE_URL', id, site(5));
      emit.bindEnv('SUPABASE_URL', 'z-binds:datastore:other');
      emit.endpoint({ nodeId: id, method: 'post', path: '/x', baseEnv: ['API_URL'] });
    });
    const reads = pack('a-reads', () => {}, {
      finalize(_ctx, emit, system) {
        seen = system;
        const binding = system.envBindings.get('SUPABASE_URL')!;
        emit.node({ id: 'me', kind: 'app', name: 'me' });
        emit.link({ kind: 'connects', from: 'me', to: binding.nodeId, evidence: [binding.evidence!] });
      },
    });
    const s = await run([reads, binds]);
    expect(seen!.envBindings.get('SUPABASE_URL')).toEqual({ nodeId: 'z-binds:datastore:db', evidence: site(5) });
    expect(seen!.endpoints).toEqual([{ nodeId: 'z-binds:datastore:db', method: 'POST', path: '/x', baseEnv: ['API_URL'] }]);
    expect(seen!.node('z-binds:datastore:db')?.name).toBe('db');
    expect(s.links.map((l) => l.id)).toEqual(['connects|me|z-binds:datastore:db']);
  });
});

describe('ordering and isolation', () => {
  it('orders by "after" then name, ignores unknown names and breaks cycles', () => {
    const p = (name: string, after?: string[]) => ({ pack: pack(name, () => {}, after ? { after } : {}) });
    const names = (list: Array<{ pack: LayPack }>) => list.map((e) => e.pack.name);
    expect(names(orderPacks([p('c'), p('a', ['c', 'ghost']), p('b')]))).toEqual(['b', 'c', 'a']);
    const logs: string[] = [];
    expect(names(orderPacks([p('y', ['x']), p('x', ['y'])], (m) => logs.push(m)))).toEqual(['x', 'y']);
    expect(logs).toHaveLength(1);
  });

  it('a pack that throws contributes nothing and the others still run', async () => {
    const s = await run([
      pack('broken', (emit) => {
        emit.node({ id: 'half', kind: 'app', name: 'half' });
        emit.bindEnv('X', 'half');
        throw new Error(`boom at ${app}/apps/api`);
      }),
      pack('fine', (emit) => emit.node({ id: 'ok', kind: 'app', name: 'ok' })),
      definePack({
        name: 'bad-detect',
        detect: () => {
          throw new Error('nope');
        },
        extract() {},
      }),
      pack('invalid', (emit) => emit.node({ kind: 'app', name: '' })),
    ]);
    expect(s.nodes.map((n) => n.id)).toEqual(['ok']);
    const info = new Map(s.packs.map((p) => [p.name, p]));
    expect(info.get('broken')!.error).toBe('extract: boom at apps/api');
    expect(info.get('bad-detect')).toMatchObject({ applied: false, error: 'detect: nope' });
    expect(info.get('invalid')!.error).toMatch(/^extract: /);
    expect(info.get('fine')!.error).toBeUndefined();
  });

  it('gives the same output for the same input, in any pack order', async () => {
    const packs = [
      pack('b', (emit) => {
        for (const k of ['z', 'a', 'm']) emit.node({ kind: 'service', key: k, name: k, attrs: { z: 1, a: 2 } });
        emit.linkFromSite({ kind: 'uses', to: 'b:service:z', site: site(21), evidence: [site(21)] });
      }),
      pack('a', (emit) => emit.node({ kind: 'service', key: 'q', name: 'q' })),
    ];
    const one = await run(packs);
    const two = await run([...packs].reverse());
    expect(stable(one)).toBe(stable(two));
    expect(one.nodes.map((n) => n.id)).toEqual(['a:service:q', 'b:service:a', 'b:service:m', 'b:service:z', 'code:app:apps/api']);
    expect(Object.keys(one.nodes[1].attrs!)).toEqual(['a', 'z']);
    expect(one.styles.nodes.service.glyph).toBe('svc');
    expect(one.styles.links['depends-on']).toBeDefined();
  });
});

describe('context', () => {
  it('reads files, packages and static values', async () => {
    const out: Record<string, unknown> = {};
    await run([
      pack('probe', (_emit, ctx) => {
        out.sources = ctx.sourceFiles;
        out.glob = ctx.glob(['apps/*/package.json']);
        out.packages = ctx.packages.map((p) => [p.dir, p.name]);
        out.pkg = ctx.packageFor(SERVER)?.name;
        out.dep = [ctx.hasDependency('twenty-ui'), ctx.hasDependency(/^@supabase\//, 'apps/api'), ctx.hasDependency('react', 'apps/api')];
        out.entity = [ctx.entityAt(SERVER, 13), ctx.entityAt(SERVER, 4)];
        const sf = ctx.ast(SERVER)!;
        const envs: string[] = [];
        const callees: string[] = [];
        const statics: Array<string | undefined> = [];
        ctx.walk(sf, (n) => {
          if (ctx.ts.isCallExpression(n)) {
            const callee = ctx.calleeText(n);
            callees.push(callee);
            if (callee.endsWith('.from') && callee !== 'Array.from' && callee !== 'Buffer.from') statics.push(ctx.staticString(sf, n.arguments[0]));
          }
          const env = ctx.ts.isPropertyAccessExpression(n) ? ctx.envVarName(n) : undefined;
          if (env) envs.push(env);
        });
        out.envs = envs;
        out.callees = callees.slice(0, 3);
        out.statics = statics;
        out.outside = ctx.readText('../../../package.json');
      }),
    ]);
    expect(out.sources).toEqual([SERVER, 'apps/web/src/local.tsx', 'apps/web/src/page.tsx', 'apps/web/src/router.tsx', 'lay-packs/my-pack.mjs']);
    expect(out.glob).toEqual(['apps/api/package.json', 'apps/web/package.json']);
    expect(out.packages).toEqual([
      ['', 'fixture-app'],
      ['apps/api', '@fx/api'],
      ['apps/web', '@fx/web'],
    ]);
    expect(out.pkg).toBe('@fx/api');
    expect(out.dep).toEqual([true, true, false]);
    expect(out.entity).toEqual([`sym:${SERVER}#addUser`, `file:${SERVER}`]);
    expect(out.envs).toEqual(['SUPABASE_URL', 'SUPABASE_KEY']);
    expect((out.callees as string[])[0]).toBe('createClient');
    expect(out.statics).toEqual(['users', 'users', 'audit_log', undefined]);
    expect(out.outside).toBeUndefined();
  });
});

describe('builtin packs', () => {
  it('are discovered from packs/<name>/', async () => {
    const names = (await builtinPacks()).map((p) => p.name);
    expect(names).toContain('compose');
    expect(names).toEqual([...names].sort());
  });

  it('run through runSystem by default', async () => {
    const s = await runSystem({ root: app, model, only: ['compose'], localPacks: false });
    expect(s.packs.map((p) => [p.name, p.source, p.applied])).toEqual([['compose', 'builtin', false]]);
  });
});
