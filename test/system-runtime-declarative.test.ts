import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { calleeMatcher, declarativeToPack, specifierMatcher, validateDeclarativePack } from '../src/system/declarative.js';
import { runSystem } from '../src/system/index.js';
import { lightModel, runPackOnFixture } from '../src/system/testing.js';
import type { DeclarativePack, DeclarativeRule, SystemModel } from '../src/system/types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.join(here, 'fixtures/system-generic/app');
const example = path.join(here, '../examples/packs/twenty-ui.json');

const pack = (name: string, rules: DeclarativeRule[], extra: Partial<DeclarativePack> = {}) =>
  declarativeToPack({ name, rules, ...extra });
const run = (rules: DeclarativeRule[], extra: Partial<DeclarativePack> = {}) => runPackOnFixture(app, [pack('t', rules, extra)]);
const links = (s: SystemModel, kind: string) => s.links.filter((l) => l.kind === kind).map((l) => `${l.from} -> ${l.to}`);
const ids = (s: SystemModel) => s.nodes.map((n) => n.id);

describe('patterns', () => {
  it('matches callee patterns', () => {
    const m = (p: string, c: string) => calleeMatcher(p)(c);
    expect(m('fetchUsers', 'fetchUsers')).toBe(true);
    expect(m('fetchUsers', 'api.fetchUsers')).toBe(false);
    expect(m('*.from', 'db.from')).toBe(true);
    expect(m('*.from', 'a.b.from')).toBe(true);
    expect(m('*.from', 'from')).toBe(false);
    expect(m('*.from', 'Array.from')).toBe(false);
    expect(m('*.from', 'Buffer.from')).toBe(false);
    expect(m('*.insert', 'db.from().insert')).toBe(true);
    expect(m('client.*.findMany', 'client.people.findMany')).toBe(true);
    expect(m('client.*.findMany', 'client.findMany')).toBe(false);
    expect(m('client.**.findMany', 'client.a.b.findMany')).toBe(true);
    expect(m('/^create\\w*Record$/', 'createPersonRecord')).toBe(true);
    expect(m('/^create\\w*Record$/', 'createPerson')).toBe(false);
  });

  it('matches import specifiers', () => {
    expect(specifierMatcher('@aws-sdk/*')('@aws-sdk/client-s3')).toBe(true);
    expect(specifierMatcher('@aws-sdk/*')('@aws-sdk/client-s3/sub')).toBe(false);
    expect(specifierMatcher('twenty-ui/**')('twenty-ui/a/b')).toBe(true);
    expect(specifierMatcher('stripe')('stripe-js')).toBe(false);
  });

  it('rejects broken packs with a reason per problem', () => {
    expect(validateDeclarativePack([]).errors).toHaveLength(1);
    const bad = validateDeclarativePack({
      name: 'x',
      rules: [{ node: { kind: 'a', key: 'b' } }, { call: 'f', link: { kind: 'uses' } }, { call: '/(/', link: { kind: 'uses', to: 'y' } }, { jsx: 'A', arg: 0, node: { kind: 'k', key: '{arg0}' } }],
    });
    expect(bad.pack).toBeUndefined();
    expect(bad.errors.join('\n')).toMatch(/rules\[0\]: needs "call", "jsx" or "import"/);
    expect(bad.errors.join('\n')).toMatch(/rules\[1\]: a "link" needs "node" or "link.to"/);
    expect(bad.errors.join('\n')).toMatch(/rules\[2\]: bad regex/);
    expect(bad.errors.join('\n')).toMatch(/rules\[3\]: "arg" is/);
  });
});

