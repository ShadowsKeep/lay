/**
 * Ways a diff could still write outside its temp folder, or go wrong on a legitimate repository: variables and
 * settings that make git write, temp folders inside a git directory, and files whose stored form is not the
 * file (LFS, clean/smudge filters, names this file system cannot hold).
 *
 * Every repository here is a throwaway one under the OS temp dir, with its own HOME, TEMP and git config.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { explainGitError, gitEnv } from '../src/diff/git.js';
import { analyzeGitRef, withGitWorktree } from '../src/diff/index.js';
import { unsafeName } from '../src/diff/materialize.js';

const WINDOWS = process.platform === 'win32';
const posix = (p: string): string => p.replace(/\\/g, '/');

let scratch = '';
let home = '';
let tmp = '';
const savedEnv: Record<string, string | undefined> = {};

function setEnv(name: string, value: string | undefined): void {
  if (!(name in savedEnv)) savedEnv[name] = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/** git for building fixtures: isolated identity and config, never the machine's. */
function g(cwd: string, args: string[], input?: string | Buffer, extraEnv: Record<string, string> = {}): string {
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

const A = 'export function first(): number {\n  return 1;\n}\n';
const B = "import { first } from './a.js';\n\nexport const second = first();\n";

/** A repository with two commits. */
function makeRepo(name: string, init: string[] = []): string {
  const repo = path.join(scratch, name);
  mkdirSync(repo);
  g(repo, ['init', '-q', ...init]);
  write(path.join(repo, 'src/a.ts'), A);
  g(repo, ['add', '-A']);
  g(repo, ['commit', '-q', '-m', 'one']);
  write(path.join(repo, 'src/b.ts'), B);
  g(repo, ['add', '-A']);
  g(repo, ['commit', '-q', '-m', 'two']);
  return repo;
}

/** A commit holding exactly these blobs (path -> stored bytes), made without any filter or checkout. */
function commitOf(repo: string, files: Record<string, string>): string {
  const index = path.join(scratch, `index-${createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 8)}`);
  const env = { GIT_INDEX_FILE: index };
  for (const [name, content] of Object.entries(files)) {
    const oid = g(repo, ['hash-object', '-w', '--no-filters', '--stdin'], content);
    g(repo, ['update-index', '--add', '--cacheinfo', `100644,${oid},${name}`], undefined, env);
  }
  const tree = g(repo, ['write-tree'], undefined, env);
  rmSync(index, { force: true });
  return g(repo, ['commit-tree', tree, '-m', 'made']);
}

async function lay(repo: string, argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(argv, { cwd: repo, stdout: (t) => (out += t), stderr: (t) => (err += t) });
  return { code, out, err };
}

beforeAll(() => {
  scratch = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'lay-diff-holes-')));
  home = path.join(scratch, 'home');
  tmp = path.join(scratch, 'tmp');
  for (const d of [home, tmp]) mkdirSync(d);
  for (const name of ['HOME', 'USERPROFILE']) setEnv(name, home);
  for (const name of ['TEMP', 'TMP', 'TMPDIR']) setEnv(name, tmp);
  setEnv('LAY_HOME', path.join(scratch, 'lay-home'));
  setEnv('XDG_CONFIG_HOME', path.join(home, '.config'));
});

afterEach(() => {
  rmSync(path.join(home, '.gitconfig'), { force: true });
  for (const name of ['TEMP', 'TMP', 'TMPDIR']) setEnv(name, tmp);
});

afterAll(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
});

