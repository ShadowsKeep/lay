import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { recordVerb, urlPath } from '../src/system/packs/twenty/data.js';
import twenty from '../src/system/packs/twenty/index.js';
import { guessSingular } from '../src/system/packs/twenty/names.js';
import { servicesInPath } from '../src/system/packs/twenty/webhooks.js';
import { runPackOnFixture } from '../src/system/testing.js';
import { type LayPack, type SystemModel, type SystemSnapshot, definePack } from '../src/system/types.js';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/system-twenty');
const WORKSPACE = path.join(fixtures, 'workspace');
const MONOREPO = path.join(fixtures, 'monorepo');

const run = (root: string, extra: LayPack[] = [], config?: { exclude: string[] }) => runPackOnFixture(root, [twenty, ...extra], config ? { config } : {});

/** "function:acme-shipping/orphan": ids without the pack prefix. */
const short = (id: string) => id.replace(/^twenty:/, '');
const own = (system: SystemModel) => system.links.filter((l) => l.pack === 'twenty');
const linkLine = (l: SystemModel['links'][number]) => `${l.kind} ${short(l.from)} -> ${short(l.to)}${l.confidence === 'inferred' ? ' ?' : ''}`;
const evidenceOf = (system: SystemModel, line: string) => {
  const link = system.links.find((l) => linkLine(l) === line);
  expect(link, line).toBeDefined();
  return link!.evidence.map((e) => `${e.file}:${e.line}:${e.col} ${e.text}`);
};
const node = (system: SystemModel, id: string) => system.nodes.find((n) => n.id === id);
const comparable = (s: SystemModel) => JSON.stringify({ ...s, generatedAt: '', packs: s.packs.map((p) => ({ ...p, ms: 0 })) });

const SHIPPING = 'apps/shipping/src';
const PROCESSES = 'apps/processes/src';

