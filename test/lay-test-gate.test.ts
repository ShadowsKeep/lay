/**
 * `lay test` and `lay test --live` as a gate: nothing tested, or part of a map silently left out, must not
 * pass. Both run through main() on a small project whose links come from the compose pack.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';

const temps: string[] = [];
afterAll(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })));

const COMPOSE = ['services:', '  api:', '    build: .', '    depends_on:', '      - postgres', '      - redis', '  postgres:', '    image: postgres:16', '  redis:', '    image: redis:7', ''].join('\n');
const map = (body: string) => `import { defineMap } from 'lay-map';\nexport default defineMap(${body});\n`;
const OK = "{ from: 'api', to: 'postgres' }";

async function test(files: Record<string, string>, ...flags: string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lay-gate-'));
  temps.push(dir);
  for (const [rel, text] of Object.entries({ 'package.json': '{ "name": "shop", "private": true }', 'docker-compose.yml': COMPOSE, ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  const io = { out: '', err: '' };
  const code = await main(['test', dir, ...flags], { cwd: dir, stdout: (t) => void (io.out += t), stderr: (t) => void (io.err += t) });
  return { code, ...io };
}

describe('lay test --live never passes what it cannot test', () => {
  it.each([
    ['there is no map file', {}, 'no lay.ts or *.lay.ts map files'],
    ['lay.ts is empty', { 'lay.ts': '' }, 'declares no connection that can be checked'],
    ['lay.ts has no links', { 'lay.ts': map('{ links: [] }') }, 'declares no connection that can be checked'],
    ['every name is unknown', { 'lay.ts': map("{ links: [{ from: 'nope', to: 'nada', live: true }] }") }, 'Unknown node "nope"'],
    ['nothing is marked live', { 'lay.ts': map(`{ links: [${OK}] }`) }, 'No live assertions, so nothing was tested'],
    ['the map sits in a routing folder', { 'package.json': '{ "name": "s", "dependencies": { "next": "15" } }', 'app/lay.ts': map("{ links: [{ from: 'api', to: 'postgres', live: true }] }") }, 'routing folder app/'],
    [
      'one live link has a misspelled name',
      { 'lay.ts': map("{ links: [{ from: 'api', to: 'postgres', live: true }, { from: 'api', to: 'postgrez', live: true }] }") },
      'Unknown node "postgrez"',
    ],
  ])('when %s', async (_what, files: Record<string, string>, message) => {
    const run = await test(files, '--live');
    expect(run.code, run.out + run.err).toBe(1);
    expect(run.out).toContain(message);
  });

  it('does not let --all turn a missing or empty map into a pass', async () => {
    const none: Array<Record<string, string>> = [{}, { 'lay.ts': '' }, { 'lay.ts': map('{ links: [] }') }];
    for (const files of none) {
      const run = await test(files, '--live', '--all', '--json');
      expect(run.code, run.out + run.err).toBe(1);
      expect(JSON.parse(run.out)).toMatchObject({ ok: false, problems: [expect.anything()] });
    }
  });

  it('passes a live assertion it could not observe, unless asked to require it', async () => {
    const files = { 'lay.ts': map("{ links: [{ from: 'api', to: 'postgres', live: true }] }") };
    expect((await test(files, '--live')).code).toBe(0);
    expect((await test(files, '--live', '--require-observable')).code).toBe(1);
    // --all is the way to run it over a map with no live marks
    expect((await test({ 'lay.ts': map(`{ links: [${OK}] }`) }, '--live', '--all')).code).toBe(0);
  });

  it('cannot run with the map pack disabled', async () => {
    const run = await test({ 'lay.ts': map(`{ links: [${OK}] }`), 'lay.config.json': '{ "disable": ["map"] }' }, '--live');
    expect(run.code).toBe(2);
    expect(run.err).toContain('the map pack is disabled');
  });
});

describe('lay test does not drop part of a map', () => {
  const failing = "{ from: 'redis', to: 'postgres' }";
  const head = "import { defineMap } from 'lay-map';\n";

  it.each([
    ['push', `const links = [${OK}];\nlinks.push(${failing});\nexport default defineMap({ links });\n`],
    ['push through another name', `const links = [${OK}];\nconst more = links;\nmore.push(${failing});\nexport default defineMap({ links });\n`],
    ['push inside a loop', `const links = [${OK}];\nfor (const from of ['redis']) links.push({ from, to: 'postgres' });\nexport default defineMap({ links });\n`],
    ['a property set later', `const m = { links: [${OK}] };\nm.links = [${failing}];\nexport default defineMap(m);\n`],
    ['an index set later', `const links = [${OK}];\nlinks[1] = ${failing};\nexport default defineMap({ links });\n`],
    ['Object.assign', `const m = { links: [${OK}] };\nObject.assign(m, { links: [${failing}] });\nexport default defineMap(m);\n`],
    ['a helper that adds', `const links = [${OK}];\nfunction add(list: unknown[]) { list.push(${failing}); }\nadd(links);\nexport default defineMap({ links });\n`],
    ['the defined map changed', `const m = defineMap({ links: [${OK}] });\nm.links!.push(${failing});\nexport default m;\n`],
    ['links written twice', `export default defineMap({ links: [${failing}], links: [${OK}] });\n`],
  ])('fails when %s', async (_what, body) => {
    const run = await test({ 'lay.ts': head + body });
    expect(run.code, run.out + run.err).toBe(1);
    expect(run.out).toContain('✗');
  });

  it('accepts code that only reads the map, or uses the same name elsewhere', async () => {
    const body = [
      "const HOSTS = ['postgres'];",
      `const links = [${OK}];`,
      'const names = links.map((l) => l.to).sort();',
      'const copy = [...HOSTS];',
      "copy.push('x');",
      'Object.freeze(links);',
      'console.log(JSON.stringify(links), names);',
      'function other() { const links: number[] = []; links.push(1); return links; }',
      'export const add = (links: string[]) => links.push("a");',
      'export default defineMap({ nodes: { db: { match: HOSTS } }, links });',
    ].join('\n');
    const run = await test({ 'lay.ts': head + body });
    expect(run.code, run.out + run.err).toBe(0);
  });

  it('reads CommonJS and module-typed maps too', async () => {
    const run = await test({
      'lay.cjs': `const { defineMap } = require('lay-map');\nmodule.exports = defineMap({ links: [${OK}] });\n`,
      'billing.lay.mts': map("{ links: [{ from: 'api', to: 'ghost' }] }"),
    });
    expect(run.code).toBe(1);
    expect(run.out).toContain('billing.lay.mts');
    expect(run.out).toContain('lay.cjs');
  });

  it('shows what a strict map leaves out, without failing for it', async () => {
    const run = await test({ 'lay.ts': map("{ strict: true, links: [{ from: 'api', to: 'postgres' }], nodes: { cache: { match: 'redis' } } }") });
    expect(run.code, run.out).toBe(0);
    expect(run.out).toContain('not declared: api -> redis');
    expect(run.out).toContain('1 passed · 0 failed');
  });
});
