import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { analyze } from '../src/analyze/index.js';
import { VERSION } from '../src/version.js';
import type { Entity, Model, Relation, RelationKind } from '../src/model/types.js';
import { compareEvidence, compareIssues, compareStrings } from '../src/model/types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures', 'sample-app');

let model: Model;
let entities: Map<string, Entity>;
let relations: Map<string, Relation>;

function ent(id: string): Entity {
  const e = entities.get(id);
  if (!e) throw new Error(`missing entity ${id}`);
  return e;
}

function rel(kind: RelationKind, from: string, to: string): Relation {
  const r = relations.get(`${kind}|${from}|${to}`);
  if (!r) throw new Error(`missing relation ${kind}|${from}|${to}`);
  return r;
}

function sites(r: Relation): string[] {
  return r.evidence.map((e) => `${e.line}:${e.col}`);
}

function listTree(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, prefix: string) => {
    for (const name of fs.readdirSync(d).sort()) {
      const abs = path.join(d, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      out.push(rel);
      if (fs.statSync(abs).isDirectory()) walk(abs, rel);
    }
  };
  walk(dir, '');
  return out;
}

const treeBefore = listTree(FIXTURE);

beforeAll(async () => {
  model = await analyze({ root: FIXTURE });
  entities = new Map(model.entities.map((e) => [e.id, e]));
  relations = new Map(model.relations.map((r) => [r.id, r]));
});

describe('analyze(): model header and diagnostics', () => {
  it('records tool, root name, source and the tsconfig used', () => {
    expect(model.version).toBe(1);
    expect(model.tool.name).toBe('lay');
    expect(model.rootName).toBe('sample-app');
    expect(model.source).toBe('working tree');
    expect(model.tsconfigs).toEqual(['tsconfig.json']);
    expect(Number.isNaN(Date.parse(model.generatedAt))).toBe(false);
  });

  it('emits one info per tsconfig; an unresolved relative import is an issue, not a diagnostic', () => {
    expect(model.diagnostics).toEqual([{ level: 'info', message: 'tsconfig tsconfig.json: 24 files', file: 'tsconfig.json' }]);
    expect(model.issues).toEqual([
      {
        id: 'unresolved-import|src/broken.ts|file:src/broken.ts|./does-not-exist|0',
        kind: 'unresolved-import',
        severity: 'error',
        message: "Cannot find module './does-not-exist'",
        file: 'src/broken.ts',
        line: 1,
        col: 25,
        text: "import { missing } from './does-not-exist';",
        scope: 'file:src/broken.ts',
        target: './does-not-exist',
        source: 'syntax',
      },
    ]);
    // the unresolved import yields no relation
    expect(model.relations.filter((r) => r.kind === 'imports' && r.from === 'file:src/broken.ts')).toEqual([]);
  });

  it('records the tool version from src/version.ts, missing dependencies and the typecheck decision', () => {
    expect(model.tool.version).toBe(VERSION);
    // package.json declares dependencies but the fixture has no node_modules
    expect(model.dependenciesInstalled).toBe(false);
    expect(model.typecheck).toEqual({ enabled: false, reason: 'node_modules missing' });
  });
});

