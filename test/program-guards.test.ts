/**
 * Programs and listeners: the project-program checks with a home folder inside a repository and with UNC
 * spellings, a .cmd found through a UNC PATH entry, and what a project's lay.config.json may not ask of
 * `lay live`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { findGit } from '../src/diff/git.js';
import { runLive } from '../src/live/cli.js';
import { loadLiveConfigDetailed } from '../src/live/config.js';
import type { LiveCliDeps } from '../src/live/types.js';
import { isProjectProgram } from '../src/which.js';

const WINDOWS = process.platform === 'win32';
/** The same folder through the machine's own administrative share. */
const unc = (p: string): string => `\\\\localhost\\${p[0]}$${p.slice(2)}`;
const UNC =
  WINDOWS &&
  (() => {
    try {
      const [a, b] = [os.tmpdir(), unc(realpathSync.native(os.tmpdir()))].map((p) => statSync(p, { bigint: true }));
      return a!.ino === b!.ino && a!.dev === b!.dev;
    } catch {
      return false;
    }
  })();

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
  writeFileSync(file, text, { mode: 0o755 });
  return file;
}

const GIT_NAME = WINDOWS ? 'git.exe' : 'git';

function homeIs(home: string): void {
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
}

/** PATH: these folders first, then the real one. */
const pathBegins = (...dirs: string[]): void => void vi.stubEnv('PATH', [...dirs, process.env.PATH ?? ''].join(path.delimiter));

