/** Facts lay used to get wrong about Expo apps, each on a made-up project. */
import { afterAll, describe, expect, it } from 'vitest';
import expoRouter from '../src/system/packs/expo-router/index.js';
import env from '../src/system/packs/env/index.js';
import http from '../src/system/packs/http/index.js';
import { matchEndpoints } from '../src/system/packs/http/match.js';
import { runPackOnFixture } from '../src/system/testing.js';
import type { LayPack } from '../src/system/types.js';
import { ep, makeProject, removeProjects, serverStub, sites } from './helpers/project.js';

afterAll(removeProjects);

const APP = JSON.stringify({ name: 'tide', dependencies: { expo: '54', 'expo-router': '6' } });
const screen = (body = '') => `import { router } from 'expo-router';\nexport default function Screen() {\n  const go = () => {\n    ${body}\n  };\n  return null;\n}\n`;
const scan = (files: Record<string, string>, packs: LayPack[]) => runPackOnFixture(makeProject(files), packs);
const routerPlugin = (options: string) => `export default { name: 'Tide Log', plugins: [['expo-router', ${options}]] };`;

describe('expo-router reads the app config', () => {
  it('follows a redirect declared in app.config.ts', async () => {
    const system = await scan(
      {
        'package.json': APP,
        'app.config.ts': routerPlugin(`{ redirects: [{ source: '/old-tides', destination: '/tides' }] }`),
        'app/index.tsx': screen(`router.push('/old-tides');`),
        'app/tides.tsx': screen(),
      },
      [expoRouter],
    );
    expect(sites(system, 'navigates')).toContain('app/index.tsx -> /tides');
    expect(system.issues).toEqual([]);
  });

  it('links the app to the host an external redirect goes to', async () => {
    const system = await scan(
      { 'package.json': APP, 'app.config.ts': routerPlugin(`{ redirects: [{ source: '/help', destination: 'https://docs.tidelog.example/help' }] }`), 'app/index.tsx': screen() },
      [expoRouter],
    );
    expect(sites(system, 'navigates')).toEqual(['app.config.ts -> docs.tidelog.example']);
  });

  it('reports no unknown route when redirects are computed', async () => {
    const files = { 'package.json': APP, 'app/index.tsx': screen(`router.push('/nowhere');`) };
    const readable = await scan({ ...files, 'app.config.ts': routerPlugin('{}') }, [expoRouter]);
    expect(readable.issues.map((i) => i.kind)).toEqual(['expo-router/unknown-route']);
    const computed = await scan({ ...files, 'app.config.ts': routerPlugin('{ redirects: buildRedirects() }') }, [expoRouter]);
    expect(computed.issues).toEqual([]);
  });

  it('takes the router root and the name from app.config.ts', async () => {
    const system = await scan({ 'package.json': APP, 'app.config.ts': routerPlugin(`{ root: 'src/screens' }`), 'src/screens/index.tsx': screen() }, [expoRouter]);
    expect(system.nodes.find((n) => n.kind === 'system')).toMatchObject({ name: 'Expo app Tide Log', attrs: { routerRoot: 'src/screens' } });
  });

  it('emits no endpoint for a platform +api file', async () => {
    const handler = 'export function GET() { return new Response(); }';
    const system = await scan({ 'package.json': APP, 'app/ping+api.ts': handler, 'app/pong+api.web.ts': handler }, [expoRouter]);
    expect(system.nodes.filter((n) => n.kind === 'endpoint').map((n) => n.name)).toEqual(['GET /ping']);
  });
});

describe('an empty value never empties a path segment', () => {
  it('in navigation', async () => {
    const body = `const id = read(); const ok = !!id;
    router.push(\`/widgets/\${id ?? ''}\`);
    router.push(\`/widgets/\${ok ? id : ''}\`);`;
    const system = await scan({ 'package.json': APP, 'app/index.tsx': screen(body), 'app/widgets/index.tsx': screen(), 'app/widgets/[id].tsx': screen() }, [expoRouter]);
    expect(sites(system, 'navigates')).toEqual(['app/index.tsx -> /widgets/[id]']);
  });

  it('in requests, and keeps the empty value where no segment is emptied', async () => {
    const system = await scan(
      {
        'web/package.json': '{"name":"tide-web"}',
        'web/a.ts': `export function load(read: () => string | undefined) {
  const id = read();
  const query = read();
  const suffix = id ?? '';
  fetch(\`/api/widgets/\${id ?? ''}\`);
  fetch('/api/gauges/' + suffix);
  fetch(\`/api/orders\${query ?? ''}\`);
}
`,
      },
      [serverStub(['GET /api/widgets', 'GET /api/widgets/:id', 'GET /api/gauges', 'GET /api/gauges/:id', 'GET /api/orders']), http],
    );
    expect(sites(system)).toEqual(['web/a.ts -> GET /api/gauges/:id', 'web/a.ts -> GET /api/orders', 'web/a.ts -> GET /api/widgets/:id']);
  });
});

