import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import mapPack from '../src/system/packs/map/index.js';
import { mapTestReport } from '../src/system/packs/map/report.js';
import { runPackOnFixture } from '../src/system/testing.js';
import { definePack } from '../src/system/types.js';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => fs.readFileSync(path.join(repo, rel), 'utf8');

const temps: string[] = [];
afterAll(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lay-map-test-'));
  temps.push(dir);
  for (const [rel, text] of Object.entries({ 'package.json': '{ "name": "t", "private": true }', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

const services = definePack({
  name: 'fake',
  detect: () => true,
  extract(ctx, emit) {
    const site = ctx.evidenceAtLine('package.json', 1);
    for (const name of ['intake-shippo', 'intake-ups', 'postgres']) emit.node({ id: `x:service:${name}`, kind: 'service', name });
    emit.node({ id: 'x:external:shippo', kind: 'external', name: 'Shippo', attrs: { host: 'api.shippo.com' } });
    emit.link({ kind: 'connects', from: 'x:service:intake-ups', to: 'x:service:postgres', evidence: [site] });
  },
});

const run = (dir: string) => runPackOnFixture(dir, [services, mapPack], { dependencies: false });

describe('the lay-map package', () => {
  const manifest = JSON.parse(read('packages/lay-map/package.json'));

  it('is free of side effects and dependencies and exports the runtime entry points', () => {
    expect(manifest).toMatchObject({ name: 'lay-map', type: 'module', types: './index.d.ts' });
    // only the capture preload does something when it is merely loaded; defineMap can be shaken out
    expect(manifest.sideEffects).toEqual(['./runtime/register.cjs', './runtime/register.mjs']);
    expect(manifest.dependencies).toBeUndefined();
    expect(manifest.peerDependencies).toBeUndefined();
    expect(manifest.exports['.']).toEqual({ types: './index.d.ts', default: './index.js' });
    expect(manifest.exports['./register']).toEqual({ require: './runtime/register.cjs', import: './runtime/register.mjs', default: './runtime/register.cjs' });
    // the object form: a bare string would make TypeScript look for web.d.mts and find no types
    expect(manifest.exports['./web']).toEqual({ types: './runtime/web.d.ts', default: './runtime/web.mjs' });
  });

  it('carries the licence of the repository and says where it comes from', () => {
    expect(manifest).toMatchObject({ license: 'MIT', repository: { url: expect.stringContaining('ShadowsKeep/lay'), directory: 'packages/lay-map' } });
    expect(manifest.files).toContain('LICENSE');
    const text = (rel: string): string => read(rel).replace(/\r\n/g, '\n');
    expect(text('packages/lay-map/LICENSE')).toBe(text('LICENSE'));
  });

  it('defineMap returns its argument', async () => {
    const { defineMap } = await import('../packages/lay-map/index.js');
    const map = { links: [{ from: 'a', to: 'b' }] };
    expect(defineMap(map)).toBe(map);
  });
});

describe('reading maps as people write them', () => {
  it('handles a byte order mark, Windows line endings, match lists and * patterns', async () => {
    const lines = [
      "import { defineMap } from 'lay-map';",
      'export default defineMap({',
      '  nodes: {',
      "    ups: { match: ['not-there', '*-ups'] },",
      "    either: { match: 'intake-*' },",
      '  },',
      '  links: [',
      "    { from: 'ups', to: 'postgres' },",
      "    { from: 'either', to: 'postgres' },",
      '  ],',
      '});',
    ];
    const dir = project({ 'lay.ts': '\uFEFF' + lines.join('\r\n'), 'src/a.ts': '// header\r\n// @lay connects postgres\r\nexport const a = 1;\r\n' });
    const report = mapTestReport(await run(dir));
    expect(report.files.map((f) => [f.file, f.assertions.map((a) => [a.line, a.status, a.label])])).toEqual([
      [
        'lay.ts',
        [
          [8, 'pass', 'ups -> postgres'],
          [9, 'fail', 'either -> postgres'],
        ],
      ],
      ['src/a.ts', [[2, 'fail', '@lay connects postgres']]],
    ]);
    expect(report.files[0].assertions[1].message).toContain('matches several nodes');
  });

  it('fails a map in which nothing was tested because every link is optional', async () => {
    const dir = project({ 'lay.ts': "import { defineMap } from 'lay-map';\nexport default defineMap({ links: [{ from: 'postgres', to: 'Shippo', optional: true }] });\n" });
    const report = mapTestReport(await run(dir));
    expect([report.passed, report.failed]).toEqual([0, 1]);
    expect(report.files[0].assertions.map((a) => [a.status, a.label])).toEqual([
      ['fail', 'map'],
      ['skip', 'postgres -> Shippo [optional]'],
    ]);
  });

  it('says so when a name was only matched by a part of it', async () => {
    const dir = project({ 'lay.ts': "import { defineMap } from 'lay-map';\nexport default defineMap({ links: [{ from: 'ups', to: 'postgres' }] });\n" });
    const [assertion] = mapTestReport(await run(dir)).files[0].assertions;
    expect(assertion.status).toBe('pass');
    expect(assertion.message).toContain('["ups" read as intake-ups, a partial name match]');
    expect(assertion.message).not.toContain('"postgres" read as');
    const declared = (await run(project({ 'lay.ts': "import { defineMap } from 'lay-map';\nexport default defineMap({ links: [{ from: 'ups', to: 'Shippo' }] });\n" }))).links.find((l) => l.to === 'x:external:shippo')!;
    expect(declared.confidence).toBe('inferred');
  });

  it.each(['packages/lay-map/README.md', 'docs/USER-MAP.md'])('every example in %s can be read', async (doc) => {
    const blocks = Array.from(read(doc).matchAll(/```ts\n([\s\S]*?)```/g), (m) => m[1]);
    expect(blocks.length).toBeGreaterThan(0);
    const files: Record<string, string> = {};
    blocks.forEach((code, i) => (files[code.includes('defineMap(') ? `example${i}.lay.ts` : `src/example${i}.ts`] = code));
    const system = await run(project(files));
    expect(system.packs.find((p) => p.name === 'map')!.error).toBeUndefined();
    expect(system.issues.filter((i) => i.kind === 'map/unparsable')).toEqual([]);
    expect(mapTestReport(system).files.length).toBe(blocks.length);
  });
});