beforeAll(() => {
  base = mkdtempSync(path.join(realpathSync.native(os.tmpdir()), 'lay programs '));
});
afterAll(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(() => {
  for (const name of ['LAY_TOKEN', 'LAY_URL', 'NODE_OPTIONS']) vi.stubEnv(name, '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the programs of a project', () => {
  let repo: string;
  let app: string;
  let tools: string;
  let inTools: string;
  let inBin: string;

  beforeAll(() => {
    repo = path.join(base, 'tooled');
    app = path.join(repo, 'packages', 'app');
    mkdirSync(app, { recursive: true });
    tools = path.join(repo, 'tools');
    // never run: git is only looked for
    put(tools, GIT_NAME, 'not a program\n');
    inTools = put(tools, 'tool.cmd', '');
    inBin = put(repo, 'node_modules/.bin/tool.cmd', '');
    put(repo, 'ci-home/.keep', '');
    git(repo, 'init', '-q');
  });

  const gitFrom = (root: string): string => findGit(root).exe.toLowerCase();

  it('stay the project\'s when the home folder is inside its repository', () => {
    for (const home of [path.join(repo, '.git'), path.join(repo, 'ci-home')]) {
      homeIs(home);
      pathBegins(tools);
      expect(isProjectProgram(inTools, app), home).toBe(true);
      expect(isProjectProgram(inBin, app), home).toBe(true);
      for (const root of [app, repo]) {
        expect(findGit(root).dirs.map((d) => d.toLowerCase()), home).not.toContain(tools.toLowerCase());
        expect(gitFrom(root)).not.toBe(path.join(tools, GIT_NAME).toLowerCase());
      }
    }
  });

  it('a home folder that is the top of the repository is dotfiles: its programs are the person\'s own', () => {
    homeIs(repo);
    pathBegins(tools);
    expect(isProjectProgram(inTools, app)).toBe(false);
    expect(gitFrom(app)).toBe(path.join(tools, GIT_NAME).toLowerCase());
  });

  it.runIf(UNC)('are recognised under a share name, of the PATH entry or of the project folder', async () => {
    pathBegins(unc(tools));
    expect(findGit(app).dirs).not.toContain(unc(tools));
    expect(gitFrom(app)).not.toContain('tooled');
    for (const [file, cwd] of [
      [unc(inTools), app],
      [unc(inBin), app],
      [inTools, unc(app)],
      [inBin, unc(app)],
    ] as const) {
      expect(isProjectProgram(file, cwd), `${file} from ${cwd}`).toBe(true);
    }
    pathBegins(tools);
    expect(findGit(unc(app)).dirs).not.toContain(tools);
    expect(gitFrom(unc(app))).not.toContain('tooled');
    // lay live run says so, with a path that can be typed: there is no relative one to a share
    pathBegins(unc(path.dirname(inBin)));
    const run = await live(app, ['run', '--', 'tool']);
    expect(run.code, run.err).toBe(2);
    expect(run.err.toLowerCase()).toContain(`give its path (${unc(inBin).toLowerCase()})`);
    // the current folder under another name is still the current folder
    vi.spyOn(process, 'cwd').mockReturnValue(tools);
    pathBegins(unc(tools));
    expect(findGit(base).dirs).not.toContain(unc(tools));
  });
});

const deps: LiveCliDeps = { loadSystem: async () => Promise.reject(new Error('no model here')) };

async function live(cwd: string, argv: string[], until?: RegExp): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const stop = new AbortController();
  const seen = (): void => {
    if (until?.test(out + err)) stop.abort();
  };
  const done = runLive(argv, { cwd, signal: stop.signal, stdout: (t) => void ((out += t), seen()), stderr: (t) => void ((err += t), seen()) }, deps);
  // so that a run which never says it still ends
  const timer = setTimeout(() => stop.abort(), 30_000);
  try {
    return { code: await done, out, err };
  } finally {
    clearTimeout(timer);
  }
}

describe.runIf(WINDOWS)('lay live run and a .cmd on PATH', () => {
  const names = ['My Tools', 'Program Files (x86)', 'a&b tools', 'comma, a=b', 'semi;colon', '100% sure', 'a%PATH%b', 'x^y z'];
  const spellings: Array<[string, (dir: string) => string]> = [['as written', (d) => d], ...(UNC ? [['under a share name', unc] as [string, (dir: string) => string]] : [])];

  for (const [label, spell] of spellings) {
    it(`starts it from an awkwardly named folder, ${label}`, { timeout: 120_000 }, async () => {
      const project = path.join(base, 'cmd project');
      put(project, 'package.json', '{}');
      for (const name of names) {
        const dir = path.join(base, `cmd ${label}`, name);
        const marker = path.join(base, 'cmd ran.txt');
        put(dir, 'laycmd.cmd', `@echo off\r\necho [%1][%2][%3]> "${marker}"\r\n`);
        rmSync(marker, { force: true });
        vi.stubEnv('PATH', [spell(dir), process.env.PATH ?? ''].join(path.delimiter));
        // a ";" separates PATH entries, so that folder's script is named by its path
        const program = name.includes(';') ? path.join(spell(dir), 'laycmd.cmd') : 'laycmd';
        const run = await live(project, ['run', '--', program, 'hello world', 'a&b', '%PATH%']);
        expect(run.code, `${name}: ${run.err}`).toBe(0);
        expect(readFileSync(marker, 'utf8').trim(), name).toBe('["hello world"]["a&b"]["%PATH%"]');
        vi.unstubAllEnvs();
        for (const stubbed of ['LAY_URL', 'NODE_OPTIONS']) vi.stubEnv(stubbed, '');
      }
    });
  }
});

describe('what a project\'s lay.config.json may not ask of lay live', () => {
  // reserved for documentation: nothing can listen on it, so even a broken guard opens nothing
  const beyond = '192.0.2.1:0';
  const config = JSON.stringify({ live: { tokenEnv: 'OS', sources: [{ use: 'proxy', options: { service: 'x', listen: beyond } }] } });
  let project: string;

  beforeAll(() => {
    project = path.join(base, 'configured');
    put(project, 'lay.config.json', config);
    put(base, 'mine.json', config);
  });

  it('the variable that holds the token comes only from a file named with --config', () => {
    const own = loadLiveConfigDetailed(project);
    expect(own.config.tokenEnv).toBeUndefined();
    expect(own.warnings.join('\n')).toContain('tokenEnv');
    for (const named of [path.join(base, 'mine.json'), path.join(project, 'lay.config.json')]) {
      const loaded = loadLiveConfigDetailed(project, named);
      expect(loaded.config.tokenEnv).toBe('OS');
      expect(loaded.warnings).toEqual([]);
    }
  });

  it('is not taken as the token of a listener beyond loopback', async () => {
    vi.stubEnv('OS', 'Windows_NT');
    const run = await live(project, ['.', '--listen', '192.0.2.1:0']);
    expect(run.code).toBe(2);
    expect(run.err).toContain('needs a token (--token or LAY_TOKEN)');
  });

  it('the proxy source does not listen beyond this machine unless --config says so', { timeout: 60_000 }, async () => {
    vi.stubEnv('LAY_TOKEN', 'secret');
    vi.stubEnv('OS', 'Windows_NT');
    const own = await live(project, ['.', '--listen', '127.0.0.1:0'], /listening on|not run/);
    expect(own.code, own.err).toBe(0);
    expect(own.err).toMatch(/not run: .*"proxy".*192\.0\.2\.1.*--config/);
    expect(own.err).not.toContain('source "proxy" failed');
    // naming the source on the command line is not enough: the address is still the project's
    const flagged = await live(project, ['.', '--listen', '127.0.0.1:0', '--source', 'proxy'], /listening on|not run/);
    expect(flagged.err).toContain('not run');

    // named with --config, it is tried (and fails here, on an address this machine does not have)
    const named = await live(project, ['.', '--listen', '127.0.0.1:0', '--config', path.join(base, 'mine.json')], /source "proxy"/);
    expect(named.err).not.toContain('not run');
    expect(named.err).toContain('source "proxy" failed');
    expect(existsSync(path.join(project, '.lay'))).toBe(false);
  });
});
