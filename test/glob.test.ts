/**
 * The patterns of "include", "packInclude" and "exclude": what they mean, that they mean what they meant before, and
 * that no pattern can hold lay up.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createGlob } from '../src/analyze/glob.js';
import { createScope } from '../src/analyze/scope.js';
import { IS_WIN, isExcluded, isExcludedDir, normalizeExcludes, scopeGlob } from '../src/analyze/util.js';
import { readProject } from '../src/security/state.js';
import { loadProject } from '../src/system/project.js';
import { loadConfigDetailed } from '../src/system/runtime/config.js';
import { createIgnore } from '../src/system/runtime/util.js';
import * as before from './helpers/glob-before.js';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'lay-glob-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const project = (config: object): string => {
  const root = mkdtempSync(path.join(tmp, 'p-'));
  writeFileSync(path.join(root, 'lay.config.json'), JSON.stringify(config));
  return root;
};
const matches = (pattern: string, ...paths: string[]): boolean[] => paths.map((p) => scopeGlob(pattern).test(p));

describe('what a pattern means', () => {
  it('* and ? stay within one name, ** goes over any number of them', () => {
    expect(matches('src/*.ts', 'src/a.ts', 'src/.ts', 'src/x/a.ts', 'src/a.tsx')).toEqual([true, true, false, false]);
    expect(matches('src/?.ts', 'src/a.ts', 'src/ab.ts', 'src/.ts')).toEqual([true, false, false]);
    expect(matches('src/**/a.ts', 'src/a.ts', 'src/x/a.ts', 'src/x/y/a.ts', 'a.ts')).toEqual([true, true, true, false]);
    expect(matches('src/**', 'src', 'src/a', 'src/a/b')).toEqual([false, true, true]);
    expect(matches('a**/b', 'a/b', 'axx/b', 'a/x/b')).toEqual([true, true, false]);
  });

  it('[..] is one letter, and braces are a choice, also one within another', () => {
    expect(matches('[ab-d].ts', 'a.ts', 'c.ts', 'e.ts', 'ab.ts')).toEqual([true, true, false, false]);
    expect(matches('[!a]x', 'bx', 'ax', 'x')).toEqual([true, false, false]);
    expect(matches('*.{gen,{test,spec}.d}.ts', 'a.gen.ts', 'a.test.d.ts', 'a.spec.d.ts', 'a.test.ts')).toEqual([true, true, true, false]);
    expect(matches('{apps/web,libs}/*', 'apps/web/a', 'libs/a', 'apps/a')).toEqual([true, true, false]);
  });

  it('a sign without its partner is an ordinary letter, and an open brace fits nothing', () => {
    expect(matches('[ab', '[ab', 'a')).toEqual([true, false]);
    expect(matches('a}b,c]', 'a}b,c]')).toEqual([true]);
    expect(matches('{a,b', 'a', 'b', '{a,b')).toEqual([false, false, false]);
    expect(matches('{[z-a],b}', 'b', 'z')).toEqual([false, false]);
    expect(matches('{a}{}(b)+$', 'a(b)+$')).toEqual([true]);
  });

  it('usual patterns with braces work at every depth', () => {
    const left = (pattern: string, ...paths: string[]): boolean[] => {
      expect(loadConfigDetailed(project({ exclude: [pattern] }))).toMatchObject({ config: { exclude: [pattern] }, warnings: [] });
      return paths.map((p) => createIgnore([pattern]).file(p));
    };
    expect(left('{**/mocks/**,**/samples/**,**/legacy/**}', 'legacy/a.ts', 'web/legacy/a.ts', 'web/x/y/samples/z/a.ts', 'web/a.ts', 'mocks.ts')).toEqual([true, true, true, false, false]);
    expect(left('{**/node_modules/**,**/dist/**,**/coverage/**}', 'coverage/a.ts', 'a/b/c/dist/a.ts', 'src/a.ts')).toEqual([true, true, false]);
    expect(left('{**/dist,**/build,**/out,**/coverage,**/demo}', 'demo/a.ts', 'web/demo/a.ts', 'a/b/c/demo/a.ts', 'demos/a.ts')).toEqual([true, true, true, false]);
    expect(left('{apps/*/src/*/*.gen.*,x}', 'apps/a/src/b/c.gen.ts', 'x/a.ts', 'apps/a/src/c.gen.ts')).toEqual([true, true, false]);
    expect(left('**/{legacy,old,samples,archive,demo}', 'old/a.ts', 'web/x/archive/a.ts', 'web/older/a.ts')).toEqual([true, true, false]);
  });

  it('a folder of which every file is left out is left out itself, in braces too', () => {
    const left = (pattern: string, ...folders: string[]): boolean[] => folders.map((f) => createIgnore([pattern]).dir(f));
    expect(left('**/legacy/**', 'web/legacy', 'web')).toEqual([true, false]);
    expect(left('{**/legacy/**,**/old/**}', 'web/legacy', 'old', 'web/old/x', 'web')).toEqual([true, true, true, false]);
  });

  it('a folder that can hold a match is found, wherever the pattern has a "/"', () => {
    const may = (pattern: string, ...folders: string[]): boolean[] => folders.map((f) => createScope([pattern])!.dir(f));
    expect(may('{a,b}{c/d,e}', 'ac', 'be', 'a')).toEqual([true, true, false]);
    expect(may('{apps/web,libs}/src', 'apps', 'apps/web', 'libs', 'apps/api', 'docs')).toEqual([true, true, true, false, false]);
    expect(may('***/x', 'a', 'a/b')).toEqual([true, true]);
    expect(may('a[x/y]b/c', 'axb', 'a')).toEqual([true, false]);
  });
});

