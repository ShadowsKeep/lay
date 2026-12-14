/**
 * Ways the output and temp folders could still land in a project: a home folder inside a repository turning
 * the guards off, ~/.lay leading into a repository, a live/ folder that is its own repository, a relative
 * HOME, and `lay ingest` run from the folder that holds the output.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli.js';

let base: string;
let ui: string;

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

function makeProject(root: string): string {
  put(root, 'package.json', '{"name":"fixture","type":"module"}\n');
  put(root, 'src/a.ts', 'export function ping(): number {\n  return 1;\n}\n');
  return root;
}

function repository(root: string): string {
  git(root, 'init', '-q');
  git(root, 'add', '-A', '-f');
  git(root, 'commit', '-q', '-m', 'one');
  return root;
}

/** Every folder, file and link below `root`, .git included, with content and modification time. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    out[`${path.relative(root, dir) || '.'}/`] = `dir ${lstatSync(dir).mtimeMs}`;
    for (const name of readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      const stat = lstatSync(file);
      if (stat.isSymbolicLink()) out[path.relative(root, file)] = `link ${readlinkSync(file)}`;
      else if (stat.isDirectory()) walk(file);
      else out[path.relative(root, file)] = `${createHash('sha256').update(readFileSync(file)).digest('hex')} ${stat.mtimeMs}`;
    }
  };
  walk(root);
  return out;
}

async function lay(cwd: string, argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(argv, { stdout: (t) => (out += t), stderr: (t) => (err += t), cwd, uiDir: ui });
  return { code, out, err };
}

/** Exit 2, one line on stderr, nothing below any of `untouched` changed. */
async function refused(cwd: string, argv: string[], saying: RegExp, ...untouched: string[]): Promise<void> {
  const before = untouched.map(snapshot);
  const result = await lay(cwd, argv);
  const what = `lay ${argv.join(' ')} (LAY_HOME=${process.env.LAY_HOME}, HOME=${process.env.HOME})\n${result.err}`;
  expect(result.code, what).toBe(2);
  expect(result.err.trim().split('\n'), what).toHaveLength(1);
  expect(result.err, what).toMatch(/^lay: refused: /);
  expect(result.err, what).toMatch(saying);
  expect(untouched.map(snapshot), what).toEqual(before);
}

function homeIs(home: string, layHome = ''): void {
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('LAY_HOME', layHome);
}

function temporaryFolderIs(dir: string): void {
  for (const name of ['TEMP', 'TMP', 'TMPDIR']) vi.stubEnv(name, dir);
}

const eventLine = (): string =>
  JSON.stringify({ v: 1, events: [{ ts: new Date().toISOString(), source: { collector: 'node', service: 'fixture' }, kind: 'http-out', method: 'GET', host: 'api.stripe.com', path: '/v1/charges', status: 200 }] }) + '\n';