describe('a written route wins, and a path from a parameter matches nothing', () => {
  const paths = (routes: string[], called: string, open = false) =>
    matchEndpoints(routes.map((r) => ep('GET', r)), called, 'GET', open).matches.map((m) => m.endpoint.path);

  it('takes the route written as the word before a substitution', () => {
    expect(paths(['/api/orders', '/api/{page}'], '/api/orders*')).toEqual(['/api/orders']);
    expect(paths(['/files/{name}'], '/files/report-*')).toEqual(['/files/{name}']);
  });

  it('matches nothing where the glued part may be a path', () => {
    expect(paths(['/api/mobile'], '/api/mobile*', true)).toEqual([]);
    expect(paths(['/api/{page}'], '/api/mobile*', true)).toEqual([]);
  });

  it('draws nothing for a helper whose whole path is its parameter', async () => {
    const system = await scan(
      {
        'web/package.json': '{"name":"tide-web","dependencies":{"axios":"1"}}',
        'web/a.ts': `import axios from 'axios';\nconst client = axios.create({ baseURL: '/api/mobile' });\nexport const send = (url: string) => client.post(url);\n`,
      },
      [serverStub(['POST /api/{a}/{b}']), http],
    );
    expect(sites(system)).toEqual([]);
  });

  it('keeps a route parameter after a base that is a parameter', async () => {
    const system = await scan(
      { 'web/package.json': '{"name":"tide-web"}', 'web/a.ts': 'export const load = (base: string, id: string) => fetch(`${base}/api/users/${id}`);\n' },
      [serverStub(['GET /api/users/:id']), http],
    );
    expect(system.issues).toEqual([]);
  });
});

describe('a relative path in a phone app', () => {
  const PHONE = JSON.stringify({ name: 'tide-mobile', dependencies: { expo: '54', axios: '1' } });

  it('reaches another package only when the base address is set later', async () => {
    const system = await scan(
      {
        'mobile/package.json': PHONE,
        'mobile/plain.ts': `export const load = () => fetch('/api/widgets');\n`,
        'mobile/client.ts': `import axios from 'axios';\nconst early = axios.create();\nexport const bare = () => early.get('/api/widgets');\n`,
        'mobile/later.ts': `import axios from 'axios';\nconst client = axios.create();\nclient.interceptors.request.use((config) => config);\nexport const load = () => client.get('/api/widgets');\n`,
        'web/package.json': '{"name":"tide-web"}',
        'web/a.ts': `export const load = () => fetch('/api/widgets');\n`,
      },
      [serverStub(['GET /api/widgets']), http],
    );
    expect(sites(system)).toEqual(['mobile/later.ts -> GET /api/widgets', 'web/a.ts -> GET /api/widgets']);
    expect(system.issues).toEqual([]);
  });

  it('keeps a default axios call when an interceptor elsewhere in the app sets the base', async () => {
    const system = await scan(
      {
        'mobile/package.json': PHONE,
        'mobile/setup.ts': `import axios from 'axios';\naxios.interceptors.request.use((config) => config);\n`,
        'mobile/a.ts': `import axios from 'axios';\nexport const load = () => axios.get('/api/widgets');\n`,
      },
      [serverStub(['GET /api/widgets']), http],
    );
    expect(sites(system)).toEqual(['mobile/a.ts -> GET /api/widgets']);
  });

  it('does not report a public variable as undeclared where EAS stores it', async () => {
    const system = await scan(
      {
        'mobile/package.json': PHONE,
        'mobile/eas.json': '{"build":{"production":{"environment":"production"}}}',
        'mobile/config.ts': 'export const api = process.env.EXPO_PUBLIC_API_URL;\nexport const secret = process.env.API_SECRET;\n',
        'web/package.json': '{"name":"tide-web"}',
        'web/config.ts': 'export const api = process.env.EXPO_PUBLIC_OTHER_URL;\n',
      },
      [env],
    );
    const undeclared = system.issues.filter((i) => i.kind === 'env/undeclared').map((i) => i.target).sort();
    expect(undeclared).toEqual(['API_SECRET', 'EXPO_PUBLIC_OTHER_URL']);
  });
});

