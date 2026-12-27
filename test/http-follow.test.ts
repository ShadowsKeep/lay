/** A request written in a helper, drawn at the code that asks for it. All projects are made up. */
import ts from 'typescript';
import { afterAll, describe, expect, it, vi } from 'vitest';
import http from '../src/system/packs/http/index.js';
import { ContextCore } from '../src/system/runtime/context.js';
import { runPackOnFixture } from '../src/system/testing.js';
import { makeProject, removeProjects, serverStub, sites } from './helpers/project.js';

afterAll(removeProjects);

const ROUTES = ['GET /api/widgets', 'GET /api/widgets/:id', 'POST /api/widgets', 'GET /api/categories', 'POST /api/auth/refresh'];
const run = (files: Record<string, string>, routes: string[] = ROUTES) => runPackOnFixture(makeProject(files), [serverStub(routes), http]);

describe('imports that are not relative', () => {
  const api = "import axios from 'axios';\nexport const client = axios.create();\n";
  const use = (from: string) => `import { client } from '${from}';\nexport const load = () => client.get('/api/widgets');\n`;

  it('follows a workspace package built to dist and a tsconfig path', async () => {
    const system = await run({
      'packages/api/package.json': '{"name":"@tide/api","main":"dist/index.js"}',
      'packages/api/src/index.ts': api,
      'mobile/package.json': '{"name":"tide-mobile"}',
      'mobile/a.ts': use('@tide/api'),
      'mobile/tsconfig.base.json': '{"compilerOptions":{"paths":{"@lib/*":["./lib/*"]}}}',
      'mobile/tsconfig.json': '{\n  // comments are allowed here\n  "extends": "./tsconfig.base"\n}',
      'mobile/lib/client.ts': api,
      'mobile/b.ts': use('@lib/client'),
    });
    expect(sites(system)).toEqual(['mobile/a.ts -> GET /api/widgets', 'mobile/b.ts -> GET /api/widgets']);
  });

  it('follows the exports of a workspace package, with its subpaths', async () => {
    const system = await run({
      'packages/api/package.json': '{"name":"@tide/api","exports":{".":{"import":"./dist/index.mjs"},"./extra":"./dist/extra.js"}}',
      'packages/api/src/index.ts': api,
      'packages/api/src/extra.ts': api,
      'web/package.json': '{"name":"tide-web"}',
      'web/a.ts': use('@tide/api'),
      'web/b.ts': use('@tide/api/extra'),
    });
    expect(sites(system)).toEqual(['web/a.ts -> GET /api/widgets', 'web/b.ts -> GET /api/widgets']);
  });
});

// A made-up app: an API folder with a helper, and screens that call it.
const PKG = '{"name":"tide-app","dependencies":{"expo":"54","axios":"1"}}';
const HEAD = "const API = process.env.EXPO_PUBLIC_API_URL;\n";
const REQUEST = `${HEAD}export async function request(path: string, init?: RequestInit) {
  const res = await fetch(\`\${API}/api\${path}\`, init);
  if (res.status === 401) await fetch(\`\${API}/api/auth/refresh\`, { method: 'POST' });
  return res.json();
}
`;
const API = `import { request } from './request';
export const api = {
  widgets: () => request('/widgets'),
  widget: (id: string) => request(\`/widgets/\${id}\`),
  add(body: unknown) {
    return request('/widgets', { method: 'POST', body: JSON.stringify(body) });
  },
  categories: () => request('/categories'),
};
`;
const app = (files: Record<string, string>, routes?: string[]) =>
  run({ 'package.json': PKG, 'src/api/request.ts': REQUEST, 'src/api/index.ts': API, ...files }, routes);
/** Targets of the links drawn from one file, sorted. */
const from = (system: Parameters<typeof sites>[0], file: string) =>
  sites(system)
    .filter((s) => s.startsWith(`${file} -> `))
    .map((s) => s.slice(file.length + 4));