describe('analyze(): structure and chunks', () => {
  it('has the project entity with the summed loc of all files', () => {
    const p = ent('project:.');
    expect(p.kind).toBe('project');
    expect(p.name).toBe('sample-app');
    expect(p.file).toBe('');
    const totalLoc = model.entities.filter((e) => e.kind === 'file').reduce((s, e) => s + (e.loc ?? 0), 0);
    expect(p.loc).toBe(totalLoc);
  });

  it('collapses the src/features/billing/invoices chain into one chunk', () => {
    const c = ent('chunk:src/features/billing/invoices');
    expect(c.kind).toBe('chunk');
    expect(c.name).toBe('features/billing/invoices');
    expect(c.parent).toBe('chunk:src');
    expect(c.file).toBe('src/features/billing/invoices');
    expect(entities.has('chunk:src/features')).toBe(false);
    expect(entities.has('chunk:src/features/billing')).toBe(false);
    expect(ent('file:src/features/billing/invoices/total.ts').parent).toBe('chunk:src/features/billing/invoices');
    expect(c.loc).toBe(ent('file:src/features/billing/invoices/total.ts').loc);
  });

  it('keeps dirs with own files as chunks, nested under their nearest chunk', () => {
    expect(ent('chunk:app').parent).toBe('project:.');
    expect(ent('chunk:app/(tabs)').name).toBe('(tabs)');
    expect(ent('chunk:app/(tabs)').parent).toBe('chunk:app');
    expect(ent('chunk:app/(tabs)/profile').parent).toBe('chunk:app/(tabs)');
    expect(ent('chunk:src').parent).toBe('project:.');
    expect(ent('file:src/main.ts').parent).toBe('chunk:src');
    expect(ent('file:app/(tabs)/profile/[id].tsx').parent).toBe('chunk:app/(tabs)/profile');
    const chunks = model.entities.filter((e) => e.kind === 'chunk').map((e) => e.id);
    expect(chunks).toEqual([
      'chunk:app',
      'chunk:app/(tabs)',
      'chunk:app/(tabs)/profile',
      'chunk:src',
      'chunk:src/components',
      'chunk:src/features/billing/invoices',
      'chunk:src/hooks',
      'chunk:src/lib',
      'chunk:src/models',
      'chunk:src/services',
    ]);
    // no workspace packages in this fixture
    expect(model.entities.filter((e) => e.kind === 'package')).toEqual([]);
  });
});

describe('analyze(): files, tags, routes, entries', () => {
  it('creates file entities with loc, 12-hex hash and range', () => {
    const f = ent('file:src/services/format.ts');
    expect(f.kind).toBe('file');
    expect(f.name).toBe('format.ts');
    expect(f.file).toBe('src/services/format.ts');
    expect(f.loc).toBe(10);
    expect(f.hash).toMatch(/^[0-9a-f]{12}$/);
    expect(f.range?.start).toEqual({ line: 1, col: 1 });
  });

  it('tags tests, JavaScript, routes and entries', () => {
    expect(ent('file:src/services/format.test.ts').tags).toEqual(['test']);
    expect(ent('file:src/lib/legacy.js').tags).toEqual(['js']);
    expect(ent('file:src/lib/helpers.js').tags).toEqual(['js']);
    expect(ent('file:src/main.ts').tags).toBeUndefined();
    // bin: dist/cli.js is mapped back to src/cli.ts
    expect(ent('file:src/cli.ts').tags).toEqual(['entry']);
  });

  it('derives Expo Router route paths (groups dropped, index -> parent, layouts marked)', () => {
    const routes = model.entities
      .filter((e) => e.kind === 'file' && e.route !== undefined)
      .map((e) => [e.file, e.route, e.tags]);
    expect(routes).toEqual([
      ['app/(tabs)/_layout.tsx', '/ (layout)', ['route']],
      ['app/(tabs)/profile/[id].tsx', '/profile/[id]', ['route']],
      ['app/(tabs)/settings.tsx', '/settings', ['route']],
      ['app/_layout.tsx', '/ (layout)', ['route']],
      ['app/index.tsx', '/', ['route']],
    ]);
  });
});

