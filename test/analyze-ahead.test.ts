import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { InOrder, MOST_BYTES, ReadAhead, follow, manyAtOnce, openAll, readForNames } from '../src/analyze/ahead.js';
import { Programs, SourceFileCache, discoverPrograms } from '../src/analyze/program.js';
import { AWKWARD, at as place, folder } from './one-at-a-time.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lay-ahead-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('the files that a file will ask for', () => {
  it('are those beside it that it names, as TypeScript would look for them', () => {
    const text = `import { a } from './a.js';\nexport * from "../up/b";\nconst c = require('./c.cjs');\nawait import('./d.mjs');\n/// <reference path="./types.d.ts" />\nimport x from './view.tsx';`;
    const names = follow('C:/p/src/in/main.ts', text);
    for (const name of ['C:/p/src/in/a.ts', 'C:/p/src/up/b.ts', 'C:/p/src/up/b/index.ts', 'C:/p/src/in/c.cts', 'C:/p/src/in/d.mts', 'C:/p/src/in/types.d.ts', 'C:/p/src/in/view.tsx']) expect(names).toContain(name);
  });

  it('are only declarations inside a package', () => {
    expect(follow('/p/node_modules/x/index.d.ts', `export * from './a';\nexport * from './b.js';`)).toEqual(['/p/node_modules/x/a.d.ts', '/p/node_modules/x/a/index.d.ts', '/p/node_modules/x/b.d.ts', '/p/node_modules/x/b/index.d.ts']);
  });

  it('are not packages, not links to the web and not styles', () => {
    expect(follow('/p/a.ts', `import ts from 'typescript';\nimport '@x/y';\nfetch('https://a.example/b');\nimport './a.css';\nimport d from './d.json';`)).toEqual([]);
  });
});

describe('opening them', () => {
  it('opens each once, follows what is in it, and is not stopped by one that is not there', async () => {
    const at = (name: string) => path.join(tmp, name).replace(/\\/g, '/');
    fs.writeFileSync(at('one.ts'), "import './two';\nimport './gone';");
    fs.writeFileSync(at('two.ts'), "import './one';\nimport './three';");
    fs.writeFileSync(at('three.ts'), '');
    const opened: string[] = [];
    const open = openAll(2, async (name) => {
      opened.push(name);
      return fs.promises.readFile(name, 'latin1');
    });
    open.add([at('one.ts')]);
    await open.done();
    expect(opened).toEqual([...new Set(opened)]);
    expect(opened).toEqual(expect.arrayContaining(['one.ts', 'two.ts', 'three.ts', 'gone.ts'].map(at)));
  });

  it('opens only what it is told when the files of a project are all known', async () => {
    const opened: string[] = [];
    const open = openAll(2, async (name) => (opened.push(name), "import './two';"), () => []);
    open.add(['/p/one.ts']);
    await open.done();
    expect(opened).toEqual(['/p/one.ts']);
  });

  it('forgets what it was told and has not opened yet, when the reading goes on somewhere else', async () => {
    const opened: string[] = [];
    let go = (): void => undefined;
    const first = new Promise<void>((done) => (go = done));
    const open = openAll(1, async (name) => (opened.push(name), await first, ''), () => []);
    open.add(['/a.ts', '/b.ts', '/c.ts']);
    open.forget();
    open.add(['/z.ts']);
    go();
    await open.done();
    expect(opened).toEqual(['/a.ts', '/z.ts']);
  });

  it('leaves a very large file alone, and where a link goes when it is told only names', async () => {
    const at = (name: string) => path.join(tmp, name);
    fs.writeFileSync(at('small.txt'), 'small');
    fs.writeFileSync(at('large.txt'), Buffer.alloc(MOST_BYTES + 1, 32));
    fs.symlinkSync(at('small.txt'), at('link.txt'), 'file');
    expect(await readForNames(at('small.txt'), true)).toBe('small');
    expect(await readForNames(at('large.txt'))).toBe('');
    // the packages of a workspace are links
    expect(await readForNames(at('link.txt'))).toBe('small');
    expect(await readForNames(at('link.txt'), true)).toBe('');
    await expect(readForNames(at('gone.txt'))).rejects.toThrow();
  });

  it('keeps so many names and no more: then it opens what it is told, and follows nothing', async () => {
    const opened: string[] = [];
    // each file names two others: there is no end to them
    const open = openAll(1, async (name) => (opened.push(name), name), (file) => [`${file}a`, `${file}b`], 10);
    open.add(['/1']);
    await open.done();
    expect(opened).toHaveLength(10);
    open.add(['/2', '/3']);
    await open.done();
    expect(opened.slice(10).sort()).toEqual(['/2', '/3']);
    open.forget();
    open.add(['/4']);
    await open.done();
    expect(opened.slice(12)).toHaveLength(10);
  });

  it('lets go of the names it heard of first, when it is told more than it can open', async () => {
    const opened: string[] = [];
    let go = (): void => undefined;
    const first = new Promise<void>((done) => (go = done));
    const open = openAll(1, async (name) => (opened.push(name), await first, ''), () => [], 10);
    for (let i = 0; i < 100; i++) open.add([`/${i}`]);
    go();
    await open.done();
    expect(opened.slice(0, 4)).toEqual(['/0', '/99', '/98', '/97']);
    expect(opened.length).toBeLessThanOrEqual(11);
  });

  it('has no more open at the same time than it may', async () => {
    let [now, most] = [0, 0];
    const open = openAll(3, async () => {
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 2));
      now--;
      return '';
    });
    open.add(Array.from({ length: 20 }, (_, i) => `/f${i}.ts`));
    await open.done();
    expect(most).toBe(3);
  });
});

