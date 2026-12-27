import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import env from '../src/system/packs/env/index.js';
import { findReads } from '../src/system/packs/env/reads.js';
import http from '../src/system/packs/http/index.js';
import { ContextCore } from '../src/system/runtime/context.js';
import { lightModel, runPackOnFixture } from '../src/system/testing.js';
import type { SystemModel } from '../src/system/types.js';
import { folder } from './one-at-a-time.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, 'fixtures/system-http/env');
const run = () => runPackOnFixture(root, [env], { dependencies: false });

let system: SystemModel;
beforeAll(async () => {
  system = await run();
});

const short = (id: string) => id.replace(/^env:config:/, '');

describe('env pack', () => {
  it('applies when there is an env example or an env read', () => {
    const report = system.packs.find((p) => p.name === 'env')!;
    expect(report).toMatchObject({ applied: true, reason: 'env example .env.example' });
    expect(report.error).toBeUndefined();
  });

  it('makes one config node per declaration file, with names only', () => {
    expect(system.nodes.filter((n) => n.kind === 'config').map((n) => [n.name, n.attrs])).toEqual([
      ['.env.example', { keys: ['API_KEY', 'DATABASE_URL', 'LOOPED_ONE', 'OPENAI_API_KEY', 'OPTIONAL_LIMIT', 'PRIVATE_KEY', 'UNUSED_FLAG'], source: 'example' }],
      ['app/variables.ts', { keys: ['MANIFEST_SECRET', 'MANIFEST_UNREAD'], source: 'app-manifest' }],
      ['docker-compose.yml', { keys: ['DATABASE_URL', 'QUEUE_NAME', 'REDIS_URL'], source: 'compose' }],
      ['eas.json', { keys: ['EXPO_PUBLIC_API'], source: 'eas' }],
      ['local-settings.example.json', { keys: ['SETTINGS_ONE', 'SETTINGS_TWO', 'SHIPPING_TOKEN'], source: 'settings-example' }],
      ['packages/other/.env.example', { keys: ['SIBLING_VAR'], source: 'example' }],
      ['turbo.json', { keys: ['BUILD_ID', 'TELEMETRY_*'], source: 'turbo' }],
      ['wrangler.toml', { keys: ['EDGE_FLAG', 'PROD_ONLY'], source: 'wrangler' }],
    ]);
  });

  it('links readers to the closest declaration, never to a sibling package', () => {
    expect(
      system.links.filter((l) => l.kind === 'uses').map((l) => [l.from, short(l.to), l.confidence, l.attrs?.vars, l.evidence.map((e) => `${e.file}:${e.line}`).join(' ')]),
    ).toEqual([
      ['code:app:.', '.env.example', 'declared', ['API_KEY', 'DATABASE_URL', 'OPTIONAL_LIMIT'], 'src/main.ts:1 src/main.ts:2 src/main.ts:14'],
      ['code:app:.', 'docker-compose.yml', 'declared', ['QUEUE_NAME', 'REDIS_URL'], 'src/main.ts:5 src/main.ts:12'],
      ['code:app:.', 'eas.json', 'declared', ['EXPO_PUBLIC_API'], 'src/main.ts:13'],
      ['code:app:.', 'local-settings.example.json', 'inferred', ['SETTINGS_ONE', 'SHIPPING_TOKEN'], 'src/main.ts:16 src/main.ts:23'],
      ['code:app:.', 'turbo.json', 'declared', ['BUILD_ID', 'TELEMETRY_URL'], 'src/main.ts:10 src/main.ts:11'],
      ['code:app:.', 'wrangler.toml', 'declared', ['EDGE_FLAG', 'PROD_ONLY'], 'src/main.ts:8 src/main.ts:9'],
      ['code:app:app', 'app/variables.ts', 'declared', ['MANIFEST_SECRET'], 'app/handler.ts:4'],
    ]);
  });

  it('reports variables read but declared nowhere, once per file, without built-ins or writes', () => {
    expect(system.issues.filter((i) => i.kind === 'env/undeclared').map((i) => [i.severity, i.file, i.line, i.col, i.id.split('|')[2]])).toEqual([
      ['warn', 'app/handler.ts', 5, 3, 'APP_MISSING'],
      ['warn', 'src/main.ts', 3, 24, 'MISSING_ONE'],
      ['warn', 'src/main.ts', 32, 22, 'PUBLIC_SITE_TITLE'],
      ['warn', 'src/main.ts', 34, 23, 'BASE_URL'],
      ['warn', 'src/page.astro', 2, 19, 'PUBLIC_ANALYTICS'],
    ]);
  });

  it('reports only example entries nothing reads or mentions', () => {
    expect(system.issues.filter((i) => i.kind === 'env/unused').map((i) => [i.severity, i.file, i.line, i.message])).toEqual([
      ['info', '.env.example', 4, 'UNUSED_FLAG is declared in .env.example but never read'],
      ['info', '.env.example', 7, 'PRIVATE_KEY is declared in .env.example but never read'],
    ]);
  });

  it('never reads real env files', () => {
    const all = JSON.stringify(system);
    expect(all).not.toContain('SENTINEL');
    expect(all).not.toContain('ONLY_IN_DOTENV');
    expect(all).not.toContain('.env.local');
    expect(all).not.toContain('.env.production');
  });

  it('skips build output', () => {
    expect(JSON.stringify(system)).not.toContain('BUNDLE_ONLY');
  });

  it('leaves the http pack off when nothing calls out', async () => {
    const report = (await runPackOnFixture(root, [env, http], { dependencies: false })).packs.find((p) => p.name === 'http')!;
    expect(report.applied).toBe(false);
  });

  it('is deterministic', async () => {
    const strip = (s: SystemModel) => JSON.stringify({ ...s, generatedAt: '', packs: s.packs.map((p) => ({ ...p, ms: 0 })) });
    expect(strip(await run())).toBe(strip(system));
  });
});

describe('looking for reads', () => {
  const files = {
    'env.ts': 'export const env = (name: string) => process.env[name];\n',
    'direct.ts': 'export const url = process.env.API_URL;\n',
    'helped.ts': "import { env } from './env';\nexport const key = env('API_KEY');\n",
    'plain.ts': "import { env } from './env';\nexport const word = 'nothing to see';\n",
    'some.test.ts': 'const limit = process.env.TEST_LIMIT;\n',
    'page.vue': '<script>process.env.VUE_NAME</script>\n',
  };
  const look = async (tests: 'skip' | 'too' | 'only') => {
    const root = folder(files);
    const ctx = new ContextCore(root, await lightModel(root), {}, () => {}).forPack('env', () => {});
    const parsed = new Set<string>();
    const names = findReads({ ...ctx, packages: ctx.packages, ast: (rel) => (parsed.add(rel), ctx.ast(rel)) }, tests).map((r) => r.name);
    return { names, parsed: [...parsed].sort() };
  };

  it('parses only files that can hold one, a helper of another file included', async () => {
    expect(await look('skip')).toEqual({ names: ['API_URL', 'API_KEY', 'VUE_NAME'], parsed: ['direct.ts', 'env.ts', 'helped.ts'] });
  });

  it('adds the tests, or looks at them alone', async () => {
    expect((await look('too')).names).toEqual(['API_URL', 'API_KEY', 'TEST_LIMIT', 'VUE_NAME']);
    expect(await look('only')).toEqual({ names: ['TEST_LIMIT'], parsed: ['some.test.ts'] });
  });
});