describe('twenty pack on a workspace with three SDK generations', () => {
  let system: SystemModel;
  let snapshot: SystemSnapshot;

  beforeAll(async () => {
    const spy = definePack({
      name: 'zz-spy',
      after: ['twenty'],
      detect: () => true,
      extract: () => {},
      finalize: (_ctx, _emit, s) => {
        snapshot = s;
      },
    });
    system = await run(WORKSPACE, [spy]);
  });

  it('applies and runs without errors', () => {
    const info = system.packs.find((p) => p.name === 'twenty')!;
    expect(info.error).toBeUndefined();
    expect(info.applied).toBe(true);
    expect(info.reason).toBe('twenty-sdk or twenty-client-sdk used by apps/legacy, apps/processes, apps/shipping');
  });

  it('emits exactly these nodes', () => {
    expect(system.nodes.filter((n) => n.id.startsWith('twenty:')).map((n) => short(n.id))).toEqual([
      'app:acme-postcards',
      'app:acme-processes',
      'app:acme-shipping',
      'component:acme-shipping/shipping-panel',
      'endpoint:acme-postcards/GET /s/post-card/create',
      'endpoint:acme-processes/POST /s/acme/intake/shopify',
      'endpoint:acme-processes/POST /s/acme/intake/website',
      'endpoint:acme-processes/POST /s/shippo/webhook',
      'endpoint:acme-shipping/GET /s/shipping/status',
      'endpoint:acme-shipping/POST /s/billing/events',
      'endpoint:acme-shipping/POST /s/shippo/webhook',
      'endpoint:acme-shipping/POST /s/stripe-draft',
      'function:acme-postcards/create-post-card',
      'function:acme-processes/intake-shopify',
      'function:acme-processes/intake-website',
      'function:acme-processes/legacy-shippo',
      'function:acme-processes/sync',
      'function:acme-shipping/billing-events',
      'function:acme-shipping/label-on-parcel',
      'function:acme-shipping/nightly-sweep',
      'function:acme-shipping/orphan',
      'function:acme-shipping/parcel-webhook',
      'function:acme-shipping/setup',
      'function:acme-shipping/shipping-status',
      'function:acme-shipping/stripe-draft',
      'object:gadget',
      'object:invoice',
      'object:noteTarget',
      'object:opportunity',
      'object:parcel',
      'object:person',
      'object:postCard',
      'object:shippingLabel',
      'object:task',
      'scheduler:cron',
      'system:data',
      'system:runtime',
    ]);
    // the third parties: Shippo already exists because the http pack saw its API being called
    expect(system.nodes.filter((n) => n.kind === 'external').map((n) => `${n.id} ${n.pack}`)).toEqual([
      'http:external:shippo http',
      'http:external:shopify twenty',
      'http:external:stripe twenty',
    ]);
  });

  it('uses only node and link kinds that have a style', () => {
    expect(system.nodes.filter((n) => !system.styles.nodes[n.kind]).map((n) => n.id)).toEqual([]);
    expect(system.links.filter((l) => !system.styles.links[l.kind]).map((l) => l.kind)).toEqual([]);
  });

  it('describes apps, functions, endpoints, objects and components', () => {
    expect(node(system, 'twenty:app:acme-shipping')).toMatchObject({
      kind: 'app',
      name: 'Acme Shipping',
      parent: 'twenty:system:runtime',
      file: `${SHIPPING}/application-config.ts`,
      line: 5,
      entity: 'package:apps/shipping',
      attrs: { displayName: 'Acme Shipping', universalIdentifier: '11111111-1111-4111-8111-111111111111', variables: ['CARRIER_TOKEN'], package: 'acme-shipping' },
    });
    expect(node(system, 'twenty:app:acme-postcards')).toMatchObject({ name: 'Postcards', attrs: { universalIdentifier: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } });
    expect(node(system, 'twenty:function:acme-shipping/parcel-webhook')).toMatchObject({
      parent: 'twenty:app:acme-shipping',
      entity: `file:${SHIPPING}/logic-functions/parcel-webhook.ts`,
      line: 19,
      attrs: { timeoutSeconds: 30, triggers: ['route'], universalIdentifier: '33333333-3333-4333-8333-333333333333' },
    });
    expect(node(system, 'twenty:function:acme-processes/sync')!.attrs).toEqual({ triggers: ['cron', 'databaseEvent'] });
    expect(node(system, 'twenty:function:acme-shipping/setup')!.attrs).toEqual({ triggers: ['postInstall'] });
    expect(node(system, 'twenty:endpoint:acme-shipping/POST /s/billing/events')).toMatchObject({
      kind: 'endpoint',
      parent: 'twenty:app:acme-shipping',
      attrs: { method: 'POST', path: '/billing/events', servedPath: '/s/billing/events', auth: false, forwardedHeaders: ['stripe-signature'] },
    });
    expect(node(system, 'twenty:object:parcel')).toMatchObject({
      parent: 'twenty:system:data',
      file: `${SHIPPING}/objects/parcel.ts`,
      attrs: { namePlural: 'parcels', standard: false, label: 'Parcel' },
    });
    expect(node(system, 'twenty:object:person')).toMatchObject({ tags: ['standard'], attrs: { namePlural: 'people', standard: true } });
    expect(node(system, 'twenty:object:invoice')!.tags).toEqual(['undeclared']);
    expect(node(system, 'twenty:component:acme-shipping/shipping-panel')).toMatchObject({
      kind: 'component',
      entity: `file:${SHIPPING}/front-components/panel.tsx`,
      attrs: { commands: ['Shipping'] },
    });
  });

  it('links exactly these', () => {
    expect(own(system).map(linkLine)).toEqual([
      'contains system:runtime -> compose:service:twenty-server',
      'contains system:runtime -> compose:service:twenty-worker',
      'defines app:acme-postcards -> object:postCard',
      'defines app:acme-processes -> object:gadget',
      'defines app:acme-shipping -> object:parcel',
      'extends app:acme-processes -> object:opportunity',
      'extends app:acme-shipping -> object:person',
      'http component:acme-shipping/shipping-panel -> endpoint:acme-shipping/GET /s/shipping/status',
      // calls made inside the shared REST client helper, credited to the functions that use it
      // data access in src/lib belongs to the app, not to the functions that call it
      'reads app:acme-processes -> object:person',
      'reads function:acme-processes/intake-shopify -> object:person',
      'reads function:acme-processes/sync -> object:gadget',
      'reads function:acme-shipping/nightly-sweep -> object:person',
      'reads function:acme-shipping/parcel-webhook -> object:parcel',
      'reads function:acme-shipping/shipping-status -> object:parcel',
      'triggers app:acme-shipping -> function:acme-shipping/setup',
      'triggers object:invoice -> function:acme-processes/sync',
      'triggers object:opportunity -> function:acme-processes/sync',
      'triggers object:parcel -> function:acme-shipping/label-on-parcel',
      'triggers scheduler:cron -> function:acme-postcards/create-post-card',
      'triggers scheduler:cron -> function:acme-processes/sync',
      'triggers scheduler:cron -> function:acme-shipping/nightly-sweep',
      'webhook http:external:shippo -> endpoint:acme-processes/POST /s/shippo/webhook ?',
      'webhook http:external:shippo -> endpoint:acme-shipping/POST /s/shippo/webhook ?',
      'webhook http:external:shopify -> endpoint:acme-processes/POST /s/acme/intake/shopify ?',
      'webhook http:external:stripe -> endpoint:acme-shipping/POST /s/billing/events ?',
      'webhook endpoint:acme-postcards/GET /s/post-card/create -> function:acme-postcards/create-post-card',
      'webhook endpoint:acme-processes/POST /s/acme/intake/shopify -> function:acme-processes/intake-shopify',
      'webhook endpoint:acme-processes/POST /s/acme/intake/website -> function:acme-processes/intake-website',
      'webhook endpoint:acme-processes/POST /s/shippo/webhook -> function:acme-processes/legacy-shippo',
      'webhook endpoint:acme-shipping/GET /s/shipping/status -> function:acme-shipping/shipping-status',
      'webhook endpoint:acme-shipping/POST /s/billing/events -> function:acme-shipping/billing-events',
      'webhook endpoint:acme-shipping/POST /s/shippo/webhook -> function:acme-shipping/parcel-webhook',
      'webhook endpoint:acme-shipping/POST /s/stripe-draft -> function:acme-shipping/stripe-draft',
      'writes app:acme-processes -> object:noteTarget',
      'writes function:acme-postcards/create-post-card -> object:postCard',
      'writes function:acme-processes/intake-shopify -> object:person',
      'writes function:acme-processes/sync -> object:gadget',
      'writes function:acme-shipping/label-on-parcel -> object:shippingLabel',
      'writes function:acme-shipping/nightly-sweep -> object:task',
      'writes function:acme-shipping/parcel-webhook -> object:parcel',
      'writes function:acme-shipping/stripe-draft -> object:opportunity',
    ]);
  });

  it('points every kind of link at its source line', () => {
    expect(evidenceOf(system, 'webhook endpoint:acme-shipping/POST /s/shippo/webhook -> function:acme-shipping/parcel-webhook')).toEqual([
      `${SHIPPING}/logic-functions/parcel-webhook.ts:25:5 path: '/shippo/webhook',`,
    ]);
    expect(evidenceOf(system, 'reads function:acme-shipping/parcel-webhook -> object:parcel')).toEqual([
      `${SHIPPING}/logic-functions/parcel-webhook.ts:10:5 parcels: { __args: { filter: { trackingNumber: { eq: event.body } } }, edges: { node: { id: true } } },`,
    ]);
    expect(evidenceOf(system, 'writes function:acme-shipping/nightly-sweep -> object:task')).toEqual([
      `${SHIPPING}/logic-functions/nightly-sweep.ts:9:18 await mutate({ createTask: { __args: { data: { title: 'Sweep' } }, id: true } });`,
    ]);
    expect(evidenceOf(system, 'writes function:acme-processes/intake-shopify -> object:person')).toEqual([
      `${PROCESSES}/functions/intake-shopify.function.ts:9:43 if (!existing) await createTwentyRecord('people', {});`,
    ]);
    expect(evidenceOf(system, 'writes app:acme-processes -> object:noteTarget')).toEqual([
      `${PROCESSES}/lib/records.ts:13:20 await twentyPost('/batch/noteTargets', [{ noteId, personId }]);`,
    ]);
    expect(evidenceOf(system, 'triggers object:parcel -> function:acme-shipping/label-on-parcel')).toEqual([
      `${SHIPPING}/logic-functions/label-on-parcel.ts:13:35 databaseEventTriggerSettings: { eventName: 'parcel.created' },`,
    ]);
    expect(evidenceOf(system, 'triggers scheduler:cron -> function:acme-shipping/nightly-sweep')).toEqual([
      `${SHIPPING}/logic-functions/nightly-sweep.ts:16:26 cronTriggerSettings: { pattern: '0 3 * * *' },`,
    ]);
    // the authorization helper and the path both say "shopify"
    expect(evidenceOf(system, 'webhook http:external:shopify -> endpoint:acme-processes/POST /s/acme/intake/shopify ?')).toEqual([
      `${PROCESSES}/functions/intake-shopify.function.ts:7:3 assertWebhookSignature('shopify', event);`,
      `${PROCESSES}/functions/intake-shopify.function.ts:18:49 { universalIdentifier: 'r1', type: 'route', path: '/acme/intake/shopify', httpMethod: 'POST', isAuthRequired: false },`,
    ]);
    expect(evidenceOf(system, 'webhook http:external:stripe -> endpoint:acme-shipping/POST /s/billing/events ?')).toEqual([
      `${SHIPPING}/logic-functions/billing-events.ts:12:31 forwardedRequestHeaders: ['stripe-signature'],`,
    ]);
    expect(evidenceOf(system, 'contains system:runtime -> compose:service:twenty-server')).toEqual(['docker-compose.yml:2:3 twenty-server:']);
  });

  it('puts trigger details on the links', () => {
    const attrs = (line: string) => system.links.find((l) => linkLine(l) === line)!.attrs;
    expect(attrs('triggers scheduler:cron -> function:acme-processes/sync')).toEqual({ schedule: '*/5 * * * *' });
    expect(attrs('triggers object:opportunity -> function:acme-processes/sync')).toEqual({ event: 'opportunity.updated' });
    expect(attrs('triggers app:acme-shipping -> function:acme-shipping/setup')).toEqual({ on: 'post-install' });
    expect(attrs('extends app:acme-shipping -> object:person')).toEqual({ fields: ['shippingCode'] });
    expect(attrs('http component:acme-shipping/shipping-panel -> endpoint:acme-shipping/GET /s/shipping/status')).toEqual({ method: 'GET', path: '/s/shipping/status' });
  });

  it('reports exactly these problems', () => {
    expect(system.issues.map((i) => `${i.severity} ${i.kind} ${i.target} @ ${i.file}:${i.line} ${short(i.node ?? '-')}`)).toEqual([
      `warn twenty/unknown-event-object invoice @ ${PROCESSES}/functions/sync.function.ts:13 function:acme-processes/sync`,
      `warn twenty/unknown-object shippingLabel @ ${SHIPPING}/logic-functions/label-on-parcel.ts:7 function:acme-shipping/label-on-parcel`,
      `info twenty/function-without-trigger orphan @ ${SHIPPING}/logic-functions/orphan.ts:3 function:acme-shipping/orphan`,
      `error twenty/duplicate-route POST /s/shippo/webhook @ ${SHIPPING}/logic-functions/parcel-webhook.ts:25 function:acme-shipping/parcel-webhook`,
    ]);
    const unknown = system.issues.find((i) => i.kind === 'twenty/unknown-object')!;
    expect(unknown.message).toContain('not defined in scanned code (it may exist only in the live workspace)');
    expect(system.issues.find((i) => i.kind === 'twenty/duplicate-route')!.message).toBe(
      `POST /s/shippo/webhook is also declared in ${PROCESSES}/functions/legacy-shippo.function.ts:7; only one of the two functions is reachable`,
    );
  });

  it('ignores tests, built output, metadata calls, run-time names and other frameworks define*', () => {
    const text = JSON.stringify([system.nodes, system.links, system.issues]);
    for (const absent of ['fake-from-test', 'fakeThing', '.twenty/', 'emailGroupChannel', 'twenty:object:object', 'twenty:object:company', 'not-an-app', 'not-declared']) {
      expect(text).not.toContain(absent);
    }
  });

  it('registers served routes and binds the API env var for other packs', () => {
    const served = snapshot.endpoints.filter((e) => e.nodeId === 'twenty:endpoint:acme-shipping/GET /s/shipping/status');
    expect(served.map((e) => `${e.method} ${e.path} ${e.baseEnv?.join(',') ?? '-'}`)).toEqual([
      'GET /s/shipping/status -',
      'GET /s/shipping/status SERVER_URL,TWENTY_API_URL,TWENTY_URL',
    ]);
    expect(snapshot.envBindings.get('TWENTY_API_URL')?.nodeId).toBe('compose:service:twenty-server');
    expect(snapshot.envBindings.has('TWENTY_URL')).toBe(false);
    // so the http pack sends REST calls made with that variable to the server container
    expect(system.links.filter((l) => l.pack === 'http' && l.attrs?.env === 'TWENTY_API_URL').map(linkLine)).toEqual([
      // inferred: the REST helper's own report is now drawn at its callers
      'http app:acme-processes -> compose:service:twenty-server ?',
      // found through the REST helper, the same links the twenty pack draws for its own helpers
      'http function:acme-processes/intake-shopify -> compose:service:twenty-server ?',
      'http function:acme-processes/sync -> compose:service:twenty-server ?',
      'http function:acme-shipping/stripe-draft -> compose:service:twenty-server',
    ]);
  });

  it('is deterministic', async () => {
    const again = await run(WORKSPACE);
    const once = await run(WORKSPACE);
    expect(comparable(again)).toBe(comparable(once));
  });
});