describe('git gets no variable or setting that makes it write', () => {
  it('GIT_REDIRECT_STDOUT names no file of another project, nor the index', async () => {
    const repo = makeRepo('redirect');
    const other = path.join(scratch, 'redirect-other');
    write(path.join(other, 'a.txt'), 'precious\n');
    const before = [snapshot(repo), snapshot(other)];
    for (const target of [path.join(other, 'a.txt'), path.join(repo, '.git', 'index'), path.join(other, 'new.txt')]) {
      for (const name of ['GIT_REDIRECT_STDOUT', 'GIT_REDIRECT_STDERR', 'GIT_REDIRECT_STDIN']) {
        if (name === 'GIT_REDIRECT_STDIN' && !existsSync(target)) continue;
        setEnv(name, target);
        try {
          const model = await analyzeGitRef(repo, 'HEAD~1');
          expect(model.entities.map((e) => e.id)).toContain('sym:src/a.ts#first');
        } finally {
          setEnv(name, undefined);
        }
        expect([snapshot(repo), snapshot(other)], `${name}=${target}`).toEqual(before);
      }
    }
  });

  it('passes git only the variables it needs', () => {
    const names = ['GIT_REDIRECT_STDOUT', 'GIT_EXEC_PATH', 'GIT_SOMETHING_UNKNOWN', 'LAY_SOMETHING_ELSE'];
    for (const name of names) setEnv(name, 'x');
    try {
      const env = gitEnv(['/bin'], []);
      expect(Object.keys(env).filter((k) => names.includes(k.toUpperCase()))).toEqual([]);
      // what git needs to find the person's own configuration
      expect([env.HOME, env.USERPROFILE, env.XDG_CONFIG_HOME]).toEqual([home, home, path.join(home, '.config')]);
      expect([env.GIT_TRACE2, env.GIT_TRACE2_EVENT, env.GIT_TRACE2_PERF]).toEqual(['0', '0', '0']);
    } finally {
      for (const name of names) setEnv(name, undefined);
    }
  });

  it('trace2 targets in the person\'s own git config create nothing in the project', async () => {
    const repo = makeRepo('trace2');
    const logs = ['normal', 'event', 'perf'].map((n) => posix(path.join(repo, '.git', `${n}.log`)));
    write(path.join(home, '.gitconfig'), `[trace2]\n\tnormalTarget = ${logs[0]}\n\teventTarget = ${logs[1]}\n\tperfTarget = ${logs[2]}\n`);
    // control: plain git does write them
    g(repo, ['rev-parse', 'HEAD']);
    expect(logs.filter((l) => existsSync(l))).toEqual(logs);
    for (const log of logs) rmSync(log);
    const before = snapshot(repo);
    await analyzeGitRef(repo, 'HEAD~1');
    expect(snapshot(repo)).toEqual(before);
  });
});

describe('the temp folder is never in a git directory', () => {
  const refused = async (repo: string, temp: string, saying: RegExp): Promise<void> => {
    for (const name of ['TEMP', 'TMP', 'TMPDIR']) setEnv(name, temp);
    await expect(analyzeGitRef(repo, 'HEAD')).rejects.toThrow(saying);
  };

  it('of a bare repository', async () => {
    const repo = makeRepo('temp-bare');
    const bare = path.join(scratch, 'other.git');
    g(scratch, ['init', '-q', '--bare', bare]);
    mkdirSync(path.join(bare, 'scratch'));
    const before = [snapshot(repo), snapshot(bare)];
    await refused(repo, path.join(bare, 'scratch'), /inside the git repository/);
    expect([snapshot(repo), snapshot(bare)]).toEqual(before);
  });

  it('kept apart from the work tree, the scanned repository\'s own included', async () => {
    const gitDir = path.join(scratch, 'apart-git-dir');
    const repo = makeRepo('apart', [`--separate-git-dir=${gitDir}`]);
    mkdirSync(path.join(gitDir, 'scratch'));
    const before = [snapshot(repo), snapshot(gitDir)];
    await refused(repo, path.join(gitDir, 'scratch'), /inside the scanned project|inside the git repository/);
    expect([snapshot(repo), snapshot(gitDir)]).toEqual(before);
  });

  it('and a relative TEMP is not taken', async () => {
    const repo = makeRepo('temp-relative');
    const before = snapshot(repo);
    // on Windows there is no relative path to another drive, so relative() then gives back an absolute one
    const across = path.relative(process.cwd(), tmp);
    await refused(repo, across && !path.isAbsolute(across) ? across : 'relative-temp', /is not an absolute path/);
    await refused(repo, 'some-temp', /is not an absolute path/);
    expect(snapshot(repo)).toEqual(before);
    expect(existsSync(path.resolve('some-temp'))).toBe(false);
  });
});

