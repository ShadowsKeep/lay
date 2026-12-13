/**
 * A diff never creates, changes or deletes anything in the repository (.git included) and never runs code from
 * it. Every repository here is a throwaway one under $LAY_TEST_SCRATCH or the OS temp dir, with its own HOME,
 * TEMP and git config. Each trap is first shown to fire with plain git, so that "nothing happened" means
 * something.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { analyze } from '../src/analyze/index.js';
import { findGit, gitEnv } from '../src/diff/git.js';
import { analyzeGitRef, diffModels, withGitWorktree } from '../src/diff/index.js';
import { unsafeName } from '../src/diff/materialize.js';

const posix = (p: string): string => p.replace(/\\/g, '/');

let scratch = '';
let home = '';
let tmp = '';
let markers = '';
const savedEnv: Record<string, string | undefined> = {};

function setEnv(name: string, value: string | undefined): void {
  if (!(name in savedEnv)) savedEnv[name] = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/** git for building fixtures: isolated identity and config, never the machine's. */
function g(cwd: string, args: string[], input?: string, extraEnv: Record<string, string> = {}): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=lay-test', '-c', 'user.email=lay-test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'init.defaultBranch=main', ...args],
    { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], input, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', ...extraEnv } },
  ).trim();
}

function write(file: string, content: string | Buffer): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/** Every path below `dir` with its type, content hash and modification time. Links are not followed. */
function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    const abs = path.join(dir, rel);
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) out.push(`link ${rel} -> ${readlinkSync(abs)}`);
    else if (st.isDirectory()) {
      out.push(`dir ${rel} ${st.mtimeMs}`);
      for (const name of readdirSync(abs).sort()) walk(path.join(rel, name));
    } else out.push(`file ${rel} ${createHash('sha256').update(readFileSync(abs)).digest('hex')} ${st.mtimeMs}`);
  };
  walk('');
  return out;
}

function filesNamed(dir: string, name: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).filter((p) => path.basename(p) === name);
}

function markerLog(): string {
  return readdirSync(markers)
    .map((f) => readFileSync(path.join(markers, f), 'utf8'))
    .join('');
}

function clearMarkers(): void {
  for (const f of readdirSync(markers)) rmSync(path.join(markers, f));
}

/** A repository with two commits, a staged change and an unstaged one. */
function makeRepo(name: string): string {
  const repo = path.join(scratch, name);
  mkdirSync(repo);
  g(repo, ['init', '-q']);
  write(path.join(repo, '.gitignore'), 'node_modules/\n');
  write(path.join(repo, '.gitattributes'), '*.ts filter=trap\n');
  write(path.join(repo, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, module: 'ESNext', moduleResolution: 'Bundler' }, include: ['src'] }));
  write(path.join(repo, 'src/a.ts'), 'export function first(): number {\n  return 1;\n}\n');
  g(repo, ['add', '-A']);
  g(repo, ['commit', '-q', '-m', 'one']);
  write(path.join(repo, 'src/b.ts'), "import { first } from './a';\n\nexport const second = first();\n");
  g(repo, ['add', '-A']);
  g(repo, ['commit', '-q', '-m', 'two']);
  write(path.join(repo, 'src/staged.ts'), 'export const staged = 1;\n');
  g(repo, ['add', 'src/staged.ts']);
  write(path.join(repo, 'src/a.ts'), 'export function first(): number {\n  return 1;\n}\n\nexport const unstaged = 2;\n');
  return repo;
}

const trap = (tag: string): string => `echo ${tag} >> '${posix(markers)}/${tag}.log'`;