const linkFrom = (system: Parameters<typeof sites>[0], file: string) =>
  system.links.find((l) => l.kind === 'http' && l.evidence?.some((e) => e.file === file));

describe('a request written in a helper', () => {
  it('is drawn at the caller of a plain helper', async () => {
    const system = await app({ 'app/a.ts': "import { request } from '../src/api/request';\nexport const load = () => request('/widgets');\n" });
    expect(from(system, 'app/a.ts')).toEqual(['GET /api/widgets']);
    expect(linkFrom(system, 'app/a.ts')?.attrs?.through).toEqual(['request']);
    expect(linkFrom(system, 'app/a.ts')?.confidence).toBe('inferred');
  });

  it('follows an object of functions through an index file, two layers deep', async () => {
    const system = await app({
      'app/list.ts': "import { api } from '../src/api';\nexport const load = () => api.widgets();\n",
      'app/one.ts': "import { api } from '../src/api';\nexport const load = (id: string) => api.widget(id);\n",
      'app/new.ts': "import { api } from '../src/api';\nexport const save = (body: unknown) => api.add(body);\n",
      'app/ns.ts': "import * as all from '../src/api';\nexport const load = () => all.api.categories();\n",
    });
    expect(from(system, 'app/list.ts')).toEqual(['GET /api/widgets']);
    expect(from(system, 'app/one.ts')).toEqual(['GET /api/widgets/:id']);
    expect(from(system, 'app/new.ts')).toEqual(['POST /api/widgets']);
    expect(from(system, 'app/ns.ts')).toEqual(['GET /api/categories']);
  });

  it('is drawn the same in a folder so large that the shared store has let go of the trees', async () => {
    const files = {
      'app/a.ts': "import { request } from '../src/api/request';\nexport const load = () => request('/widgets');\n",
      'app/list.ts': "import { api } from '../src/api';\nexport const load = () => api.widgets();\n",
    };
    const shared = await app(files);
    const ast = vi.spyOn(ContextCore.prototype, 'ast').mockImplementation(function (this: ContextCore, rel) {
      const text = this.readText(rel);
      return text === undefined ? undefined : ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
    });
    try {
      const system = await app(files);
      expect(from(system, 'app/list.ts')).toEqual(['GET /api/widgets']);
      expect(sites(system)).toEqual(sites(shared));
    } finally {
      ast.mockRestore();
    }
  });

  it('keeps a token refresh inside the helper, whatever its shape', async () => {
    const shapes = ['${API}/api${path}', '${API}${path}', '${API}/${path}'];
    for (const shape of shapes) {
      const helper = `${HEAD}async function refresh() {
  await fetch(\`\${API}/api/auth/refresh\`, { method: 'POST' });
}
export async function request(path: string) {
  const url = \`${shape}\`;
  const res = await fetch(url);
  if (res.status === 401) await refresh();
  return res.json();
}
`;
      const value = shape === '${API}/api${path}' ? '/widgets' : shape === '${API}${path}' ? '/api/widgets' : 'api/widgets';
      const system = await run({
        'package.json': PKG,
        'src/request.ts': helper,
        'app/a.ts': `import { request } from '../src/request';\nexport const load = () => request('${value}');\n`,
      });
      expect(from(system, 'app/a.ts'), shape).toEqual(['GET /api/widgets']);
      expect(from(system, 'src/request.ts'), shape).toContain('POST /api/auth/refresh');
    }
  });

  it('follows a class, reading this and the constructor argument', async () => {
    const system = await app({
      'src/client.ts': `export class Client {
  constructor(private baseUrl: string) {}
  widgets() {
    return fetch(\`\${this.baseUrl}/api/widgets\`);
  }
  one(id: string) {
    return this.send(\`/api/widgets/\${id}\`);
  }
  send(path: string) {
    return fetch(this.baseUrl + path);
  }
}
`,
      'app/a.ts': "import { Client } from '../src/client';\nconst client = new Client(process.env.EXPO_PUBLIC_API_URL!);\nexport const load = () => client.widgets();\n",
      'app/b.ts': "import { Client } from '../src/client';\nexport const load = (id: string) => new Client(process.env.EXPO_PUBLIC_API_URL!).one(id);\n",
    });
    expect(from(system, 'app/a.ts')).toEqual(['GET /api/widgets']);
    expect(from(system, 'app/b.ts')).toEqual(['GET /api/widgets/:id']);
  });

  it('fills in the method and the path', async () => {
    const system = await app({
      'src/call.ts': `${HEAD}export const call = (method: string, path: string) => fetch(\`\${API}/api\${path}\`, { method });\n`,
      'app/a.ts': "import { call } from '../src/call';\nexport const save = () => call('POST', '/widgets');\n",
    });
    expect(from(system, 'app/a.ts')).toEqual(['POST /api/widgets']);
  });

  it('counts a queryFn given by name, and a hook that wraps one', async () => {
    const system = await app({
      'src/hooks/widgets.ts': "import { useQuery } from '@tanstack/react-query';\nimport { api } from '../api';\nexport const useWidgets = () => useQuery({ queryKey: ['w'], queryFn: () => api.widgets() });\n",
      'app/a.ts': "import { useQuery } from '@tanstack/react-query';\nimport { api } from '../src/api';\nexport const Screen = () => useQuery({ queryKey: ['w'], queryFn: api.widgets });\n",
      'app/b.ts': "import { useWidgets } from '../src/hooks/widgets';\nexport const Screen = () => useWidgets();\n",
    });
    expect(from(system, 'app/a.ts')).toEqual(['GET /api/widgets']);
    expect(from(system, 'app/b.ts')).toEqual(['GET /api/widgets']);
  });

  it('draws nothing where a factory only builds the functions', async () => {
    const system = await app({
      'src/factory.ts': "import { request } from './api/request';\nexport const createApi = () => ({ widgets: () => request('/widgets') });\n",
      'app/a.ts': "import { createApi } from '../src/factory';\nconst api = createApi();\nexport const load = () => api.widgets();\n",
    });
    expect(from(system, 'app/a.ts')).toEqual(['GET /api/widgets']);
    expect(linkFrom(system, 'app/a.ts')?.evidence?.filter((e) => e.file === 'app/a.ts').map((e) => e.line)).toEqual([3]);
  });

  it('follows an imported client with no library name in its text, and a renamed default export', async () => {
    const system = await app({
      'src/http.ts': "import axios from 'axios';\nexport const client = axios.create();\n",
      'src/get.ts': "import { client } from './http';\nexport const getWidgets = () => client.get('/api/widgets');\n",
      'src/send.ts': `${HEAD}export default function request(path: string) {\n  return fetch(\`\${API}/api\${path}\`);\n}\n`,
      'app/a.ts': "import { getWidgets } from '../src/get';\nexport const load = () => getWidgets();\n",
      'app/b.ts': "import send from '../src/send';\nexport const load = () => send('/categories');\n",
    });
    expect(from(system, 'app/a.ts')).toEqual(['GET /api/widgets']);
    expect(from(system, 'app/b.ts')).toEqual(['GET /api/categories']);
  });

  it('draws both requests of a hook that makes two', async () => {
    const system = await app({
      'src/hooks/thing.ts': "import { api } from '../api';\nexport function useThing(id: string) {\n  api.widget(id);\n  api.categories();\n}\n",
      'app/a.ts': "import { useThing } from '../src/hooks/thing';\nexport const Screen = () => useThing('1');\n",
    });
    expect(from(system, 'app/a.ts')).toEqual(['GET /api/categories', 'GET /api/widgets/:id']);
  });

  it('follows a helper in a web package that hands its parameter to axios', async () => {
    const system = await run({
      'package.json': '{"name":"tide-web","dependencies":{"axios":"1"}}',
      'src/get.ts': "import axios from 'axios';\nexport const get = (url: string) => axios.get(url);\n",
      'src/a.ts': "import { get } from './get';\nexport const load = () => get('/api/widgets');\n",
    });
    expect(from(system, 'src/a.ts')).toEqual(['GET /api/widgets']);
  });

  it('matches no route with the text before a path parameter', async () => {
    const system = await run(
      {
        'package.json': '{"name":"tide-web"}',
        'src/mobile.ts': "export const mobile = (path: string) => fetch(`/api/mobile${path}`);\nregister(mobile);\n",
        'src/a.ts': "import { mobile } from './mobile';\nexport const load = () => mobile('/x/y');\n",
      },
      [...ROUTES, 'GET /api/mobile', 'GET /api/mobile/{id}'],
    );
    expect(sites(system)).toEqual([]);
  });

  it('stops at recursion and after four functions', async () => {
    const system = await run({
      'package.json': '{"name":"tide-web"}',
      'src/loop.ts': "export function ping() {\n  pong();\n}\nexport function pong() {\n  ping();\n  fetch('/api/categories');\n}\n",
      'src/deep.ts': "export const f5 = () => fetch('/api/widgets');\nexport const f4 = () => f5();\nexport const f3 = () => f4();\nexport const f2 = () => f3();\nexport const f1 = () => f2();\n",
      'src/a.ts': "import { ping } from './loop';\nexport const go = () => ping();\n",
      'src/b.ts': "import { f1 } from './deep';\nexport const go = () => f1();\n",
      'src/c.ts': "import { f2 } from './deep';\nexport const go = () => f2();\n",
    });
    expect(from(system, 'src/a.ts')).toEqual(['GET /api/categories']);
    expect(from(system, 'src/b.ts')).toEqual([]);
    expect(from(system, 'src/c.ts')).toEqual(['GET /api/widgets']);
  });

  it('raises no unknown-endpoint warning of its own', async () => {
    const system = await run({
      'package.json': '{"name":"tide-web"}',
      'src/api/here.ts': "export const route = () => fetch('/api/widgets');\nexport const get = (path: string) => fetch(`/api/${path}`);\n",
      'src/a.ts': "import { get } from './api/here';\nexport const go = () => get('nope/deeper');\n",
    });
    expect(system.issues.filter((i) => i.kind === 'http/unknown-endpoint')).toEqual([]);
  });
});

