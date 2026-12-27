/** Edits in a folder whose programs are read one at a time: an update finds what a fresh scan finds. */
import * as fs from 'node:fs';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReadAhead } from '../src/analyze/ahead.js';
import { IncrementalAnalyzer } from '../src/analyze/index.js';
import { clearRubbish } from '../src/analyze/memory.js';
import { AWKWARD, at, comparable, folder, together, write } from './one-at-a-time.js';

afterEach(() => void vi.restoreAllMocks());

const app = (extra: object = {}) => JSON.stringify({ compilerOptions: { module: 'esnext', moduleResolution: 'bundler', target: 'es2022', ...extra }, include: ['src'] });
const drop = (root: string, rel: string) => {
  fs.rmSync(at(root, rel));
  return [at(root, rel)];
};
/** What an edit leaves behind, beside what a fresh scan finds. */
async function edited(root: string, options: { holdMb: number; typecheck?: 'off' | 'auto' | 'on' }, edit: (root: string) => string[]) {
  const typecheck = options.typecheck ?? 'off';
  const inc = new IncrementalAnalyzer({ root, typecheck, holdMb: options.holdMb });
  try {
    const before = comparable(await inc.init());
    const { model, changedFiles } = await inc.update(edit(root));
    return { before, after: comparable(model), changedFiles, fresh: comparable(await together({ root, typecheck })) };
  } finally {
    inc.dispose();
  }
}

describe.each([
  ['read one program at a time', 0],
  ['whose programs are all held', Number.POSITIVE_INFINITY],
])('an edit in a folder %s', (_, holdMb) => {
  const edits: Array<[string, (root: string) => string[]]> = [
    ['a body', (root) => write(root, { 'one/src/index.ts': AWKWARD['one/src/index.ts'].replace('this.size + by', 'this.size * by') })],
    [
      'a type other apps print',
      (root) => write(root, { 'one/src/index.ts': AWKWARD['one/src/index.ts'].replace('size = 1', "size = 'big'").replace('): number { return this.size + by', '): string { return this.size + by') }),
    ],
    ['an export that goes', (root) => write(root, { 'two/src/name.ts': AWKWARD['two/src/name.ts'].replace('export const inferred', 'const inferred') })],
    ['a file that others asked for', (root) => write(root, { 'one/src/not-there.ts': 'export const gone = 1;\n' })],
    ['a new import of another app', (root) => write(root, { 'three/src/main.ts': `import { shared } from '../../shared/outside';\n${AWKWARD['three/src/main.ts']}export const more = shared(3);\n` })],
    [
      'a file that goes',
      (root) => {
        fs.rmSync(at(root, 'shared/outside.ts'));
        return [at(root, 'shared/outside.ts')];
      },
    ],
    ['a global', (root) => write(root, { 'types/global.d.ts': 'declare function everywhere(): number;\ndeclare function another(): string;\n' })],
    [
      'several at once',
      (root) => {
        fs.rmSync(at(root, 'one/tools/near.ts'));
        return [at(root, 'one/tools/near.ts'), ...write(root, { 'two/src/new.ts': "export * from './name';\n", 'scripts/run.js': "module.exports = require('../two/src/new');\n" })];
      },
    ],
  ];
  for (const typecheck of ['off', 'on'] as const) {
    // with the types checked an edit goes to every file that imports the edited one: three show it
    for (const [what, edit] of typecheck === 'on' ? edits.slice(1, 4) : edits) {
      it(`${what}: the same as a fresh scan (typecheck ${typecheck})`, async () => {
        const { before, after, changedFiles, fresh } = await edited(folder(), { holdMb, typecheck }, edit);
        expect(after).toBe(fresh);
        expect(after).not.toBe(before);
        expect(changedFiles.length).toBeGreaterThan(0);
      });
    }
  }

  it('a file made in a package that another package asked for', async () => {
    const files = {
      'package.json': '{"name":"all","private":true,"workspaces":["packages/*"]}',
      'tsconfig.json': app(),
      'src/index.ts': 'export const top = 1;\n',
      'packages/a/package.json': '{"name":"@all/a"}',
      'packages/a/tsconfig.json': app(),
      'packages/a/src/m.ts': "import { made } from '../../b/src/new';\nexport const m = made;\n",
      'packages/b/package.json': '{"name":"@all/b"}',
      'packages/b/tsconfig.json': app(),
      'packages/b/src/old.ts': 'export const old = 1;\n',
    };
    const { after, fresh } = await edited(folder(files), { holdMb }, (root) => write(root, { 'packages/b/src/new.ts': 'export const made = 1;\n' }));
    expect(after).toBe(fresh);
    expect(after).toContain('"to":"file:packages/b/src/new.ts"');
  });

  it('a file made outside what the only tsconfig.json lists', async () => {
    const files = { 'tsconfig.json': app(), 'src/m.ts': "import { made } from '../tools/new';\nexport const m = made;\n" };
    const { after, fresh } = await edited(folder(files), { holdMb }, (root) => write(root, { 'tools/new.ts': 'export const made = 1;\n' }));
    expect(after).toBe(fresh);
    expect(after).toContain('"to":"file:tools/new.ts"');
  });

  it('a file that goes, which another app named but could not read', async () => {
    const files = { 'a/tsconfig.json': app(), 'a/src/m.ts': "export * from '../../b/src/view';\n", 'b/tsconfig.json': app({ jsx: 'preserve' }), 'b/src/view.tsx': 'export const view = 1;\n' };
    const { after, fresh } = await edited(folder(files), { holdMb }, (root) => drop(root, 'b/src/view.tsx'));
    expect(after).toBe(fresh);
    expect(after).toContain('../../b/src/view');
  });
});

