import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import next from '../src/system/packs/next/index.js';
import { runPackOnFixture } from '../src/system/testing.js';
import type { SystemModel } from '../src/system/types.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/system-routes/next');

let system: SystemModel;
beforeAll(async () => {
  system = await runPackOnFixture(root, [next]);
});

const short = (id: string) => id.replace(/^next:(screen|layout|endpoint|system):/, (_, k) => (k === 'screen' ? '' : `${k}:`));
const links = () => system.links.map((l) => `${short(l.from)} -> ${short(l.to)} ${l.confidence} ${l.evidence.map((e) => `${e.file}:${e.line}:${e.col}`).join(' ')}`);
const node = (id: string) => system.nodes.find((n) => n.id === id);

describe('next pack', () => {
  it('applies and does not fail', () => {
    expect(system.packs[0]).toMatchObject({ name: 'next', applied: true, reason: 'next with routes in src/app, src/pages' });
    expect(system.packs[0].error).toBeUndefined();
  });

  it('makes pages, layouts and endpoints from both routers', () => {
    // left out: _components, the intercepting route, _app, page.test.tsx, sitemap.ts
    expect(system.nodes.map((n) => [short(n.id), n.parent && short(n.parent), n.file])).toEqual([
      ['endpoint:* /api/hello', 'system:.', 'src/pages/api/hello.ts'],
      ['endpoint:GET /api/auth/[...nextauth]', 'system:.', 'src/app/api/auth/[...nextauth]/route.ts'],
      ['endpoint:GET /api/users', 'system:.', 'src/app/api/users/route.ts'],
      ['endpoint:POST /api/auth/[...nextauth]', 'system:.', 'src/app/api/auth/[...nextauth]/route.ts'],
      ['endpoint:POST /api/users', 'system:.', 'src/app/api/users/route.ts'],
      ['layout:/', 'system:.', 'src/app/layout.tsx'],
      ['layout:/dashboard', 'layout:/', 'src/app/dashboard/layout.tsx'],
      ['/', 'layout:/', 'src/app/page.tsx'],
      ['/about', 'layout:/', 'src/app/(marketing)/about/page.tsx'],
      ['/blog/[...slug]', 'layout:/', 'src/app/blog/[...slug]/page.tsx'],
      ['/dashboard', 'layout:/dashboard', 'src/app/dashboard/page.tsx'],
      ['/legacy', 'system:.', 'src/pages/legacy.tsx'],
      ['/shop/[[...filters]]', 'layout:/', 'src/app/shop/[[...filters]]/page.tsx'],
      ['/users/[id]', 'layout:/', 'src/app/users/[id]/page.tsx'],
      ['system:.', undefined, 'package.json'],
    ]);
  });

  it('records served paths with the base path and registers methods', () => {
    expect(node('next:system:.')).toMatchObject({ name: 'Next app next-fixture', entity: 'project:.', attrs: { framework: 'next', basePath: '/site', routers: ['app', 'pages'] } });
    expect(node('next:screen:/about')!.attrs).toEqual({ route: '/site/about', router: 'app' });
    expect(node('next:screen:/')!.attrs).toEqual({ route: '/site', router: 'app' });
    expect(node('next:endpoint:GET /api/users')).toMatchObject({
      entity: 'sym:src/app/api/users/route.ts#GET',
      line: 1,
      attrs: { method: 'GET', path: '/api/users', servedPath: '/site/api/users' },
    });
    expect(node('next:endpoint:* /api/hello')!.attrs).toEqual({ method: '*', path: '/api/hello', servedPath: '/site/api/hello' });
  });

  it('links navigation', () => {
    expect(links()).toEqual([
      'layout:/ -> / declared src/app/layout.tsx:7:15',
      // "/rent" is redirected to /about by the config
      '/about -> /about inferred src/app/(marketing)/about/page.tsx:15:13',
      '/about -> /blog/[...slug] declared src/app/(marketing)/about/page.tsx:7:13 src/app/(marketing)/about/page.tsx:8:13',
      '/about -> /shop/[[...filters]] declared src/app/(marketing)/about/page.tsx:9:13 src/app/(marketing)/about/page.tsx:10:13',
      '/about -> /users/[id] inferred src/app/(marketing)/about/page.tsx:6:13',
      // both arms of a conditional
      '/dashboard -> /about declared src/app/dashboard/page.tsx:8:20',
      '/dashboard -> /legacy declared src/app/dashboard/page.tsx:8:20',
      '/legacy -> /about declared src/pages/legacy.tsx:4:33',
      '/ -> /dashboard declared src/app/page.tsx:4:3',
      'system:. -> /about declared src/components/Nav.tsx:10:13',
    ]);
  });

  it('reports only hrefs nothing serves', () => {
    // silent: public/, sitemap, redirect and rewrite sources, middleware paths, external, "#", a local redirect()
    expect(system.issues.map((i) => [i.kind, i.severity, i.target, i.file, i.line, i.col, i.node && short(i.node)])).toEqual([
      ['next/unknown-route', 'error', '/pricing', 'src/app/(marketing)/about/page.tsx', 20, 13, '/about'],
      ['next/unknown-route', 'error', '/users', 'src/app/dashboard/page.tsx', 9, 23, '/dashboard'],
      ['next/unknown-route', 'error', '/api/nothing', 'src/components/Nav.tsx', 11, 13, 'system:.'],
    ]);
  });

  it('anchors an app below the repo root to its package', async () => {
    const nested = await runPackOnFixture(`${root}-nested`, [next]);
    expect(nested.nodes.map((n) => [n.id, n.entity])).toEqual([
      ['next:screen:apps/web:/', 'file:apps/web/app/page.tsx'],
      ['next:screen:apps/web:/about', 'file:apps/web/app/about/page.tsx'],
      ['next:system:apps/web', 'package:apps/web'],
    ]);
    // a link in a shared component belongs to the app
    expect(nested.links.map((l) => l.id)).toEqual(['navigates|next:system:apps/web|next:screen:apps/web:/about']);
  });

  it('is deterministic', async () => {
    const again = await runPackOnFixture(root, [next]);
    const stable = (s: SystemModel) => JSON.stringify({ ...s, generatedAt: '', packs: s.packs.map((p) => ({ ...p, ms: 0 })) });
    expect(stable(again)).toBe(stable(system));
  });
});
