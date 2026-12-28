/** Your own map (lay.ts) and your own packs, as the documents write them. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getPriority } from 'node:os';
import path from 'node:path';
import { ROOT, ends, place } from './terminal.mjs';

export const title = 'The command line: your own map and packs';
export const start = place;

const map = (body) => `import { defineMap } from 'lay-map';\n\nexport default defineMap(${body});\n`;
/** One map with a line for each rule of docs/USER-MAP.md, tested once. The line numbers are those of this list. */
const RULES = [
  `  name: 'shop', nodes: { intake: { kind: 'function', match: 'parcel-webhook' }, sweep: { match: ['nothing-like-this', 'twenty:function:*nightly*'] }, billing: { kind: 'service', name: 'billing-worker' } }, links: [`,
  `    { from: 'website', to: 'server', kind: 'depends-on' },`, // 5
  `    { from: 'compose:service:website', to: 'http:external:stripe' },`,
  `    { from: 'intake', to: 'parcel', kind: 'writes', note: 'one row for each parcel' },`,
  `    { from: 'sweep', to: 'task' },`,
  `    { from: 'website', to: 'db', kind: 'reaches' },`,
  `    { from: 'website', to: 'db' },`, // 10
  `    { from: 'db', to: 'server' },`,
  `    { from: 'website', to: 'server', kind: 'webhook' },`,
  `    { from: 'billing', to: 'db' },`,
  `    { from: 'website', to: 'redis', optional: true },`,
  `    { from: 'website', to: 'nowhere-at-all' },`, // 15
  `    { from: 'WEBSITE', to: 'POST /s/shippo/webhook' },`,
  `    { from: 'website', to: 'strip' },`,
  `    { from: 'website', to: 'website' },`,
  `  ], flows: [`,
  `    { name: 'parcel', steps: ['Shippo', 'POST /s/shippo/webhook', 'intake', 'parcel'] },`, // 20
  `    { name: 'short', steps: ['website', 'server', 'website'] },`,
  `    { name: 'wide', steps: ['website', 'redis'], kinds: ['reaches'] },`,
  `  ],`,
];
const tested = (t) => t.once('rules', async () => {
  t.demo('rules', { 'lay.ts': map(`{\n${RULES.join('\n')}\n}`) });
  return ends(await t.lay(['test', 'rules']), 1).out;
});
const line = async (t, n, mark) => {
  const out = await tested(t);
  const found = new RegExp(`^ *(✓|✗|-|○|·|~) +${n} {2}.*(\\n {6,}.*)*`, 'm').exec(out);
  assert.ok(found, `no line ${n} in\n${out}`);
  if (mark) assert.equal(found[1], mark, found[0]);
  return found[0];
};
const SMALL = { 'package.json': { name: 'jobs', dependencies: { 'node-cron': '^3' } }, 'src/jobs.ts': "import cron from 'node-cron';\n\ncron.schedule('0 3 * * *', () => 1);\nlog.info('shop:paid');\n" };