describe('a folder read one program at a time', () => {

  it('builds only the programs that read the file', async () => {
    const root = folder();
    const lines: string[] = [];
    const inc = new IncrementalAnalyzer({ root, holdMb: 0, onProgress: (m) => lines.push(m) });
    try {
      await inc.init();
      lines.length = 0;
      await inc.update(write(root, { 'three/src/main.ts': `${AWKWARD['three/src/main.ts']}export const last = 1;\n` }));
      expect(lines).toContain('read again: 1 of 4 programs');
    } finally {
      inc.dispose();
    }
  });

  it('finds, with the next edit, what was saved while it was being read', async () => {
    const root = folder({
      'a/tsconfig.json': app(),
      'a/src/main.ts': "import { price } from '../../z/src/lib';\nexport const a = price;\n",
      'b/tsconfig.json': app(),
      'b/src/main.ts': 'export const b = 1;\n',
      'z/tsconfig.json': app(),
      'z/src/lib.ts': 'export const price = 1;\n',
    });
    // b is read for the second time after a, and before z
    const read = ts.sys.readFile;
    let times = 0;
    vi.spyOn(ts.sys, 'readFile').mockImplementation((name, encoding) => {
      if (name.endsWith('b/src/main.ts') && ++times === 2) write(root, { 'z/src/lib.ts': 'export const cost = 1;\n' });
      return read(name, encoding);
    });
    const inc = new IncrementalAnalyzer({ root, holdMb: 0 });
    try {
      await inc.init();
      expect(times).toBe(2);
      const { model, changedFiles } = await inc.update([at(root, 'z/src/lib.ts')]);
      expect(comparable(model)).toBe(comparable(await together({ root })));
      expect(changedFiles).toContain('a/src/main.ts');
      expect(model.issues.some((i) => i.kind === 'missing-export')).toBe(true);
      // and then it is settled
      expect((await inc.update([at(root, 'z/src/lib.ts')])).changedFiles).toEqual([]);
    } finally {
      inc.dispose();
    }
  });

  it('finds, with the next edit, what went away while it was being read', async () => {
    const root = folder();
    const lost = at(root, 'one/src/uses.ts');
    const inc = new IncrementalAnalyzer({ root, holdMb: 0, onProgress: (m) => (m.startsWith('programs built') ? fs.rmSync(lost, { force: true }) : undefined) });
    try {
      await inc.init();
      const { model } = await inc.update([lost]);
      expect(comparable(model)).toBe(comparable(await together({ root })));
      expect(JSON.stringify(model.issues)).toContain('../../one/src/uses');
    } finally {
      inc.dispose();
    }
  });

  it('reads again only what an edit changed in the program it holds', async () => {
    const root = folder({ ...AWKWARD, 'shared/alone.ts': 'export const alone = 1;\n' });
    const inc = new IncrementalAnalyzer({ root, holdMb: 0 });
    try {
      await inc.init();
      const read = vi.spyOn(ts.sys, 'readFile');
      // the program that is read last has it, and no other
      await inc.update(write(root, { 'shared/alone.ts': 'export const alone = 2;\n' }));
      expect(read.mock.calls.map(([name]) => name).filter((name) => /\.[jt]sx?$/.test(name)).map((name) => name.slice(name.lastIndexOf('/') + 1))).toEqual(['alone.ts']);
    } finally {
      inc.dispose();
    }
  });

  it('reads nothing again for a file that is there and in no program', async () => {
    const root = folder({ ...AWKWARD, 'tsconfig.json': app(), 'src/top.ts': 'export const top = 1;\n', 'vite.config.ts': 'export default {};\n', 'one/eslint.config.js': 'module.exports = [];\n' });
    const lines: string[] = [];
    const inc = new IncrementalAnalyzer({ root, holdMb: 0, onProgress: (m) => lines.push(m) });
    try {
      await inc.init();
      for (const [name, text] of [['vite.config.ts', 'export default { a: 1 };\n'], ['one/eslint.config.js', 'module.exports = [1];\n'], ['vite.config.ts', 'export default { a: 2 };\n']]) {
        lines.length = 0;
        expect((await inc.update(write(root, { [name]: text }))).changedFiles).toEqual([]);
        expect(lines.find((m) => m.startsWith('read again'))).toMatch(/^read again: 0 of/);
      }
      // one that is new is looked up everywhere, the first time
      const deep = write(root, { 'other/deep/new.ts': 'export const n = 1;\n' });
      lines.length = 0;
      await inc.update(deep);
      expect(lines.find((m) => m.startsWith('read again'))).not.toMatch(/^read again: 0 of/);
      lines.length = 0;
      await inc.update(deep);
      expect(lines.find((m) => m.startsWith('read again'))).toMatch(/^read again: 0 of/);
    } finally {
      inc.dispose();
    }
  });

  it.each(['auto', 'on'] as const)('builds no program a third time to check its types (%s)', async (typecheck) => {
    const { 'package.json': _, ...apart } = AWKWARD;
    const builds = async (mode: 'off' | 'auto' | 'on') => {
      const root = folder(apart);
      const inc = new IncrementalAnalyzer({ root, typecheck: mode, holdMb: 0 });
      try {
        await inc.init();
        const again = vi.spyOn(ReadAhead.prototype, 'again');
        await inc.update(write(root, { 'one/src/index.ts': `${AWKWARD['one/src/index.ts']}export const more = 1;\n` }));
        const { length } = again.mock.calls;
        again.mockRestore();
        return length;
      } finally {
        inc.dispose();
      }
    };
    expect(await builds(typecheck)).toBe(await builds('off'));
  });
});

