import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import mapPack from '../src/system/packs/map/index.js';
import { type MapTestReport, mapTestReport } from '../src/system/packs/map/report.js';
import { runPackOnFixture } from '../src/system/testing.js';
import { type LayPack, type SystemModel, definePack } from '../src/system/types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, 'fixtures', 'system-map');
const shop = path.join(fixtures, 'shop');

/** Line of the first line of a fixture file containing `needle`: expectations stay independent of the pack. */
function lineOf(dir: string, file: string, needle: string): number {
  const at = fs.readFileSync(path.join(dir, file), 'utf8').split(/\r?\n/).findIndex((l) => l.includes(needle));
  if (at < 0) throw new Error(`${needle} is not in ${file}`);
  return at + 1;
}
const at = (file: string, needle: string) => lineOf(shop, file, needle);

// ---------------------------------------------------------------------------------------------
// A stand-in for the framework packs: compose services, functions, routes, fetch calls, db calls
// ---------------------------------------------------------------------------------------------

const APP = 'twenty:app:shop-ops';
const fnId = (name: string) => `twenty:function:shop-ops/${name}`;
const INTAKE = fnId('intake-shippo');
const NOTIFY = fnId('notify-customer');
const CHARGE = fnId('charge-card');
const ENDPOINT = 'twenty:endpoint:POST /webhooks/shippo';
const SHIPMENT = 'twenty:object:shipment';
const SHIPPO = 'http:external:api.shippo.com';
const STRIPE = 'http:external:api.stripe.com';
const RESEND = 'http:external:api.resend.com';
const API = 'compose:service:api';
const POSTGRES = 'compose:datastore:postgres';
const REDIS = 'compose:datastore:redis';

const fakePlatform = definePack({
  name: 'fake',
  detect: () => true,
  extract(ctx, emit) {
    const { ts } = ctx;
    const compose = ctx.readYaml<{ services: Record<string, { image?: string; depends_on?: string[] }> }>('docker-compose.yml');
    const lines = (ctx.readText('docker-compose.yml') ?? '').split(/\r?\n/);
    const composeLine = (text: string) => lines.findIndex((l) => l.trim() === text) + 1;
    const composeId = (name: string) => `compose:${compose!.services[name].image ? 'datastore' : 'service'}:${name}`;
    for (const [name, service] of Object.entries(compose?.services ?? {})) {
      emit.node({ id: composeId(name), kind: service.image ? 'datastore' : 'service', name, file: 'docker-compose.yml', line: composeLine(`${name}:`) });
      for (const dep of service.depends_on ?? []) {
        emit.link({ kind: 'depends-on', from: composeId(name), to: composeId(dep), evidence: [ctx.evidenceAtLine('docker-compose.yml', composeLine(`- ${dep}`))] });
      }
    }

    const functions = new Map<string, string>();
    const external = (host: string) => emit.node({ id: `http:external:${host}`, kind: 'external', name: host, attrs: { host } });
    for (const file of ctx.sourceFiles) {
      const sf = ctx.ast(file)!;
      ctx.walk(sf, (node) => {
        if (ts.isVariableDeclaration(node) && node.initializer && ts.isCallExpression(node.initializer) && ctx.calleeText(node.initializer) === 'defineFunction') {
          const name = ctx.staticString(sf, node.initializer.arguments[0])!;
          emit.node({ id: APP, kind: 'app', name: 'shop-ops' });
          const line = ctx.evidenceAt(sf, node).line;
          const variable = node.name.getText(sf);
          functions.set(variable, emit.node({ id: fnId(name), kind: 'function', name, parent: APP, file, line, entity: `sym:${file}#${variable}` }));
        }
        if (!ts.isCallExpression(node)) return;
        const callee = ctx.calleeText(node);
        const site = ctx.evidenceAt(sf, node);
        if (callee === 'fetch') {
          const arg = node.arguments[0];
          const url = ts.isTemplateExpression(arg) ? arg.head.text : ctx.staticString(sf, arg)!;
          emit.linkFromSite({ kind: 'http', to: external(new URL(url).host), site, evidence: [site] });
        }
        const db = /^db\.(\w+)\.(create|findMany)$/.exec(callee);
        if (db) {
          const one = db[1].replace(/s$/, '');
          const object = emit.node({ id: `twenty:object:${one}`, kind: 'object', name: one, parent: APP, attrs: { namePlural: db[1] } });
          emit.linkFromSite({ kind: db[2] === 'create' ? 'writes' : 'reads', to: object, site, evidence: [site] });
        }
        if (callee === 'defineRoute') {
          const [method, route, handler, options] = node.arguments;
          const verb = ctx.staticString(sf, method)!;
          const url = ctx.staticString(sf, route)!;
          const endpoint = emit.node({ id: `twenty:endpoint:${verb} ${url}`, kind: 'endpoint', name: `${verb} ${url}`, parent: APP, file, line: site.line, attrs: { method: verb, path: url } });
          emit.link({ kind: 'triggers', from: endpoint, to: functions.get(handler.getText(sf))!, evidence: [site] });
          const from = ts.isObjectLiteralExpression(options) && ts.isPropertyAssignment(options.properties[0]) ? ctx.staticString(sf, options.properties[0].initializer)! : '';
          emit.link({ kind: 'webhook', from: external(from), to: endpoint, confidence: 'inferred', evidence: [site] });
        }
      });
    }
  },
});