/** Hooks in .git/hooks and in config (hook.<name>.*), a smudge filter, fsmonitor and a stale worktree. */
function addTraps(repo: string): void {
  const moved = `${repo}-wt`;
  g(repo, ['worktree', 'add', '-q', '--detach', moved, 'HEAD']);
  renameSync(moved, `${moved}-moved`); // stale: git's metadata points at a folder that is gone
  clearMarkers();
  for (const hook of ['post-checkout', 'post-index-change', 'reference-transaction', 'pre-auto-gc', 'post-commit']) {
    writeFileSync(path.join(repo, '.git', 'hooks', hook), `#!/bin/sh\n${trap(`file-hook-${hook}`)}\n`, { mode: 0o755 });
    g(repo, ['config', `hook.lay-${hook}.event`, hook]);
    g(repo, ['config', `hook.lay-${hook}.command`, trap(`config-hook-${hook}`)]);
  }
  g(repo, ['config', 'filter.trap.smudge', `${trap('smudge')}; cat`]);
  g(repo, ['config', 'filter.trap.clean', 'cat']);
  g(repo, ['config', 'filter.trap.required', 'true']);
  g(repo, ['config', 'core.fsmonitor', `${trap('fsmonitor')}; false`]);
}

/** lay's diff as the CLI does it: the old side from git, the new side from the working tree. */
async function diff(repo: string, ref: string) {
  const base = await analyzeGitRef(repo, ref);
  const head = await analyze({ root: repo });
  return { base, head, d: diffModels(base, head) };
}

beforeAll(() => {
  const at = process.env.LAY_TEST_SCRATCH || os.tmpdir();
  mkdirSync(at, { recursive: true });
  scratch = realpathSync.native(mkdtempSync(path.join(at, 'lay-diff-nw-')));
  home = path.join(scratch, 'home');
  tmp = path.join(scratch, 'tmp');
  markers = path.join(scratch, 'markers');
  for (const d of [home, tmp, markers]) mkdirSync(d);
  for (const name of ['HOME', 'USERPROFILE']) setEnv(name, home);
  for (const name of ['TEMP', 'TMP', 'TMPDIR']) setEnv(name, tmp);
  setEnv('LAY_HOME', path.join(scratch, 'lay-home'));
  setEnv('XDG_CONFIG_HOME', path.join(home, '.config'));
  // A user setting that makes `git worktree add` rewrite the repository's config.
  write(path.join(home, '.gitconfig'), '[worktree]\n\tuseRelativePaths = true\n');
});

afterAll(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
});