describe('analyze(): symbols', () => {
  it('classifies components: function, const arrow, memo-wrapped, default-exported screen', () => {
    const button = ent('sym:src/components/Button.tsx#Button');
    expect(button.kind).toBe('component');
    expect(button.exported).toBe(true);
    expect(button.parent).toBe('file:src/components/Button.tsx');
    expect(button.signature).toBe('export function Button({ label, onPress }: ButtonProps)');
    expect(button.range).toEqual({ start: { line: 8, col: 1 }, end: { line: 14, col: 2 } });
    expect(button.loc).toBe(7);

    const card = ent('sym:src/components/Card.tsx#Card');
    expect(card.kind).toBe('component');
    expect(card.signature).toBe('export const Card = ({ title, onOpen }: { title: string; onOpen: () => void }) =>');

    const avatar = ent('sym:src/components/Avatar.tsx#Avatar');
    expect(avatar.kind).toBe('component');
    expect(avatar.exported).toBe(true);
    expect(avatar.tags).toEqual(['default-export']);

    const home = ent('sym:app/index.tsx#HomeScreen');
    expect(home.kind).toBe('component');
    expect(home.exported).toBe(true);
    expect(home.tags).toEqual(['default-export']);
  });

  it('classifies hooks, functions, variables with docs and signatures', () => {
    const hook = ent('sym:src/hooks/useCounter.ts#useCounter');
    expect(hook.kind).toBe('hook');
    expect(hook.doc).toBe('Counter state with increment and reset helpers.');

    const fmt = ent('sym:src/services/format.ts#formatName');
    expect(fmt.kind).toBe('function');
    expect(fmt.signature).toBe('export function formatName(user: User): string');
    expect(fmt.doc).toBe("Formats a user's display name.");
    expect(fmt.range?.start.line).toBe(4);
    expect(fmt.loc).toBe(3);
    expect(fmt.hash).toMatch(/^[0-9a-f]{12}$/);

    const slug = ent('sym:src/services/format.ts#slugify');
    expect(slug.kind).toBe('function');
    expect(slug.tags).toEqual(['default-export']);

    expect(ent('sym:src/main.ts#bootstrap').tags).toEqual(['async']);
    expect(ent('sym:src/features/billing/invoices/total.ts#TAX_RATE').signature).toBe('const TAX_RATE: 0.15');
    const demo = ent('sym:app/index.tsx#demoUser');
    expect(demo.kind).toBe('variable');
    expect(demo.exported).toBe(false);
    expect(demo.signature).toBe('const demoUser: User');
    expect(ent('sym:src/lib/legacy.js#run').kind).toBe('function');
  });

  it('extracts classes with methods, getters and constructors', () => {
    const um = ent('sym:src/models/User.ts#UserModel');
    expect(um.kind).toBe('class');
    expect(um.signature).toBe('export class UserModel extends BaseModel implements Serializable');
    const serialize = ent('sym:src/models/User.ts#UserModel.serialize');
    expect(serialize.kind).toBe('method');
    expect(serialize.parent).toBe('sym:src/models/User.ts#UserModel');
    expect(serialize.signature).toBe('serialize(): string');
    expect(ent('sym:src/models/User.ts#UserModel.isAdmin').signature).toBe('get isAdmin(): boolean');
    expect(ent('sym:src/models/User.ts#BaseModel.constructor').kind).toBe('method');
    expect(ent('sym:src/models/User.ts#UserModel.constructor').signature).toBe('constructor(private readonly data: User)');
  });

  it('extracts interfaces, type aliases and enums', () => {
    expect(ent('sym:src/models/types.ts#User').kind).toBe('interface');
    expect(ent('sym:src/models/types.ts#User').doc).toBe('A registered user.');
    expect(ent('sym:src/models/types.ts#Entity').doc).toBe('Base shape shared by persisted records.');
    expect(ent('sym:src/models/types.ts#UserId').kind).toBe('type');
    expect(ent('sym:src/models/types.ts#UserId').signature).toBe("export type UserId = User['id']");
    expect(ent('sym:src/models/types.ts#Maybe').signature).toBe('export type Maybe<T> = T | undefined');
    expect(ent('sym:src/models/types.ts#Role').kind).toBe('enum');
    expect(ent('sym:src/models/User.ts#Serializable').kind).toBe('interface');
  });

  it('does not create entities for locals inside functions', () => {
    expect(entities.has('sym:src/hooks/useCounter.ts#count')).toBe(false);
    expect(entities.has('sym:src/services/api.ts#model')).toBe(false);
    expect(entities.has('sym:src/features/billing/invoices/total.ts#subtotal')).toBe(false);
  });
});