const run = (dir: string, packs: LayPack[] = [fakePlatform, mapPack]) => runPackOnFixture(dir, packs, { dependencies: false });

const intended = (system: SystemModel) => system.links.filter((l) => l.attrs?.intended === true);
const mapIssues = (system: SystemModel) => system.issues.filter((i) => i.pack === 'map');
const node = (system: SystemModel, id: string) => system.nodes.find((n) => n.id === id);
const verdicts = (report: MapTestReport, file: string) => report.files.find((f) => f.file === file)!.assertions.map((a) => [a.line, a.status, a.label]);
const stable = (system: SystemModel) => JSON.stringify({ ...system, generatedAt: '', packs: system.packs.map((p) => ({ ...p, ms: 0 })) });

describe('user map on a project with compose, webhooks, functions and data', () => {
  let system: SystemModel;
  beforeAll(async () => {
    system = await run(shop);
  });

  it('runs without pack errors and leaves no probe links behind', () => {
    expect(system.packs.map((p) => [p.name, p.applied, p.error])).toEqual([
      ['fake', true, undefined],
      ['map', true, undefined],
    ]);
    expect(system.links.filter((l) => l.kind === 'map-directive')).toEqual([]);
    expect(system.nodes.filter((n) => n.id.startsWith('map:directive-site:'))).toEqual([]);
  });

  it('emits every declared link with its status, merging into the detected link when they are the same', () => {
    const rows = intended(system).map((l) => [l.kind, l.from, l.to, l.pack, l.attrs!.status, l.confidence]);
    const sorted = (list: unknown[][]) => [...list].sort((a, b) => (`${a[0]}|${a[1]}|${a[2]}` < `${b[0]}|${b[1]}|${b[2]}` ? -1 : 1));
    expect(sorted(rows)).toEqual(
      sorted([
        // lay.ts
        ['depends-on', API, POSTGRES, 'fake', 'confirmed', 'declared'],
        ['http', INTAKE, SHIPPO, 'fake', 'confirmed', 'declared'],
        ['webhook', SHIPPO, ENDPOINT, 'fake', 'confirmed', 'inferred'],
        ['reaches', INTAKE, SHIPMENT, 'map', 'confirmed', 'declared'],
        ['reaches', SHIPPO, SHIPMENT, 'map', 'confirmed', 'declared'],
        ['http', APP, RESEND, 'map', 'confirmed', 'inferred'],
        ['writes', CHARGE, POSTGRES, 'map', 'missing', 'declared'],
        ['reaches', API, STRIPE, 'map', 'missing', 'inferred'],
        ['reaches', 'map:service:billing', POSTGRES, 'map', 'missing', 'declared'],
        // other map files
        ['writes', APP, SHIPMENT, 'map', 'confirmed', 'declared'],
        ['connects', CHARGE, REDIS, 'map', 'missing', 'declared'],
        ['reaches', CHARGE, STRIPE, 'map', 'confirmed', 'inferred'],
        ['reaches', API, REDIS, 'map', 'confirmed', 'declared'],
        // @lay comments
        ['writes', INTAKE, SHIPMENT, 'fake', 'confirmed', 'declared'],
        ['reads', INTAKE, SHIPMENT, 'map', 'missing', 'declared'],
        ['http', NOTIFY, RESEND, 'fake', 'confirmed', 'declared'],
      ]),
    );
  });

  it('records the declaration site and the map attributes on the link', () => {
    const link = (id: string) => system.links.find((l) => l.id === id)!;
    const missing = link(`writes|${CHARGE}|${POSTGRES}`);
    expect(missing.evidence).toEqual([{ file: 'lay.ts', line: at('lay.ts', "kind: 'writes' }"), col: 5, text: "{ from: 'charge-card', to: 'postgres', kind: 'writes' }," }]);
    expect(missing.attrs).toEqual({ intended: true, status: 'missing' });

    expect(link(`http|${INTAKE}|${SHIPPO}`).attrs).toMatchObject({ intended: true, live: true, liveWithin: '1h', status: 'confirmed' });
    expect(link(`webhook|${SHIPPO}|${ENDPOINT}`).attrs).toMatchObject({ intended: true, live: true, liveMinCount: 3, liveWithin: '24h', status: 'confirmed' });
    expect(link(`reaches|${INTAKE}|${SHIPMENT}`).attrs).toEqual({ anyKind: true, intended: true, note: 'new rows', status: 'confirmed' });
    expect(link(`reaches|${API}|${STRIPE}`).attrs).toEqual({ anyKind: true, intended: true, optional: true, status: 'missing' });
    expect(link(`http|${NOTIFY}|${RESEND}`).attrs!.note).toBe('order updates');

    // merged: the code site and the declaration are both evidence
    expect(link(`http|${INTAKE}|${SHIPPO}`).evidence.map((e) => [e.file, e.line])).toEqual([
      ['lay.ts', at('lay.ts', "to: 'shippo', kind: 'http'")],
      ['src/jobs/intake.ts', at('src/jobs/intake.ts', 'await fetch(')],
    ]);
  });

  it('gives a comment directive to the node that owns the place, with the "@lay" text as evidence', () => {
    const reads = system.links.find((l) => l.id === `reads|${INTAKE}|${SHIPMENT}`)!;
    const line = at('src/jobs/intake.ts', '// @lay reads shipments');
    expect(reads.evidence).toEqual([{ file: 'src/jobs/intake.ts', line, col: 6, text: '// @lay reads shipments' }]);
    // the one above the declaration belongs to the function it documents, not to the file
    const writes = system.links.find((l) => l.id === `writes|${INTAKE}|${SHIPMENT}`)!;
    expect(writes.evidence.map((e) => e.text)).toContain('// @lay writes shipments');
    // a string that looks like a directive is not one
    expect(mapIssues(system).filter((i) => i.target.includes('nothing'))).toEqual([]);
  });

  it('reports exactly the broken, unknown, ambiguous, unreadable, misplaced and undeclared cases', () => {
    const rows = mapIssues(system).map((i) => [i.file, i.line, i.kind.replace('map/', ''), i.severity, i.target]);
    const dyn = 'maps/dynamic.lay.ts';
    const trimmed = (needle: string) => fs.readFileSync(path.join(shop, dyn), 'utf8').split(/\r?\n/)[at(dyn, needle) - 1].trim();
    expect(rows).toEqual([
      ['apps/mobile/app/lay.ts', 1, 'in-router-dir', 'error', 'apps/mobile/app/'],
      ['lay.ts', at('lay.ts', "kind: 'writes' }"), 'missing-link', 'error', 'charge-card -> postgres'],
      ['lay.ts', at('lay.ts', 'optional: true'), 'missing-link', 'info', 'api -> stripe'],
      ['lay.ts', at('lay.ts', "from: 'billing', to: 'postgres'"), 'unknown-node', 'error', 'billing'],
      ['lay.ts', at('lay.ts', "to: 'Strype'"), 'unknown-node', 'error', 'Strype'],
      ['lay.ts', at('lay.ts', "to: 'shipp' }"), 'ambiguous-ref', 'warn', 'shipp'],
      ['lay.ts', at('lay.ts', "name: 'billing', steps"), 'broken-flow', 'error', 'billing'],
      ['maps/allfail.lay.js', 1, 'empty-map', 'error', 'maps/allfail.lay.js'],
      ['maps/allfail.lay.js', 4, 'missing-link', 'error', 'charge-card -> redis'],
      [dyn, at(dyn, 'to: HOST'), 'unparsable', 'warn', trimmed('to: HOST')],
      [dyn, at(dyn, '...more()'), 'unparsable', 'warn', trimmed('...more()')],
      // the misspelt key, and the link it leaves without a "from"
      [dyn, at(dyn, 'form:'), 'unparsable', 'warn', trimmed('form:')],
      [dyn, at(dyn, 'form:'), 'unparsable', 'warn', trimmed('form:')],
      ['maps/empty.lay.ts', 1, 'empty-map', 'error', 'maps/empty.lay.ts'],
      ['src/jobs/charge.ts', at('src/jobs/charge.ts', '@lay emits'), 'unknown-node', 'error', 'audit-queue'],
      ['src/jobs/intake.ts', at('src/jobs/intake.ts', '@lay reads'), 'missing-link', 'error', 'reads shipments'],
      ['src/jobs/notify.ts', at('src/jobs/notify.ts', 'findMany'), 'undeclared-link', 'warn', `reads|${NOTIFY}|${SHIPMENT}`],
    ]);
  });

  it('explains each problem and attaches it to a node', () => {
    const find = (kind: string, target: string) => mapIssues(system).find((i) => i.kind === `map/${kind}` && i.target === target)!;
    expect(find('missing-link', 'charge-card -> postgres')).toMatchObject({
      message: 'Declared writes link charge-card -> postgres has no matching connection in code',
      node: 'map:file:lay.ts',
    });
    expect(find('unknown-node', 'billing').message).toBe('Unknown node "billing": nothing detected of kind service matches "billing-worker" or "billing"');
    expect(find('ambiguous-ref', 'shipp').message).toContain(`"shipp" matches several nodes: ${SHIPPO}, ${ENDPOINT}, ${INTAKE}.`);
    expect(find('broken-flow', 'billing').message).toBe('Flow "billing" is broken at step 2 -> 3 (Stripe -> shipments): no connection in code');
    expect(find('missing-link', 'reads shipments')).toMatchObject({
      message: 'Declared reads link intake-shippo -> shipments has no matching connection in code',
      node: INTAKE,
    });
    expect(find('undeclared-link', `reads|${NOTIFY}|${SHIPMENT}`)).toMatchObject({
      message: 'Detected reads link notify-customer -> shipment is not declared in the strict map maps/strict.lay.ts',
      node: NOTIFY,
    });
  });

  it('shows a node the map expects but the code does not have', () => {
    expect(node(system, 'map:service:billing')).toEqual({
      id: 'map:service:billing',
      kind: 'service',
      name: 'billing-worker',
      pack: 'map',
      file: 'lay.ts',
      line: at('lay.ts', "billing: { kind: 'service'"),
      attrs: { planned: true },
      tags: ['missing'],
    });
  });

  it('puts one config node with its results on every declaring file', () => {
    expect(system.nodes.filter((n) => n.id.startsWith('map:file:')).map((n) => [n.id, n.kind, n.entity, n.attrs!.assertions, n.attrs!.passed, n.attrs!.failed])).toEqual([
      ['map:file:apps/mobile/app/lay.ts', 'config', 'file:apps/mobile/app/lay.ts', 2, 1, 1],
      ['map:file:lay.ts', 'config', 'file:lay.ts', 13, 7, 5],
      ['map:file:maps/allfail.lay.js', 'config', 'file:maps/allfail.lay.js', 1, 0, 1],
      ['map:file:maps/dynamic.lay.ts', 'config', 'file:maps/dynamic.lay.ts', 4, 1, 3],
      ['map:file:maps/empty.lay.ts', 'config', 'file:maps/empty.lay.ts', 1, 0, 1],
      ['map:file:maps/strict.lay.ts', 'config', 'file:maps/strict.lay.ts', 1, 1, 0],
      ['map:file:src/jobs/charge.ts', 'config', 'file:src/jobs/charge.ts', 1, 0, 1],
      ['map:file:src/jobs/intake.ts', 'config', 'file:src/jobs/intake.ts', 2, 1, 1],
      ['map:file:src/jobs/notify.ts', 'config', 'file:src/jobs/notify.ts', 1, 1, 0],
    ]);
    expect(node(system, 'map:file:lay.ts')!.name).toBe('shop');
  });

  it('publishes live flows with resolved step ids for the live layer', () => {
    const flows = (node(system, 'map:file:lay.ts')!.attrs!.liveFlows as string[]).map((s) => JSON.parse(s));
    expect(flows).toEqual([
      { name: 'billing', file: 'lay.ts', line: at('lay.ts', "name: 'billing', steps"), steps: [CHARGE, STRIPE, SHIPMENT], within: '24h', correlate: true },
    ]);
  });

  it('mapTestReport lists every assertion per file with its verdict', () => {
    const report = mapTestReport(system);
    expect(report.noMapFiles).toBe(false);
    expect(report.files.map((f) => [f.file, f.passed, f.failed])).toEqual([
      ['apps/mobile/app/lay.ts', 1, 1],
      ['lay.ts', 7, 5],
      ['maps/allfail.lay.js', 0, 1],
      ['maps/dynamic.lay.ts', 1, 3],
      ['maps/empty.lay.ts', 0, 1],
      ['maps/strict.lay.ts', 1, 0],
      ['src/jobs/charge.ts', 0, 1],
      ['src/jobs/intake.ts', 1, 1],
      ['src/jobs/notify.ts', 1, 0],
    ]);
    expect([report.passed, report.failed]).toEqual([12, 13]);
    const line = (needle: string) => at('lay.ts', needle);
    expect(verdicts(report, 'lay.ts')).toEqual([
      [line("kind: 'depends-on'"), 'pass', 'api -> postgres (depends-on)'],
      [line("to: 'shippo', kind: 'http'"), 'pass', 'intake -> shippo (http)'],
      [line("kind: 'webhook'"), 'pass', 'shippo -> POST /webhooks/shippo (webhook)'],
      [line("note: 'new rows'"), 'pass', 'intake -> shipments'],
      [line("kind: 'reaches'"), 'pass', 'shippo -> shipments (reaches)'],
      [line("from: 'ops'"), 'pass', 'ops -> Resend (http)'],
      [line("kind: 'writes' }"), 'fail', 'charge-card -> postgres (writes)'],
      [line('optional: true'), 'skip', 'api -> stripe [optional]'],
      [line("from: 'billing', to: 'postgres'"), 'fail', 'billing -> postgres'],
      [line("to: 'Strype'"), 'fail', 'charge-card -> Strype'],
      [line("to: 'shipp' }"), 'fail', 'charge-card -> shipp'],
      [line("name: 'label'"), 'pass', 'flow "label": shippo -> POST /webhooks/shippo -> intake -> shipments'],
      [line("name: 'billing', steps"), 'fail', 'flow "billing": charge-card -> Stripe -> shipments'],
    ]);
    expect(verdicts(report, 'maps/empty.lay.ts')).toEqual([[1, 'fail', 'map']]);
    expect(verdicts(report, 'apps/mobile/app/lay.ts')).toEqual([
      [1, 'fail', 'location'],
      [4, 'pass', 'api -> redis'],
    ]);
  });

  it('says what a passing assertion was backed by', () => {
    const messages = mapTestReport(system).files.find((f) => f.file === 'lay.ts')!.assertions.map((a) => a.message!);
    const intake = at('src/jobs/intake.ts', 'await fetch(');
    expect(messages[1]).toBe(`found http intake-shippo -> api.shippo.com (src/jobs/intake.ts:${intake})`);
    expect(messages[2]).toContain('inferred');
    // "reaches" shows the whole route
    const route = at('src/routes.ts', "defineRoute('POST'");
    const write = at('src/jobs/intake.ts', 'db.shipments.create');
    expect(messages[4]).toBe(
      `found webhook api.shippo.com -> POST /webhooks/shippo (src/routes.ts:${route}, inferred), ` +
        `triggers POST /webhooks/shippo -> intake-shippo (src/routes.ts:${route}), ` +
        `writes intake-shippo -> shipment (src/jobs/intake.ts:${write})`,
    );
  });

  it('ignores a file that only happens to be called lay.ts', () => {
    expect(node(system, 'map:file:src/ui/lay.ts')).toBeUndefined();
  });

  it('gives the same model twice', async () => {
    expect(stable(await run(shop))).toBe(stable(system));
  });

  it('sees links that another pack adds in finalize, because it finalizes after the packs it names', async () => {
    const late = definePack({
      name: 'http',
      detect: () => true,
      extract: () => {},
      finalize(ctx, emit) {
        emit.link({ kind: 'connects', from: CHARGE, to: REDIS, evidence: [ctx.evidenceAtLine('src/jobs/charge.ts', 3)] });
      },
    });
    const report = mapTestReport(await run(shop, [fakePlatform, late, mapPack]));
    expect(report.files.find((f) => f.file === 'maps/allfail.lay.js')).toMatchObject({ passed: 1, failed: 0 });
  });
});