describe.each([
  ['one program at a time', 0],
  ['all programs in memory', Number.POSITIVE_INFINITY],
])('what changes beside the edits: %s', (_, holdMb) => {
  const plain = (extra: object = {}) => app({ types: [], ...extra });
  const opened = async (files: Record<string, string>) => {
    // a link leads to the long name of a folder, and the temporary one may have a short one
    const root = fs.realpathSync.native(folder(files));
    const inc = new IncrementalAnalyzer({ root, typecheck: 'off', holdMb });
    return { root, inc, fresh: async () => comparable(await together({ root, typecheck: 'off' })) };
  };
  /** Do something the moment before a file is read, the `n`th time. */
  const before = (name: string, n: number, act: () => void) => {
    const read = ts.sys.readFile;
    let times = 0;
    return vi.spyOn(ts.sys, 'readFile').mockImplementation((file, encoding) => {
      if (file.endsWith(name) && ++times === n) act();
      return read(file, encoding);
    });
  };

  it.each([
    ['listed', 'b/src/new.ts'],
    ['only imported', 'b/more/new.ts'],
  ])('finds a file again that was away while the update read: %s', async (_how, name) => {
    const { root, inc, fresh } = await opened({
      'a/tsconfig.json': plain(), 'a/src/m.ts': 'export const m = 1;\n',
      'b/tsconfig.json': plain(), 'b/src/index.ts': `import { made } from '${name.replace('b/', '../')}';\nexport const old = made;\n`, [name]: 'export const made = 1;\n',
    });
    await inc.init();
    const spy = before(name, 1, () => fs.rmSync(at(root, name)));
    await inc.update(write(root, { [name]: 'export const made = 2;\n' }));
    spy.mockRestore();
    const { model } = await inc.update(write(root, { [name]: 'export const made = 3;\n' }));
    expect(model.entities.map((e) => e.id)).toContain(`file:${name}`);
    expect(comparable(model)).toBe(await fresh());
    inc.dispose();
  });

  it('keeps the links to a file that was saved during the first scan, when the next edit is of another file', async () => {
    const { root, inc, fresh } = await opened({
      'a/tsconfig.json': plain(), 'a/src/lib.ts': 'export function price() { return 1; }\n',
      'b/tsconfig.json': plain(), 'b/src/main.ts': 'export const b = 1;\n',
      'z/tsconfig.json': plain(), 'z/src/main.ts': "import { price } from '../../a/src/lib';\nexport const z = () => price();\n",
    });
    before('b/src/main.ts', 2, () => write(root, { 'a/src/lib.ts': '// a line more\nexport function price() { return 1; }\n' }));
    await inc.init();
    const { model } = await inc.update(write(root, { 'b/src/main.ts': 'export const b = 2;\n' }));
    expect(model.relations.map((r) => r.id)).toContain('calls|sym:z/src/main.ts#z|sym:a/src/lib.ts#price');
    if (holdMb === 0) expect(comparable(model)).toBe(await fresh());
    inc.dispose();
  });

  it('follows a package to its new main file when a file goes', async () => {
    const { root, inc } = await opened({
      'package.json': '{"name":"all","private":true,"workspaces":["packages/*"]}',
      'tsconfig.json': plain(), 'src/index.ts': 'export const top = 1;\n', 'src/away.ts': 'export const away = 1;\n',
      'packages/b/package.json': '{"name":"@all/b","main":"src/one.ts","types":"src/one.ts"}', 'packages/b/src/one.ts': 'export const old = 1;\n', 'packages/b/src/two.ts': 'export const old = 2;\n',
      'packages/c/package.json': '{"name":"@all/c","dependencies":{"@all/b":"*"}}', 'packages/c/tsconfig.json': plain(), 'packages/c/src/m.ts': "import { old } from '@all/b';\nimport { x } from './nobody';\nexport const c = [old, x];\n",
    });
    fs.mkdirSync(at(root, 'node_modules/@all'), { recursive: true });
    fs.symlinkSync(at(root, 'packages/b'), at(root, 'node_modules/@all/b'), 'junction');
    await inc.init();
    write(root, { 'packages/b/package.json': '{"name":"@all/b","main":"src/two.ts","types":"src/two.ts"}' });
    const { model, changedFiles } = await inc.update(drop(root, 'src/away.ts'));
    expect(model.relations.map((r) => r.id)).toContain('imports|file:packages/c/src/m.ts|file:packages/b/src/two.ts');
    expect(changedFiles).toEqual(expect.arrayContaining(['packages/c/src/m.ts', 'src/away.ts']));
    inc.dispose();
  });
});