/** The same numbers every time. */
function dice(seed: number): (sides: number) => number {
  let now = seed;
  return (sides) => {
    now = (Math.imul(now, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((now / 2 ** 32) * sides);
  };
}

/** A pattern made of parts, so that what it stands for is known without a matcher. */
interface Made {
  text: string;
  /** With the braces written out, and [!b] as the letters it leaves. */
  plain: string[];
  /** Something it fits, most of the time. */
  sample: string;
}

const LETTERS = ['a', 'b', 'c', 'A', '.', '!', '-'];
/** With those that only come from `toUpperCase`. */
const ALL_LETTERS = ['B', 'C', ...LETTERS];

function makes(roll: (sides: number) => number, ignoreCase: boolean) {
  const one = <T>(list: readonly T[]): T => list[roll(list.length)]!;
  const some = <T>(least: number, most: number, make: () => T): T[] => Array.from({ length: least + roll(most - least + 1) }, make);
  const all = (texts: string[], join: (a: string, b: string) => string) => (a: string[]) => a.flatMap((x) => texts.map((y) => join(x, y)));
  /** Two stars that only meet when the braces are written out are still two times "*". */
  const meet = (a: string, b: string): string => (a.endsWith('*') && b.startsWith('*') ? `${a.replace(/\*+$/, '')}*${b.replace(/^\*+/, '')}` : a + b);
  const chain = (parts: Made[]): Made => ({
    text: parts.map((p) => p.text).join(''),
    plain: parts.reduce((so, p) => all(p.plain, meet)(so), ['']),
    sample: parts.map((p) => p.sample).join(''),
  });
  const choice = (options: Made[]): Made => ({ text: `{${options.map((o) => o.text).join(',')}}`, plain: options.flatMap((o) => o.plain), sample: one(options).sample });

  const letter = (): Made => {
    const c = one(LETTERS);
    return { text: c, plain: [c], sample: c };
  };
  const ofLetters = (text: string, letters: string[]): Made => ({ text, plain: [`[${letters.join('')}]`], sample: one(letters) });
  const without = (...gone: string[]): string[] => ALL_LETTERS.filter((c) => !gone.includes(ignoreCase ? c.toLowerCase() : c));
  const wild = (): Made =>
    one([
      () => ({ text: '*', plain: ['*'], sample: one(['', 'a', 'cb']) }),
      () => ({ text: '?', plain: ['?'], sample: one(LETTERS) }),
      () => ofLetters('[ab]', ['a', 'b']),
      () => ofLetters('[a-c]', ['a', 'b', 'c']),
      () => ofLetters('[!b]', without('b')),
      () => ofLetters('[^c.]', without('c', '.')),
    ])();
  const deep: Made = { text: '**', plain: ['**'], sample: '' };
  const inName = (depth: number): Made => {
    const parts = some(1, 3, (): Made => {
      const n = roll(10);
      if (n < 5) return letter();
      if (n < 8) return wild();
      return n === 8 && depth < 2 && roll(2) === 0 ? choice(some(1, 3, () => (roll(6) === 0 ? chain([]) : inName(depth + 1)))) : deep;
    });
    // written side by side they would be one "**"
    return chain(parts.filter((p, i) => !(p.text.startsWith('*') && parts[i - 1]?.text.endsWith('*'))));
  };
  const inPath = (depth: number): Made => {
    const names = some(1, 4 - depth, () => (roll(4) === 0 ? { ...deep, sample: one(['', 'b', 'c/a']) } : depth === 0 && roll(6) === 0 ? choice(some(2, 3, () => inPath(1))) : inName(0)));
    return {
      text: names.map((p) => p.text).join('/'),
      plain: names.slice(1).reduce((so, p) => all(p.plain, (a, b) => `${a}/${b}`)(so), names[0]!.plain),
      sample: names.map((p) => p.sample).filter((s) => s !== '').join('/'),
    };
  };
  const anyPath = (): string => some(1, 4, () => some(1, 3, () => one(LETTERS)).join('')).join('/');
  return {
    pattern: (): Made => inPath(0),
    paths: ({ sample }: Made): string[] => [sample, sample.toUpperCase(), `${sample}/b`, `a/${sample}`, sample.slice(0, sample.lastIndexOf('/')), anyPath(), anyPath()].filter((p) => p !== '' && !p.startsWith('/')),
  };
}

/** How the old matcher answers where it was right: "**" beside a brace was one name to it, and [!a] could be the "/". */
const wasRight = (text: string): boolean => !/\*\*[{},]|[{},]\*\*|\[[!^]/.test(text);

describe('patterns mean what they meant before', () => {
  const casesFor = (ignoreCase: boolean): Array<Made & { paths: string[] }> => {
    const make = makes(dice(1), ignoreCase);
    return Array.from({ length: 9000 }, () => make.pattern()).filter((p) => p.plain.length <= 60).map((p) => ({ ...p, paths: make.paths(p) }));
  };
  const here = casesFor(IS_WIN);
  /** Compares on every path, and says which patterns differ. Both answers have to be common, or it proves little. */
  const compare = (wanted: (p: Made) => ((path: string) => boolean) | undefined, got: (p: Made) => (path: string) => boolean, cases = here): void => {
    const wrong: string[] = [];
    const count = { patterns: 0, yes: 0, no: 0 };
    for (const p of cases) {
      const want = wanted(p);
      if (!want) continue;
      count.patterns++;
      const get = got(p);
      for (const file of p.paths) {
        const yes = want(file);
        count[yes ? 'yes' : 'no']++;
        if (get(file) !== yes) wrong.push(`${p.text} on ${file}: ${yes} before`);
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(count.patterns).toBeGreaterThan(2000);
    expect(Math.min(count.yes, count.no)).toBeGreaterThan(3000);
  };

  it.each([true, false])('for a whole path, with upper and lower case the same: %s', (ignoreCase) => {
    const was = (texts: string[]) => {
      const list = texts.map((t) => before.scopeGlob(t, ignoreCase));
      return (file: string): boolean => list.some((re) => re.test(file));
    };
    const now = (p: Made) => createGlob(p.text, ignoreCase).test;
    const cases = casesFor(ignoreCase);
    compare((p) => (wasRight(p.text) ? was([p.text]) : undefined), now, cases);
    compare((p) => was(p.plain), now, cases);
  });

  it('for letters of other languages', () => {
    const letters = ['\u00df', '\u1e9e', '\u00b5', '\u03bc', '\u03c3', '\u03c2', '\u03a3', '\u0130', '\u0131', 'i', 'I', '\u212a', 'k', 'K', '\u017f', 's', 'S', '\u00e9', '\u00c9', '\u01c5', '\u01c4', '\ufb01', '\ud83d\ude00'];
    for (const a of letters) for (const b of letters) for (const text of [a, `[${a}]x`, `*${a}`]) {
      const file = text.startsWith('[') ? `${b}x` : b;
      expect(createGlob(text, true).test(file), `${text} on ${file}`).toBe(before.scopeGlob(text, true).test(file));
    }
  });

  it('for "exclude", files and folders', () => {
    const texts = (p: Made): string[] => normalizeExcludes([p.text]);
    compare((p) => (wasRight(p.text) ? (file) => before.isExcluded(file, texts(p), IS_WIN) : undefined), (p) => (file) => isExcluded(file, texts(p)));
    // a folder: without a "*" as the last name, see "a folder of which every file is left out"
    const endsInStar = (p: Made): boolean => (p.text.includes('{') ? p.plain : texts(p)).some((t) => /(?:^|\/)\*+$/.test(t));
    compare((p) => (wasRight(p.text) && !endsInStar(p) ? (dir) => before.isExcludedDir(dir, texts(p), IS_WIN) : undefined), (p) => (dir) => isExcludedDir(dir, texts(p)));
  });

  it('for "include", files and the folders that may hold one', () => {
    const scopeOf = (text: string) => createScope([text]) ?? { file: () => true, dir: () => true };
    const was = (texts: string[]) => {
      const list = texts.map((t) => before.createScope(t, IS_WIN) ?? { file: () => true, dir: () => true });
      return { file: (f: string): boolean => list.some((s) => s.file(f)), dir: (d: string): boolean => list.some((s) => s.dir(d)) };
    };
    compare((p) => (wasRight(p.text) ? was([p.text]).file : undefined), (p) => scopeOf(p.text).file);
    // the old one took a pattern apart at every "/", also within braces
    compare((p) => (wasRight(p.text) && !/\{[^}]*\//.test(p.text) ? was([p.text]).dir : undefined), (p) => scopeOf(p.text).dir);
    // on its own, a part of a brace such as "a/**" would be cut to "a"
    const isWhole = (text: string): boolean => text !== '' && before.normalizeScopePattern(text) === text;
    compare((p) => (p.plain.every(isWhole) ? was(p.plain).file : undefined), (p) => scopeOf(p.text).file);
    compare((p) => (p.plain.every(isWhole) ? was(p.plain).dir : undefined), (p) => scopeOf(p.text).dir);
  });

  it('and a folder with a match in it is never passed over', () => {
    let held = 0;
    for (const p of here) {
      const scope = createScope([p.text]);
      for (const file of p.paths) {
        if (!scope?.file(file)) continue;
        for (let at = file.lastIndexOf('/'); at > 0; at = file.lastIndexOf('/', at - 1)) {
          held++;
          expect(scope.dir(file.slice(0, at)), `${p.text} on ${file}`).toBe(true);
        }
      }
    }
    expect(held).toBeGreaterThan(3000);
  });

  it('also when the signs stand in no order at all', () => {
    const roll = dice(2);
    const signs = ['a', 'b', '*', '**', '?', '[', ']', '{', '}', ',', '/', '!', '-', '^'];
    const wrong: string[] = [];
    let yes = 0;
    for (let i = 0; i < 20_000; i++) {
      const text = Array.from({ length: 1 + roll(9) }, () => signs[roll(signs.length)]).join('');
      const classes = text.match(/\[[^\]]*\]/g) ?? [];
      // the two things that are different on purpose
      if (/\*\*[{},]|[{},]\*\*/.test(text) || classes.some((c) => before.scopeGlob(c, IS_WIN).test('/'))) continue;
      for (const file of ['a', 'b', 'a/b', 'ab/a', '[', 'a]', 'b}', ',a', text.replace(/[*?]/g, 'a')]) {
        const was = before.scopeGlob(text, IS_WIN).test(file);
        if (was) yes++;
        if (scopeGlob(text).test(file) !== was) wrong.push(`${text} on ${file}: ${was} before`);
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(yes).toBeGreaterThan(3000);
  });

  it.each([
    ['./apps/web/**', 'apps/web'],
    ['/apps//', 'apps'],
    ['a/**/*', 'a'],
    ['a/**/**/', 'a'],
    ['././a', 'a'],
    ['a/*/**', 'a/*'],
    ['a/**/x', 'a/**/x'],
    ['**/*', ''],
    [' . ', ''],
  ])('the start and the end of an include are cut as before: %s', (raw, cut) => {
    expect(before.normalizeScopePattern(raw)).toBe(cut);
    expect(createScope([raw])?.patterns ?? ['']).toEqual([cut]);
  });

  it.each<[string, string, string, boolean]>([
    ['a "/" in braces does not take the folder before it apart', '{a,b}{c/d,e}', 'ac', true],
    ['a "/" in braces does not make every folder one that may hold a match', '{apps/web,x}', 'docs', false],
    ['a "/" in [..] does not take the pattern apart', 'a[x/y]b/c', 'axb', true],
    ['three stars are any number of names there too', '***/x', 'a/b', true],
    ['a pattern that can fit nothing has no folders', '{a,b', 'docs', false],
  ])('but %s: %s with the folder %s', (_, pattern, folder, now) => {
    expect(before.createScope(pattern, IS_WIN)!.dir(folder)).toBe(!now);
    expect(createScope([pattern])!.dir(folder)).toBe(now);
  });

  it('but a folder of which every file is left out is left out itself, also when the braces say so', () => {
    const excludes = normalizeExcludes(['{**/legacy/**,x}']);
    expect([before.isExcludedDir('web/legacy', excludes, IS_WIN), isExcludedDir('web/legacy', excludes)]).toEqual([false, true]);
    expect([before.isExcluded('web/legacy/a.ts', excludes, IS_WIN), isExcluded('web/legacy/a.ts', excludes)]).toEqual([true, true]);
  });

  it.each<[string, string, string, boolean]>([
    ['"**" beside a brace or a comma is any number of names', '{**/dist,x}', 'dist', true],
    ['"**" beside a brace or a comma is any number of names', '{**/dist,x}', 'a/b/dist', true],
    ['"**" beside a brace or a comma is any number of names', 'a/{**,x}/b', 'a/c/c/b', true],
    ['[..] is a letter of a name and never the "/"', 'a[!b]c', 'a/c', false],
    ['[..] is a letter of a name and never the "/"', 'a[/]c', 'a/c', false],
    ['"**" at the end takes a name with a line break too', 'a/**', 'a/b\nc', true],
  ])('but %s: %s on %s', (_, pattern, file, now) => {
    expect(before.scopeGlob(pattern, IS_WIN).test(file)).toBe(!now);
    expect(scopeGlob(pattern).test(file)).toBe(now);
  });
});

describe('a pattern that is made to take long', () => {
  const LONG = 200_000;
  const quick = <T>(work: () => T): T => {
    const start = performance.now();
    const out = work();
    expect(performance.now() - start).toBeLessThan(2000);
    return out;
  };
  const a = (n: number): string => 'a'.repeat(n);
  const names = (n: number, name: string): string => Array(n).fill(name).join('/');

  it.each<[string, string, string, string]>([
    ['two stars in each of three names', '*a*a*/*a*a*/*a*a*/x', names(3, a(255)) + '/y', names(3, a(255)) + '/x'],
    ['three braces of eight stars', '{*,*,*,*,*,*,*,*}'.repeat(3) + 'b', a(255), a(254) + 'b'],
    ['four times ** in 40 folders', '**/*a*/**/*a*/**/*a*/**/*a*/z', names(40, 'aaaaa'), names(40, 'aaaaa') + '/z'],
    ['400 stars in one name', '*a'.repeat(400) + '*b', a(255), a(400) + 'b'],
    ['seven braces and a long part between stars', `${'{a,?}'.repeat(7)}*${a(120)}b*c`, a(255), `${a(200)}bc`],
    ['300 times ** in 200 folders', '**/'.repeat(300) + 'x', names(200, 'a'), names(200, 'a') + '/x'],
    ['110 times ** in 250 folders', '**/a*a*/'.repeat(110) + 'x', names(250, 'aaaaa'), names(250, 'aaaaa') + '/x'],
  ])('is tried in no time: %s', (_, pattern, no, yes) => {
    const { config, warnings } = loadConfigDetailed(project({ exclude: [pattern], include: [pattern] }));
    expect(warnings).toEqual([]);
    const tried = quick(() => [no, yes].map((p) => [createIgnore(config.exclude).dir(p), createIgnore(config.exclude).file(p), createScope(config.include)!.file(p)]));
    expect(tried).toEqual([
      [false, false, false],
      [true, true, true],
    ]);
    quick(() => createScope(config.include)!.dir(no));
  });

  it('is not taken apart within [..]', () => {
    const scope = createScope(['[/*a*a*a*a*a*a*b]'])!;
    expect(quick(() => [scope.dir(`[/${a(255)}`), scope.dir(a(255)), scope.file('a'), scope.file('b'), scope.file('c')])).toEqual([false, false, true, true, false]);
  });

  const LEFT_OUT: Array<[string, string, RegExp]> = [
    ['{a,?} 28 times', '{a,?}'.repeat(28) + 'b', /more than 1,000 patterns/],
    ['{a,aa} 32 times', '{a,aa}'.repeat(32) + 'b', /more than 1,000 patterns/],
    ['braces in braces', '{'.repeat(9) + 'a' + ',b}{c,d}'.repeat(9), /more than 1,000 patterns/],
    ['1,001 letters', a(1001), /longer than 1,000 characters/],
    ['long with braces', `${'{a,b}'.repeat(8)}${a(100)}`, /longer than 20,000 characters/],
    ['200,000 times [', '['.repeat(LONG) + 'x', /longer than 1,000 characters/],
    ['200,000 times {', '{'.repeat(LONG), /longer than 1,000 characters/],
    ['60,000 times {a,', '{a,'.repeat(60_000), /longer than 1,000 characters/],
    ['200,000 times /', 'a' + '/'.repeat(LONG) + 'x', /longer than 1,000 characters/],
    ['60,000 times /**', 'a' + '/**'.repeat(60_000) + 'x', /longer than 1,000 characters/],
  ];

  it.each(LEFT_OUT)('is left out over a limit, which is said, and nothing is sent: %s', (_, pattern, why) => {
    for (const key of ['exclude', 'include', 'packInclude']) {
      const root = project({ [key]: ['src', pattern] });
      const { config, warnings, broken } = quick(() => loadConfigDetailed(root));
      expect(config).toEqual({ [key]: ['src'] });
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(new RegExp(`^lay\\.config\\.json: ignoring "[^"]{1,60}" in "${key}": .*${why.source}$`));
      expect(broken).toBe(warnings[0]);
      expect(readProject({ root, outDir: path.join(root, '.lay') }).broken).toBe(broken);
      // a scan goes on
      expect(loadProject({ root })).toMatchObject({ config: { [key]: ['src'] }, warnings });
    }
  });

  it.each(LEFT_OUT)('fits nothing when it did not come through the file, and does not hold lay up: %s', (_, pattern) => {
    quick(() => {
      const ignore = createIgnore([pattern]);
      const scope = createScope([pattern])!;
      expect([ignore.file('a/b'), ignore.dir('a'), scope.file('a/b')]).toEqual([false, false, false]);
      scope.dir('a');
    });
  });

  it('a pattern just within the limits is used', () => {
    const long = `${a(990)}/**/{b,c}`;
    // 1,000 patterns of 20 letters
    const many = '{0,1,2,3,4,5,6,7,8,9}'.repeat(3) + a(17);
    expect(loadConfigDetailed(project({ exclude: [long, many] }))).toMatchObject({ config: { exclude: [long, many] }, warnings: [] });
    expect(createIgnore([long]).file(`${a(990)}/x/c/y.ts`)).toBe(true);
    expect(createIgnore([many]).file(`src/907${a(17)}/x.ts`)).toBe(true);
  });

  it('[..] alone is the name of a folder in "exclude", and one of the letters in "include"', () => {
    expect(['app/[id]/x.ts', 'app/i/x.ts'].map(createIgnore(['app/[id]']).file)).toEqual([true, false]);
    expect(['app/[id]/x.ts', 'app/i/x.ts'].map(createIgnore(['app/[id]*']).file)).toEqual([false, true]);
    expect(createScope(['app/[id]'])!.file('app/i/x.ts')).toBe(true);
  });

  it('what "security" says still counts beside it', () => {
    const { config, broken, warnings } = loadConfigDetailed(project({ exclude: [a(1001)], security: { neverSend: ['@acme/*'] } }));
    expect(config.security).toEqual({ neverSend: ['@acme/*'] });
    expect(broken).toMatch(/1,000 characters$/);
    expect(warnings).toEqual([broken]);
  });
});