describe('twenty pack on a Twenty monorepo', () => {
  it('adds the standard objects of the server source and skips SDK templates', async () => {
    const system = await run(MONOREPO);
    expect(system.nodes.filter((n) => n.pack === 'twenty').map((n) => short(n.id))).toEqual([
      'app:hello-app',
      'function:hello-app/list-companies',
      'object:company',
      'object:person',
      'object:pet',
      'system:data',
      'system:runtime',
    ]);
    expect(node(system, 'twenty:object:pet')).toMatchObject({
      file: 'packages/twenty-server/src/modules/pet/standard-objects/pet.workspace-entity.ts',
      attrs: { namePlural: 'pets', standard: true },
    });
    expect(node(system, 'twenty:function:hello-app/list-companies')!.attrs).toEqual({ triggers: ['tool'] });
    expect(own(system).map(linkLine)).toEqual(['reads function:hello-app/list-companies -> object:company']);
    expect(system.issues).toEqual([]);
  });

  it('is recognised without any app in the scan', async () => {
    const system = await run(MONOREPO, [], { exclude: ['packages/twenty-apps'] });
    expect(system.packs.find((p) => p.name === 'twenty')).toMatchObject({ applied: true, reason: 'Twenty monorepo (packages/twenty-server)' });
    expect(system.nodes.filter((n) => n.kind === 'app')).toEqual([]);
  });
});

