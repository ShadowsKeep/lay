import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import expoRouter from '../src/system/packs/expo-router/index.js';
import { runPackOnFixture } from '../src/system/testing.js';
import type { SystemModel } from '../src/system/types.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/system-routes/expo');

let system: SystemModel;
beforeAll(async () => {
  system = await runPackOnFixture(root, [expoRouter]);
});

const short = (id: string) => id.replace(/^expo-router:(screen|layout|endpoint|system):/, (_, k) => (k === 'screen' ? '' : `${k}:`));
const links = () => system.links.map((l) => `${short(l.from)} -> ${short(l.to)} ${l.confidence} ${l.evidence.map((e) => `${e.file}:${e.line}:${e.col}`).join(' ')}`);
const node = (id: string) => system.nodes.find((n) => n.id === id);

describe('expo-router pack', () => {
  it('applies and does not fail', () => {
    expect(system.packs[0]).toMatchObject({ name: 'expo-router', applied: true, reason: 'expo-router with route files in app' });
    expect(system.packs[0].error).toBeUndefined();
  });

  it('makes a node per route file, parented by the nearest layout', () => {
    expect(system.nodes.map((n) => [n.id, n.parent && short(n.parent), n.file])).toEqual([
      ['expo-router:endpoint:GET /api/health', 'system:.', 'app/api/health+api.ts'],
      ['expo-router:endpoint:POST /api/health', 'system:.', 'app/api/health+api.ts'],
      ['expo-router:layout:/', 'system:.', 'app/_layout.tsx'],
      ['expo-router:layout:/(tabs)', 'layout:/', 'app/(tabs)/_layout.tsx'],
      ['expo-router:layout:/memberships', 'layout:/', 'app/memberships/_layout.tsx'],
      // "index" and "(tabs)/index" both serve "/": the group tells them apart
      ['expo-router:screen:/', 'layout:/', 'app/index.tsx'],
      ['expo-router:screen:/(tabs)', 'layout:/(tabs)', 'app/(tabs)/index.tsx'],
      ['expo-router:screen:/+not-found', 'layout:/', 'app/+not-found.tsx'],
      ['expo-router:screen:/docs/[...path]', 'layout:/', 'app/docs/[...path].tsx'],
      ['expo-router:screen:/memberships/editor', 'layout:/memberships', 'app/memberships/editor.tsx'],
      ['expo-router:screen:/onboard/pin', 'layout:/', 'app/onboard/pin.tsx'],
      ['expo-router:screen:/onboard/welcome', 'layout:/', 'app/onboard/welcome.tsx'],
      ['expo-router:screen:/profile/[id]', 'layout:/', 'app/profile/[id].tsx'],
      ['expo-router:screen:/settings', 'layout:/(tabs)', 'app/(tabs)/settings.tsx'],
      ['expo-router:system:.', undefined, 'package.json'],
    ]);
  });

  it('records routes, platform variants and anchors', () => {
    expect(node('expo-router:system:.')).toMatchObject({ kind: 'system', name: 'Expo app Fixture', entity: 'project:.', attrs: { framework: 'expo-router', routerRoot: 'app' } });
    expect(node('expo-router:screen:/(tabs)')).toMatchObject({ name: '/(tabs)', line: 5, entity: 'file:app/(tabs)/index.tsx', attrs: { route: '/' } });
    expect(node('expo-router:screen:/onboard/pin')!.attrs).toEqual({ platforms: ['web'], route: '/onboard/pin' });
    expect(node('expo-router:screen:/+not-found')!.attrs).toEqual({ notFound: true, route: '/+not-found' });
    expect(node('expo-router:endpoint:POST /api/health')).toMatchObject({
      kind: 'endpoint',
      line: 5,
      entity: 'sym:app/api/health+api.ts#POST',
      attrs: { method: 'POST', path: '/api/health', servedPath: '/api/health' },
    });
  });

  it('links navigation with static hrefs', () => {
    expect(links()).toEqual([
      '/(tabs) -> /profile/[id] declared app/(tabs)/index.tsx:6:29 app/(tabs)/index.tsx:7:26 app/(tabs)/index.tsx:8:28',
      '/(tabs) -> /settings declared app/(tabs)/index.tsx:9:30',
      // "/" from +not-found can be either index
      '/+not-found -> / inferred app/+not-found.tsx:4:16',
      '/+not-found -> /(tabs) inferred app/+not-found.tsx:4:16',
      // a .web variant navigates on behalf of its screen
      '/onboard/pin -> /onboard/welcome declared app/onboard/pin.web.tsx:4:3',
      '/onboard/welcome -> /onboard/pin inferred app/onboard/welcome.tsx:4:3',
      '/settings -> layout:/memberships inferred app/(tabs)/settings.tsx:13:30',
      // also '/old-home', which app.json redirects to "/"
      '/settings -> /(tabs) declared app/(tabs)/settings.tsx:12:13 app/(tabs)/settings.tsx:21:30',
      '/settings -> /docs/[...path] inferred app/(tabs)/settings.tsx:9:13',
      '/settings -> /onboard/pin declared app/(tabs)/settings.tsx:14:30 app/(tabs)/settings.tsx:15:30',
      // both arms of a conditional inside a template
      '/settings -> /onboard/welcome declared app/(tabs)/settings.tsx:15:30',
      '/settings -> /profile/[id] inferred app/(tabs)/settings.tsx:17:13',
      '/ -> /(tabs) declared app/index.tsx:5:20',
      '/ -> /onboard/welcome declared app/index.tsx:5:20',
      // shared component: the app owns it, not a screen
      'system:. -> /onboard/welcome declared components/Nav.tsx:4:33',
    ]);
    expect(system.links.every((l) => l.kind === 'navigates')).toBe(true);
    expect(system.links.find((l) => l.to === 'expo-router:screen:/settings')!.evidence[0]).toEqual({
      file: 'app/(tabs)/index.tsx',
      line: 9,
      col: 30,
      text: 'const openSettings = () => router.dismissTo(SETTINGS as Href);',
    });
  });

  it('reports static hrefs no route can serve, and nothing else', () => {
    // not reported: external and mailto links, a redirect source, "${base}/...", relative paths, a fake router, tests
    expect(system.issues.map((i) => [i.kind, i.severity, i.target, i.file, i.line, i.col, i.node && short(i.node)])).toEqual([
      ['expo-router/unknown-route', 'error', '/profle/1', 'app/(tabs)/index.tsx', 10, 26, '/(tabs)'],
      ['expo-router/unknown-route', 'error', '/missing/pin', 'app/(tabs)/settings.tsx', 16, 30, '/settings'],
      ['expo-router/unknown-route', 'error', '/nothing/*', 'app/(tabs)/settings.tsx', 18, 30, '/settings'],
      ['expo-router/unknown-route', 'error', '/nowhere', 'components/Nav.tsx', 9, 3, 'system:.'],
    ]);
    expect(system.issues[0].message).toBe('router.push to "/profle/1?from=home" matches no route');
  });

  it('is deterministic', async () => {
    const again = await runPackOnFixture(root, [expoRouter]);
    const stable = (s: SystemModel) => JSON.stringify({ ...s, generatedAt: '', packs: s.packs.map((p) => ({ ...p, ms: 0 })) });
    expect(stable(again)).toBe(stable(system));
  });
});