describe('files that are not stored the way they are checked out', () => {
  const big = 'export function big(): number {\n  return 1;\n}\n';
  const secret = 'export function helper(): number {\n  return 2;\n}\n';
  const app = "import { big } from './big.js';\nimport { helper } from './deep/secret.js';\n\nexport const total = big() + helper();\n";
  const pointer = (text: string): string =>
    `version https://git-lfs.github.com/spec/v1\noid sha256:${createHash('sha256').update(text).digest('hex')}\nsize ${Buffer.byteLength(text)}\n`;
  /** What a clean filter such as git-crypt stores: not the source. */
  const stored = (text: string): string => Buffer.from(text).toString('base64');

  /** The working tree has the real files; HEAD has what the filters stored. */
  function filtered(name: string): { repo: string; sha: string } {
    const repo = makeRepo(name);
    rmSync(path.join(repo, 'src'), { recursive: true });
    const attributes = 'src/big.ts filter=lfs diff=lfs merge=lfs -text\n';
    const deeper = '*.ts filter=rot\nplain.ts -filter\n';
    const files = { '.gitattributes': attributes, 'src/deep/.gitattributes': deeper, 'src/app.ts': app, 'src/big.ts': big, 'src/deep/secret.ts': secret, 'src/deep/plain.ts': 'export const plain = 1;\n' };
    for (const [rel, text] of Object.entries(files)) write(path.join(repo, rel), text);
    const sha = commitOf(repo, { ...files, 'src/big.ts': pointer(big), 'src/deep/secret.ts': stored(secret) });
    g(repo, ['update-ref', 'refs/heads/main', sha]);
    return { repo, sha };
  }

  async function diffJson(repo: string): Promise<{ diff: Record<string, any>; err: string }> {
    const result = await lay(repo, ['diff', 'HEAD', '--json']);
    expect(result.code, result.err).toBe(0);
    return { diff: JSON.parse(result.out), err: result.err };
  }

  it('an unchanged tree has no changes and no new issues', { timeout: 120_000 }, async () => {
    const { repo } = filtered('filtered-same');
    const before = snapshot(repo);
    const { diff, err } = await diffJson(repo);
    expect(diff.entities).toEqual({ added: [], removed: [], changed: [] });
    expect(diff.relations).toEqual({ added: [], removed: [] });
    expect(diff.issues).toEqual({ added: [], removed: [] });
    // the LFS file is proven unchanged by its hash; the other one cannot be, and one line says so
    const notes = err.split('\n').filter((l) => l.includes('secret.ts'));
    expect(notes).toHaveLength(1);
    expect(notes[0]).not.toContain('big.ts');
    expect(notes[0]).not.toContain('plain.ts');
    const check = await lay(repo, ['check', '--since', 'HEAD']);
    expect(check.code, check.out + check.err).toBe(0);
    expect(snapshot(repo)).toEqual(before);
  });

  it('a file that cannot be compared is named and shows no change; others still do', { timeout: 120_000 }, async () => {
    const { repo } = filtered('filtered-changed');
    writeFileSync(path.join(repo, 'src/big.ts'), 'export function bigger(): number {\n  return 3;\n}\n');
    writeFileSync(path.join(repo, 'src/deep/plain.ts'), 'export const plain = 2;\nexport const more = 1;\n');
    const { diff, err } = await diffJson(repo);
    const added = (diff.entities.added as Array<{ id: string }>).map((e) => e.id);
    expect(added).toContain('sym:src/deep/plain.ts#more');
    expect(added.filter((id) => id.includes('big.ts'))).toEqual([]);
    expect(diff.entities.removed).toEqual([]);
    expect(err.split('\n').filter((l) => l.includes('big.ts'))).toHaveLength(1);
  });

  it('a filtered file deleted since the ref is left out of both sides', { timeout: 120_000 }, async () => {
    const { repo } = filtered('filtered-deleted');
    writeFileSync(path.join(repo, 'src/app.ts'), "import { helper } from './deep/secret.js';\n\nexport const total = helper();\n");
    rmSync(path.join(repo, 'src/big.ts'));
    const { diff, err } = await diffJson(repo);
    expect(JSON.stringify(diff.entities)).not.toContain('src/big.ts');
    expect(err.split('\n').filter((l) => l.includes('big.ts'))).toHaveLength(1);
  });

  it('reads no filter configuration from git and runs none', { timeout: 60_000 }, async () => {
    const { repo } = filtered('filtered-no-run');
    const marker = path.join(scratch, 'filter-ran');
    for (const key of ['clean', 'smudge']) g(repo, ['config', `filter.rot.${key}`, `echo ran > '${posix(marker)}'; cat`]);
    g(repo, ['config', 'filter.rot.required', 'true']);
    await diffJson(repo);
    expect(existsSync(marker)).toBe(false);
  });
});