// ---------------------------------------------------------------------------------------------
// Other ways of writing a map, and how names are told apart
// ---------------------------------------------------------------------------------------------

const variants = path.join(fixtures, 'variants');
const HOOKS = 'http:external:hooks.example.com';

const fakeApps = definePack({
  name: 'fake',
  detect: () => true,
  extract(ctx, emit) {
    const site = ctx.evidenceAtLine('package.json', 2);
    emit.node({ id: HOOKS, kind: 'external', name: 'hooks.example.com', attrs: { host: 'hooks.example.com' } });
    for (const app of ['billing', 'crm']) {
      emit.node({ id: `x:app:${app}`, kind: 'app', name: app });
      emit.node({ id: `x:function:${app}/sync`, kind: 'function', name: 'sync', parent: `x:app:${app}` });
    }
    emit.link({ kind: 'http', from: 'x:function:billing/sync', to: HOOKS, evidence: [site] });
    // a compose base project and a variant of it declare the same two services
    for (const prefix of ['', 'docker-compose.dev.yml/']) {
      for (const [kind, name] of [['service', 'twenty-server'], ['datastore', 'redis']]) emit.node({ id: `compose:${kind}:${prefix}${name}`, kind, name });
    }
    emit.link({ kind: 'connects', from: 'compose:service:twenty-server', to: 'compose:datastore:redis', evidence: [site] });
  },
});