describe('the report inside a helper', () => {
  const screens = {
    'app/a.ts': "import { api } from '../src/api';\nexport const load = () => api.widgets();\nexport const one = (id: string) => api.widget(id);\nexport const save = (b: unknown) => api.add(b);\n",
    'app/b.ts': "import { useKinds } from '../src/hooks/kinds';\nexport const Screen = () => useKinds();\n",
    'src/hooks/kinds.ts': "import { api } from '../api';\nexport const useKinds = () => useQuery({ queryFn: () => api.categories() });\n",
  };
  const inside = (system: Parameters<typeof sites>[0], folder: string) => sites(system).filter((s) => s.startsWith(folder));

  it('goes when every use was followed, but a held request stays', async () => {
    const system = await app(screens);
    expect(inside(system, 'src/api/')).toEqual(['src/api/request.ts -> POST /api/auth/refresh']);
    expect(inside(system, 'src/hooks/')).toEqual([]);
    expect(from(system, 'app/a.ts')).toEqual(['GET /api/widgets', 'GET /api/widgets/:id', 'POST /api/widgets']);
    expect(from(system, 'app/b.ts')).toEqual(['GET /api/categories']);
  });

  it('stays when the helper is also handed on as a value', async () => {
    const system = await app({ ...screens, 'app/c.ts': "import { request } from '../src/api/request';\nexport const Screen = () => useSWR('/widgets', request);\n" });
    expect(inside(system, 'src/api/')).toContain('src/api/request.ts -> $EXPO_PUBLIC_API_URL');
  });

  it('stays for a function nobody calls, and for an object that is passed around', async () => {
    const unused = await app({
      'src/api/users.ts': "import { request } from './request';\nexport const list = () => request('/categories');\n",
      'app/a.ts': "import { request } from '../src/api/request';\nexport const load = () => request('/widgets');\n",
    });
    expect(inside(unused, 'src/api/')).toContain('src/api/users.ts -> GET /api/categories');

    const passed = await app({ ...screens, 'app/c.ts': "import { api } from '../src/api';\nregister(api);\n" });
    expect(inside(passed, 'src/api/')).toContain('src/api/index.ts -> GET /api/widgets');
  });

  it('stays in a route handler, which the framework calls', async () => {
    const system = await app({
      'app/api/sync+api.ts': "export async function GET() {\n  return fetch('https://api.stripe.com/v1/charges');\n}\n",
      'src/again.ts': "import { GET } from '../app/api/sync+api';\nexport const again = () => GET();\n",
    });
    expect(inside(system, 'app/api/')).toContain('app/api/sync+api.ts -> Stripe');
  });

  it('keeps the warning it raised', async () => {
    const system = await run({
      'package.json': '{"name":"tide-web"}',
      'src/api/here.ts': "export const route = () => fetch('/api/widgets');\nexport const load = () => fetch('/api/nope');\n",
      'src/a.ts': "import { load, route } from './api/here';\nexport const go = () => {\n  load();\n  route();\n};\n",
    });
    expect(system.issues.filter((i) => i.kind === 'http/unknown-endpoint').map((i) => i.file)).toEqual(['src/api/here.ts']);
    expect(inside(system, 'src/api/')).toEqual([]);
    expect(from(system, 'src/a.ts')).toEqual(['GET /api/widgets']);
  });

  it('stays when the only caller is too far away to see it', async () => {
    const system = await run({
      'package.json': '{"name":"tide-web"}',
      'src/deep.ts': "export const f5 = () => fetch('/api/widgets');\nconst f4 = () => f5();\nconst f3 = () => f4();\nconst f2 = () => f3();\nexport const f1 = () => f2();\n",
      'src/a.ts': "import { f1 } from './deep';\nexport const go = () => f1();\n",
    });
    expect(sites(system)).toContain('src/deep.ts -> GET /api/widgets');
  });
});

