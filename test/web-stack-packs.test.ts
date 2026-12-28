/**
 * The Supabase, React Router, Shopify, Hono, Prisma and Mastra library packs as they ship: the built
 * library/<name>.mjs files run together on one made-up shop.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { detailOf } from '../src/system/access-detail.js';
import { runSystem } from '../src/system/runtime/run.js';
import { lightModel } from '../src/system/testing.js';
import type { LayPack, SystemLink, SystemModel } from '../src/system/types.js';
import { makeProject, removeProjects } from './helpers/project.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PACKS = ['supabase', 'react-router', 'shopify', 'hono', 'prisma', 'mastra'];
const built = (name: string) => path.join(ROOT, 'library', `${name}.mjs`);
const json = JSON.stringify;

const APP: Record<string, string> = {
  'web/package.json': json({ name: 'tide-web', dependencies: { react: '19', 'react-router-dom': '7', '@supabase/supabase-js': '2' } }),
  'web/.env.example': 'VITE_API_URL=http://localhost:54321/functions/v1/api\n',
  'web/src/App.tsx': [
    "import { Route, Routes } from 'react-router-dom';",
    "import Home from './pages/Home';",
    "import Order from './pages/Order';",
    'export default function App() {',
    '  return (<Routes><Route path="/" element={<Home />} /><Route path="/orders/:id" element={<Order />} /></Routes>);',
    '}',
    '',
  ].join('\n'),
  'web/src/pages/Home.tsx': [
    "import { Link } from 'react-router-dom';",
    'export default function Home() {',
    '  return (<><Link to="/orders/7">last</Link><Link to="/nowhere">lost</Link></>);',
    '}',
    '',
  ].join('\n'),
  'web/src/pages/Order.tsx': [
    "import { supabase } from '../db';",
    'export default function Order() {',
    "  void supabase.from('orders').select('id, total').eq('user_id', 1);",
    "  void supabase.from('orders').insert({ total: 5 });",
    "  void supabase.functions.invoke('send-receipt');",
    '  void fetch(`${import.meta.env.VITE_API_URL}/v1/ping`);',
    "  void fetch('https://shop.tide.example/webhooks/orders', { method: 'POST' });",
    "  void fetch('http://localhost:4111/chat', { method: 'POST' });",
    '  return null;',
    '}',
    '',
  ].join('\n'),
  'web/src/db.ts': "import { createClient } from '@supabase/supabase-js';\nexport const supabase = createClient('u', 'k');\n",

  'back/supabase/migrations/001.sql': [
    '-- create table ignored_in_a_comment (id int);',
    'create table public.orders (id uuid primary key, user_id uuid, total numeric);',
    'create table public.audit (id serial);',
    'create or replace function public.log_order() returns trigger language plpgsql as $$',
    'begin insert into audit default values; return new; end; $$;',
    'create trigger on_order after insert on public.orders for each row execute function public.log_order();',
    '',
  ].join('\n'),
  'back/supabase/functions/api/index.ts': [
    "import { Hono } from 'npm:hono@4';",
    "const app = new Hono().basePath('/api');",
    "const v1 = app.basePath('/v1');",
    "v1.get('/ping', (c) => c.text('ok'));",
    'Deno.serve(app.fetch);',
    '',
  ].join('\n'),
  'back/supabase/functions/send-receipt/index.ts': "Deno.serve(() => new Response('ok'));\n",

  'shop/package.json': json({
    name: 'tide-shop',
    dependencies: { react: '19', 'react-router': '7', '@shopify/shopify-app-react-router': '1', '@prisma/client': '6' },
    devDependencies: { '@react-router/dev': '7', '@react-router/fs-routes': '7' },
  }),
  'shop/shopify.app.toml': [
    'name = "Tide"',
    'application_url = "https://shop.tide.example"',
    '[[webhooks.subscriptions]]',
    'topics = [ "orders/create" ]',
    'uri = "/webhooks/orders"',
    '[[webhooks.subscriptions]]',
    'topics = [ "app/uninstalled" ]',
    'uri = "/webhooks/missing"',
    '',
  ].join('\n'),
  'shop/app/routes.ts': "import { flatRoutes } from '@react-router/fs-routes';\nexport default flatRoutes();\n",
  'shop/app/routes/app.tsx': "import { Outlet } from 'react-router';\nexport default function Shell() {\n  return <Outlet />;\n}\n",
  'shop/app/routes/app._index.tsx': [
    "import { Link } from 'react-router';",
    "import prisma from '../db.server';",
    'export const loader = async ({ admin }: any) => {',
    '  await prisma.session.findMany({ where: { shop: "x" } });',
    '  return admin.graphql(`#graphql',
    '    query Catalogue { products(first: 1) { nodes { id } } }`);',
    '};',
    'export default function Index() {',
    '  return <Link to="/app/items/3">one</Link>;',
    '}',
    '',
  ].join('\n'),
  'shop/app/routes/app.items.$id.tsx': 'export default function Item() {\n  return null;\n}\n',
  'shop/app/routes/webhooks.orders.tsx': 'export const action = async () => new Response();\n',
  'shop/app/db.server.ts': "import { PrismaClient } from '@prisma/client';\nexport default new PrismaClient();\n",
  'shop/prisma/schema.prisma': 'datasource db {\n  provider = "sqlite"\n  url = "file:dev.db"\n}\n\nmodel Session {\n  id String @id\n  shop String\n}\n',

  'agent/package.json': json({ name: 'tide-agent', dependencies: { '@mastra/core': '1', hono: '4', '@ai-sdk/openai': '3', '@supabase/supabase-js': '2' } }),
  'agent/src/tools.ts': [
    "import { createTool } from '@mastra/core/tools';",
    "import { supabase } from './db';",
    'export function makeFindOrder() {',
    "  return createTool({ id: 'find-order', execute: async () => supabase.from('orders').select('*') });",
    '}',
    '',
  ].join('\n'),
  'agent/src/more.ts': "import { createTool } from '@mastra/core/tools';\nexport const cancel = createTool({ id: 'cancel-order' });\n",
  'agent/src/set.ts': "import { cancel } from './more';\nexport const createTools = () => {\n  const all = { cancel };\n  return all;\n};\n",
  'agent/src/db.ts': "import { createClient } from '@supabase/supabase-js';\nexport const supabase = createClient('u', 'k');\n",
  'agent/src/agent.ts': [
    "import { openai } from '@ai-sdk/openai';",
    "import { Agent } from '@mastra/core/agent';",
    "import { createTools } from './set';",
    "import { makeFindOrder } from './tools';",
    'const findOrder = makeFindOrder();',
    "export const helper = new Agent({ name: 'helper', model: openai('m'), tools: async () => ({ findOrder, ...createTools() }) });",
    '',
  ].join('\n'),
  'agent/src/server.ts': "import { Hono } from 'hono';\nconst app = new Hono();\napp.post('/chat', (c) => c.text('ok'));\nexport default app;\n",
};

let system: SystemModel;
beforeAll(async () => {
  const packs = await Promise.all(PACKS.map(async (name) => ((await import(pathToFileURL(built(name)).href)) as { default: LayPack }).default));
  const root = makeProject(APP);
  system = await runSystem({ root, model: await lightModel(root), localPacks: false, extraPacks: packs });
}, 120_000);
afterAll(removeProjects);

const links = (kind: string): string[] => system.links.filter((l) => l.kind === kind).map((l) => `${l.from} -> ${l.to}`);
const to = (kind: string, target: string): SystemLink[] => system.links.filter((l) => l.kind === kind && l.to === target);

describe('the web stack packs', () => {
  it('draws the tables, edge functions and triggers of Supabase', () => {
    const ids = system.nodes.map((n) => n.id);
    expect(ids).toContain('supabase:object:back:orders');
    expect(ids).not.toContain('supabase:object:back:ignored_in_a_comment');
    expect(links('writes')).toContain('supabase:rpc:back:log_order -> supabase:object:back:audit');
    expect(links('triggers')).toContain('supabase:object:back:orders -> supabase:rpc:back:log_order');
  });

  it('follows the code to a table and to the edge functions', () => {
    const [read] = to('reads', 'supabase:object:back:orders').filter((l) => l.from.includes('/orders/'));
    expect(detailOf(read?.attrs)[0]).toMatchObject({ op: 'find', fields: ['id', 'total'], where: ['user_id'] });
    expect(to('writes', 'supabase:object:back:orders').length).toBeGreaterThan(0);
    expect(to('http', 'supabase:function:back:send-receipt').length).toBeGreaterThan(0);
    expect(to('http', 'hono:endpoint:back/supabase/functions/api:GET /api/v1/ping').length).toBeGreaterThan(0);
    expect(to('http', 'hono:endpoint:agent:POST /chat').length).toBeGreaterThan(0);
  });

  it('draws the routes of both kinds of React Router app, and names a link to nowhere', () => {
    const ids = system.nodes.map((n) => n.id);
    for (const id of ['react-router:screen:web:/orders/[id]', 'react-router:layout:shop:/app', 'react-router:screen:shop:/app/items/[id]', 'react-router:endpoint:shop:POST /webhooks/orders']) {
      expect(ids).toContain(id);
    }
    expect(links('navigates')).toEqual(
      expect.arrayContaining(['react-router:screen:web:/ -> react-router:screen:web:/orders/[id]', 'react-router:screen:shop:/app -> react-router:screen:shop:/app/items/[id]']),
    );
    expect(system.issues.filter((i) => i.kind === 'react-router/unknown-route').map((i) => i.target)).toEqual(['/nowhere']);
  });

  it('serves a Shopify app at its own address, with its webhooks and Admin API reads', () => {
    expect(to('http', 'react-router:endpoint:shop:POST /webhooks/orders').length).toBeGreaterThan(0);
    expect(to('webhook', 'react-router:endpoint:shop:POST /webhooks/orders').length).toBe(1);
    expect(system.issues.filter((i) => i.kind === 'shopify/unknown-webhook').map((i) => i.target)).toEqual(['/webhooks/missing']);
    expect(to('reads', 'shopify:object:products').length).toBe(1);
  });

  it('reads the Prisma schema and the calls on it', () => {
    const [read] = to('reads', 'prisma:object:shop:Session');
    expect(detailOf(read?.attrs)[0]).toMatchObject({ op: 'find', where: ['shop'] });
  });

  it('links a Mastra agent to its tool and model, and the tool to what it reads', () => {
    expect(links('uses')).toContain('mastra:agent:agent:helper -> mastra:tool:agent:find-order');
    // through a function of another file that puts the tool set together
    expect(links('uses')).toContain('mastra:agent:agent:helper -> mastra:tool:agent:cancel-order');
    expect(system.links.some((l) => l.from === 'mastra:agent:agent:helper' && l.to.startsWith('http:external:'))).toBe(true);
    expect(links('reads')).toContain('mastra:tool:agent:find-order -> supabase:object:back:orders');
  });

  it('library copy of each pack is what building it again gives', async () => {
    const { buildPack } = (await import(pathToFileURL(path.join(ROOT, 'scripts', 'build-library.mjs')).href)) as { buildPack(name: string): Promise<string> };
    for (const name of PACKS) expect(await buildPack(name), name).toBe(fs.readFileSync(built(name), 'utf8'));
  }, 60_000);
});