describe('a diff leaves the repository byte-identical', () => {
  it('control: the traps do fire when git checks out, and prune drops the stale entry', () => {
    const repo = makeRepo('control');
    addTraps(repo);
    const copy = path.join(scratch, 'control-copy');
    cpSync(repo, copy, { recursive: true });
    g(copy, ['worktree', 'add', '-q', '--detach', `${copy}-wt2`, 'HEAD~1']);
    const fired = markerLog();
    expect(fired).toContain('file-hook-post-checkout');
    expect(fired).toContain('config-hook-post-checkout');
    expect(fired).toContain('smudge');
    g(copy, ['status', '--porcelain']);
    expect(markerLog()).toContain('fsmonitor');
    expect(existsSync(path.join(copy, '.git', 'worktrees', 'control-wt'))).toBe(true);
    g(copy, ['worktree', 'prune']);
    expect(existsSync(path.join(copy, '.git', 'worktrees', 'control-wt'))).toBe(false);
    clearMarkers();
  });

  it('with hooks, config hooks, a smudge filter and a stale worktree', async () => {
    const repo = makeRepo('trapped');
    addTraps(repo);
    const before = snapshot(repo);
    const { d } = await diff(repo, 'HEAD~1');
    expect(d.entities.added.map((e) => e.id)).toContain('sym:src/b.ts#second');
    expect(snapshot(repo)).toEqual(before);
    expect(markerLog()).toBe('');
    expect(existsSync(path.join(repo, '.git', 'worktrees', 'trapped-wt'))).toBe(true);
    expect(readdirSync(tmp)).toEqual([]);
  });

  it('with core.hooksPath', async () => {
    const repo = makeRepo('hooks path');
    const hooks = path.join(repo, 'my hooks');
    for (const hook of ['post-checkout', 'post-index-change', 'reference-transaction']) {
      write(path.join(hooks, hook), `#!/bin/sh\n${trap(`path-hook-${hook}`)}\n`);
      fs.chmodSync(path.join(hooks, hook), 0o755);
    }
    g(repo, ['config', 'core.hooksPath', posix(hooks)]);
    const copy = path.join(scratch, 'hooks-path-copy');
    cpSync(repo, copy, { recursive: true });
    g(copy, ['worktree', 'add', '-q', '--detach', `${copy}-wt`, 'HEAD~1']);
    expect(markerLog()).toContain('path-hook-post-checkout'); // control
    clearMarkers();
    const before = snapshot(repo);
    await diff(repo, 'HEAD~1');
    expect(snapshot(repo)).toEqual(before);
    expect(markerLog()).toBe('');
  });

  it('with GIT_DIR, GIT_INDEX_FILE and friends pointing at another repository', async () => {
    const mine = makeRepo('mine');
    const other = makeRepo('other');
    write(path.join(other, 'src/a.ts'), 'export function theirs(): number {\n  return 1;\n}\n');
    g(other, ['commit', '-q', '-a', '-m', 'theirs']);
    addTraps(other);
    const before = [snapshot(mine), snapshot(other)];
    const set: Record<string, string> = {
      // win32 ignores the case of names, so must the removal.
      [process.platform === 'win32' ? 'Git_Dir' : 'GIT_DIR']: path.join(other, '.git'),
      GIT_WORK_TREE: other,
      GIT_INDEX_FILE: path.join(mine, '.git', 'index'),
      GIT_OBJECT_DIRECTORY: path.join(other, '.git', 'objects'),
      GIT_COMMON_DIR: path.join(other, '.git'),
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.bare',
      GIT_CONFIG_VALUE_0: 'true',
      GIT_TRACE: path.join(mine, 'trace.log'),
    };
    for (const [name, value] of Object.entries(set)) setEnv(name, value);
    try {
      const base = await analyzeGitRef(mine, 'HEAD');
      const ids = base.entities.map((e) => e.id);
      expect(ids).toContain('sym:src/a.ts#first');
      expect(ids).not.toContain('sym:src/a.ts#theirs');
    } finally {
      for (const name of Object.keys(set)) setEnv(name, undefined);
    }
    expect([snapshot(mine), snapshot(other)]).toEqual(before);
    expect(markerLog()).toBe('');
  });

  // Either of the first two alone stops a lazy fetch, so the clone test below cannot tell them apart.
  it('forces the read-only settings on git and drops what points it elsewhere', () => {
    setEnv('GIT_DIR', 'x');
    setEnv('GIT_CONFIG_KEY_0', 'x');
    setEnv('GIT_SOMETHING_NEW', 'x');
    try {
      const env = gitEnv(['/bin']);
      // Single values and names only: a failure must not print the whole environment into a log.
      expect([env.GIT_NO_LAZY_FETCH, env.GIT_ALLOW_PROTOCOL, env.GIT_OPTIONAL_LOCKS, env.PATH]).toEqual(['1', 'none', '0', '/bin']);
      expect(Object.keys(env).filter((k) => /^(?:GIT_DIR|GIT_CONFIG_KEY_0|GIT_SOMETHING_NEW)$/i.test(k))).toEqual([]);
    } finally {
      for (const name of ['GIT_DIR', 'GIT_CONFIG_KEY_0', 'GIT_SOMETHING_NEW']) setEnv(name, undefined);
    }
  });

  it('in a partial clone: nothing is fetched, a missing object is an error', async () => {
    const source = makeRepo('partial source');
    g(source, ['reset', '-q', '--hard']);
    write(path.join(source, 'src/a.ts'), 'export function changed(): string {\n  return "new";\n}\n');
    g(source, ['commit', '-q', '-a', '-m', 'three']);
    g(source, ['config', 'uploadpack.allowFilter', 'true']);
    const clone = path.join(scratch, 'partial clone');
    g(scratch, ['clone', '-q', '--filter=blob:none', `file:///${posix(source).replace(/^\//, '')}`, clone]);
    expect(readdirSync(path.join(clone, '.git', 'objects', 'pack')).some((f) => f.endsWith('.promisor'))).toBe(true);
    const missing = g(clone, ['rev-parse', 'HEAD~1:src/a.ts']);
    expect(() => g(clone, ['cat-file', '-e', missing], undefined, { GIT_NO_LAZY_FETCH: '1' })).toThrow();

    const before = snapshot(clone);
    await expect(analyzeGitRef(clone, 'HEAD~1')).rejects.toThrow(/not in the local repository|cat-file failed/);
    expect(snapshot(clone)).toEqual(before);
    expect(readdirSync(tmp)).toEqual([]);
    // What is there can still be compared.
    await analyzeGitRef(clone, 'HEAD');
    expect(snapshot(clone)).toEqual(before);

    // control: the same read without the protection downloads into .git
    const packs = () => readdirSync(path.join(clone, '.git', 'objects', 'pack')).length;
    const had = packs();
    g(clone, ['cat-file', 'blob', missing]);
    expect(packs()).toBeGreaterThan(had);
  });

  it('refuses tree names that leave the folder or name .git, before writing anything', async () => {
    const repo = makeRepo('evil');
    const blob = g(repo, ['hash-object', '-w', '--stdin'], 'escaped\n');
    const inner = g(repo, ['mktree'], `100644 blob ${blob}\tescaped.txt\n`);
    const names: Array<[string, string]> = [
      ['dotdot', `040000 tree ${inner}\t..`],
      ['dotgit', `040000 tree ${inner}\t.GIT`],
      ['short', `040000 tree ${inner}\tgit~1`],
    ];
    // "\" and ":" mean something in a name on win32 only; elsewhere they are ordinary characters.
    if (process.platform === 'win32') {
      names.push(['backslash', `100644 blob ${blob}\t..\\..\\escaped.txt`], ['colon', `100644 blob ${blob}\tC:escaped.txt`]);
      names.push(['device', `100644 blob ${blob}\tnul`], ['device-ext', `100644 blob ${blob}\tcon.ts`]);
    }
    for (const [branch, entry] of names) {
      const tree = g(repo, ['mktree'], `${entry}\n`);
      g(repo, ['update-ref', `refs/heads/${branch}`, g(repo, ['commit-tree', tree, '-m', branch])]);
    }
    if (process.platform === 'win32') expect(g(repo, ['ls-tree', '-r', '-z', 'backslash'])).toContain('..\\..\\escaped.txt');
    const before = snapshot(repo);
    for (const [branch] of names) await expect(analyzeGitRef(repo, branch), branch).rejects.toThrow(/unsafe path/);
    expect(snapshot(repo)).toEqual(before);
    expect(filesNamed(scratch, 'escaped.txt')).toEqual([]);
    expect(readdirSync(tmp)).toEqual([]);
  });

  it('knows which names are unsafe', () => {
    for (const n of ['a\\b', 'a:b']) expect(unsafeName(n), n).toBe(process.platform === 'win32');
    for (const n of ['', '.', '..', '...', '.. ', 'a/b', '.git', '.Git', '.git.', '.git ', 'GIT~1', 'a\nb']) expect(unsafeName(n), JSON.stringify(n)).toBe(true);
    for (const n of ['a', '.gitignore', '.github', 'git', 'a..b', 'x.ts', '[id].tsx', '(group)', 'café', 'console.ts', 'auxiliary.ts', 'null.ts', 'com10']) expect(unsafeName(n), n).toBe(false);
    for (const n of ['con', 'CON.ts', 'aux.c', 'nul', 'com1', 'lpt9.txt', 'conin$', 'con .ts']) expect(unsafeName(n), n).toBe(process.platform === 'win32');
  });

  it('skips symbolic links and submodules and creates no link', async () => {
    const repo = makeRepo('links');
    const target = g(repo, ['hash-object', '-w', '--stdin'], '../../outside');
    const code = g(repo, ['hash-object', '-w', '--stdin'], 'export const real = 1;\n');
    const tree = g(repo, ['mktree'], `120000 blob ${target}\tlink.ts\n160000 commit ${g(repo, ['rev-parse', 'HEAD'])}\tmodule\n100644 blob ${code}\treal.ts\n`);
    const commit = g(repo, ['commit-tree', tree, '-m', 'links']);
    const warnings: string[] = [];
    await withGitWorktree(
      repo,
      commit,
      async (co) => {
        expect(readdirSync(co.dir).sort()).toEqual(['real.ts']);
      },
      { onProgress: (m) => warnings.push(m) },
    );
    expect(warnings).toContain('skipped 1 symbolic link(s) at this ref: link.ts');
    expect(warnings).toContain('skipped 1 submodule(s) at this ref: module');
  });

  it('never runs a git from the current folder or the project', async () => {
    const repo = makeRepo('planted');
    // Not a program: starting it would fail the diff.
    for (const f of ['git.exe', 'git', 'node_modules/.bin/git.exe', 'node_modules/.bin/git', 'tools/git.exe', 'tools/git']) {
      write(path.join(repo, f), 'planted');
      fs.chmodSync(path.join(repo, f), 0o755);
    }
    const before = snapshot(repo);
    const real = process.env.PATH ?? '';
    setEnv('NoDefaultCurrentDirectoryInExePath', undefined);
    const planted = ['.', 'tools', repo, path.join(repo, 'tools'), path.join(repo, 'node_modules', '.bin')];
    setEnv('PATH', [...planted, real].join(path.delimiter));
    try {
      const found = findGit(path.join(repo, 'src'));
      expect(path.isAbsolute(found.exe)).toBe(true);
      expect(path.relative(repo, found.exe).startsWith('..') || path.isAbsolute(path.relative(repo, found.exe))).toBe(true);
      for (const dir of planted) expect(found.dirs).not.toContain(dir);
      await analyzeGitRef(repo, 'HEAD');
      setEnv('PATH', planted.join(path.delimiter));
      await expect(analyzeGitRef(repo, 'HEAD')).rejects.toThrow(/git was not found on PATH/);
    } finally {
      setEnv('PATH', real);
    }
    expect(snapshot(repo)).toEqual(before);
  });

  it('refuses a temp folder inside the project, also through a junction', async () => {
    const repo = makeRepo('temp inside');
    const inside = path.join(repo, 'scratch');
    mkdirSync(inside);
    const junction = path.join(scratch, 'junction-to-inside');
    symlinkSync(inside, junction, 'junction');
    const before = snapshot(repo);
    try {
      for (const dir of [inside, junction]) {
        for (const name of ['TEMP', 'TMP', 'TMPDIR']) setEnv(name, dir);
        await expect(analyzeGitRef(repo, 'HEAD')).rejects.toThrow(/inside the scanned project/);
        // a root below the repository top is refused as well
        await expect(analyzeGitRef(path.join(repo, 'src'), 'HEAD')).rejects.toThrow(/inside the scanned project/);
      }
    } finally {
      for (const name of ['TEMP', 'TMP', 'TMPDIR']) setEnv(name, tmp);
    }
    expect(snapshot(repo)).toEqual(before);
  });

  it('refuses a temp folder inside some other repository', async () => {
    const repo = makeRepo('temp elsewhere');
    const other = makeRepo('the other project');
    const inside = path.join(other, 'scratch');
    mkdirSync(inside);
    const before = [snapshot(repo), snapshot(other)];
    try {
      for (const name of ['TEMP', 'TMP', 'TMPDIR']) setEnv(name, inside);
      await expect(analyzeGitRef(repo, 'HEAD')).rejects.toThrow(/inside the git repository/);
    } finally {
      for (const name of ['TEMP', 'TMP', 'TMPDIR']) setEnv(name, tmp);
    }
    expect([snapshot(repo), snapshot(other)]).toEqual(before);
  });
});

