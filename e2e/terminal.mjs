/** The command line, first part: help and scan. No page. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sleep } from './lib/browser.mjs';
import { CLI, ROOT } from './lib/start.mjs';

export { ROOT };

export const title = 'The command line: help and scan';

/** What lay would listen to on this computer. A test starts without it. */
const OURS = /^(LAY_.*|CLAUDE_PROJECT_DIR|NODE_OPTIONS|.*TWENTY.*)$/i;
const VERSION = () => JSON.parse(readFileSync(path.join(path.dirname(CLI), '..', 'package.json'), 'utf8')).version;

/** An empty place in the temporary folder, and a lay that knows no other. */
export function place() {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'lay-terminal-')));
  const running = new Set();
  const kept = new Map();
  const at = (...parts) => path.join(dir, ...parts);
  const put = (file, text) => {
    mkdirSync(path.dirname(at(file)), { recursive: true });
    writeFileSync(at(file), typeof text === 'string' ? text : JSON.stringify(text, null, 1));
    return at(file);
  };
  /** Starts lay and leaves it running. `node`: options for node itself. */
  const start = (args, { cwd = dir, env = {}, node = [] } = {}) => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !OURS.test(name)));
    const child = spawn(process.execPath, [...node, CLI, ...args], {
      cwd,
      env: { ...clean, LAY_HOME: at('home'), LAY_NO_RESPAWN: '1', LAY_EXIT_WITH_PARENT: '1', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const it = { child, out: '', err: '', ended: undefined };
    child.stdout.on('data', (d) => (it.out += d));
    child.stderr.on('data', (d) => (it.err += d));
    child.stdin.on('error', () => {});
    it.ended = new Promise((resolve) => child.on('close', (code) => (running.delete(it), resolve(code))));
    it.stop = async () => (child.kill(), it.ended);
    it.says = async (what, ms = 20_000) => {
      for (const until = Date.now() + ms; Date.now() < until; await sleep(25)) {
        const found = what.exec(`${it.out}\n${it.err}`);
        if (found) return found;
        if (child.exitCode !== null) break;
      }
      throw new Error(`Never said ${what}:\n${it.out}\n${it.err}`);
    };
    running.add(it);
    return it;
  };
  /** Runs lay to its end: { code, out, err }. */
  const lay = async (args, { input = '', ms = 30_000, ...how } = {}) => {
    const it = start(args, how);
    it.child.stdin.end(input);
    let late = false;
    const timer = setTimeout(() => ((late = true), it.child.kill()), ms);
    const code = await it.ended;
    clearTimeout(timer);
    if (late) throw new Error(`lay ${args.join(' ')} did not end after ${ms} ms:\n${it.out}\n${it.err}`);
    return { code, out: it.out, err: it.err, json: () => JSON.parse(it.out) };
  };
  /** Several short runs, three at a time; the answers in order. */
  const all = async (list, how) => {
    const answers = [];
    let next = 0;
    await Promise.all([1, 2, 3].map(async () => { for (let i; (i = next++) < list.length; ) answers[i] = await lay(list[i], how); }));
    return answers;
  };
  return {
    url: 'about:blank',
    dir,
    at,
    put,
    start,
    lay,
    all,
    /** A copy of the example project, with files of your own in it. */
    demo(name, files = {}) {
      cpSync(path.join(ROOT, 'examples', 'system-demo'), at(name), { recursive: true });
      for (const [file, text] of Object.entries(files)) put(path.join(name, file), text);
      return at(name);
    },
    /** A project of a few small files. */
    small(name, files) {
      for (const [file, text] of Object.entries(files)) put(path.join(name, file), text);
      return at(name);
    },
    /** Something slow that several lines look at is made once. */
    once(key, make) {
      if (!kept.has(key)) kept.set(key, make());
      return kept.get(key);
    },
    async stop() {
      await Promise.all([...running].map((it) => it.stop()));
      for (let i = 0; i < 20 && existsSync(dir); i++) {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          await sleep(200);
        }
      }
    },
  };
}