describe('map file variants', () => {
  let system: SystemModel;
  beforeAll(async () => {
    system = await run(variants, [fakeApps, mapPack]);
  });
  const report = () => mapTestReport(system);

  it('reads a plain default export, resolving compose names to the base project and refusing to guess elsewhere', () => {
    expect(system.packs.find((p) => p.name === 'map')!.error).toBeUndefined();
    expect(verdicts(report(), 'lay.mjs')).toEqual([
      [3, 'fail', 'sync -> Hooks'],
      [4, 'pass', 'billing -> Hooks'],
      [5, 'pass', 'twenty-server -> redis (connects)'],
    ]);
    expect(mapIssues(system).find((i) => i.file === 'lay.mjs')!.message).toContain('"sync" matches several nodes: x:function:billing/sync, x:function:crm/sync.');
  });

  it('tells equal names apart by their parent and rejects what checks nothing', () => {
    expect(verdicts(report(), 'namespace.lay.ts')).toEqual([
      [9, 'pass', 'billingSync -> Hooks (http)'],
      [10, 'fail', 'crmSync -> Hooks (http)'],
      [11, 'fail', 'billing -> billing'],
      [12, 'pass', 'billing -> Hooks (http)'],
      [12, 'warn', 'warning'], // the misspelled property on that line
      [14, 'fail', 'flow "short": billing'],
    ]);
    expect(mapIssues(system).filter((i) => i.file === 'namespace.lay.ts').map((i) => [i.line, i.kind])).toEqual([
      [10, 'map/missing-link'],
      [11, 'map/unparsable'],
      [12, 'map/unparsable'],
      [14, 'map/unparsable'],
    ]);
  });

  it('never counts an unreadable map as passing', () => {
    expect(report().files.find((f) => f.file === 'syntax.lay.ts')!.failed).toBeGreaterThan(0);
    expect(report().files.find((f) => f.file === 'imported.lay.ts')!.assertions.map((a) => [a.status, a.message])).toEqual([
      ['fail', 'defineMap() needs an object written in this file; nothing in it is checked'],
    ]);
  });

  it('reads JSX comments but not JSX text or strings', () => {
    expect(verdicts(report(), 'src/panel.tsx')).toEqual([[5, 'fail', '@lay http Hooks']]);
    // the component is in no node of the fake pack, so the site belongs to the package's own app node
    expect(system.links.find((l) => l.to === HOOKS && l.from.startsWith('code:app:'))!.attrs!.status).toBe('missing');
  });
});

// ---------------------------------------------------------------------------------------------
// No map at all
// ---------------------------------------------------------------------------------------------

describe('a project without a map', () => {
  it('does not apply, and counts as a failed test', async () => {
    const system = await run(path.join(fixtures, 'nomap'));
    expect(system.packs.find((p) => p.name === 'map')).toMatchObject({ applied: false, nodes: 0, links: 0 });
    expect(mapTestReport(system)).toEqual({ files: [], passed: 0, failed: 1, noMapFiles: true });
  });

  it('a crashed map pack counts as a failed test too', async () => {
    const broken = definePack({ ...mapPack, finalize: () => { throw new Error('boom'); } });
    const report = mapTestReport(await run(shop, [fakePlatform, broken]));
    expect(report.failed).toBe(1);
    expect(report.noMapFiles).toBe(false);
    expect(report.files).toEqual([{ file: '(map pack)', passed: 0, failed: 1, assertions: [{ line: 1, label: 'map pack', status: 'fail', message: 'finalize: boom' }] }]);
  });
});