describe('rules', () => {
  const supabase = JSON.parse(fs.readFileSync(path.join(app, 'lay-packs/supabase.json'), 'utf8')) as DeclarativePack;

  it('runs the Supabase example from types.ts', async () => {
    const s = await runPackOnFixture(app, [declarativeToPack(supabase)]);
    expect(ids(s)).toEqual(['code:app:apps/api', 'supabase:system:db', 'supabase:table:audit_log', 'supabase:table:users']);
    // a const table name is followed, a parameter is not, Array.from / Buffer.from are not tables
    expect(links(s, 'writes')).toEqual(['code:app:apps/api -> supabase:table:audit_log', 'code:app:apps/api -> supabase:table:users']);
    expect(links(s, 'reads')).toEqual(['code:app:apps/api -> supabase:table:audit_log', 'code:app:apps/api -> supabase:table:users']);
    const users = s.nodes.find((n) => n.id === 'supabase:table:users')!;
    expect(users.parent).toBe('supabase:system:db');
    const write = s.links.find((l) => l.kind === 'writes' && l.to === 'supabase:table:users')!;
    expect(write.evidence).toEqual([{ file: 'apps/api/src/server.ts', line: 13, col: 27, text: "return db.from('users').insert({ name });" }]);
    expect(s.styles.nodes.table).toMatchObject({ glyph: 'tbl' });
  });

  it('call rules: regex, client.*.findMany and arg', async () => {
    const s = await run([
      { call: '/^create\\w*Record$/', node: { kind: 'action', key: 'create' }, link: { kind: 'uses' } },
      { call: 'client.*.findMany', node: { kind: 'object', key: 'any' }, link: { kind: 'reads' } },
      { call: 'registerScreen', arg: 0, node: { kind: 'screen', key: '{arg0}', attrs: { path: '{arg0}', in: '{package}', source: '{file}' } } },
    ]);
    expect(s.links.find((l) => l.kind === 'reads')!.evidence.map((e) => e.line)).toEqual([13, 14]);
    expect(links(s, 'uses')).toEqual(['code:app:apps/web -> t:action:create']);
    const screen = s.nodes.find((n) => n.id === 't:screen:/settings')!;
    expect(screen).toMatchObject({ file: 'apps/web/src/page.tsx', line: 10, entity: 'sym:apps/web/src/page.tsx#settingsScreen' });
    expect(screen.attrs).toEqual({ in: '@fx/web', path: '/settings', source: 'apps/web/src/page.tsx' });
  });

  it('jsx + attr rules fire only on static values, and issueIfMissing flags unknown targets', async () => {
    const s = await run([
      { call: 'registerScreen', arg: 0, node: { kind: 'screen', key: '{arg0}' } },
      {
        jsx: 'Link',
        attr: 'to',
        node: { kind: 'screen', key: '{attr}' },
        link: { kind: 'navigates' },
      },
      {
        jsx: 'Link',
        attr: 'to',
        node: { kind: 'screen', key: '{attr}' },
        issueIfMissing: { kind: 'unknown-screen', severity: 'error', message: 'No screen {attr}' },
      },
    ]);
    expect(links(s, 'navigates')).toEqual(['code:app:apps/web -> t:screen:/missing', 'code:app:apps/web -> t:screen:/settings']);
    // the link rule creates /missing, so nothing is missing; without it the issue appears
    expect(s.issues).toEqual([]);
    const strict = await run([
      { call: 'registerScreen', arg: 0, node: { kind: 'screen', key: '{arg0}' } },
      { jsx: 'Link', attr: 'to', node: { kind: 'screen', key: '{attr}' }, issueIfMissing: { kind: 'unknown-screen', severity: 'error', message: 'No screen {attr}' } },
    ]);
    expect(ids(strict)).toEqual(['code:app:apps/web', 't:screen:/settings']);
    expect(strict.issues).toHaveLength(1);
    expect(strict.issues[0]).toMatchObject({ kind: 't/unknown-screen', severity: 'error', message: 'No screen /missing', target: '/missing', file: 'apps/web/src/page.tsx', line: 23, node: 'code:app:apps/web' });
  });

  it('import rules ignore type-only imports and filter call rules', async () => {
    const s = await run([
      { import: '@aws-sdk/*', node: { kind: 'external', key: '{import}', attrs: { host: 's3.amazonaws.com' } }, link: { kind: 'uses' } },
      { call: 'createClient', import: '@supabase/supabase-js', node: { kind: 'datastore', key: '{import}' }, link: { kind: 'connects' } },
      { call: 'createClient', import: 'some-other-lib', node: { kind: 'datastore', key: 'wrong' }, link: { kind: 'connects' } },
    ]);
    expect(ids(s)).toEqual(['code:app:apps/api', 't:datastore:@supabase/supabase-js', 't:external:@aws-sdk/client-s3']);
    expect(s.links.find((l) => l.kind === 'uses')!.evidence.map((e) => e.line)).toEqual([2]);
  });

  it('files limits where a rule fires; detect explains itself', async () => {
    const limited = await run([{ call: '*.from', arg: 0, files: 'apps/web/**', node: { kind: 'object', key: '{arg0}' }, link: { kind: 'reads' } }]);
    expect(limited.links).toEqual([]);
    const skipped = await run([{ call: 'x', link: { kind: 'uses', to: 'y' } }], { detect: { dependency: 'nope', file: '*.nothing' } });
    expect(skipped.packs[0]).toMatchObject({ applied: false, reason: 'no dependency nope or file *.nothing' });
  });
});