describe('the base address is part of the path', () => {
  const PHONE = JSON.stringify({ name: 'tide-mobile', dependencies: { expo: '54' } });
  const ROUTES = ['GET /api/widgets', 'GET /widgets', 'GET /api/gauges'];
  const call = (url: string) => `export const load = (read: () => string) => {\n  const base = process.env.EXPO_PUBLIC_API_URL;\n  return fetch(\`${url}\`);\n};\n`;
  const eas = (profiles: Record<string, string>) =>
    JSON.stringify({ build: Object.fromEntries(Object.entries(profiles).map(([name, url]) => [name, { env: { EXPO_PUBLIC_API_URL: url } }])) });
  const run = (files: Record<string, string>, pkg = PHONE, options?: Record<string, unknown>) =>
    scan({ 'mobile/package.json': pkg, ...(options ? { 'lay.config.json': JSON.stringify({ packOptions: { http: options } }) } : {}), ...files }, [serverStub(ROUTES), http]);

  it('takes it from the written default', async () => {
    const system = await run({ 'mobile/a.ts': call("${process.env.EXPO_PUBLIC_API_URL ?? 'https://api.tidelog.example/api'}/widgets") });
    expect(sites(system)).toEqual(['mobile/a.ts -> GET /api/widgets']);
  });

  it('takes it from the build profiles', async () => {
    const system = await run({ 'mobile/a.ts': call('${base}/widgets'), 'mobile/eas.json': eas({ production: 'https://api.tidelog.example/api/' }) });
    expect(sites(system)).toEqual(['mobile/a.ts -> GET /api/widgets']);
    expect(system.links.find((l) => l.kind === 'http')?.attrs?.path).toBe('/api/widgets');
  });

  it('links no endpoint when the profiles disagree', async () => {
    const system = await run({
      'mobile/a.ts': call('${base}/widgets'),
      'mobile/eas.json': eas({ production: 'https://api.tidelog.example/api', preview: 'https://preview.tidelog.example' }),
    });
    // no endpoint: the call stays on the variable
    expect(sites(system)).toEqual(['mobile/a.ts -> $EXPO_PUBLIC_API_URL']);
  });

  it('guesses /api for a phone app when nothing is written, and says it is a guess', async () => {
    const system = await run({ 'mobile/a.ts': call('${base}/gauges') });
    expect(sites(system)).toEqual(['mobile/a.ts -> GET /api/gauges']);
    expect(system.links.find((l) => l.kind === 'http')?.confidence).toBe('inferred');
  });

  it('leaves a web package as it was', async () => {
    const system = await run({ 'mobile/a.ts': call('${base}/widgets') }, '{"name":"tide-web"}');
    expect(sites(system)).toEqual(['mobile/a.ts -> GET /widgets']);
  });

  it('matches only the variables listed in apiEnv', async () => {
    const system = await run({ 'mobile/a.ts': call('${process.env.EXPO_PUBLIC_WEATHER_URL}/api/widgets') }, PHONE, { apiEnv: ['EXPO_PUBLIC_API_URL'] });
    expect(sites(system)).toEqual(['mobile/a.ts -> $EXPO_PUBLIC_WEATHER_URL']);
    expect(system.nodes.some((n) => n.id === 'http:env:EXPO_PUBLIC_WEATHER_URL')).toBe(true);
  });

  it('reads the address from extra in the app config', async () => {
    const system = await run({
      'mobile/app.config.ts': "export default { name: 'Tide Log', extra: { apiUrl: process.env.EXPO_PUBLIC_API_URL ?? 'https://api.tidelog.example/api' } };\n",
      'mobile/a.ts': "import Constants from 'expo-constants';\nexport const load = () => fetch(`${Constants.expoConfig?.extra?.apiUrl}/widgets`);\n",
      'mobile/b.ts': "import Constants from 'expo-constants';\nconst extra = Constants.expoConfig!.extra!;\nexport const load = () => fetch(`${extra.apiUrl}/widgets`);\n",
    });
    expect(sites(system)).toEqual(['mobile/a.ts -> GET /api/widgets', 'mobile/b.ts -> GET /api/widgets']);
  });
});
