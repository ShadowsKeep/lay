import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { SystemGraph } from '../src/live/graph.js';
import compose, { kindOfImage } from '../src/system/packs/compose/index.js';
import { envReferences, urlReferences } from '../src/system/packs/compose/references.js';
import { interpolate } from '../src/system/packs/compose/yaml.js';
import { runPackOnFixture } from '../src/system/testing.js';
import { definePack, type SystemModel, type SystemSnapshot } from '../src/system/types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, 'fixtures/system-generic/compose');

let system: SystemModel;
let bindings: SystemSnapshot['envBindings'];
beforeAll(async () => {
  const spy = definePack({
    name: 'spy',
    after: ['compose'],
    detect: () => true,
    extract() {},
    finalize(_ctx, _emit, snapshot) {
      bindings = snapshot.envBindings;
    },
  });
  system = await runPackOnFixture(root, [compose, spy]);
});

const short = (id: string) => id.replace(/^compose:(service|datastore|queue|system):/, '');
const links = (kind: string) => system.links.filter((l) => l.kind === kind).map((l) => `${short(l.from)} -> ${short(l.to)}`);
const node = (id: string) => system.nodes.find((n) => n.id === id)!;
const link = (from: string, to: string) => system.links.find((l) => l.kind === 'connects' && short(l.from) === from && short(l.to) === to)!;

describe('values', () => {
  it('applies the defaults a compose file states', () => {
    expect(interpolate('${A:-http://api:${P:-3000}}/x')).toBe('http://api:3000/x');
    expect(interpolate('postgres://${U}:$PASS@db')).toBe('postgres://${U}:${PASS}@db');
    expect(interpolate('cost $$5')).toBe('cost $5');
  });

  it('reads hosts from URLs and host:port pairs only', () => {
    expect(urlReferences('postgres://${U}:p@ss@db:5432/app')).toEqual([{ host: 'db', port: 5432, protocol: 'postgres' }]);
    expect(urlReferences('jdbc:postgresql://db/app')).toEqual([{ host: 'db', protocol: 'jdbc:postgresql' }]);
    expect(urlReferences('redis://a:1,redis://b:2').map((r) => r.host)).toEqual(['a', 'b']);
    const isService = (h: string) => h === 'db' || h === 'cache';
    expect(envReferences('MODE', 'cache', isService)).toEqual([]);
    expect(envReferences('CACHE_HOST', 'cache', isService)).toEqual([{ host: 'cache' }]);
    expect(envReferences('NODES', 'db:5432,cache:6379', isService)).toEqual([
      { host: 'db', port: 5432 },
      { host: 'cache', port: 6379 },
    ]);
  });

  it('classifies images', () => {
    expect(['postgres:17', 'docker.io/library/redis', 'bitnami/kafka:3', 'ghcr.io/org/api:1', 'mcr.microsoft.com/mssql/server:2022'].map(kindOfImage)).toEqual([
      'datastore',
      'datastore',
      'queue',
      'service',
      'datastore',
    ]);
  });
});