/** Saves a folder with Git, so that lay has something to compare with. */
export function saveWithGit(project) {
  const git = (...args) => execFileSync('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=none', ...args], { cwd: project, stdio: 'ignore', windowsHide: true });
  git('init', '--template=', '--initial-branch=main');
  git('add', '--all');
  git('commit', '--message', 'The shop as it was');
}

export const ends = (r, code) => {
  assert.equal(r.code, code, `ended with ${r.code}, not ${code}:\n${r.out}\n${r.err}`);
  return r;
};
/** Everything in a folder, to see that nothing in it changed. */
export const inside = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => { const file = path.join(e.parentPath, e.name); return `${file} ${readFileSync(file, 'utf8').length}`; }).sort();

export const start = place;

export const CHAIN = {
  'src/a.ts': "import { two } from './b';\nexport function one(): number {\n  return two();\n}\n",
  'src/b.ts': "import { three } from './c';\nexport function two(): number {\n  return three();\n}\n",
  'src/c.ts': "import { one } from './a';\nexport function three(): number {\n  return 3;\n}\nexport const again = (): number => one();\n",
  'src/broken.ts': "import { gone } from './nowhere';\nexport const lost = gone;\n",
};
/** The example project, scanned once. */
export const scanned = (t) => t.once('scan', async () => { const project = t.demo('demo'); const before = inside(project); return { project, before, ...ends(await t.lay(['scan', 'demo']), 0) }; });
/** Files that call each other in a round, with one broken import, scanned once. */
export const chain = (t) => t.once('chain', async () => { t.small('chain', CHAIN); return ends(await t.lay(['scan', 'chain']), 0); });

const COMMANDS = ['scan', 'check', 'serve', 'watch', 'diff', 'system', 'packs', 'test', 'kit', 'security', 'query', 'mcp', 'projects', 'live', 'ingest'];

/** The commands that take a folder. */
const DIRS = [['scan'], ['check'], ['serve'], ['diff', 'HEAD'], ['system'], ['packs'], ['test'], ['security'], ['live'], ['query', 'cycles']];
/** What each of them says about a folder that does not exist. */
const nowhere = (t) => t.once('nowhere', async () => (await t.all(DIRS.map((args) => [...args, 'not-here']))).map((r, i) => [DIRS[i][0], r]));