describe('twenty pack elsewhere', () => {
  it('does not apply without a Twenty dependency', async () => {
    const system = await run(path.join(fixtures, 'plain'));
    expect(system.packs.find((p) => p.name === 'twenty')).toMatchObject({ applied: false, reason: 'no twenty-sdk or twenty-client-sdk dependency' });
    expect(system.nodes.filter((n) => n.pack === 'twenty')).toEqual([]);
  });
});

describe('twenty naming rules', () => {
  it('singularizes object names', () => {
    const cases = ['people', 'companies', 'opportunities', 'shipments', 'noteTargets', 'statuses', 'status', 'addresses', 'address', 'emailTemplates', 'analysis'];
    expect(cases.map(guessSingular)).toEqual(['person', 'company', 'opportunity', 'shipment', 'noteTarget', 'status', 'status', 'address', 'address', 'emailTemplate', 'analysis']);
  });

  it('recognises record helpers but not look-alikes or other instances', () => {
    expect(['createTwentyRecord', 'cachedFindFirstTwentyRecord', 'listTwentyRecordsPage', 'deleteTwentyRecord', 'upsertTwentyRecords'].map(recordVerb)).toEqual([
      'write',
      'read',
      'read',
      'write',
      'write',
    ]);
    expect(['listRemoteTwentyRecordsPage', 'upsertRemoteTwentyRecord', 'buildTwentyAnyOfFilter', 'mapTwentyPersonToContact', 'getTwentyRecordUrl', 'createRecord'].map(recordVerb)).toEqual(
      Array(6).fill(undefined),
    );
  });

  it('strips origins and queries from URLs', () => {
    expect(urlPath('${TWENTY_API_URL}/rest/people?limit=1')).toBe('/rest/people');
    expect(urlPath('https://crm.example.com/s/a/b')).toBe('/s/a/b');
    expect(urlPath('*/rest/notes')).toBe('/rest/notes');
    expect(urlPath('people')).toBeUndefined();
  });

  it('names a vendor only for inbound-looking paths', () => {
    expect(servicesInPath('/s/shippo/webhook')).toEqual(['shippo']);
    expect(servicesInPath('/s/stripe-webhook')).toEqual(['stripe']);
    expect(servicesInPath('/s/intake/gravity-forms')).toEqual(['gravity-forms']);
    expect(servicesInPath('/s/shippo/sync-labels')).toEqual([]);
    expect(servicesInPath('/s/resend/dispatch')).toEqual([]);
    expect(servicesInPath('/s/stripe-draft')).toEqual([]);
  });
});