export default function ({ group, check }) {
  group('lay.ts', () => {
    check('a direct link passes, by name, by id and by a key of the map', async (_, t) => {
      for (const n of [5, 6, 7, 8]) await line(t, n, '✓');
    });
    check('"reaches" passes on a route, a plain link does not', async (_, t) => {
      await line(t, 9, '✓');
      await line(t, 10, '✗');
    });
    check('the direction and the kind matter', async (_, t) => {
      await line(t, 11, '✗');
      await line(t, 12, '✗');
    });
    check('something planned fails until it is there, and an optional link is skipped', async (_, t) => {
      await line(t, 13, '✗');
      assert.doesNotMatch(await line(t, 14), /^ *[✓✗]/);
      assert.match(await tested(t), /1 skipped/);
    });
    check('an unknown name is called unknown', async (_, t) => {
      assert.match(await line(t, 15, '✗'), /[Uu]nknown node.*nowhere-at-all/);
    });
    check('a name is found in any case, and by a part of it', async (_, t) => {
      await line(t, 16, '✓');
      await line(t, 17, '✓');
    });
    check('a line that passes says which code it is, and that a name was only found by a part of it', async (_, t) => {
      assert.match(await line(t, 6, '✓'), /website\/src\/checkout\.ts:2/);
      assert.match(await line(t, 17, '✓'), /"strip" read as Stripe, a partial name match/);
    });
    check('a link from a thing to itself is a mistake', async (_, t) => {
      await line(t, 18, '✗');
    });
    check('a flow passes when each step is linked to the next, and else names the first step that is not', async (_, t) => {
      await line(t, 20, '✓');
      assert.match(await line(t, 21, '✗'), /server.*website/);
      await line(t, 22, '✓');
    });
    check('a comment "@lay writes x" is a line of the test too', async (_, t) => {
      const file = 'website/src/checkout.ts';
      const text = readFileSync(path.join(ROOT, 'examples', 'system-demo', file), 'utf8');
      t.demo('comments', { 'lay.ts': map("{ links: [{ from: 'website', to: 'Stripe' }] }"), [file]: `// @lay http Stripe -- payments\n${text}\n// @lay writes nowhere-at-all\n` });
      const { out } = ends(await t.lay(['test', 'comments']), 1);
      assert.match(out, /checkout\.ts/);
      assert.match(out, /✓ +1 {2}.*Stripe/);
      assert.match(out, /nowhere-at-all/);
      assert.match(out, /^2 passed · 1 failed/m);
    });
    check('two maps, one in JavaScript, are both tested', async (_, t) => {
      t.demo('two-maps', { 'lay.ts': map("{ links: [{ from: 'website', to: 'Stripe' }] }"), 'more.lay.mjs': "export default { links: [{ from: 'server', to: 'db' }] };\n" });
      const { out } = ends(await t.lay(['test', 'two-maps']), 0);
      assert.match(out, /^lay\.ts$/m);
      assert.match(out, /^more\.lay\.mjs$/m);
      assert.match(out, /^2 passed/m);
    });
    check('strict warns about a link nobody declared', async (_, t) => {
      t.demo('strict', { 'lay.ts': map("{ strict: true, links: [{ from: 'website', to: 'server', kind: 'depends-on' }, { from: 'website', to: 'Stripe' }, { from: 'server', to: 'db', kind: 'connects' }] }") });
      const { out } = await t.lay(['system', 'strict']);
      assert.match(out, /warn {2}map\/undeclared-link/);
    });
    check('an empty map and a value that is no literal are mistakes', async (_, t) => {
      t.demo('empty-map', { 'lay.ts': map('{ links: [] }'), 'more.lay.ts': map("{ links: [{ from: process.env.FROM, to: 'db' }, { from: 'server', to: 'db' }] }") });
      const { out } = ends(await t.lay(['test', 'empty-map']), 1);
      assert.match(out, /lay\.ts[\s\S]*(declares no|no connection|nothing)/);
      assert.match(out, /"from" is not one static string/);
    });
    check('a map in a folder where every file becomes a page is a mistake', async (_, t) => {
      t.small('router', { 'package.json': { name: 'web', dependencies: { next: '^15' } }, 'pages/index.tsx': 'export default () => null;\n', 'pages/lay.ts': map("{ links: [{ from: 'web', to: '/' }] }"), 'compose.yml': 'services:\n  api:\n    image: node\n  db:\n    image: postgres:16\n' });
      const [system, test] = await t.all([['system', 'router'], ['test', 'router']]);
      assert.match(system.out, /error {2}map\/in-router-dir/);
      ends(test, 1);
    });
    check('a name that fits two parts is reported with both', async (_, t) => {
      t.small('twice', { 'compose.yml': 'services:\n  mail-one:\n    image: node\n  mail-two:\n    image: node\n  db:\n    image: postgres:16\n', 'lay.ts': map("{ links: [{ from: 'mail', to: 'db' }] }") });
      const { out } = ends(await t.lay(['test', 'twice']), 1);
      assert.match(out, /mail-one/);
      assert.match(out, /mail-two/);
    });
    check('a file lay.ts that is no map is left alone', async (_, t) => {
      t.small('no-map', { 'lay.ts': 'export const lay = (cards: number[]) => cards;\n' });
      assert.match(ends(await t.lay(['test', 'no-map']), 1).out, /nothing was tested/);
    });
  });

  group('Your own packs', () => {
    check('the example of a JSON pack in docs/PACKS.md works as it is written there', async (_, t) => {
      const doc = readFileSync(path.join(ROOT, 'docs', 'PACKS.md'), 'utf8');
      const part = doc.slice(doc.indexOf('## A declarative (JSON) pack'));
      const text = /```jsonc?\n([\s\S]*?)```/.exec(part)[1];
      const pack = JSON.parse(text);
      t.small('doc-pack', { ...SMALL, 'lay-packs/doc.json': text });
      const r = ends(await t.lay(['packs', 'doc-pack']), 0);
      assert.match(r.out, new RegExp(`^${pack.name} +`, 'm'));
      assert.doesNotMatch(r.out + r.err, /error|invalid|not a declarative/i);
      t.small('doc-supabase', { 'package.json': { name: 'web', dependencies: { '@supabase/supabase-js': '^2' } }, 'src/a.ts': "import { createClient } from '@supabase/supabase-js';\nconst db = createClient('a', 'b');\nexport const save = (x: object) => db.from('users').insert(x);\n", 'lay-packs/supabase.json': text });
      const { links } = ends(await t.lay(['system', 'doc-supabase', '--json']), 0).json();
      assert.deepEqual(links.filter((l) => l.to.endsWith(':table:users')).map((l) => l.kind).sort(), ['reads', 'writes']);
    });
    check('the two code packs in docs/PACKS.md work as they are written there', async (_, t) => {
      const doc = readFileSync(path.join(ROOT, 'docs', 'PACKS.md'), 'utf8');
      const [cron, python] = [...doc.matchAll(/```js\n(export default \{[\s\S]*?)```/g)].map((m) => m[1]);
      assert.equal(cron.trim(), readFileSync(path.join(ROOT, 'examples', 'packs', 'node-cron.mjs'), 'utf8').slice(-cron.trim().length - 1).trim());
      t.small('doc-code', { 'main.py': "import os\n\nkey = os.getenv('API_KEY')\nport = os.getenv('PORT', '80')\n", '.env.example': 'PORT=80\n', 'lay-packs/python-env.mjs': python });
      const { issues, packs } = ends(await t.lay(['system', 'doc-code', '--local-packs', '--json']), 0).json();
      assert.equal(packs.find((p) => p.name === 'python-env').applied, true);
      assert.ok(issues.some((i) => i.message.includes('API_KEY') && i.file === 'main.py' && i.line === 3), JSON.stringify(issues));
    });
    check('a JSON pack with a mistake is named with the field that is wrong', async (_, t) => {
      t.small('wrong-pack', { ...SMALL, 'lay-packs/wrong.json': { name: 'wrong', version: '1.0.0', rules: [{ match: 5 }] } });
      const r = await t.lay(['packs', 'wrong-pack']);
      assert.match(r.out + r.err, /wrong/);
      assert.match(r.out + r.err, /rules\[0\]|rules\/0|match/);
    });
    check('the example pack for node-cron finds a job', async (_, t) => {
      t.small('cron', { ...SMALL, 'lay-packs/node-cron.mjs': readFileSync(path.join(ROOT, 'examples', 'packs', 'node-cron.mjs'), 'utf8') });
      const model = ends(await t.lay(['system', 'cron', '--local-packs', '--json']), 0).json();
      assert.ok(model.nodes.some((n) => n.id.startsWith('node-cron:')), model.nodes.map((n) => n.id).join('\n'));
    });
    check('a pack that throws is named, and the others go on', async (_, t) => {
      t.small('throws', { ...SMALL, 'compose.yml': 'services:\n  db:\n    image: postgres:16\n', 'lay-packs/bad.mjs': "export default { name: 'bad', detect: () => true, extract() { throw new Error('out of order'); } };\n" });
      const r = ends(await t.lay(['packs', 'throws', '--local-packs']), 0);
      assert.match(r.out + r.err, /out of order/);
      assert.match(r.out, /^compose +builtin +yes/m);
    });
  });

  group('The packs of the library', () => {
    const add = async (t, kit, pack) => {
      ends(await t.lay(['kit', 'add', kit]), 0);
      const { out } = ends(await t.lay(['kit', 'show', kit]), 0);
      ends(await t.lay(['kit', 'trust', `${kit}/${pack}`, '--sha256', /[0-9a-f]{64}/.exec(out)[0]]), 0);
    };
    check('php finds the routes, tables and services of a Laravel project', async (_, t) => {
      await add(t, 'php', 'php');
      t.small('laravel', {
        'composer.json': { name: 'demo/shop', require: { 'laravel/framework': '^11.0' } },
        'routes/web.php': "<?php\nuse App\\Http\\Controllers\\OrderController;\nuse Illuminate\\Support\\Facades\\Route;\n\nRoute::get('/orders', [OrderController::class, 'index']);\n",
        'app/Http/Controllers/OrderController.php': "<?php\nnamespace App\\Http\\Controllers;\nuse App\\Models\\Order;\nuse Illuminate\\Support\\Facades\\Http;\n\nclass OrderController {\n  public function index() {\n    Http::get('https://api.stripe.com/v1/charges');\n    return Order::all();\n  }\n}\n",
        'app/Models/Order.php': "<?php\nnamespace App\\Models;\nuse Illuminate\\Database\\Eloquent\\Model;\n\nclass Order extends Model {}\n",
      });
      const { nodes, packs } = ends(await t.lay(['system', 'laravel', '--json']), 0).json();
      assert.equal(packs.find((p) => p.name === 'php').applied, true);
      const all = nodes.map((n) => `${n.kind} ${n.name}`).join('\n');
      assert.match(all, /\/orders/);
      assert.match(all, /^(table|object|model) .*order/im);
      assert.match(all, /external .*[Ss]tripe/);
    });
    check('expo finds the settings and the build profiles of an Expo app', async (_, t) => {
      const name = ends(await t.lay(['kit', 'library', '--json']), 0).json().kits.find((k) => k.name === 'expo').packs[0].name;
      await add(t, 'expo', name);
      t.small('phone', { 'package.json': { name: 'phone', dependencies: { expo: '^54', 'expo-router': '^6' } }, 'app.json': { expo: { name: 'Phone', slug: 'phone', scheme: 'phone' } }, 'eas.json': { build: { production: { channel: 'production' } } }, 'app/index.tsx': "import * as WebBrowser from 'expo-web-browser';\nexport default function Home() { WebBrowser.openBrowserAsync('https://shop.example.com/help'); return null; }\n" });
      const { nodes, packs } = ends(await t.lay(['system', 'phone', '--json']), 0).json();
      const pack = packs.find((p) => p.name === name);
      assert.ok(pack.applied && pack.nodes > 0, JSON.stringify(pack));
      assert.match(JSON.stringify(nodes.find((n) => n.kind === 'system')), /production/);
    });
    /** Adds and allows a pack, scans a small project with it and gives "kind name" of everything it shows. */
    const shows = async (t, pack, files) => {
      await add(t, pack, pack);
      t.small(pack, files);
      const { nodes } = ends(await t.lay(['system', pack, '--json']), 0).json();
      return nodes.map((n) => `${n.kind} ${n.name}`).join('\n');
    };
    check('supabase finds the tables and edge functions of a project', async (_, t) => {
      const all = await shows(t, 'supabase', { 'package.json': { name: 'app', dependencies: { '@supabase/supabase-js': '^2' } }, 'supabase/migrations/001.sql': 'create table public.orders (id int);\n', 'supabase/functions/receipt/index.ts': "Deno.serve(() => new Response('ok'));\n" });
      assert.match(all, /^object orders$/m);
      assert.match(all, /^function receipt$/m);
    });
    check('react-router finds the pages of an app', async (_, t) => {
      const all = await shows(t, 'react-router', { 'package.json': { name: 'app', dependencies: { 'react-router-dom': '^7' } }, 'src/App.tsx': "import { Route, Routes } from 'react-router-dom';\nexport default function App() { return <Routes><Route path=\"/orders\" element={<p />} /></Routes>; }\n" });
      assert.match(all, /^screen \/orders$/m);
    });
    check('shopify finds the webhooks of an app', async (_, t) => {
      const all = await shows(t, 'shopify', { 'package.json': { name: 'app', dependencies: { 'react-router': '^7' }, devDependencies: { '@react-router/dev': '^7', '@react-router/fs-routes': '^7' } }, 'shopify.app.toml': 'name = "Tide"\napplication_url = "https://tide.example"\n[[webhooks.subscriptions]]\ntopics = ["orders/create"]\nuri = "/webhooks/orders"\n', 'app/routes.ts': "import { flatRoutes } from '@react-router/fs-routes';\nexport default flatRoutes();\n", 'app/routes/webhooks.orders.tsx': 'export const action = async () => new Response();\n' });
      assert.match(all, /^system Shopify app Tide$/m);
      assert.match(all, /^endpoint POST \/webhooks\/orders$/m);
      assert.match(all, /^external .*[Ss]hopify/m);
    });
    check('hono finds the routes of a server', async (_, t) => {
      const all = await shows(t, 'hono', { 'package.json': { name: 'app', dependencies: { hono: '^4' } }, 'server.ts': "import { Hono } from 'hono';\nconst app = new Hono();\napp.get('/health', (c) => c.text('ok'));\nexport default app;\n" });
      assert.match(all, /^endpoint GET \/health$/m);
    });
    check('prisma finds the models of a schema', async (_, t) => {
      const all = await shows(t, 'prisma', { 'package.json': { name: 'app' }, 'prisma/schema.prisma': 'model Order {\n  id Int @id\n}\n' });
      assert.match(all, /^object Order$/m);
    });
    check('mastra finds the tools and agents of a project', async (_, t) => {
      const all = await shows(t, 'mastra', { 'package.json': { name: 'app', dependencies: { '@mastra/core': '^1' } }, 'agent.ts': "import { Agent } from '@mastra/core/agent';\nimport { createTool } from '@mastra/core/tools';\nexport const find = createTool({ id: 'find-order' });\nexport const helper = new Agent({ name: 'helper', tools: { find } });\n" });
      assert.match(all, /^tool find-order$/m);
      assert.match(all, /^agent helper$/m);
    });
  });

  group('The settings of the documents', () => {
    check('lay lets other programs go first, unless LAY_PRIORITY is normal', async (_, t) => {
      t.small('priority', { 'a.ts': 'export {};' });
      const priority = async (env) => {
        const it = t.start(['serve', 'priority', '--port', '0'], { env });
        await it.says(/press Ctrl/);
        const value = getPriority(it.child.pid);
        await it.stop();
        return value;
      };
      assert.ok((await priority({})) > getPriority());
      assert.equal(await priority({ LAY_PRIORITY: 'normal' }), getPriority());
    });
    check('LAY_DEBUG shows where in the code a mistake was found', async (_, t) => {
      const [plain, debug] = [await t.lay(['scan', 'not-here']), await t.lay(['scan', 'not-here'], { env: { LAY_DEBUG: '1' } })];
      assert.doesNotMatch(ends(plain, 2).err, /\n +at /);
      assert.match(ends(debug, 2).err, /\n +at /);
    });
    check('comments and trailing commas are allowed in lay.config.json', async (_, t) => {
      t.small('comments-json', { 'one/a.ts': 'export {};', 'two/b.ts': 'export {};', 'lay.config.json': '{\n  // only this one\n  "include": ["one",], /* for now */\n}\n' });
      const r = ends(await t.lay(['scan', 'comments-json', '--json']), 0);
      assert.equal(r.json().files, 1);
      assert.doesNotMatch(r.err, /warning/);
    });
    check('packs takes a folder, declarativePacks a pack in the file itself, and packInclude lets packs read more', async (_, t) => {
      const pack = (name) => ({ name, version: '1.0.0', detect: { files: ['package.json'] }, rules: [] });
      t.small('elsewhere', { ...SMALL, 'tools/one.json': pack('one-pack'), 'deploy/compose.yml': 'services:\n  db:\n    image: postgres:16\n', 'lay.config.json': { include: ['src'], packInclude: ['deploy'], packs: ['./tools'], declarativePacks: [pack('two-pack')] } });
      const r = ends(await t.lay(['packs', 'elsewhere']), 0);
      assert.match(r.out, /^one-pack /m);
      assert.match(r.out, /^two-pack /m);
      assert.match(r.out, /^compose +builtin +yes +[1-9]/m);
    });
    check('a declarativePacks entry that is no pack, such as the name of a file, is told', async (_, t) => {
      t.small('no-pack', { ...SMALL, 'lay.config.json': { declarativePacks: ['./two.json'] } });
      const r = await t.lay(['packs', 'no-pack']);
      assert.match(r.out + r.err, /declarativePacks/);
    });
    check('disable leaves a pack out and says so', async (_, t) => {
      t.demo('disabled', { 'lay.config.json': { disable: ['compose'] } });
      assert.match(ends(await t.lay(['packs', 'disabled']), 0).out, /^compose +builtin +no .*disabled in lay\.config\.json$/m);
    });
  });
}