describe('a lay that is started', () => {
  it('may have 16 files open at once, or what the person set', () => {
    expect(manyAtOnce({})).toEqual({ UV_THREADPOOL_SIZE: '16' });
    expect(manyAtOnce({ UV_THREADPOOL_SIZE: '' })).toEqual({ UV_THREADPOOL_SIZE: '16' });
    expect(manyAtOnce({ UV_THREADPOOL_SIZE: '6' })).toEqual({ UV_THREADPOOL_SIZE: '6' });
  });
});

describe('reading ahead', () => {
  const helper = () => {
    const sent: string[][] = [];
    let closed = 0;
    return { sent, start: () => ({ send: (names: string[]) => void sent.push(names), close: () => void closed++ }), closed: () => closed };
  };

  it('does not start where files open quickly', () => {
    const h = helper();
    const ahead = new ReadAhead(h.start);
    ahead.soon(['/a.ts']);
    for (let i = 0; i < 1000; i++) ahead.took(`/f${i}.ts`, 0.2);
    expect(h.sent).toEqual([]);
  });

  it('starts when they open slowly, with those that were not read yet, and then hears of every one at once', () => {
    const h = helper();
    const ahead = new ReadAhead(h.start);
    ahead.soon(['/a.ts', '/b.ts', '/c.ts']);
    ahead.took('/a.ts', 15);
    for (let i = 0; i < 100; i++) ahead.took(`/f${i}.ts`, 15);
    expect(h.sent).toEqual([['/b.ts', '/c.ts']]);
    ahead.soon(['/d.ts']);
    expect(h.sent).toEqual([['/b.ts', '/c.ts'], ['/d.ts']]);
    ahead.close();
    expect(h.closed()).toBe(1);
  });

  it('starts as soon when many opened quickly before, which the scanner still knew', () => {
    const h = helper();
    const ahead = new ReadAhead(h.start);
    ahead.soon(['/a.ts']);
    for (let i = 0; i < 10_000; i++) ahead.took(`/f${i}.ts`, 0.2);
    for (let i = 0; i < 80; i++) ahead.took(`/s${i}.ts`, 15);
    expect(h.sent).toEqual([['/a.ts']]);
  });

  it('opens files again that it opened before, when they are read again', () => {
    const h = helper();
    const ahead = new ReadAhead(h.start);
    ahead.again(['/a.ts']);
    for (let i = 0; i < 100; i++) ahead.took(`/f${i}.ts`, 15);
    ahead.again(['/a.ts', '/b.ts']);
    expect(h.sent).toEqual([['/a.ts'], [], ['/a.ts', '/b.ts']]);
  });

  it('is never needed: a helper that cannot start changes nothing', () => {
    const ahead = new ReadAhead(() => {
      throw new Error('no threads here');
    });
    for (let i = 0; i < 100; i++) ahead.took(`/f${i}.ts`, 15);
    ahead.soon(['/a.ts']);
    ahead.close();
  });
});