describe('twenty pack: helpers that build the object name from a parameter', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lay-generic-upsert-'));
  const write = (rel: string, lines: string[]) => fs.writeFileSync(path.join(dir, rel), lines.join('\n'));

  it('links each call to the object named in the literal argument', async () => {
    fs.mkdirSync(path.join(dir, 'src'));
    write('package.json', ['{"name":"generic","dependencies":{"twenty-sdk":"1.0.0"}}']);
    write('src/helpers.ts', [
      'export const findOne = async (core: any, plural: string) => core.query({ [plural]: { edges: { node: { id: true } } } });',
      'export const upsert = async (core: any, singular: string, data: unknown) => {',
      '  const cap = singular[0].toUpperCase() + singular.slice(1);',
      '  return core.mutation({ [`create${cap}`]: { __args: { data }, id: true } });',
      '};',
      '// a computed field name inside a selection is not an object name',
      'export const pick = async (core: any, field: string) => core.query({ people: { edges: { node: { [field]: true } } } });',
    ]);
    write('src/use.ts', [
      "import { findOne, pick, upsert } from './helpers';",
      "export const run = async (core: any) => {",
      "  await findOne(core, 'stripeProducts');",
      "  await upsert(core, 'stripePrice', {});",
      "  await pick(core, 'nickname');",
      '};',
    ]);
    try {
      const model = await runPackOnFixture(dir, [twenty]);
      const used = model.links
        .filter((l) => (l.kind === 'reads' || l.kind === 'writes') && l.evidence.some((e) => e.file === 'src/use.ts'))
        .map((l) => `${l.kind} ${l.to.replace('twenty:object:', '')}`)
        .sort();
      expect(used).toEqual(['reads stripeProduct', 'writes stripePrice']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