describe('a large file', () => {
  it('is not read over again for every call on a variable', async () => {
    const lines = ["import axios from 'axios';", 'let client: any;', 'export const setup = () => {\n  client ??= axios.create();\n};', "export const load = () => client.get('/api/widgets');"];
    for (let i = 0; i < 3000; i++) lines.push(`export const f${i} = () => {\n  let bag${i}: any;\n  bag${i} = new Map();\n  return bag${i}.get('k');\n};`);
    const started = Date.now();
    const system = await run({ 'package.json': '{"name":"tide-web","dependencies":{"axios":"1"}}', 'src/big.ts': lines.join('\n') });
    expect(Date.now() - started).toBeLessThan(5000);
    // a client built later into the variable is still a client
    expect(sites(system)).toContain('src/big.ts -> GET /api/widgets');
  }, 120_000);
});

describe('when the code does not say which', () => {
  it('draws nothing through a factory that may give either of two objects', async () => {
    const system = await run({
      'package.json': '{"name":"tide-web"}',
      'src/api.ts': "const admin = { list: () => fetch('/api/categories') };\nconst pub = { list: () => fetch('/api/widgets') };\nexport function client(isAdmin: boolean) {\n  if (isAdmin) return admin;\n  return pub;\n}\n",
      'src/a.ts': "import { client } from './api';\nexport const load = () => client(false).list();\n",
    });
    expect(from(system, 'src/a.ts')).toEqual([]);
  });

  it('keeps the request inside when one caller was too far away to follow', async () => {
    const system = await run({
      'shared/package.json': '{"name":"@tide/shared","main":"src/index.ts"}',
      'shared/src/index.ts': "export function h() {\n  return fetch('https://api.example.test/api/widgets');\n}\n",
      'a/package.json': '{"name":"a"}',
      'a/src/chain.ts': "import { h } from '@tide/shared';\nconst f4 = () => h();\nconst f3 = () => f4();\nconst f2 = () => f3();\nexport const f1 = () => f2();\n",
      'a/src/screen.ts': "import { f1 } from './chain';\nexport const load = () => f1();\n",
      'b/package.json': '{"name":"b"}',
      'b/src/screen.ts': "import { h } from '@tide/shared';\nexport const load = () => h();\n",
    });
    expect(sites(system).filter((s) => s.startsWith('a/'))).toContain('a/src/chain.ts -> api.example.test');
    expect(sites(system).filter((s) => s.startsWith('b/'))).toEqual(['b/src/screen.ts -> api.example.test']);
  });

  it('knows a base is set later from the package that makes the axios call, not the one that asks', async () => {
    const system = await run({
      'packages/api/package.json': '{"name":"@tide/api","main":"src/index.ts","dependencies":{"axios":"1"}}',
      'packages/api/src/index.ts': "import axios from 'axios';\naxios.interceptors.request.use((c) => c);\nexport const getWidgets = () => axios.get('/api/widgets');\n",
      'mobile/package.json': '{"name":"tide-mobile","dependencies":{"expo":"54","@tide/api":"*"}}',
      'mobile/app/index.ts': "import { getWidgets } from '@tide/api';\nexport const load = () => getWidgets();\n",
    });
    expect(from(system, 'mobile/app/index.ts')).toEqual(['GET /api/widgets']);
  });
});

