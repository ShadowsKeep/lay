/**
 * Diffs that reported changes where there were none: a .gitattributes with a byte order mark, and a sparse
 * checkout.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { Attributes } from '../src/diff/attributes.js';
import { leftOut, parseIndex } from '../src/diff/sparse.js';

let base: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=lay', '-c', 'user.email=lay@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  });

function put(root: string, rel: string, text: string): string {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

/** Content and modification time of every file below `root`, .git included. */
function snapshot(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      const stat = lstatSync(file);
      if (stat.isDirectory()) walk(file);
      else out.push(`${path.relative(root, file)} ${createHash('sha256').update(readFileSync(file)).digest('hex')} ${stat.mtimeMs}`);
    }
  };
  walk(root);
  return out;
}

async function lay(cwd: string, argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(argv, { stdout: (t) => (out += t), stderr: (t) => (err += t), cwd });
  return { code, out, err };
}

beforeAll(() => {
  base = mkdtempSync(path.join(realpathSync.native(os.tmpdir()), 'lay diffs '));
});
afterAll(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

describe('.gitattributes with a byte order mark', () => {
  const BOM = '﻿';

  it('is read as git reads it', () => {
    for (const text of ['src/secret.ts filter=rot\n', `${BOM}src/secret.ts filter=rot\n`, `${BOM}src/secret.ts filter=rot\r\n`]) {
      expect(new Attributes([{ base: '', text }]).stored('src/secret.ts'), JSON.stringify(text)).toBe('filter');
    }
    // a macro on the first line too
    expect(new Attributes([{ base: '', text: `${BOM}[attr]hidden filter=rot\nsecret.ts hidden\n` }]).stored('secret.ts')).toBe('filter');
  });

  it('a filtered file it names is not compared', { timeout: 120_000 }, async () => {
    const repo = path.join(base, 'bom');
    put(repo, 'package.json', '{"name":"f","version":"1.0.0"}\n');
    put(repo, 'tsconfig.json', '{"compilerOptions":{"strict":true},"include":["src"]}\n');
    // no "rot" filter is configured, so this is stored as it is: it stands for the stored form
    const secret = put(repo, 'src/secret.ts', 'export function stored(): number {\n  return 1;\n}\n');
    put(repo, '.gitattributes', `${BOM}src/secret.ts filter=rot\n`);
    git(repo, 'init', '-q');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'one');
    // and this for the file as checked out
    writeFileSync(secret, 'export function plain(): number {\n  return 1;\n}\n');
    const result = await lay(repo, ['diff', 'HEAD']);
    expect(result.code, result.err).toBe(0);
    expect(result.out).toContain('no changes');
    expect(result.err).toMatch(/not compared .*src\/secret\.ts/);
  });
});

/** apps/web is checked out; apps/admin (with an issue of its own) and apps/old are not. */
function sparseRepository(name: string, sparse: string[] = []): string {
  const repo = path.join(base, name);
  put(repo, 'package.json', '{"name":"m","private":true}\n');
  put(repo, 'tsconfig.json', '{"compilerOptions":{"strict":true,"module":"esnext","moduleResolution":"bundler"},"include":["apps"]}\n');
  put(repo, 'apps/web/index.ts', "import { a } from './lib';\nexport const x = a;\n");
  put(repo, 'apps/web/lib.ts', 'export const a = 1;\n');
  put(repo, 'apps/web/extra.ts', 'export function extra() {\n  return 3;\n}\n');
  put(repo, 'apps/admin/index.ts', 'export function adminOnly() {\n  return 2;\n}\nexport function adminToo() {\n  return missingName;\n}\n');
  put(repo, 'apps/admin/gone.ts', 'export function goneSoon() {\n  return 4;\n}\n');
  git(repo, 'init', '-q');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'one');
  // deleted since the first commit, in the part that will not be checked out
  rmSync(path.join(repo, 'apps/admin/gone.ts'));
  git(repo, 'commit', '-qam', 'two');
  git(repo, 'sparse-checkout', 'set', '--cone', ...sparse, 'apps/web');
  expect(existsSync(path.join(repo, 'apps/admin'))).toBe(false);
  return repo;
}

describe('a sparse checkout', () => {
  const unchanged = async (repo: string, ref: string): Promise<string> => {
    const before = snapshot(repo);
    const diff = await lay(repo, ['diff', ref]);
    expect(diff.code, diff.err).toBe(0);
    expect(diff.out, diff.err).toContain('no changes');
    const check = await lay(repo, ['check', '--since', ref, '--fail-on', 'info']);
    expect(check.code, check.out + check.err).toBe(0);
    expect(check.out).toContain('0 fixed');
    expect(snapshot(repo)).toEqual(before);
    return diff.err;
  };

  it('shows no change where the tree is unchanged', { timeout: 120_000 }, async () => {
    const repo = sparseRepository('sparse');
    expect(await unchanged(repo, 'HEAD')).toContain('1 file(s) outside the sparse checkout');
    // a file deleted since the ref in a folder that is not checked out at all is not compared either
    expect(await unchanged(repo, 'HEAD~1')).toContain('2 file(s) outside the sparse checkout');
  });

  it('with a sparse index, and with index version 4', { timeout: 180_000 }, async () => {
    const sparse = sparseRepository('sparse index', ['--sparse-index']);
    expect(await unchanged(sparse, 'HEAD')).toContain('outside the sparse checkout');
    const four = sparseRepository('index four');
    git(four, 'update-index', '--index-version', '4');
    expect(readFileSync(path.join(four, '.git', 'index')).readUInt32BE(4)).toBe(4);
    expect(await unchanged(four, 'HEAD')).toContain('outside the sparse checkout');
  });

  it('still shows what was deleted or changed in the checked out part', { timeout: 120_000 }, async () => {
    const repo = sparseRepository('sparse changed');
    rmSync(path.join(repo, 'apps/web/extra.ts'));
    // one that is there although it need not be is compared like any other
    put(repo, 'apps/admin/index.ts', 'export function adminOnly() {\n  return 2;\n}\n');
    const diff = await lay(repo, ['diff', 'HEAD']);
    expect(diff.code, diff.err).toBe(0);
    expect(diff.out).toContain('entities +0 -');
    expect(diff.out).not.toContain('no changes');
    const json = await lay(repo, ['diff', 'HEAD', '--json']);
    const removed = (JSON.parse(json.out) as { entities: { removed: Array<{ name: string }> } }).entities.removed.map((e) => e.name);
    expect(removed).toContain('extra');
    expect(removed).toContain('adminToo');
    expect(removed).not.toContain('adminOnly');
  });

  it('is read from the index itself', () => {
    const repo = sparseRepository('index read');
    const read = () => leftOut(parseIndex(readFileSync(path.join(repo, '.git', 'index')), 20))!;
    for (const version of ['2', '3', '4']) {
      git(repo, 'update-index', '--index-version', version);
      const out = read();
      expect(['apps/web/lib.ts', 'package.json', 'apps/admin/index.ts', 'apps/admin/gone.ts', 'apps/admin/deeper/x.ts', 'apps/web/gone.ts', 'apps/gone.ts'].map(out), version).toEqual([
        false,
        false,
        true,
        true,
        true,
        false,
        false,
      ]);
    }
    expect(() => parseIndex(Buffer.from('not an index at all, but long enough to look'), 20)).toThrow();
    // a split index keeps its entries elsewhere: said, not guessed
    git(repo, 'update-index', '--split-index');
    expect(() => parseIndex(readFileSync(path.join(repo, '.git', 'index')), 20)).toThrow(/split index/);
  });
});