describe('example pack: twenty-ui', () => {
  it('finds the components rendered from the library only, under their exported names', async () => {
    const { pack: def, errors } = validateDeclarativePack(JSON.parse(fs.readFileSync(example, 'utf8')));
    expect(errors).toEqual([]);
    const s = await runPackOnFixture(app, [declarativeToPack(def!)]);
    expect(ids(s)).toEqual(['code:app:apps/web', 'twenty-ui:component:Button', 'twenty-ui:component:Chip', 'twenty-ui:component:Tag', 'twenty-ui:library:twenty-ui']);
    expect(links(s, 'renders')).toEqual([
      'code:app:apps/web -> twenty-ui:component:Button',
      'code:app:apps/web -> twenty-ui:component:Chip',
      'code:app:apps/web -> twenty-ui:component:Tag',
    ]);
    expect(s.links.find((l) => l.to.endsWith(':Button'))!.evidence.map((e) => e.line)).toEqual([18, 25]);
    expect(s.links.find((l) => l.kind === 'uses')!.evidence.map((e) => e.line)).toEqual([1, 2]);
  });
});

describe('local packs from <root>/lay-packs', () => {
  it('loads .mjs and .json packs and reports their origin', async () => {
    const model = await lightModel(app);
    // by default the .mjs pack is code from the project: named, not run
    const said: string[] = [];
    const plain = await runSystem({ root: app, model, builtins: false, onProgress: (m) => said.push(m) });
    expect(plain.packs.map((p) => p.name)).toEqual(['supabase']);
    expect(said.filter((m) => m.includes('--local-packs'))).toEqual([expect.stringContaining('lay-packs/my-pack.mjs')]);
    const s = await runSystem({ root: app, model, builtins: false, localCode: true });
    expect(s.packs.map((p) => [p.name, p.source, p.origin, p.applied, p.error])).toEqual([
      ['my-pack', 'local', 'lay-packs/my-pack.mjs', true, undefined],
      ['supabase', 'declarative', 'lay-packs/supabase.json', true, undefined],
    ]);
    // the functions my-pack declares own the supabase calls made inside them
    expect(links(s, 'writes')).toEqual([
      'my-pack:function:apps/api/src/server.ts#addUser -> supabase:table:users',
      'my-pack:function:apps/api/src/server.ts#audit -> supabase:table:audit_log',
    ]);
    const none = await runSystem({ root: app, model, builtins: false, localPacks: false });
    expect(none.packs).toEqual([]);
  });

  it('honors disable and only, and reports a pack that cannot be loaded', async () => {
    const model = await lightModel(app);
    const s = await runSystem({ root: app, model, builtins: false, localCode: true, config: { disable: ['my-pack'], packs: ['missing.mjs'], declarativePacks: [{ name: 'bad', rules: [{}] } as never] } });
    expect(s.packs.map((p) => [p.name, p.applied, p.reason ?? p.error])).toEqual([
      ['my-pack', false, 'disabled in lay.config.json'],
      ['supabase', true, 'dependency @supabase/supabase-js in apps/api'],
      ['missing.mjs', false, 'pack file not found'],
      ['bad', false, expect.stringContaining('needs "call", "jsx" or "import"')],
    ]);
    const only = await runSystem({ root: app, model, builtins: false, localCode: true, only: ['supabase'] });
    expect(only.packs.map((p) => p.name)).toEqual(['supabase']);
  });
});
