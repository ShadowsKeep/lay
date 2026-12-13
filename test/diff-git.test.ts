/**
 * analyzeGitRef / withGitWorktree against a throwaway git repository created by this test
 * (under $LAY_TEST_SCRATCH or the OS temp dir). Never touches any other repository.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analyzeGitRef, withGitWorktree, type GitCheckout } from '../src/diff/index.js';

function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const gitAvailable = hasGit();
const analyzerFile = fileURLToPath(new URL('../src/analyze/index.ts', import.meta.url));
let analyzerAvailable = false;
if (existsSync(analyzerFile)) {
  try {
    const mod = (await import('../src/analyze/index.js')) as { analyze?: unknown };
    analyzerAvailable = typeof mod.analyze === 'function';
  } catch {
    analyzerAvailable = false;
  }
}

/** git inside the throwaway repo only, with an isolated identity and no signing. */
function g(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=lay-test', '-c', 'user.email=lay-test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'init.defaultBranch=main', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
}

function write(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function worktreeCount(repo: string): number {
  return g(repo, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((l) => l.startsWith('worktree ')).length;
}

describe.skipIf(!gitAvailable)('git ref materialization (throwaway repo)', () => {
  let scratch = '';
  let repo = '';
  let sha1 = '';
  let marker = '';

  beforeAll(() => {
    const base = process.env.LAY_TEST_SCRATCH || os.tmpdir();
    mkdirSync(base, { recursive: true });
    scratch = realpathSync.native(mkdtempSync(path.join(base, 'lay-diff-git-')));
    repo = path.join(scratch, 'tiny repo');
    mkdirSync(repo);
    g(repo, 'init', '-q');
    write(path.join(repo, '.gitignore'), 'node_modules/\n');
    write(path.join(repo, 'package.json'), JSON.stringify({ name: 'tiny', private: true, type: 'module' }, null, 2) + '\n');
    write(
      path.join(repo, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['src'] }, null, 2) + '\n',
    );
    write(path.join(repo, 'src/a.ts'), 'export function foo(): number {\n  return 1;\n}\n');
    write(path.join(repo, 'src/b.ts'), "import { foo } from './a';\n\nexport const x = foo();\n");
    write(path.join(repo, 'packages/app/src/c.ts'), 'export const c = 1;\n');
    g(repo, 'add', '-A');
    g(repo, 'commit', '-q', '-m', 'initial');
    sha1 = g(repo, 'rev-parse', 'HEAD');
    // Uncommitted working-tree change that must NOT appear in the materialized ref.
    write(path.join(repo, 'src/a.ts'), 'export function foo(): number {\n  return 1;\n}\n\nexport function bar(): number {\n  return 2;\n}\n');
    // Ignored node_modules with a marker: must survive every cleanup (junction safety).
    marker = path.join(repo, 'node_modules', 'marker.txt');
    write(marker, 'keep me');
  });

  afterAll(() => {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  it('writes the ref to a temp folder that sees node_modules without a link, and removes it', async () => {
    let seen: GitCheckout | undefined;
    const result = await withGitWorktree(repo, sha1, async (co) => {
      seen = co;
      expect(co.sha).toBe(sha1);
      expect(co.root).toBe(co.dir);
      expect(path.basename(co.root)).toBe(path.basename(repo));
      expect(co.root).not.toMatch(/~\d/); // long path, not an 8.3 alias
      expect(readFileSync(path.join(co.root, 'src/a.ts'), 'utf8')).not.toContain('bar');
      expect(readFileSync(path.join(co.root, 'node_modules', 'marker.txt'), 'utf8')).toBe('keep me'); // mapped in memory
      expect(readdirSync(co.root)).not.toContain('node_modules'); // nothing on disk
      expect(existsSync(path.join(co.root, '.git'))).toBe(false);
      expect(worktreeCount(repo)).toBe(1);
      return 42;
    });
    expect(result).toBe(42);
    expect(seen).toBeDefined();
    expect(existsSync(seen!.dir)).toBe(false);
    expect(existsSync(path.dirname(seen!.dir))).toBe(false);
    expect(readFileSync(marker, 'utf8')).toBe('keep me');
    expect(worktreeCount(repo)).toBe(1);
    expect(readFileSync(path.join(repo, 'src/a.ts'), 'utf8')).toContain('bar'); // working tree untouched
  });

  it('cleans up when the callback fails', async () => {
    let seen: GitCheckout | undefined;
    await expect(
      withGitWorktree(repo, sha1, async (co) => {
        seen = co;
        throw new Error('analysis exploded');
      }),
    ).rejects.toThrow('analysis exploded');
    expect(existsSync(seen!.dir)).toBe(false);
    expect(existsSync(path.dirname(seen!.dir))).toBe(false);
    expect(readFileSync(marker, 'utf8')).toBe('keep me');
    expect(worktreeCount(repo)).toBe(1);
  });

  it('rejects unknown and option-like refs without leaving a worktree', async () => {
    let called = false;
    await expect(withGitWorktree(repo, 'no-such-branch', async () => (called = true))).rejects.toThrow(/unknown git ref/);
    await expect(withGitWorktree(repo, '--output=x', async () => (called = true))).rejects.toThrow(/invalid git ref/);
    expect(called).toBe(false);
    expect(worktreeCount(repo)).toBe(1);
  });

  it('maps a root inside the repository to the same subdirectory of the checkout', async () => {
    const sub = path.join(repo, 'packages', 'app');
    let seen: GitCheckout | undefined;
    await withGitWorktree(sub, sha1, async (co) => {
      seen = co;
      expect(co.root).toBe(path.join(co.dir, 'packages', 'app'));
      expect(existsSync(path.join(co.root, 'src', 'c.ts'))).toBe(true);
      // the repo-top node_modules is seen at the top of the folder
      expect(existsSync(path.join(co.dir, 'node_modules', 'marker.txt'))).toBe(true);
      expect(readdirSync(co.dir)).not.toContain('node_modules');
    });
    expect(existsSync(seen!.dir)).toBe(false);
    expect(readFileSync(marker, 'utf8')).toBe('keep me');
    expect(worktreeCount(repo)).toBe(1);
  });

  it.skipIf(!analyzerAvailable)('analyzeGitRef analyzes the ref (not the working tree) and reports the real root', async () => {
    const progress: string[] = [];
    const model = await analyzeGitRef(repo, sha1, { onProgress: (m) => progress.push(m) });
    expect(model.source).toBe(`git:${sha1}`);
    expect(model.root.replace(/\\/g, '/')).toBe(repo.replace(/\\/g, '/'));
    expect(model.rootName).toBe(path.basename(repo));
    const ids = model.entities.map((e) => e.id);
    expect(ids).toContain('sym:src/a.ts#foo');
    expect(ids).not.toContain('sym:src/a.ts#bar');
    expect(model.relations.map((r) => r.id)).toContain('imports|file:src/b.ts|file:src/a.ts');
    expect(model.entities.find((e) => e.id === 'project:.')?.name).toBe(path.basename(repo));
    expect(JSON.stringify(model.entities)).not.toContain('lay-git-');
    expect(worktreeCount(repo)).toBe(1);
    expect(readFileSync(marker, 'utf8')).toBe('keep me');
    expect(progress.some((m) => m.startsWith('reading ') && m.endsWith(' from git'))).toBe(true);
    expect(progress.filter((m) => /failed|could not/.test(m))).toEqual([]); // cleanup reported no problems
  });

  it.skipIf(!analyzerAvailable)('analyzeGitRef cleans up when the ref is unknown', async () => {
    await expect(analyzeGitRef(repo, 'deadbeef-missing')).rejects.toThrow(/unknown git ref/);
    expect(worktreeCount(repo)).toBe(1);
  });
});