describe('analyze(): externals', () => {
  it('maps bare specifiers to ext:<pkg> without node_modules (scoped, node builtins normalized)', () => {
    const exts = model.entities.filter((e) => e.kind === 'external').map((e) => [e.id, e.name]);
    expect(exts).toEqual([
      ['ext:@jest/globals', '@jest/globals'],
      ['ext:expo-router', 'expo-router'],
      ['ext:node:fs', 'node:fs'],
      ['ext:node:path', 'node:path'],
      ['ext:react', 'react'],
      ['ext:react-native', 'react-native'],
    ]);
    expect(ent('ext:react').parent).toBeUndefined();
  });
});

describe('analyze(): relations with evidence', () => {
  it('imports through the @/* paths alias, with evidence at the module specifier', () => {
    const r = rel('imports', 'file:app/index.tsx', 'file:src/components/index.ts');
    expect(r.evidence).toEqual([{ file: 'app/index.tsx', line: 3, col: 38, text: "import { Avatar, Button, Card } from '@/components';" }]);
    expect(r.attrs).toBeUndefined();
  });

  it('marks import type, re-exports, dynamic import() and require()', () => {
    expect(rel('imports', 'file:src/services/format.ts', 'file:src/models/types.ts').attrs).toEqual({ typeOnly: true });
    // one value import + one type import -> not type-only
    expect(rel('imports', 'file:app/index.tsx', 'file:src/models/types.ts').attrs).toBeUndefined();
    expect(sites(rel('imports', 'file:app/index.tsx', 'file:src/models/types.ts'))).toEqual(['6:27', '7:22']);

    const reexp = rel('imports', 'file:src/components/index.ts', 'file:src/components/Button.tsx');
    expect(reexp.attrs).toEqual({ reexport: true });
    expect(sites(reexp)).toEqual(['1:24', '2:34']);

    const dyn = rel('imports', 'file:src/main.ts', 'file:src/services/cycleA.ts');
    expect(dyn.attrs).toEqual({ dynamic: true });
    expect(dyn.evidence[0]).toEqual({ file: 'src/main.ts', line: 5, col: 30, text: "const { a } = await import('./services/cycleA');" });

    const req = rel('imports', 'file:src/lib/legacy.js', 'file:src/lib/helpers.js');
    expect(req.attrs).toEqual({ dynamic: true });
    expect(req.evidence[0]).toMatchObject({ line: 1, text: "const helpers = require('./helpers');" });
  });

  it('imports externals including node builtins', () => {
    expect(rel('imports', 'file:src/cli.ts', 'ext:node:fs').evidence[0]).toMatchObject({ line: 1, col: 30 });
    expect(rel('imports', 'file:src/cli.ts', 'ext:node:path').evidence[0]).toMatchObject({ line: 2, text: "import path from 'path';" });
    expect(rel('imports', 'file:src/hooks/useCounter.ts', 'ext:react').evidence[0].line).toBe(1);
    expect(rel('imports', 'file:app/_layout.tsx', 'ext:expo-router').evidence[0].line).toBe(1);
  });

  it('records the import cycle between cycleA and cycleB', () => {
    expect(rel('imports', 'file:src/services/cycleA.ts', 'file:src/services/cycleB.ts').evidence[0].line).toBe(1);
    expect(rel('imports', 'file:src/services/cycleB.ts', 'file:src/services/cycleA.ts').evidence[0].line).toBe(1);
    expect(sites(rel('calls', 'sym:src/services/cycleA.ts#a', 'sym:src/services/cycleB.ts#b'))).toEqual(['4:23']);
  });

  it('exports own declarations, named/default re-exports and expands export *', () => {
    expect(rel('exports', 'file:src/services/format.ts', 'sym:src/services/format.ts#formatName').evidence[0]).toMatchObject({ line: 4, col: 1 });
    expect(rel('exports', 'file:src/components/Avatar.tsx', 'sym:src/components/Avatar.tsx#Avatar').evidence[0]).toMatchObject({
      line: 9,
      text: 'export default Avatar;',
    });
    // re-exports point at the original declaration
    expect(rel('exports', 'file:src/components/index.ts', 'sym:src/components/Avatar.tsx#Avatar').evidence[0]).toMatchObject({ line: 4, col: 10 });
    expect(rel('exports', 'file:src/components/index.ts', 'sym:src/components/Button.tsx#Button').evidence[0]).toMatchObject({ line: 1, col: 10 });
    expect(rel('exports', 'file:src/components/index.ts', 'sym:src/components/Card.tsx#Card').evidence[0]).toMatchObject({
      line: 3,
      text: "export * from './Card';",
    });
    expect(rel('exports', 'file:src/services/index.ts', 'sym:src/services/format.ts#formatName').evidence[0]).toMatchObject({
      line: 1,
      text: "export * from './format';",
    });
    expect(rel('exports', 'file:src/services/index.ts', 'sym:src/services/api.ts#fetchUser').evidence[0].line).toBe(3);
    // export * does not re-export default; the explicit `default as slugify` does
    expect(rel('exports', 'file:src/services/index.ts', 'sym:src/services/format.ts#slugify').evidence[0]).toMatchObject({ line: 2, col: 10 });
  });

  it('resolves calls across files, through barrels and aliases', () => {
    expect(rel('calls', 'sym:app/index.tsx#HomeScreen', 'sym:src/services/format.ts#formatName').evidence).toEqual([
      { file: 'app/index.tsx', line: 14, col: 17, text: 'const title = formatName(demoUser);' },
    ]);
    expect(rel('calls', 'sym:src/services/api.ts#fetchUser', 'sym:src/services/format.ts#formatName').evidence[0]).toMatchObject({
      line: 8,
      col: 17,
      text: 'console.debug(formatName(data));',
    });
    expect(sites(rel('calls', 'sym:app/index.tsx#HomeScreen', 'sym:src/hooks/useCounter.ts#useCounter'))).toEqual(['13:32']);
    expect(sites(rel('calls', 'sym:app/index.tsx#HomeScreen', 'sym:src/services/format.ts#slugify'))).toEqual(['18:65']);
    expect(rel('calls', 'sym:src/lib/legacy.js#run', 'sym:src/lib/helpers.js#double').evidence[0]).toMatchObject({
      line: 4,
      text: 'return helpers.double(input);',
    });
  });

  it('resolves method calls on class instances, this-calls and new expressions', () => {
    expect(rel('calls', 'sym:src/services/api.ts#saveUser', 'sym:src/models/User.ts#UserModel.serialize').evidence[0]).toMatchObject({
      line: 13,
      col: 16,
      text: 'return model.serialize();',
    });
    expect(sites(rel('calls', 'sym:app/(tabs)/settings.tsx#SettingsScreen', 'sym:src/models/User.ts#UserModel.serialize'))).toEqual(['13:46']);
    expect(rel('calls', 'sym:src/models/User.ts#UserModel.serialize', 'sym:src/models/User.ts#BaseModel.touch').evidence[0]).toMatchObject({
      line: 29,
      text: 'this.touch();',
    });
    expect(rel('calls', 'sym:src/services/api.ts#fetchUser', 'sym:src/models/User.ts#UserModel').evidence[0]).toMatchObject({
      line: 7,
      text: 'const model = new UserModel(data);',
    });
    expect(sites(rel('references', 'sym:app/(tabs)/settings.tsx#SettingsScreen', 'sym:src/models/User.ts#UserModel.isAdmin'))).toEqual(['13:20']);
  });

  it('attributes top-level module code to the file', () => {
    expect(rel('calls', 'file:src/main.ts', 'sym:src/main.ts#bootstrap').evidence).toEqual([
      { file: 'src/main.ts', line: 9, col: 1, text: 'bootstrap();' },
    ]);
    expect(sites(rel('calls', 'file:src/cli.ts', 'sym:src/features/billing/invoices/total.ts#invoiceTotal'))).toEqual(['8:13']);
  });

  it('maps calls into unresolved packages to their external', () => {
    expect(sites(rel('calls', 'sym:src/hooks/useCounter.ts#useCounter', 'ext:react'))).toEqual(['5:29', '6:21']);
    expect(sites(rel('calls', 'sym:app/(tabs)/profile/[id].tsx#ProfileScreen', 'ext:expo-router'))).toEqual(['6:18']);
    expect(sites(rel('calls', 'sym:src/cli.ts#amounts', 'ext:node:fs'))).toEqual(['7:28']);
    expect(sites(rel('calls', 'sym:src/components/Avatar.tsx#Avatar', 'ext:react'))).toEqual(['5:16']);
  });

  it('records JSX renders of project components and externals', () => {
    expect(rel('renders', 'sym:app/index.tsx#HomeScreen', 'sym:src/components/Card.tsx#Card').evidence[0]).toMatchObject({ line: 18, col: 8 });
    expect(sites(rel('renders', 'sym:app/index.tsx#HomeScreen', 'sym:src/components/Avatar.tsx#Avatar'))).toEqual(['17:8']);
    expect(sites(rel('renders', 'sym:app/index.tsx#HomeScreen', 'sym:src/components/Button.tsx#Button'))).toEqual(['19:8']);
    expect(rel('renders', 'sym:src/components/Card.tsx#Card', 'sym:src/components/Button.tsx#Button').evidence[0]).toMatchObject({
      line: 7,
      text: '<Button label="Open" onPress={onOpen} />',
    });
    expect(sites(rel('renders', 'sym:app/_layout.tsx#RootLayout', 'ext:expo-router'))).toEqual(['4:11']);
    // opening tags only: <View> ... </View> is one site
    expect(sites(rel('renders', 'sym:src/components/Card.tsx#Card', 'ext:react-native'))).toEqual(['5:4', '6:6']);
  });

  it('records extends / implements for classes and interfaces', () => {
    expect(rel('extends', 'sym:src/models/User.ts#UserModel', 'sym:src/models/User.ts#BaseModel').evidence[0]).toMatchObject({ line: 19, col: 32 });
    expect(rel('implements', 'sym:src/models/User.ts#UserModel', 'sym:src/models/User.ts#Serializable').evidence[0]).toMatchObject({ line: 19, col: 53 });
    expect(rel('implements', 'sym:src/models/User.ts#BaseModel', 'sym:src/models/types.ts#Entity').evidence[0]).toMatchObject({ line: 8, col: 35 });
    expect(rel('extends', 'sym:src/models/types.ts#User', 'sym:src/models/types.ts#Entity').evidence[0]).toMatchObject({
      line: 8,
      text: 'export interface User extends Entity {',
    });
    // heritage sites are not double-counted as references
    expect(relations.has('references|sym:src/models/User.ts#UserModel|sym:src/models/User.ts#BaseModel')).toBe(false);
  });

  it('records references with typeOnly for type positions', () => {
    const r = rel('references', 'sym:src/components/Button.tsx#Button', 'sym:src/components/Button.tsx#ButtonProps');
    expect(r.attrs).toEqual({ typeOnly: true });
    expect(sites(r)).toEqual(['8:44']);
    const v = rel('references', 'sym:src/features/billing/invoices/total.ts#invoiceTotal', 'sym:src/features/billing/invoices/total.ts#TAX_RATE');
    expect(v.attrs).toBeUndefined();
    expect(v.evidence[0]).toMatchObject({ line: 9, col: 26, text: 'return subtotal * (1 + TAX_RATE) * (1 - discount);' });
    expect(rel('references', 'sym:src/models/types.ts#User', 'sym:src/models/types.ts#Role').attrs).toEqual({ typeOnly: true });
  });

  it('never emits self relations, and every relation end exists', () => {
    for (const r of model.relations) {
      expect(r.from).not.toBe(r.to);
      expect(entities.has(r.from)).toBe(true);
      expect(entities.has(r.to)).toBe(true);
      expect(r.id).toBe(`${r.kind}|${r.from}|${r.to}`);
    }
  });

  it('every evidence line is the real source line and lives in the file of `from`', () => {
    const cache = new Map<string, string[]>();
    for (const r of model.relations) {
      expect(r.evidence.length).toBeGreaterThan(0);
      const fromFile = ent(r.from).file;
      for (const ev of r.evidence) {
        expect(ev.file).toBe(fromFile);
        if (!cache.has(ev.file)) cache.set(ev.file, fs.readFileSync(path.join(FIXTURE, ev.file), 'utf8').split(/\r?\n/));
        const line = cache.get(ev.file)![ev.line - 1];
        expect(ev.text).toBe(line.trim().slice(0, 200));
        expect(ev.col).toBeGreaterThanOrEqual(1);
        expect(ev.col).toBeLessThanOrEqual(line.length);
      }
      // the target's name appears on the evidence line for symbol targets of non-export relations
      if (r.to.startsWith('sym:') && r.kind !== 'exports') {
        const q = r.to.slice(r.to.indexOf('#') + 1).replace(/~\d+$/, '');
        const name = q.split('.').pop()!;
        if (name !== 'default' && name !== 'constructor') {
          const ok = r.evidence.some((ev) => cache.get(ev.file)![ev.line - 1].includes(name));
          expect(ok, `${r.id} evidence should mention ${name}`).toBe(true);
        }
      }
    }
  });
});