beforeAll(() => {
  base = mkdtempSync(path.join(realpathSync.native(os.tmpdir()), 'lay guards '));
  ui = path.join(base, 'ui');
  put(ui, 'index.html', '<!doctype html><title>x</title>');
});
afterAll(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(() => {
  for (const name of ['LAY_TOKEN', 'LAY_URL', 'NODE_OPTIONS']) vi.stubEnv(name, '');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('a home folder inside a repository turns no guard off', () => {
  let mono: string;
  let app: string;
  /** In the repository's .git, and in its work tree. */
  let homes: string[];

  beforeAll(() => {
    mono = path.join(base, 'home inside', 'mono');
    app = makeProject(path.join(mono, 'packages', 'app'));
    put(mono, 'ci-home/.keep', '');
    repository(mono);
    put(app, 'src/a.ts', 'export function ping(): number {\n  return 2;\n}\n');
    git(mono, 'commit', '-qam', 'two');
    mkdirSync(path.join(mono, '.git', 't'));
    mkdirSync(path.join(mono, 'scratch'));
    homes = [path.join(mono, '.git'), path.join(mono, 'ci-home')];
  });

  it('the default output folder is refused there', async () => {
    for (const home of homes) {
      homeIs(home);
      for (const argv of [['scan', '.'], ['check', '--since', 'HEAD'], ['diff', 'HEAD']]) await refused(app, argv, /git repository/, mono);
    }
  });

  it('LAY_HOME in that repository is refused too', async () => {
    for (const home of homes) {
      homeIs(home, path.join(mono, 'data', 'lay'));
      await refused(app, ['scan', '.'], /git repository/, mono);
    }
  });

  it('TEMP in the repository lay reads is refused, even when the home folder is its top', { timeout: 120_000 }, async () => {
    const outside = path.join(base, 'home inside', 'out home');
    for (const [home, tmp] of [
      [path.join(mono, '.git'), path.join(mono, '.git', 't')],
      [path.join(mono, 'ci-home'), path.join(mono, 'scratch')],
      [mono, path.join(mono, 'scratch')],
    ] as const) {
      homeIs(home, outside);
      temporaryFolderIs(tmp);
      const before = snapshot(mono);
      const result = await lay(app, ['diff', 'HEAD~1']);
      expect(result.code, result.err).not.toBe(0);
      expect(result.err).toContain('temporary folder');
      expect(snapshot(mono)).toEqual(before);
    }
  });

  it('a project of its own inside a dotfiles home still diffs with TEMP under the home', { timeout: 120_000 }, async () => {
    const home = path.join(base, 'dotfiles with temp');
    put(home, '.bashrc', '\n');
    repository(home);
    const project = repository(makeProject(path.join(home, 'code', 'app')));
    const tmp = path.join(home, 'tmp');
    mkdirSync(tmp);
    homeIs(home);
    temporaryFolderIs(tmp);
    const result = await lay(project, ['diff', 'HEAD']);
    expect(result.code, result.err).toBe(0);
    expect(readdirSync(tmp)).toEqual([]);
  });

  it('~/.lay or ~/.lay/projects leading into another repository is refused', async () => {
    const other = repository(makeProject(path.join(base, 'home inside', 'other')));
    mkdirSync(path.join(other, 'data'));
    const project = makeProject(path.join(base, 'home inside', 'plain project'));
    for (const link of ['.lay', path.join('.lay', 'projects')]) {
      const home = path.join(base, 'home inside', `linked ${link.length}`);
      mkdirSync(path.dirname(path.join(home, link)), { recursive: true });
      symlinkSync(path.join(other, 'data'), path.join(home, link), 'junction');
      homeIs(home);
      await refused(project, ['scan', '.'], /git repository/, other);
      unlinkSync(path.join(home, link));
    }
  });
});

describe('a live/ folder that is a repository of its own', () => {
  it('gets no live data through --out', { timeout: 120_000 }, async () => {
    const project = makeProject(path.join(base, 'live repo', 'project'));
    const work = path.join(base, 'live repo', 'work');
    const scan = await lay(project, ['scan', '.', '--out', work]);
    expect(scan.code, scan.err).toBe(0);
    put(work, 'live/notes.txt', 'mine\n');
    const live = repository(path.join(work, 'live'));
    const events = put(base, 'live repo/events.ndjson', eventLine());
    await refused(project, ['ingest', events, '--format', 'ndjson', '--out', work], /live folder inside the git repository/, live);
    await refused(project, ['scan', '.', '--out', work], /live folder inside the git repository/, work);
  });
});

describe('a home folder that is not an absolute path', () => {
  it('gets no output: it would be a folder wherever lay runs', async () => {
    const elsewhere = repository(makeProject(path.join(base, 'relative home', 'elsewhere')));
    const project = makeProject(path.join(base, 'relative home', 'project'));
    // so that a relative path could only ever resolve inside the fixtures
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(elsewhere);
    try {
      for (const home of ['relative-home', '.']) {
        homeIs(home);
        await refused(elsewhere, ['scan', project], /home folder .*not an absolute path/, elsewhere, project);
      }
      // and it lets no repository through either
      homeIs('.', path.join(elsewhere, 'data'));
      await refused(elsewhere, ['scan', project], /git repository/, elsewhere, project);
    } finally {
      cwd.mockRestore();
    }
  });
});

describe('lay ingest --project', () => {
  it('judges --out against that folder, so a view can be fed from the folder that holds it', { timeout: 120_000 }, async () => {
    const project = makeProject(path.join(base, 'ingest', 'project'));
    const holder = path.join(base, 'ingest', 'holder');
    const out = path.join(holder, 'reports', 'view');
    mkdirSync(holder, { recursive: true });
    const scan = await lay(holder, ['scan', project, '--out', 'reports/view']);
    expect(scan.code, scan.err).toBe(0);
    put(holder, 'events.ndjson', eventLine());
    const argv = ['ingest', 'events.ndjson', '--format', 'ndjson', '--out', 'reports/view'];
    await refused(holder, argv, /inside the project.*--project <dir>/, holder, project);

    const before = snapshot(project);
    const fed = await lay(holder, [...argv, '--project', '../project']);
    expect(fed.code, fed.err).toBe(0);
    expect(fed.out).toContain('1 accepted');
    expect(existsSync(path.join(out, 'live', 'recent.ndjson'))).toBe(true);
    expect(snapshot(project)).toEqual(before);

    // and --out inside the named project stays refused
    await refused(holder, ['ingest', 'events.ndjson', '--format', 'ndjson', '--out', '../project/o', '--project', '../project'], /inside the project/, project);
    const help = await lay(holder, ['ingest', '--help']);
    expect(help.out).toContain('--project');
  });
});