describe('the temp folder', () => {
  let repo = '';
  beforeAll(() => {
    repo = makeRepo('cleanup');
  });

  it('is removed on exit', async () => {
    const before = process.listeners('exit');
    await withGitWorktree(repo, 'HEAD', async (co) => {
      const added = process.listeners('exit').filter((l) => !before.includes(l));
      expect(added).toHaveLength(1);
      added[0](0);
      expect(existsSync(co.dir)).toBe(false);
    });
    expect(process.listeners('exit')).toEqual(before);
    expect(readdirSync(tmp)).toEqual([]);
  });

  // SIGBREAK: nothing else in the test process listens to it.
  it('is removed on a signal another listener handles, and the diff fails', async () => {
    const other = vi.fn();
    process.on('SIGBREAK', other);
    let dir = '';
    try {
      await expect(
        withGitWorktree(repo, 'HEAD', async (co) => {
          dir = co.dir;
          process.emit('SIGBREAK', 'SIGBREAK');
          expect(existsSync(co.dir)).toBe(false);
        }),
      ).rejects.toThrow(/interrupted by SIGBREAK/);
      expect(other).toHaveBeenCalled();
      expect(existsSync(path.dirname(dir))).toBe(false);
      expect(process.listeners('SIGBREAK')).toEqual([other]);
    } finally {
      process.off('SIGBREAK', other);
    }
  });

  it('a signal still queued when the work ends is not lost', async () => {
    const other = vi.fn();
    process.on('SIGBREAK', other);
    try {
      // As a real signal during the (synchronous) analysis: delivered only on a later turn of the loop.
      await expect(
        withGitWorktree(repo, 'HEAD', async () => {
          setImmediate(() => process.emit('SIGBREAK', 'SIGBREAK'));
        }),
      ).rejects.toThrow(/interrupted by SIGBREAK/);
      expect(readdirSync(tmp)).toEqual([]);
    } finally {
      process.off('SIGBREAK', other);
    }
  });

  it('is removed before a signal nobody else handles is raised again', async () => {
    let dir = '';
    let existedAtKill: boolean | undefined;
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      existedAtKill = existsSync(dir);
      return true;
    });
    try {
      await expect(
        withGitWorktree(repo, 'HEAD', async (co) => {
          dir = co.dir;
          process.emit('SIGBREAK', 'SIGBREAK');
        }),
      ).rejects.toThrow(/interrupted/);
      expect(kill).toHaveBeenCalledWith(process.pid, 'SIGBREAK');
      expect(existedAtKill).toBe(false);
      expect(process.listenerCount('SIGBREAK')).toBe(0);
    } finally {
      kill.mockRestore();
    }
  });
});