describe('compose projects', () => {
  it('makes a system per project and a node per service', () => {
    expect(system.packs[0]).toMatchObject({ name: 'compose', applied: true });
    expect(system.packs[0].error).toBeUndefined();
    expect(system.nodes.filter((n) => n.pack === 'compose').map((n) => [n.id, n.name])).toEqual([
      ['compose:datastore:cache', 'cache'],
      ['compose:datastore:db', 'db'],
      ['compose:queue:mq', 'mq'],
      ['compose:service:api', 'api'],
      ['compose:service:deploy/app.dokploy.yml/api-internal', 'api-internal'],
      ['compose:service:deploy/app.dokploy.yml/web', 'web'],
      ['compose:service:worker', 'worker'],
      ['compose:system:.', 'demo'],
      ['compose:system:deploy/app.dokploy.yml', 'deploy (app.dokploy)'],
    ]);
    expect(node('compose:system:.').attrs).toEqual({ files: ['docker-compose.override.yml', 'docker-compose.yml'] });
    expect(node('compose:service:api')).toMatchObject({ parent: 'compose:system:.', file: 'docker-compose.yml', line: 7 });
    expect(node('compose:service:api').attrs).toEqual({ build: 'services/api', package: '@fx/compose-api', ports: ['3000:3000', '9229:9229'] });
    expect(node('compose:service:worker').attrs).toEqual({ command: 'node worker.js --broker amqp://guest:guest@mq:5672', image: 'demo-worker:latest' });
  });

  it('anchors a service built from a package folder to that code', () => {
    expect(node('compose:service:api').entity).toBe('chunk:services/api/src');
  });

  it('records depends_on in list and map form, and flags an unknown one', () => {
    expect(links('depends-on')).toEqual(['api -> cache', 'api -> db', 'worker -> api']);
    expect(system.links.find((l) => l.kind === 'depends-on' && l.from === 'compose:service:worker')!.attrs).toEqual({ condition: 'service_healthy' });
    expect(system.issues.map((i) => [i.kind, i.severity, i.target, i.node, i.line])).toEqual([['compose/unknown-dependency', 'error', 'ghost', 'compose:service:api', 18]]);
  });

  it('connects services named in environment values and commands, with the line that says so', () => {
    expect(links('connects').sort()).toEqual([
      'api -> cache',
      'api -> db',
      'api -> worker',
      'deploy/app.dokploy.yml/web -> deploy/app.dokploy.yml/api-internal',
      'worker -> db',
      'worker -> mq',
      'worker -> api',
    ].sort());
    // merged through "<<": the evidence is the anchor's line, the host is the cache's hostname
    expect(link('api', 'cache').evidence).toEqual([{ file: 'docker-compose.yml', line: 4, col: 3, text: 'REDIS_URL: ${REDIS_URL:-redis://cache-host:6379}' }]);
    expect(link('api', 'cache').attrs).toEqual({ env: 'REDIS_URL', port: 6379, protocol: 'redis' });
    expect(link('worker', 'db').attrs).toEqual({ env: 'DB_HOST', port: 5432 });
    expect(link('worker', 'api').attrs).toEqual({ env: 'API_URL', port: 3000, protocol: 'http' });
    expect(link('worker', 'mq').attrs).toEqual({ port: 5672, protocol: 'amqp' });
    expect(link('api', 'worker').evidence[0].file).toBe('docker-compose.override.yml');
  });

  it('says which file could not be read, instead of leaving its services out without a word', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lay-compose-'));
    try {
      writeFileSync(path.join(dir, 'docker-compose.yml'), 'services:\n  web:\n    image: nginx\n  : [ half\n   way\n');
      const broken = await runPackOnFixture(dir, [compose]);
      expect(broken.nodes.filter((n) => n.pack === 'compose')).toEqual([]);
      expect(broken.issues).toMatchObject([{ kind: 'compose/unparsable', severity: 'error', file: 'docker-compose.yml', line: 5 }]);
      expect(broken.issues[0].message).toMatch(/^docker-compose\.yml could not be read, so its services are not on the map: /);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('knows a service by the package it is built from', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lay-compose-'));
    try {
      mkdirSync(path.join(dir, 'web'));
      writeFileSync(path.join(dir, 'web', 'package.json'), '{"name":"shop-website"}');
      writeFileSync(path.join(dir, 'docker-compose.yml'), 'services:\n  website:\n    build: ./web\n');
      const built = await runPackOnFixture(dir, [compose]);
      expect(built.nodes.find((n) => n.name === 'website')!.attrs).toEqual({ build: 'web', package: 'shop-website' });
      expect(new SystemGraph(built).resolveReporter('shop-website')).toEqual({ id: 'compose:service:website' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('binds env vars that point at one service', () => {
    expect(Array.from(bindings.keys())).toEqual(['API_URL', 'DATABASE_URL', 'DB_HOST', 'DEBUG_URL', 'REDIS_URL', 'SELF_URL', 'UPSTREAM']);
    expect(bindings.get('DATABASE_URL')).toMatchObject({ nodeId: 'compose:datastore:db', evidence: { line: 3 } });
    expect(bindings.get('REDIS_URL')!.nodeId).toBe('compose:datastore:cache');
    expect(bindings.get('UPSTREAM')!.nodeId).toBe('compose:service:deploy/app.dokploy.yml/api-internal');
    // a service's own URL is no connection but is still bound; hosts outside the project are neither
    expect(bindings.get('SELF_URL')!.nodeId).toBe('compose:service:api');
    expect(bindings.has('PUBLIC_URL')).toBe(false);
  });
});