describe('analyze(): determinism and paths', () => {
  it('sorts entities, relations, evidence, tags and diagnostics', () => {
    const ids = model.entities.map((e) => e.id);
    expect([...ids].sort(compareStrings)).toEqual(ids);
    const rids = model.relations.map((r) => r.id);
    expect([...rids].sort(compareStrings)).toEqual(rids);
    for (const r of model.relations) expect([...r.evidence].sort(compareEvidence)).toEqual(r.evidence);
    for (const e of model.entities) if (e.tags) expect([...e.tags].sort(compareStrings)).toEqual(e.tags);
    const keys = model.diagnostics.map((d) => `${d.file ?? ''}\u0000${String(d.line ?? 0).padStart(8, '0')}\u0000${d.message}`);
    expect([...keys].sort(compareStrings)).toEqual(keys);
    expect([...model.issues].sort(compareIssues)).toEqual(model.issues);
  });

  it('produces identical JSON on a second run (generatedAt aside)', async () => {
    const again = await analyze({ root: FIXTURE });
    expect(JSON.stringify({ ...again, generatedAt: '' })).toBe(JSON.stringify({ ...model, generatedAt: '' }));
  });

  it('uses POSIX relative paths only: no backslashes, drive letters or absolute paths', () => {
    const body = JSON.stringify({ entities: model.entities, relations: model.relations, diagnostics: model.diagnostics, issues: model.issues });
    expect(body).not.toMatch(/\\\\/);
    // a drive letter at the start of a JSON string value (evidence text such as https:// is fine)
    expect(body).not.toMatch(/"[A-Za-z]:[\\/]/);
    expect(body.toLowerCase()).not.toContain(FIXTURE.replace(/\\/g, '/').toLowerCase());
    for (const e of model.entities) {
      if (e.file !== undefined) {
        expect(e.file.startsWith('/')).toBe(false);
        expect(e.file.includes('..')).toBe(false);
      }
    }
    // no two ids that differ only by case
    const lower = new Set(model.entities.filter((e) => !e.id.startsWith('sym:')).map((e) => e.id.toLowerCase()));
    expect(lower.size).toBe(model.entities.filter((e) => !e.id.startsWith('sym:')).length);
  });

  it.runIf(process.platform === 'win32')('gives the same ids for a backslashed, lower-cased root on Windows', async () => {
    const odd = FIXTURE.replace(/\//g, '\\').toLowerCase();
    const m2 = await analyze({ root: odd });
    expect(m2.entities).toEqual(model.entities);
    expect(m2.relations).toEqual(model.relations);
    expect(m2.diagnostics).toEqual(model.diagnostics);
    expect(m2.issues).toEqual(model.issues);
  });

  it('never writes inside the analyzed root', () => {
    expect(listTree(FIXTURE)).toEqual(treeBefore);
    expect(fs.existsSync(path.join(FIXTURE, '.lay'))).toBe(false);
  });
});
