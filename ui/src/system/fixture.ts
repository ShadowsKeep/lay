/**
 * Hand-written SystemModels for the System view's tests (and the dev harness). Shaped like real pack
 * output: a Twenty runtime with an app, functions, an object, compose services, externals, and a user
 * map (pack "map", declared in lay.ts) whose intended links carry attrs.status.
 */
import type { Evidence, PackRunInfo, SystemIssue, SystemLink, SystemModel, SystemNode } from '../../../src/system/types';

export function ev(file: string, line: number, text: string, col = 1): Evidence {
  return { file, line, col, text };
}

export function link(
  kind: string,
  from: string,
  to: string,
  pack: string,
  evidence: Evidence[],
  extra: Partial<SystemLink> = {},
): SystemLink {
  return { id: `${kind}|${from}|${to}`, kind, from, to, pack, evidence, confidence: 'declared', ...extra };
}

export function pack(name: string, extra: Partial<PackRunInfo> = {}): PackRunInfo {
  return { name, source: 'builtin', applied: true, nodes: 0, links: 0, issues: 0, ...extra };
}

export function model(parts: Partial<SystemModel>): SystemModel {
  return {
    version: 1,
    generatedAt: '2026-12-12T00:00:00.000Z',
    root: 'C:/repo/acme',
    rootName: 'acme',
    packs: [],
    nodes: [],
    links: [],
    issues: [],
    styles: { nodes: {}, links: {} },
    ...parts,
  };
}

const RT = 'twenty:system:runtime';
const APP = 'twenty:app:acme-processes';
const F_INTAKE = 'twenty:function:acme-processes/intake-shippo';
const F_HOURLY = 'twenty:function:acme-processes/hourly-sync';
const OBJ = 'twenty:object:shipment';
const SRV = 'compose:service:twenty-server';
const WRK = 'compose:service:twenty-worker';
const PG = 'compose:datastore:postgres';
const SHIPPO = 'http:external:api.shippo.com';
const STRIPE = 'http:external:api.stripe.com';
const CRON = 'twenty:scheduler:hourly';

export const IDS = { RT, APP, F_INTAKE, F_HOURLY, OBJ, SRV, WRK, PG, SHIPPO, STRIPE, CRON };

/** A healthy-ish system with a user map: one confirmed and one missing intended link. */
export function twentyModel(): SystemModel {
  const nodes: SystemNode[] = [
    { id: RT, kind: 'system', name: 'Twenty runtime', pack: 'twenty' },
    { id: SRV, kind: 'service', name: 'twenty-server', pack: 'compose', parent: RT, file: 'docker-compose.yml', line: 3, attrs: { image: 'twentycrm/twenty:v0.40' } },
    { id: WRK, kind: 'service', name: 'twenty-worker', pack: 'compose', parent: RT, file: 'docker-compose.yml', line: 18, attrs: { image: 'twentycrm/twenty:v0.40' } },
    { id: PG, kind: 'datastore', name: 'postgres', pack: 'compose', file: 'docker-compose.yml', line: 30, attrs: { image: 'postgres:17' } },
    { id: APP, kind: 'app', name: 'acme-processes', pack: 'twenty', parent: SRV, file: 'packages/twenty-apps/acme/package.json', line: 1, entity: 'pkg:packages/twenty-apps/acme' },
    {
      id: F_INTAKE,
      kind: 'function',
      name: 'intake-shippo',
      pack: 'twenty',
      parent: APP,
      file: 'packages/twenty-apps/acme/src/functions/intake-shippo.ts',
      line: 4,
      entity: 'file:packages/twenty-apps/acme/src/functions/intake-shippo.ts',
      attrs: { method: 'post', path: '/acme/intake/shippo' },
    },
    {
      id: F_HOURLY,
      kind: 'function',
      name: 'hourly-sync',
      pack: 'twenty',
      parent: APP,
      file: 'packages/twenty-apps/acme/src/functions/hourly-sync.ts',
      line: 3,
      attrs: { schedule: '0 * * * *' },
    },
    { id: OBJ, kind: 'object', name: 'shipment', pack: 'twenty', parent: APP, file: 'packages/twenty-apps/acme/src/objects/shipment.ts', line: 2 },
    { id: CRON, kind: 'scheduler', name: 'hourly', pack: 'twenty', parent: RT, attrs: { schedule: '0 * * * *' } },
    { id: SHIPPO, kind: 'external', name: 'api.shippo.com', pack: 'http', attrs: { host: 'api.shippo.com' } },
    { id: STRIPE, kind: 'external', name: 'api.stripe.com', pack: 'http', attrs: { host: 'api.stripe.com' } },
  ];
  const links: SystemLink[] = [
    link('depends-on', SRV, PG, 'compose', [ev('docker-compose.yml', 12, '- postgres', 7)]),
    link('connects', WRK, PG, 'compose', [ev('docker-compose.yml', 24, 'PG_DATABASE_URL: postgres://twenty@postgres/default', 7)]),
    link('webhook', SHIPPO, F_INTAKE, 'twenty', [ev('packages/twenty-apps/acme/src/functions/intake-shippo.ts', 6, "path: '/acme/intake/shippo',", 5)], {
      confidence: 'inferred',
    }),
    link('http', F_INTAKE, SHIPPO, 'http', [ev('packages/twenty-apps/acme/src/functions/intake-shippo.ts', 21, "await fetch('https://api.shippo.com/shipments/' + id)", 9)]),
    link('writes', F_INTAKE, OBJ, 'twenty', [
      ev('packages/twenty-apps/acme/src/functions/intake-shippo.ts', 30, "await client.shipments.create({ data })", 9),
      ev('packages/twenty-apps/acme/src/functions/intake-shippo.ts', 41, "await client.shipments.update({ id, data })", 9),
    ]),
    link('triggers', CRON, F_HOURLY, 'twenty', [ev('packages/twenty-apps/acme/src/functions/hourly-sync.ts', 5, "cronPattern: '0 * * * *',", 5)]),
    link('reads', F_HOURLY, OBJ, 'twenty', [ev('packages/twenty-apps/acme/src/functions/hourly-sync.ts', 14, 'const rows = await client.shipments.findMany()', 22)]),
    // structural, parent -> child: must never be handed to ELK as an edge
    link('defines', APP, F_INTAKE, 'twenty', [ev('packages/twenty-apps/acme/src/index.ts', 8, 'functions: [intakeShippo, hourlySync],', 3)]),
    // user map (lay.ts): one confirmed, one missing
    link('connects', SRV, PG, 'map', [ev('lay.ts', 6, "link('twenty-server', 'postgres', 'connects'),", 3)], { attrs: { intended: true, status: 'confirmed' } }),
    link('http', APP, STRIPE, 'map', [ev('lay.ts', 7, "link('acme-processes', 'api.stripe.com', 'http'),", 3)], { attrs: { intended: true, status: 'missing' } }),
  ];
  const issues: SystemIssue[] = [
    {
      id: 'twenty/unknown-object|packages/twenty-apps/acme/src/functions/hourly-sync.ts|invoice|0',
      kind: 'twenty/unknown-object',
      pack: 'twenty',
      severity: 'error',
      message: "object 'invoice' is not defined by any app",
      file: 'packages/twenty-apps/acme/src/functions/hourly-sync.ts',
      line: 19,
      col: 9,
      text: 'await client.invoices.findMany()',
      node: F_HOURLY,
      target: 'invoice',
    },
    {
      id: 'env/undeclared|packages/twenty-apps/acme/src/functions/intake-shippo.ts|SHIPPO_TOKEN|0',
      kind: 'env/undeclared',
      pack: 'env',
      severity: 'warn',
      message: 'SHIPPO_TOKEN is read but never declared',
      file: 'packages/twenty-apps/acme/src/functions/intake-shippo.ts',
      line: 12,
      col: 17,
      text: 'const token = process.env.SHIPPO_TOKEN;',
      node: F_INTAKE,
      target: 'SHIPPO_TOKEN',
    },
  ];
  return model({
    packs: [
      pack('compose', { nodes: 3, links: 2, reason: 'docker-compose.yml' }),
      pack('twenty', { nodes: 6, links: 5, issues: 1, reason: 'twenty-sdk in packages/twenty-apps/acme' }),
      pack('http', { nodes: 2, links: 1 }),
      pack('env', { issues: 1 }),
      pack('map', { source: 'local', origin: 'lay.ts', links: 2, reason: 'lay.ts' }),
      pack('expo-router', { applied: false, reason: 'no expo-router dependency' }),
    ],
    nodes,
    links,
    issues,
    styles: {
      nodes: { function: { label: 'function', glyph: 'fn', color: '#c9a26b' } },
      links: { http: { label: 'http', color: '#c9a26b' } },
    },
  });
}