describe('programs that an update takes over', () => {
  it('do not keep those in memory that later edits replaced', async () => {
    const files = Object.fromEntries(['a', 'b', 'c', 'd'].flatMap((n) => [[`${n}/tsconfig.json`, app({ types: [] })], [`${n}/src/m.ts`, `export const ${n} = 0;\n`]]));
    const root = folder(files);
    const options = { root, typecheck: 'off' as const, holdMb: 0 };
    const inc = new IncrementalAnalyzer(options);
    await inc.init();
    options.holdMb = Number.POSITIVE_INFINITY; // there is room again
    const known = new WeakSet<object>();
    const built: Array<WeakRef<object>> = [];
    for (let i = 1; i <= 10; i++) {
      const n = i % 2 ? 'a' : 'b';
      await inc.update(write(root, { [`${n}/src/m.ts`]: `export const ${n} = ${i};\n` }));
      const { programs } = inc as unknown as { programs: { held: number[]; holding(i: number): object } };
      for (const p of programs.held.map((h) => programs.holding(h))) {
        if (known.has(p)) continue;
        known.add(p);
        built.push(new WeakRef(p));
      }
    }
    await new Promise((done) => setTimeout(done, 20));
    clearRubbish();
    expect(built.length).toBeGreaterThan(8);
    // those of a, b and d, and one that the last of them was built on
    expect(built.filter((p) => p.deref()).length).toBeLessThanOrEqual(4);
    inc.dispose();
  });
});