describe('when two answers look alike', () => {
  it('draws nothing through a factory that builds one class two ways', async () => {
    const system = await run({
      'package.json': '{"name":"tide-web"}',
      'src/api.ts':
        "export class Api {\n  constructor(private base: string) {}\n  list() {\n    return fetch(`${this.base}/api/widgets`);\n  }\n}\nexport function client(isAdmin: boolean) {\n  if (isAdmin) return new Api('https://admin.example.test');\n  return new Api('https://api.example.test');\n}\n",
      'src/a.ts': "import { client } from './api';\nexport const load = () => client(false).list();\n",
    });
    expect(from(system, 'src/a.ts')).toEqual([]);
  });

  it('still follows a factory that builds one class the same way twice', async () => {
    const system = await run({
      'package.json': '{"name":"tide-web"}',
      'src/api.ts':
        "export class Api {\n  constructor(private base: string) {}\n  list() {\n    return fetch(`${this.base}/api/widgets`);\n  }\n}\nconst BASE = 'https://api.example.test';\nexport function client(quiet: boolean) {\n  if (quiet) return new Api(BASE);\n  return new Api(BASE);\n}\n",
      'src/a.ts': "import { client } from './api';\nexport const load = () => client(false).list();\n",
    });
    expect(from(system, 'src/a.ts')).toEqual(['api.example.test']);
  });

  it('counts a base set later by the app that asks, as well', async () => {
    const system = await run({
      'packages/api/package.json': '{"name":"@tide/api","main":"src/index.ts","dependencies":{"axios":"1"}}',
      'packages/api/src/index.ts': "import axios from 'axios';\nexport const getWidgets = () => axios.get('/api/widgets');\n",
      'mobile/package.json': '{"name":"tide-mobile","dependencies":{"expo":"54","axios":"1","@tide/api":"*"}}',
      'mobile/app/_layout.ts': "import axios from 'axios';\naxios.interceptors.request.use((c) => c);\n",
      'mobile/app/index.ts': "import { getWidgets } from '@tide/api';\nexport const load = () => getWidgets();\n",
    });
    expect(from(system, 'mobile/app/index.ts')).toEqual(['GET /api/widgets']);
  });
});