/** The user's map (lay.ts) applied and declared nodes, but no connections. */
export function mapWithoutConnections(): SystemModel {
  const base = twentyModel();
  return model({
    ...base,
    packs: base.packs.map((p) => (p.name === 'map' ? { ...p, links: 0, nodes: 2 } : p)),
    nodes: [
      ...base.nodes,
      { id: 'map:service:billing', kind: 'service', name: 'billing', pack: 'map', file: 'lay.ts', line: 3 },
      { id: 'map:datastore:ledger', kind: 'datastore', name: 'ledger', pack: 'map', file: 'lay.ts', line: 4 },
    ],
    links: base.links.filter((l) => l.pack !== 'map'),
  });
}

/** Packs found nodes but no links at all. */
export function noLinksModel(): SystemModel {
  const base = twentyModel();
  return model({ ...base, packs: base.packs.filter((p) => p.name !== 'map'), links: [] });
}

/** A larger model (> 60 leaves) to exercise default collapsing. */
export function bigModel(apps = 6, fnsPerApp = 14): SystemModel {
  const nodes: SystemNode[] = [{ id: 'x:system:rt', kind: 'system', name: 'runtime', pack: 'x' }];
  const links: SystemLink[] = [];
  for (let a = 0; a < apps; a++) {
    const app = `x:app:a${a}`;
    nodes.push({ id: app, kind: 'app', name: `app-${a}`, pack: 'x', parent: 'x:system:rt' });
    for (let f = 0; f < fnsPerApp; f++) {
      const fn = `x:function:a${a}/f${String(f).padStart(2, '0')}`;
      nodes.push({ id: fn, kind: 'function', name: `fn-${a}-${f}`, pack: 'x', parent: app });
      if (f > 0) links.push(link('http', fn, `x:function:a${a}/f${String(f - 1).padStart(2, '0')}`, 'x', [ev(`a${a}/f${f}.ts`, 3, 'call()')]));
    }
    if (a > 0) links.push(link('http', `x:function:a${a}/f00`, `x:function:a${a - 1}/f00`, 'x', [ev(`a${a}/f0.ts`, 9, 'fetch(prev)')]));
  }
  return model({ packs: [pack('x', { nodes: nodes.length, links: links.length })], nodes, links });
}
