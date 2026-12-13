import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import astro from '../src/system/packs/astro/index.js';
import { maskMarkdown, markdownLinks, scanTags, splitFrontmatter } from '../src/system/packs/astro/markup.js';
import { runPackOnFixture } from '../src/system/testing.js';
import type { SystemModel } from '../src/system/types.js';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/system-routes');

let system: SystemModel;
beforeAll(async () => {
  system = await runPackOnFixture(path.join(fixtures, 'astro'), [astro]);
});

const short = (id: string) => id.replace(/^astro:(screen|endpoint|system|object|layout|component):(src\/(components\/|layouts\/|pages\/)?)?/, (_, k) => (k === 'screen' ? '' : `${k}:`));
const links = (kind: string) =>
  system.links.filter((l) => l.kind === kind).map((l) => `${short(l.from)} -> ${short(l.to)} ${l.confidence} ${l.evidence.map((e) => `${e.file.replace(/^src\//, '')}:${e.line}:${e.col}`).join(' ')}`);
const node = (id: string) => system.nodes.find((n) => n.id === id);

describe('markup', () => {
  it('splits frontmatter and finds tags inside expressions, not in comments or scripts', () => {
    const source = "---\nconst a = 1;\n---\n<!-- <a href=\"/c\"> -->\n<ul>{items.map((i) => <li><a href={`/x/${i}`}>Don't</a></li>)}</ul>\n{/* <b> */}\n<script><i></script>\n";
    const front = splitFrontmatter(source);
    expect(front).toMatchObject({ code: 'const a = 1;\n', codeLine: 2 });
    expect(scanTags(source, front.bodyStart, true).map((t) => [t.name, t.attrs.map((a) => [a.name, a.value ?? a.expr])])).toEqual([
      ['ul', []],
      ['li', []],
      ['a', [['href', '`/x/${i}`']]],
      ['script', []],
    ]);
  });

  it('reads markdown links but not images or code', () => {
    const source = '[a](/a "t") ![img](/i.png) [![img](/i.png)](/b)\n`[c](/c)`\n```\n[d](/d)\n```\n[ref]: /e\n';
    expect(markdownLinks(maskMarkdown(source), 0).map((l) => l.href)).toEqual(['/a', '/b', '/e']);
  });
});

describe('astro pack', () => {
  it('applies and does not fail', () => {
    expect(system.packs[0]).toMatchObject({ name: 'astro', applied: true });
    expect(system.packs[0].error).toBeUndefined();
  });

  it('makes pages, content pages, endpoints, layouts, components and collections', () => {
    // no node for Orphan.astro (nothing reaches it) or pages/_hidden.astro (not a route)
    expect(system.nodes.map((n) => [short(n.id), n.kind, n.file])).toEqual([
      ['component:Card.astro', 'component', 'src/components/Card.astro'],
      ['component:Counter.tsx', 'component', 'src/components/Counter.tsx'],
      ['component:Header.astro', 'component', 'src/components/Header.astro'],
      ['component:Nav.astro', 'component', 'src/components/Nav.astro'],
      ['endpoint:GET /robots.txt', 'endpoint', 'src/pages/robots.txt.ts'],
      ['endpoint:POST /api/login', 'endpoint', 'src/pages/api/login.ts'],
      ['layout:Base.astro', 'layout', 'src/layouts/Base.astro'],
      ['object:blog', 'object', 'src/content.config.ts'],
      ['object:docs', 'object', 'src/content.config.ts'],
      ['/', 'screen', 'src/pages/index.astro'],
      ['/about', 'screen', 'src/pages/about.md'],
      ['/blog/[slug]', 'screen', 'src/pages/blog/[slug].astro'],
      ['/guide', 'screen', 'src/content/docs/guide/index.mdx'],
      ['/guide/getting-started', 'screen', 'src/content/docs/guide/Getting Started.md'],
      ['/guide/intro', 'screen', 'src/content/docs/guide/intro.md'],
      ['system:.', 'system', 'package.json'],
    ]);
    expect(node('astro:screen:/guide')!.attrs).toEqual({ route: '/guide', source: 'starlight' });
    expect(node('astro:endpoint:POST /api/login')!.attrs).toEqual({ method: 'POST', path: '/api/login', servedPath: '/api/login' });
    expect(node('astro:object:blog')).toMatchObject({ line: 8, entity: 'sym:src/content.config.ts#blog' });
  });

  it('joins pages to layouts and components with renders links', () => {
    expect(links('renders')).toEqual([
      'layout:Base.astro -> component:Nav.astro declared layouts/Base.astro:6:5',
      '/about -> layout:Base.astro declared pages/about.md:3:1',
      '/ -> component:Card.astro declared pages/index.astro:24:3 pages/index.astro:25:3',
      '/ -> component:Counter.tsx declared pages/index.astro:26:3',
      '/ -> layout:Base.astro declared pages/index.astro:12:1',
      // a Starlight override is rendered by every content page
      'system:. -> component:Header.astro declared astro.config.mjs:18:9',
    ]);
  });

  it('links navigation from anchors, markdown, redirects and the sidebar', () => {
    expect(links('navigates')).toEqual([
      'component:Counter.tsx -> /about declared components/Counter.tsx:2:13',
      'component:Header.astro -> /guide declared components/Header.astro:1:12',
      'component:Nav.astro -> endpoint:GET /robots.txt declared components/Nav.astro:4:6',
      'component:Nav.astro -> / declared components/Nav.astro:2:6',
      // the French URL of a page without a translation
      'component:Nav.astro -> /guide/intro declared components/Nav.astro:3:6',
      // `next || "/"`: only one of the possible targets
      'endpoint:POST /api/login -> / inferred pages/api/login.ts:6:30',
      // the substitution is only in the query, so the target is certain
      'endpoint:POST /api/login -> /about declared pages/api/login.ts:7:10',
      '/about -> /guide/intro declared pages/about.md:8:5',
      '/guide/getting-started -> /guide declared content/docs/guide/Getting Started.md:4:13',
      '/guide/intro -> /guide/getting-started declared content/docs/guide/intro.md:4:7',
      '/guide -> /guide/intro declared content/docs/guide/index.mdx:6:13 content/docs/guide/index.mdx:10:25 content/docs/guide/index.mdx:12:6',
      '/ -> /about declared pages/index.astro:10:27 pages/index.astro:13:6 pages/index.astro:14:6 pages/index.astro:22:6 pages/index.astro:24:9',
      '/ -> /blog/[slug] inferred pages/index.astro:16:32',
      'system:. -> /guide declared config/sidebar.json:3:25',
    ]);
  });

  it('links collection reads', () => {
    expect(links('reads')).toEqual([
      '/blog/[slug] -> object:blog declared pages/blog/[slug].astro:4:20 pages/blog/[slug].astro:5:20',
      '/ -> object:blog declared pages/index.astro:7:21',
    ]);
  });

  it('reports broken links and unknown collections', () => {
    expect(system.issues.map((i) => [i.kind, i.severity, i.target, i.file, i.line, i.col])).toEqual([
      ['astro/unknown-route', 'warn', '/docs/guide', 'src/config/sidebar.json', 4, 26],
      ['astro/unknown-route', 'warn', '/docs/guide/intro', 'src/content/docs/guide/index.mdx', 12, 39],
      ['astro/unknown-route', 'warn', '/login-page', 'src/middleware.ts', 4, 41],
      ['astro/unknown-route', 'warn', '/nowhere', 'src/pages/about.md', 8, 43],
      ['astro/unknown-collection', 'error', 'nope', 'src/pages/index.astro', 8, 21],
      ['astro/unknown-route', 'warn', '/missing', 'src/pages/index.astro', 23, 6],
    ]);
    expect(system.issues[5].message).toBe('<a href> to "/missing?x=1" matches no route');
  });

  it('requires the base path where Astro does not add it', async () => {
    const based = await runPackOnFixture(path.join(fixtures, 'astro-base'), [astro]);
    expect(based.nodes.map((n) => n.attrs?.route)).toEqual(['/manual', '/manual/setup', undefined]);
    expect(based.links.map((l) => `${l.to} ${l.evidence[0].line}`)).toEqual(['astro:screen:/ 2', 'astro:screen:/setup 1']);
    expect(based.issues.map((i) => [i.line, i.message])).toEqual([
      [3, '<a href> to "/setup" is missing the base path "/manual"'],
      [5, '<a href> to "/manual/gone" matches no route'],
    ]);
  });

  it('is deterministic', async () => {
    const again = await runPackOnFixture(path.join(fixtures, 'astro'), [astro]);
    const stable = (s: SystemModel) => JSON.stringify({ ...s, generatedAt: '', packs: s.packs.map((p) => ({ ...p, ms: 0 })) });
    expect(stable(again)).toBe(stable(system));
  });
});