export default function ({ group, check }) {
  group('Help', () => {
    check('lay, lay help, lay --help and lay -h print the same help', async (_, t) => {
      const all = await t.all([[], ['help'], ['--help'], ['-h']]);
      for (const r of all) ends(r, 0);
      assert.equal(new Set(all.map((r) => r.out)).size, 1);
      assert.match(all[0].out, /^lay \d+\.\d+\.\d+ - /);
      for (const name of COMMANDS) assert.match(all[0].out, new RegExp(`^  lay (live \\[|${name})`, 'm'), name);
    });
    check('--version, -v and version print the number and nothing else', async (_, t) => {
      for (const r of await t.all([['--version'], ['-v'], ['version']])) assert.equal(ends(r, 0).out, `${VERSION()}\n`);
    });
    for (const name of COMMANDS) {
      check(`lay ${name} --help shows how to use it`, async (_, t) => {
        const r = ends(await t.lay([name, '--help']), 0);
        assert.match(r.out, new RegExp(`lay ${name}\\b`));
        assert.equal(r.err, '');
      });
    }
    check('every option of check is in the help, also --fail-on info and --json', async (_, t) => {
      const { out } = await t.lay(['help']);
      const part = out.slice(out.indexOf('  lay check'), out.indexOf('  lay serve'));
      assert.match(part, /--fail-on error\|warn\|info\|none/);
      assert.match(part, /--json/);
    });
    check('an unknown command is named, with where the help is', async (_, t) => {
      const [word, option, query] = await t.all([['nosuch'], ['--nosuch'], ['query', 'nosuch']]);
      assert.equal(ends(word, 2).err, 'lay: unknown command: nosuch (run "lay help")\n');
      assert.equal(ends(option, 2).err, 'lay: unknown command: --nosuch (run "lay help")\n');
      assert.match(ends(query, 2).err, /unknown query command: nosuch \(one of search, show, deps/);
    });
    check('an unknown option is named', async (_, t) => {
      const names = ['scan', 'check', 'serve', 'diff', 'query', 'system', 'packs', 'test', 'kit', 'security', 'mcp', 'live', 'ingest'];
      for (const [i, r] of (await t.all(names.map((name) => [name, ...(name === 'query' ? ['cycles'] : []), '--nosuch']))).entries()) {
        assert.notEqual(r.code, 0, names[i]);
        assert.match(r.err, /unknown option --nosuch \(run "lay [\w -]+"\)/, names[i]);
      }
    });
    check('an unknown option gets an answer of lay, not the advice of Node about "positional arguments"', async (_, t) => {
      assert.doesNotMatch((await t.lay(['scan', '--nosuch'])).err, /positional argument/);
    });
    check('a folder that does not exist is named by every command', async (_, t) => {
      for (const [name, r] of await nowhere(t)) {
        assert.notEqual(r.code, 0, name);
        assert.match(r.err, /^lay: not a directory: .*not-here$/m, name);
      }
    });
    check('the same mistake ends with the same exit code in every command', async (_, t) => {
      const codes = (await nowhere(t)).map(([name, r]) => `${name} ${r.code}`);
      assert.equal(new Set(codes.map((c) => c.split(' ')[1])).size, 1, codes.join(', '));
    });
    check('two folders where one is wanted are refused', async (_, t) => {
      const dirs = DIRS.filter(([name]) => name !== 'query');
      for (const [i, r] of (await t.all(dirs.map((args) => [...args, '.', '.']))).entries()) {
        assert.notEqual(r.code, 0, dirs[i][0]);
        assert.match(r.err, /at most one|one folder|unexpected argument|too many/, dirs[i][0]);
      }
    });
  });

  group('lay scan', () => {
    check('says what was read and where the map is', async (_, t) => {
      const { out } = await scanned(t);
      assert.match(out, /^scanned demo in /);
      assert.match(out, /files 8 · symbols 13 · externals 3 · relations 36/);
      assert.match(out, /system +20 nodes · 21 links/);
      const model = /^wrote (.*model\.ndjson)$/m.exec(out)[1];
      assert.ok(existsSync(model) && existsSync(path.join(path.dirname(model), 'system.json')));
    });
    check('the map goes to LAY_HOME/projects/<name>-<12 letters>', async (_, t) => {
      await scanned(t);
      assert.match(readdirSync(t.at('home/projects')).find((name) => name.startsWith('demo-')), /^demo-[0-9a-f]{12}$/);
    });
    check('changes nothing in the project', async (_, t) => {
      const { project, before } = await scanned(t);
      assert.deepEqual(inside(project), before);
    });
    check('one of something is "1 issue", not "1 issues"', async (_, t) => {
      const { out } = await scanned(t);
      assert.doesNotMatch(out, /\b1 (nodes|links|issues|files)\b/);
    });
    check('--json prints one object and nothing else, with the steps on the other channel', async (_, t) => {
      t.demo('as-json');
      const r = ends(await t.lay(['scan', 'as-json', '--json']), 0);
      const stats = r.json();
      for (const key of ['root', 'rootName', 'model', 'generatedAt', 'durationMs', 'files', 'symbols', 'relations', 'issues', 'typecheck', 'system']) assert.ok(key in stats, key);
      assert.deepEqual([stats.rootName, stats.files, stats.system.nodes, stats.system.links], ['as-json', 8, 20, 21]);
      assert.match(r.err, /building/);
    });
    check('without a folder it reads the folder you are in', async (_, t) => {
      const cwd = t.small('here', { 'a.ts': 'export const a = 1;\n' });
      assert.equal(ends(await t.lay(['scan', '--json'], { cwd }), 0).json().rootName, 'here');
    });
    check('--exclude leaves out a folder, a path and a pattern, and may be repeated', async (_, t) => {
      t.small('leave-out', { 'a.ts': 'export const a = 1;\n', 'old/b.ts': 'export const b = 1;\n', 'x/y/c.ts': 'export const c = 1;\n', 'x/d.gen.ts': 'export const d = 1;\n' });
      assert.equal(ends(await t.lay(['scan', 'leave-out', '--json', '--exclude', 'old', '--exclude', 'x/y', '--exclude', '*.gen.ts']), 0).json().files, 1);
    });
    check('--typecheck on finds a type mistake, off does not look, and anything else is refused', async (_, t) => {
      t.small('types', { 'tsconfig.json': '{ "compilerOptions": { "strict": true } }', 'a.ts': 'export const a = { b: 1 };\nexport const c = a.nothing;\n' });
      const [on, off, maybe] = await t.all([['scan', 'types', '--json', '--typecheck', 'on'], ['scan', 'types', '--json', '--typecheck', 'off', '--out', 'types-off'], ['scan', 'types', '--typecheck', 'maybe']]);
      assert.equal(ends(on, 0).json().issues.error, 1);
      assert.equal(ends(off, 0).json().issues.error, 0);
      assert.match(ends(maybe, 2).err, /--typecheck must be auto, on or off \(got "maybe"\)/);
    });
    check('without a tsconfig, "typecheck on" is not said when no file was checked', async (_, t) => {
      t.small('no-tsconfig', { 'a.ts': "export const a: number = 'text';\n" });
      const [auto, on] = await t.all([['scan', 'no-tsconfig'], ['scan', 'no-tsconfig', '--typecheck', 'on', '--out', 'typed']]);
      assert.match(ends(on, 0).out, /typecheck on \(1 file\)/);
      assert.doesNotMatch(ends(auto, 0).out, /typecheck on \(0 files\)/);
    });
    check('--tsconfig reads the files of that tsconfig', async (_, t) => {
      t.small('two-configs', { 'one.json': '{ "files": ["a.ts"] }', 'a.ts': 'export const a = 1;\n', 'b.ts': 'export const b = 1;\n' });
      const stats = ends(await t.lay(['scan', 'two-configs', '--json', '--tsconfig', 'two-configs/one.json']), 0).json();
      assert.deepEqual([stats.files, stats.tsconfigs], [1, ['one.json']]);
    });
    check('--tsconfig with a file that does not exist is refused, not left out in silence', async (_, t) => {
      t.small('no-config', { 'a.ts': 'export const a = 1;\n' });
      const r = await t.lay(['scan', 'no-config', '--tsconfig', 'not-here.json']);
      assert.match(r.out + r.err, /not-here\.json/);
      assert.notEqual(r.code, 0);
    });
    check('an empty folder is no mistake', async (_, t) => {
      mkdirSync(t.at('empty'), { recursive: true });
      assert.equal(ends(await t.lay(['scan', 'empty', '--json']), 0).json().files, 0);
    });
    check('a folder name with spaces, brackets and accents works', async (_, t) => {
      t.small('my naïve [shop] (1)', { 'a.ts': 'export const a = 1;\n' });
      const stats = ends(await t.lay(['scan', 'my naïve [shop] (1)', '--json']), 0).json();
      assert.deepEqual([stats.rootName, stats.files], ['my naïve [shop] (1)', 1]);
    });
    check('a file instead of a folder is refused', async (_, t) => {
      t.put('one.ts', 'export {};');
      assert.match(ends(await t.lay(['scan', 'one.ts']), 2).err, /not a directory: .*one\.ts/);
    });
    check('LAY_MAX_MEMORY_MB with a value lay cannot use is told', async (_, t) => {
      t.small('memory', { 'a.ts': 'export const a = 1;\n' });
      const r = await t.lay(['scan', 'memory'], { env: { LAY_MAX_MEMORY_MB: 'lots' } });
      assert.match(r.err, /LAY_MAX_MEMORY_MB/);
    });
  });
}