describe('files that are read in a known order', () => {
  const reading = (near: number) => {
    const sent: string[][] = [];
    const ahead = new ReadAhead(() => ({ send: (names) => void sent.push(names), close: () => undefined }), { slowMs: 0, first: 1 });
    const order = new InOrder(ahead, () => [...Array.from({ length: 30 }, (_, i) => `/${i}`), '/29', '/new', '/0'], near);
    const read = (i: number) => {
      ahead.took(`/${i}`, 1);
      order.at(`/${i}`);
    };
    return { sent, order, read, names: (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `/${from + i}`) };
  };

  it('are told a few at a time, because a scanner forgets the first ones when there are many', () => {
    const { sent, read, names } = reading(10);
    read(0);
    expect(sent.flat()).toEqual(names(1, 11));
    for (let i = 1; i < 5; i++) read(i);
    expect(sent.flat()).toEqual(names(1, 11));
    for (let i = 5; i < 30; i++) {
      read(i);
      const told = sent.flat().length;
      expect(told).toBeGreaterThanOrEqual(Math.min(29, i + 5));
      expect(told).toBeLessThanOrEqual(i + 10);
    }
    expect(sent.flat()).toEqual([...names(1, 30), '/new']);
  });

  it('are told from where the reading goes on, also when that is further on or at the start again', () => {
    const { sent, read, names } = reading(5);
    read(0);
    sent.length = 0;
    read(20);
    expect(sent).toEqual([]);
    read(21);
    expect(sent).toEqual([[], names(22, 27)]);
    sent.length = 0;
    read(0);
    read(2);
    expect(sent).toEqual([[], names(3, 8)]);
  });

  it('are not told when they are read here and there, which would be nearly all of them each time', () => {
    const { sent, read } = reading(5);
    for (let i = 0; i < 10; i++) {
      read(20 + i);
      read(i);
    }
    expect(sent).toEqual([]);
  });

  it('say whether the reading goes on among them', () => {
    const { order, read } = reading(5);
    read(0);
    expect(['/2', '/9', '/10', '/nobody', '/3'].map((name) => order.at(name))).toEqual([true, false, true, false, false]);
  });

  it('are told once each, and one that is not among them says nothing', () => {
    const { sent, order, read } = reading(100);
    read(28);
    expect(sent).toEqual([[], ['/29', '/new']]);
    sent.length = 0;
    order.at('/nobody');
    expect(sent).toEqual([]);
  });

  it('are told again after the helper heard of others', () => {
    const { sent, order, read, names } = reading(5);
    read(0);
    order.pause();
    sent.length = 0;
    read(1);
    expect(sent).toEqual([[], names(2, 7)]);
  });

  it('are not even looked up while files open quickly', () => {
    const sent: string[][] = [];
    const ahead = new ReadAhead(() => ({ send: (names) => void sent.push(names), close: () => undefined }));
    let asked = 0;
    const order = new InOrder(ahead, () => (asked++, ['/a', '/b']));
    ahead.took('/a', 0.1);
    order.at('/a');
    expect([asked, sent]).toEqual([0, []]);
  });
});

describe('building programs', () => {
  const posix = (name: string) => name.replace(/\\/g, '/');
  /** What `Programs` says to the helper, in order. */
  const listening = () => {
    const said: Array<[string, string[]]> = [];
    const ahead = new ReadAhead();
    ahead.soon = (names) => void said.push(['soon', [...names]]);
    ahead.again = (names) => void said.push(['again', [...names]]);
    ahead.took = (name) => void said.push(['took', [name]]);
    ahead.close = () => void said.push(['close', []]);
    return { ahead, said, names: (what: string) => said.filter(([w]) => w === what).flatMap(([, n]) => n) };
  };

  it('says the files it begins with, then each one it finds, and those only once', () => {
    const root = folder();
    const { ahead, said, names } = listening();
    const { specs } = discoverPrograms(root, undefined, []);
    const programs = new Programs(specs, new SourceFileCache(), Infinity, {}, ahead);
    programs.at(0);
    expect(said[0]).toEqual(['soon', specs[0].rootNames]);
    // reached by an import only, and there before it is read
    const near = posix(place(root, 'one/tools/near.ts'));
    const first = said.findIndex(([what, [name]]) => what === 'soon' && name === near);
    expect(first).toBeGreaterThan(0);
    expect(said.findIndex(([what, [name]]) => what === 'took' && posix(name) === near)).toBeGreaterThan(first);
    specs.forEach((_, i) => programs.at(i));
    const found = said.filter(([what, n]) => what === 'soon' && n.length === 1).map(([, [name]]) => name);
    expect(found.filter((name) => name === near)).toHaveLength(1);
    expect(names('soon').some((name) => name.includes('not-there'))).toBe(false);
  });

  it('says all that a program loads when it is built again, and closes the helper when the reading is done', () => {
    const { ahead, said } = listening();
    const { specs } = discoverPrograms(folder(), undefined, []);
    const programs = new Programs(specs, new SourceFileCache(), 0, {}, ahead);
    specs.forEach((_, i) => programs.at(i));
    said.length = 0;
    programs.at(0);
    expect(said[0]).toEqual(['again', [...programs.files(0).loaded]]);
    programs.settle();
    expect(said.at(-1)).toEqual(['close', []]);
  });

  it('finds the same files without a helper, and with one that says files are there that are not', () => {
    const root = folder(AWKWARD);
    const read = (ahead?: ReadAhead) => {
      const { specs } = discoverPrograms(root, undefined, []);
      const programs = new Programs(specs, new SourceFileCache(), 0, {}, ahead);
      return specs.map((_, i) => programs.files(i));
    };
    const wild = new ReadAhead(() => ({ send: (names) => openAll(4, (n) => fs.promises.readFile(n, 'latin1')).add([...names, '/gone.ts']), close: () => undefined }), { slowMs: 0, first: 1 });
    expect(read(wild)).toEqual(read());
  });
});
