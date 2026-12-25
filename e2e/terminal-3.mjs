/** The command line, third part: query, projects and where the output goes. */
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from 'node:fs';
import { chain, ends, place, saveWithGit, scanned } from './terminal.mjs';

export const title = 'The command line: query, projects and the output folder';
export const start = place;

const query = async (t, ...args) => (await chain(t), t.lay(['query', ...args]));

export default function ({ group, check }) {
  group('lay query', () => {
    check('search finds by name and path, the best first, and --kinds and --limit narrow it', async (_, t) => {
      assert.match(ends(await query(t, 'search', 'three', 'chain'), 0).out, /^\d+ {2}function {2}three {2}src\/c\.ts:2/);
      assert.match((await query(t, 'search', 'c.ts', 'chain', '--kinds', 'file')).out, /^\d+ {2}file {2}src\/c\.ts/);
      assert.equal((await query(t, 'search', 'o', 'chain', '--limit', '1')).out.trim().split('\n').length, 1);
      assert.match((await query(t, 'search', 'zzzz', 'chain')).out, /^no matches/);
    });
    check('show has where it is, what is in it and its links with the code', async (_, t) => {
      const { out } = ends(await query(t, 'show', 'src/b.ts', 'chain'), 0);
      assert.match(out, /^ {2}id {4}file:src\/b\.ts$/m);
      assert.match(out, /function {2}two/);
      assert.match(out, /src\/b\.ts:1 {2}import \{ three \} from '\.\/c';/);
    });
    check('deps and callers are the two directions of the same link', async (_, t) => {
      assert.match(ends(await query(t, 'deps', 'two', 'chain'), 0).out, /three/);
      assert.match(ends(await query(t, 'callers', 'three', 'chain'), 0).out, /two/);
      assert.match((await query(t, 'callers', 'three', 'chain', '--kinds', 'renders')).out, /no dependents/);
    });
    check('flow draws the calls as a tree, --in turns it round, --depth stops it', async (_, t) => {
      assert.match(ends(await query(t, 'flow', 'one', 'chain'), 0).out, /two[\s\S]*three/);
      assert.match(ends(await query(t, 'flow', 'three', 'chain', '--in'), 0).out, /two[\s\S]*one/);
      const short = (await query(t, 'flow', 'one', 'chain', '--depth', '1')).out;
      assert.ok(/two/.test(short) && !/three/.test(short), short);
    });
    check('path shows the way from one to the other, or says there is none', async (_, t) => {
      assert.match(ends(await query(t, 'path', 'one', 'three', 'chain'), 0).out, /two/);
      assert.match(ends(await query(t, 'path', 'lost', 'three', 'chain'), 0).out, /no path from/);
    });
    check('summary, cycles and broken', async (_, t) => {
      assert.match(ends(await query(t, 'summary', 'src/c.ts', 'chain'), 0).out, /^file src\/c\.ts {2}\(1 file/m);
      const cycles = ends(await query(t, 'cycles', 'chain'), 0).out;
      for (const file of ['src/a.ts', 'src/b.ts', 'src/c.ts']) assert.ok(cycles.includes(file), cycles);
      const broken = ends(await query(t, 'broken', 'chain', '--severity', 'error'), 0).out;
      assert.match(broken, /src\/broken\.ts:1:\d+ {2}error {2}unresolved-import/);
      assert.doesNotMatch(broken, /orphan-file/);
    });
    check('table sorts, filters and pages, and says which rows it shows', async (_, t) => {
      const { out } = ends(await query(t, 'table', 'chain', '--kind', 'file', '--sort', 'name', '--dir', 'desc', '--limit', '2'), 0);
      assert.match(out, /^kind +name +loc +fanIn +fanOut +where$/m);
      assert.ok(out.indexOf('src/c.ts') < out.indexOf('src/broken.ts') && out.includes('src/broken.ts'), out);
      assert.match(out, /rows 1-2 of 4 \(sort name desc\)/);
      assert.match((await query(t, 'table', 'chain', '--kind', 'file', '--offset', '3')).out, /rows 4-4 of 4/);
      assert.match((await query(t, 'table', 'chain', '--filter', 'zzz')).out, /^no rows \(total 0\)/);
    });
    check('--json works in every query, and prints nothing else', async (_, t) => {
      for (const args of [['search', 'one'], ['show', 'one'], ['deps', 'one'], ['callers', 'one'], ['flow', 'one'], ['path', 'one', 'three'], ['summary', 'src/a.ts'], ['cycles'], ['table'], ['broken']]) {
        const r = ends(await query(t, ...args, 'chain', '--json'), 0);
        assert.doesNotThrow(() => r.json(), args[0]);
      }
    });
    check('says how old the scan is, and what to do without one', async (_, t) => {
      assert.match((await query(t, 'cycles', 'chain')).err, /from the scan saved .* ago; "lay scan chain" refreshes it/);
      t.small('never', { 'a.ts': 'export {};' });
      assert.match(ends(await t.lay(['query', 'cycles', 'never']), 2).err, /no model at .*: run "lay scan never" first/);
    });
    check('wrong names, kinds and numbers are named', async (_, t) => {
      const said = async (...args) => ends(await query(t, ...args), 2).err;
      assert.match(await said('search'), /usage: lay query search <q> \[dir\]/);
      assert.match(await said('path', 'one'), /usage: lay query path <a> <b>/);
      assert.match(await said('show', 'zzzz', 'chain'), /no entity matches "zzzz"/);
      assert.match(await said('deps', 'one', 'chain', '--kinds', 'bad'), /unknown relation kind "bad" \(one of imports/);
      assert.match(await said('search', 'one', 'chain', '--limit', '0'), /--limit must be between 1 and 100000/);
      assert.match(await said('flow', 'one', 'chain', '--depth', 'deep'), /--depth must be an integer/);
      assert.match(await said('table', 'chain', '--sort', 'size'), /--sort must be one of/);
      assert.match(await said('table', 'chain', '--dir', 'up'), /--dir must be asc or desc/);
      assert.match(await said('cycles', 'chain', 'more'), /too many arguments/);
    });
    check('an option that does nothing for this query is refused', async (_, t) => {
      assert.notEqual((await query(t, 'cycles', 'chain', '--depth', '3')).code, 0);
    });
  });

  group('lay projects', () => {
    check('--json tells what the last scan of each folder said, also of one without a scan and one that is gone', async (_, t) => {
      await scanned(t);
      t.small('unscanned', { 'a.ts': 'export {};' });
      const { projects } = ends(await t.lay(['projects', '--json', 'demo', 'unscanned', 'gone']), 0).json();
      assert.deepEqual(projects.map((p) => [p.folder, p.missing, p.counts?.nodes]), [['demo', false, 20], ['unscanned', false, undefined], ['gone', true, undefined]]);
    });
    check('without --json it prints text to read', async (_, t) => {
      await scanned(t);
      assert.doesNotMatch(ends(await t.lay(['projects', 'demo']), 0).out, /^\{/);
    });
    check('without a folder it says that one is needed', async (_, t) => {
      const r = await t.lay(['projects']);
      assert.match(r.out + r.err, /lay projects .*<dir>/);
    });
    check('an unknown option is refused, not read as a folder', async (_, t) => {
      assert.notEqual((await t.lay(['projects', '--nosuch'])).code, 0);
    });
  });

  group('Small texts of lay query', () => {
    check('broken --severity error counts what it shows, not also what it leaves out', async (_, t) => {
      await scanned(t);
      const { out } = ends(await t.lay(['query', 'broken', 'demo', '--severity', 'error']), 0);
      assert.match(out, /^0 issues/);
      assert.doesNotMatch(out, /[1-9]\d* info/);
    });
    check('the command that refreshes a scan names the folder that was asked about', async (_, t) => {
      await scanned(t);
      assert.match(ends(await t.lay(['query', 'cycles', 'demo']), 0).err, /"lay scan demo" refreshes it/);
    });
  });

  group('Where the output goes', () => {
    check('--out makes a new folder with a mark, and takes it again the next time', async (_, t) => {
      t.small('out-one', { 'a.ts': 'export const a = 1;\n' });
      for (let i = 0; i < 2; i++) ends(await t.lay(['scan', 'out-one', '--out', 'results']), 0);
      assert.deepEqual(readdirSync(t.at('results')).sort(), ['.gitignore', '.lay-output', 'model.ndjson', 'system.json']);
      assert.match(ends(await t.lay(['query', 'cycles', 'out-one', '--out', 'results']), 0).out, /no import cycles/);
    });
    check('--out takes an empty folder', async (_, t) => {
      t.small('out-two', { 'a.ts': 'export const a = 1;\n' });
      mkdirSync(t.at('results-empty'), { recursive: true });
      ends(await t.lay(['scan', 'out-two', '--out', 'results-empty']), 0);
      assert.ok(existsSync(t.at('results-empty/model.ndjson')));
    });
    check('--out in the project, in a Git repository, on a file or in a folder with other things ends with 2', async (_, t) => {
      t.small('out-three', { 'a.ts': 'export const a = 1;\n' });
      t.put('taken/letter.txt', 'mine');
      t.small('repo', { 'a.ts': 'export const a = 1;\n' });
      saveWithGit(t.at('repo'));
      const [project, same, repo, taken, file] = (await t.all(['out-three/results', 'out-three', 'repo/results', 'taken', 'taken/letter.txt'].map((out) => ['scan', 'out-three', '--out', out]))).map((r) => ends(r, 2).err);
      assert.match(project, /^lay: refused: .* is inside the project lay reads/);
      assert.match(same, /^lay: refused: /);
      assert.match(repo, /^lay: refused: .*repository/);
      assert.match(taken, /is not empty and was not made by lay; choose a new or empty folder/);
      assert.match(file, /is a file, not a folder/);
      assert.deepEqual(readdirSync(t.at('taken')), ['letter.txt']);
      assert.ok(!existsSync(t.at('repo/results')) && !existsSync(t.at('out-three/results')));
    });
    check('LAY_HOME that is relative, starts with ~ or is in the project ends with 2', async (_, t) => {
      t.small('out-four', { 'a.ts': 'export const a = 1;\n' });
      const said = async (home) => ends(await t.lay(['scan', 'out-four'], { env: { LAY_HOME: home } }), 2).err;
      assert.match(await said('some/home'), /is not an absolute path/);
      assert.match(await said('~/lay'), /is not an absolute path/);
      assert.match(await said(t.at('out-four/home')), /is inside the project lay reads/);
      assert.ok(!existsSync(t.at('out-four/home')));
    });
    check('a link to a folder is followed first: one that ends in the project is refused', async (_, t) => {
      t.small('out-six', { 'a.ts': 'export const a = 1;\n', 'inner/b.ts': 'export const b = 1;\n' });
      symlinkSync(t.at('out-six/inner'), t.at('a-link'), 'junction');
      assert.match(ends(await t.lay(['scan', 'out-six', '--out', 'a-link/results']), 2).err, /is inside the project lay reads/);
      assert.deepEqual(readdirSync(t.at('out-six/inner')), ['b.ts']);
    });
    check('a saved file with a second name elsewhere is not written over', async (_, t) => {
      t.small('out-seven', { 'a.ts': 'export const a = 1;\n' });
      ends(await t.lay(['scan', 'out-seven', '--out', 'results-two']), 0);
      linkSync(t.at('results-two/model.ndjson'), t.at('second-name.ndjson'));
      const before = readFileSync(t.at('second-name.ndjson'), 'utf8');
      assert.match(ends(await t.lay(['scan', 'out-seven', '--out', 'results-two']), 2).err, /^lay: refused: .*model\.ndjson/);
      assert.equal(readFileSync(t.at('second-name.ndjson'), 'utf8'), before);
    });
    check('without a scan in --out, the command to run names that --out too', async (_, t) => {
      t.small('out-eight', { 'a.ts': 'export const a = 1;\n' });
      assert.match(ends(await t.lay(['query', 'cycles', 'out-eight', '--out', 'not-yet']), 2).err, /run "lay scan out-eight --out not-yet" first/);
    });
    if (process.platform === 'win32') {
      check('--out with a name Windows reads as another one ends with 2', async (_, t) => {
        t.small('out-five', { 'a.ts': 'export const a = 1;\n' });
        for (const r of await t.all(['dot./x', 'space /x', 'stream:x'].map((out) => ['scan', 'out-five', '--out', out]))) assert.match(ends(r, 2).err, /which Windows tools read as another one/);
      });
    }
  });
}