describe('both sides resolve imports and types alike', () => {
  let repo = '';
  const sources: Record<string, string> = {
    'src/app.ts': [
      "import { makeThing } from 'dep';",
      "import { libValue } from '@w/lib';",
      '',
      'export const thing = makeThing();',
      'export const value = libValue();',
      'export function use(): string {',
      '  return thing.name + value.count + thing.nope;',
      '}',
      '',
    ].join('\n'),
    'packages/lib/src/index.ts': 'export function libValue() {\n  return { count: 1 };\n}\n',
  };

  beforeAll(() => {
    repo = path.join(scratch, 'fair');
    mkdirSync(repo);
    g(repo, ['init', '-q']);
    write(path.join(repo, '.gitignore'), 'node_modules/\n');
    write(path.join(repo, 'package.json'), JSON.stringify({ name: 'fair', private: true, type: 'module', workspaces: ['packages/*'], dependencies: { dep: '1.0.0', '@w/lib': '*' } }));
    write(path.join(repo, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, module: 'ESNext', moduleResolution: 'Bundler' }, include: ['src'] }));
    write(path.join(repo, 'packages/lib/package.json'), JSON.stringify({ name: '@w/lib', type: 'module', types: 'src/index.ts' }));
    for (const [rel, text] of Object.entries(sources)) write(path.join(repo, rel), text);
    g(repo, ['add', '-A']);
    g(repo, ['commit', '-q', '-m', 'base']);
    // A checkout with core.autocrlf=true: the blobs are LF, the working tree is CRLF.
    for (const [rel, text] of Object.entries(sources)) write(path.join(repo, rel), text.replace(/\n/g, '\r\n'));
    // pnpm layout: dep links into a store, where its own dependency sits next to it.
    const store = path.join(repo, 'node_modules', '.store');
    const dep = path.join(store, 'dep@1', 'node_modules', 'dep');
    const deep = path.join(store, 'deep@1', 'node_modules', 'deep');
    write(path.join(dep, 'package.json'), JSON.stringify({ name: 'dep', version: '1.0.0', types: 'index.d.ts' }));
    write(path.join(dep, 'index.d.ts'), "import type { Deep } from 'deep';\nexport declare function makeThing(): { name: string; deep: Deep };\n");
    write(path.join(deep, 'package.json'), JSON.stringify({ name: 'deep', version: '1.0.0', types: 'index.d.ts' }));
    write(path.join(deep, 'index.d.ts'), 'export interface Deep {\n  level: number;\n}\n');
    symlinkSync(deep, path.join(store, 'dep@1', 'node_modules', 'deep'), 'junction');
    symlinkSync(dep, path.join(repo, 'node_modules', 'dep'), 'junction');
    mkdirSync(path.join(repo, 'node_modules', '@w'));
    symlinkSync(path.join(repo, 'packages', 'lib'), path.join(repo, 'node_modules', '@w', 'lib'), 'junction');
  });

  it('an unchanged tree has an empty diff, with the typecheck on for both sides', async () => {
    const statSync = fs.statSync;
    const before = snapshot(repo);
    const { base, head, d } = await diff(repo, 'HEAD');
    expect(head.typecheck).toMatchObject({ enabled: true });
    expect(head.issues.some((i) => i.kind === 'missing-member')).toBe(true);
    expect(base.typecheck).toMatchObject({ enabled: true });
    expect(base.dependenciesInstalled).toBe(true);
    expect(d.entities).toEqual({ added: [], removed: [], changed: [] });
    expect(d.relations).toEqual({ added: [], removed: [] });
    expect(d.issues).toEqual({ added: [], removed: [] });
    expect(base.entities.map((e) => e.signature)).toEqual(head.entities.map((e) => e.signature));
    expect(JSON.stringify(base)).not.toContain('lay-git-');
    expect(snapshot(repo)).toEqual(before);
    expect(fs.statSync).toBe(statSync); // the in-memory mapping is gone
  });

  async function valueSignatures(): Promise<[string | undefined, string | undefined]> {
    const { base, head } = await diff(repo, 'HEAD');
    const value = (m: typeof base) => m.entities.find((e) => e.id === 'sym:src/app.ts#value')?.signature;
    return [value(base), value(head)];
  }

  it('a workspace package reached through node_modules is read at the ref, not from the working tree', async () => {
    const lib = path.join(repo, 'packages/lib/src/index.ts');
    const unchanged = readFileSync(lib);
    writeFileSync(lib, "export function libValue() {\r\n  return { count: 'one' };\r\n}\r\n");
    try {
      const [base, head] = await valueSignatures();
      expect(base).toContain('count: number');
      expect(head).toContain('count: string');
    } finally {
      writeFileSync(lib, unchanged);
    }
  });

  it("the same for the package's package.json", async () => {
    const manifest = path.join(repo, 'packages/lib/package.json');
    const unchanged = readFileSync(manifest);
    const added = path.join(repo, 'packages/lib/src/v2.ts');
    writeFileSync(manifest, JSON.stringify({ name: '@w/lib', type: 'module', types: 'src/v2.ts' }));
    writeFileSync(added, "export function libValue() {\n  return { count: 'one' };\n}\n");
    try {
      const [base, head] = await valueSignatures();
      expect(base).toContain('count: number');
      expect(head).toContain('count: string');
    } finally {
      writeFileSync(manifest, unchanged);
      rmSync(added);
    }
  });

  /** Commit `file` on top, run `fn`, then put HEAD, the index and the working tree back. */
  async function withCommitted(rel: string, text: string, fn: () => Promise<void>): Promise<void> {
    const file = path.join(repo, rel);
    const unchanged = existsSync(file) ? readFileSync(file) : undefined;
    writeFileSync(file, text);
    g(repo, ['add', rel]);
    g(repo, ['commit', '-q', '-m', rel]);
    try {
      await fn();
    } finally {
      g(repo, ['reset', '-q', 'HEAD~1']);
      if (unchanged) writeFileSync(file, unchanged);
      else rmSync(file);
    }
  }

  it('a file added to a workspace package after the ref is not seen by the old side', async () => {
    await withCommitted('src/wants.ts', "import { extra } from '@w/lib/extra';\n\nexport const more = extra;\n", async () => {
      const added = path.join(repo, 'packages/lib/extra.ts');
      writeFileSync(added, 'export const extra = 1;\n');
      try {
        const { d } = await diff(repo, 'HEAD');
        expect(d.issues.removed.map((i) => i.message).join('\n')).toContain('@w/lib/extra');
      } finally {
        rmSync(added);
      }
    });
  });

  it('untracked build output of a workspace package is seen by both sides', async () => {
    await withCommitted('packages/lib/package.json', JSON.stringify({ name: '@w/lib', type: 'module', types: 'dist/index.d.ts' }), async () => {
      const dist = path.join(repo, 'packages/lib/dist');
      write(path.join(dist, 'index.d.ts'), 'export declare function libValue(): { count: number; built: true };\n');
      try {
        const [base, head] = await valueSignatures();
        expect(head).toContain('built: true');
        expect(base).toBe(head);
      } finally {
        rmSync(dist, { recursive: true });
      }
    });
  });

  it('a file deleted from a workspace package since the ref is still there for the old side', async () => {
    const lib = path.join(repo, 'packages/lib/src/index.ts');
    const unchanged = readFileSync(lib);
    rmSync(lib);
    try {
      const [base, head] = await valueSignatures();
      expect(base).toContain('count: number');
      expect(head).not.toContain('count: number');
    } finally {
      writeFileSync(lib, unchanged);
    }
  });

  it('the same when the whole folder of the file is gone', async () => {
    const src = path.join(repo, 'packages/lib/src');
    const unchanged = readFileSync(path.join(src, 'index.ts'));
    rmSync(src, { recursive: true });
    try {
      const [base, head] = await valueSignatures();
      expect(base).toContain('count: number');
      expect(head).not.toContain('count: number');
    } finally {
      write(path.join(src, 'index.ts'), unchanged.toString('utf8'));
    }
  });

  it('the same when the whole package folder is gone and its link leads nowhere', async () => {
    const pkg = path.join(repo, 'packages/lib');
    const moved = path.join(repo, 'packages/lib-moved');
    renameSync(pkg, moved);
    try {
      const [base, head] = await valueSignatures();
      expect(base).toContain('count: number');
      expect(head).not.toContain('count: number');
    } finally {
      renameSync(moved, pkg);
    }
  });

  it('paths below node_modules stay inside the folder of the ref when resolved', async () => {
    await withGitWorktree(repo, 'HEAD', async (co) => {
      const file = path.join(co.root, 'node_modules', '.store', 'deep@1', 'node_modules', 'deep', 'index.d.ts');
      expect(fs.realpathSync(path.join(co.root, 'node_modules', 'dep', 'package.json'))).toBe(path.join(co.root, 'node_modules', '.store', 'dep@1', 'node_modules', 'dep', 'package.json'));
      expect(fs.realpathSync.native(file)).toBe(file);
      expect(existsSync(file)).toBe(true);
      expect(readdirSync(co.root)).not.toContain('node_modules');
    });
    expect(readdirSync(tmp)).toEqual([]);
  });
});