describe('legitimate repositories', () => {
  it('says that GIT_DIR and GIT_WORK_TREE are ignored by design', async () => {
    const source = makeRepo('dot-source');
    const bare = path.join(scratch, 'dot.git');
    g(scratch, ['clone', '-q', '--bare', source, bare]);
    const work = path.join(scratch, 'dot-work');
    write(path.join(work, 'src/a.ts'), A);
    setEnv('GIT_DIR', bare);
    setEnv('GIT_WORK_TREE', work);
    try {
      await expect(analyzeGitRef(work, 'HEAD')).rejects.toThrow(/GIT_DIR and GIT_WORK_TREE are ignored by design/);
    } finally {
      setEnv('GIT_DIR', undefined);
      setEnv('GIT_WORK_TREE', undefined);
    }
  });

  it('says where safe.directory has to be', () => {
    const message = "git rev-parse failed: fatal: detected dubious ownership in repository at 'x'\nTo add an exception for this directory, call:\n\n\tgit config --global --add safe.directory x";
    expect(explainGitError(message, {})).toMatch(/environment is ignored.*safe\.directory.*user or system gitconfig/s);
    expect(explainGitError('git rev-parse failed: fatal: not a git repository', {})).toBe('git rev-parse failed: fatal: not a git repository');
    expect(explainGitError('git rev-parse failed: fatal: not a git repository', {}, '/here')).toMatch(/^\/here is not a git repository, nor in one/);
  });

  it.runIf(WINDOWS)('skips names this file system cannot hold, with a warning', async () => {
    const repo = makeRepo('odd-names');
    const long = `${'n'.repeat(297)}.ts`;
    const sha = commitOf(repo, { 'src/a.ts': A });
    const blob = g(repo, ['rev-parse', `${sha}:src/a.ts`]);
    const src = g(repo, ['mktree'], `100644 blob ${blob}\ta.ts\n100644 blob ${blob}\ta"|b.ts\n100644 blob ${blob}\t${long}\n100644 blob ${blob}\twhat?.ts\n`);
    const tree = g(repo, ['mktree'], `040000 tree ${src}\tsrc\n`);
    const commit = g(repo, ['commit-tree', tree, '-m', 'odd']);
    const warnings: string[] = [];
    await withGitWorktree(
      repo,
      commit,
      async (co) => {
        expect(readdirSync(path.join(co.dir, 'src'))).toEqual(['a.ts']);
      },
      { onProgress: (m) => warnings.push(m) },
    );
    expect(warnings.filter((w) => w.includes('cannot hold that name'))).toHaveLength(3);
  });

  it('refuses ":" and "\\" in a name only where they mean something', () => {
    for (const name of ['2026-01-01T10:00.json', 'a\\b', 'C:x']) {
      expect(unsafeName(name, 'linux'), name).toBe(false);
      expect(unsafeName(name, 'darwin'), name).toBe(false);
      expect(unsafeName(name, 'win32'), name).toBe(true);
    }
    for (const platform of ['linux', 'win32'] as const) {
      for (const name of ['', '.', '..', '.git', '.GIT', 'git~1', 'a/b', 'a\nb']) expect(unsafeName(name, platform), name).toBe(true);
    }
  });
});
