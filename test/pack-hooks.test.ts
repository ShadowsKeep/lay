/** What a pack for another language needs from lay: settings, outside services, vendor/ and app folders. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isIgnoredWatchPath } from '../src/cli-main.js';
import { runSystem } from '../src/system/runtime/run.js';
import { isPackInput } from '../src/system/session.js';
import { lightModel } from '../src/system/testing.js';
import { type LayPack, type SystemModel, definePack } from '../src/system/types.js';

const made: string[] = [];

function project(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lay-hooks-'));
  made.push(root);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

async function scan(root: string, pack: LayPack): Promise<SystemModel> {
  return runSystem({ root, model: await lightModel(root), localPacks: false, extraPacks: [pack] });
}

const reader = (names: Array<[name: string, hasDefault?: boolean]>) =>
  definePack({
    name: 'reader',
    detect: () => true,
    extract(ctx, emit) {
      for (const [name, hasDefault] of names) emit.envRead({ name, site: ctx.evidenceAtLine('app.php', 1), hasDefault });
    },
  });

const undeclared = (system: SystemModel) => system.issues.filter((i) => i.kind === 'env/undeclared').map((i) => i.target);

afterAll(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

describe('settings read in another language', () => {
  it('are counted by the env pack, and a default value is not an error', async () => {
    const root = project({ 'app.php': '<?php\n', '.env.example': 'DECLARED=1\nNEVER_READ=1\n' });
    const system = await scan(root, reader([['DECLARED'], ['UNDECLARED'], ['DEFAULTED', true]]));
    expect(undeclared(system)).toEqual(['UNDECLARED']);
    expect(system.issues.filter((i) => i.kind === 'env/unused').map((i) => i.target)).toEqual(['NEVER_READ']);
    expect(system.links.filter((l) => l.kind === 'uses' && l.to === 'env:config:.env.example')).toHaveLength(1);
  });

  it('turn the env pack on in a project with no env example and no JavaScript', async () => {
    const root = project({ 'app.php': '<?php\n' });
    const system = await scan(root, reader([['UNDECLARED']]));
    const env = system.packs.find((p) => p.name === 'env')!;
    expect(env.applied).toBe(true);
    expect(env.reason).toContain('app.php');
    expect(undeclared(system)).toEqual(['UNDECLARED']);
  });

  it('leave the env pack off when nothing was read', async () => {
    const root = project({ 'app.php': '<?php\n' });
    const system = await scan(root, reader([]));
    expect(system.packs.find((p) => p.name === 'env')!.applied).toBe(false);
  });
});

describe('a pack for another language', () => {
  let system: SystemModel;
  let globbed: string[];
  let codeFiles: string[];

  beforeAll(async () => {
    const root = project({
      'package.json': '{"name":"web"}',
      'composer.json': '{}',
      'vendor/lib/a.ts': 'export const a = 1;\n',
      'src/vendor/kept.ts': 'export const b = 1;\n',
      'go/go.mod': 'module x\n',
      'go/vendor/lib/a.go': 'package lib\n',
      'api/composer.json': '{}',
      'api/app/a.php': '<?php\n',
    });
    system = await scan(
      root,
      definePack({
        name: 'probe',
        detect: () => true,
        extract(ctx, emit) {
          globbed = ctx.glob('**/*.{ts,go,php}');
          codeFiles = [...ctx.sourceFiles];
          const stripe = emit.node(ctx.service('stripe'));
          emit.node({ id: 'code:app:api', kind: 'app', name: 'api', file: 'api/composer.json', line: 1 });
          emit.linkFromSite({ kind: 'calls', to: stripe, site: ctx.evidenceAtLine('api/app/a.php', 1) });
        },
      }),
    );
  });

  it('does not see vendor/ beside composer.json or go.mod, and keeps other vendor folders', () => {
    expect(globbed).toEqual(['api/app/a.php', 'src/vendor/kept.ts']);
    expect(codeFiles).toEqual(['src/vendor/kept.ts']);
  });

  it('names an outside service the way every other pack does', () => {
    expect(system.nodes.find((n) => n.id === 'http:external:stripe')).toMatchObject({ kind: 'external', name: 'Stripe' });
  });

  it('gets the code of a composer folder owned by its app, not by the package around it', () => {
    expect(system.links.map((l) => `${l.from} -> ${l.to}`)).toContain('code:app:api -> http:external:stripe');
  });
});

describe('watching', () => {
  it('rescans for the languages lay parses', () => {
    for (const file of ['app/a.php', 'a.py', 'a.rb', 'a.go', 'A.java', 'a.cs', 'a.rs', 'a.kt', 'go.mod', 'resources/views/a.blade.php']) {
      expect(isPackInput(file), file).toBe(true);
    }
    expect(isPackInput('a.png')).toBe(false);
  });

  it('ignores a vendor/ folder that a package manager filled', () => {
    const root = project({ 'composer.json': '{}', 'vendor/a/b.php': '<?php\n', 'other/vendor/c.php': '<?php\n' });
    expect(isIgnoredWatchPath(root, path.join(root, 'vendor', 'a', 'b.php'))).toBe(true);
    expect(isIgnoredWatchPath(root, path.join(root, 'other', 'vendor', 'c.php'))).toBe(false);
  });
});
