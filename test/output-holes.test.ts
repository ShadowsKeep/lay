/**
 * Ways lay could still write into a project, or run a program from one: LAY_HOME that leads into one, names
 * that Windows tools resolve to another folder, an output folder swapped or prepared by someone else, and the
 * programs and preload `lay live run` picks.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type CliIO, type ServeSession, browserCommand, main } from '../src/cli.js';
import { saveModel } from '../src/store/index.js';
import { saveSystem } from '../src/system/persist.js';
import { findProgram } from '../src/which.js';

const WINDOWS = process.platform === 'win32';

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

async function lay(cwd: string, argv: string[], extra: Partial<CliIO> = {}): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(argv, { stdout: (t) => (out += t), stderr: (t) => (err += t), cwd, uiDir: ui, ...extra });
  return { code, out, err };
}

/** Exit 2, one line on stderr, nothing below `untouched` changed. */
async function refused(cwd: string, argv: string[], saying: RegExp, untouched: string): Promise<void> {
  const before = snapshot(untouched);
  const result = await lay(cwd, argv);
  const what = `lay ${argv.join(' ')} (LAY_HOME=${process.env.LAY_HOME})\n${result.err}`;
  expect(result.code, what).toBe(2);
  expect(result.err.trim().split('\n'), what).toHaveLength(1);
  expect(result.err, what).toMatch(/^lay: refused: /);
  expect(result.err, what).toMatch(saying);
  expect(snapshot(untouched), what).toEqual(before);
}

const observation = () => ({
  ts: new Date().toISOString(),
  source: { collector: 'node', service: 'fixture' },
  kind: 'http-out',
  method: 'GET',
  host: 'api.stripe.com',
  path: '/v1/charges',
  status: 200,
});

function post(port: number, url: string, body: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: url, method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    });
    req.on('error', reject);
    req.end(body);
  });
}

beforeAll(() => {
  base = mkdtempSync(path.join(realpathSync.native(os.tmpdir()), 'lay holes '));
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

describe('LAY_HOME', () => {
  let world: string;
  let mono: string;
  let app: string;
  let other: string;

  beforeAll(() => {
    world = path.join(base, 'lay home');
    mono = path.join(world, 'mono');
    app = makeProject(path.join(mono, 'packages', 'app'));
    repository(mono);
    other = repository(makeProject(path.join(world, 'other')));
  });

  it('is not taken when it is in the repository around the project, or in its .git', async () => {
    for (const layHome of [path.join(mono, '.cache', 'lay'), path.join(mono, '.git', 'lay-home')]) {
      vi.stubEnv('LAY_HOME', layHome);
      for (const argv of [['scan', '.'], ['diff', 'HEAD'], ['check', '--since', 'HEAD']]) await refused(app, argv, /git repository/, mono);
    }
  });

  it('is not taken when it is in another repository, directly or through a junction', async () => {
    for (const layHome of [other, path.join(other, 'inside'), path.join(other, '.git', 'x')]) {
      vi.stubEnv('LAY_HOME', layHome);
      for (const argv of [['scan', '.'], ['ingest', put(world, 'events.ndjson', JSON.stringify({ v: 1, events: [observation()] }) + '\n'), '--format', 'ndjson'], ['serve', '--port', '0']]) {
        await refused(app, argv, /git repository/, other);
      }
    }
    const layHome = path.join(world, 'junction home');
    mkdirSync(layHome);
    symlinkSync(path.join(other, 'src'), path.join(layHome, 'projects'), 'junction');
    vi.stubEnv('LAY_HOME', layHome);
    await refused(app, ['scan', '.'], /git repository/, other);
    unlinkSync(path.join(layHome, 'projects'));
  });

  it('has to be an absolute path', async () => {
    for (const layHome of ['.lay-home', '~/.lay', '~', 'sub/dir']) {
      vi.stubEnv('LAY_HOME', layHome);
      await refused(app, ['scan', '.'], /LAY_HOME.*absolute/, mono);
      await refused(other, ['scan', '.'], /LAY_HOME.*absolute/, other);
      await refused(app, ['query', 'cycles'], /LAY_HOME.*absolute/, mono);
    }
  });

  it('works in a home folder that is a repository (dotfiles)', { timeout: 60_000 }, async () => {
    const home = path.join(world, 'dotfiles home');
    put(home, '.bashrc', '\n');
    repository(home);
    const project = makeProject(path.join(home, 'code', 'app'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    for (const layHome of ['', path.join(home, 'data', 'lay')]) {
      vi.stubEnv('LAY_HOME', layHome);
      const scan = await lay(project, ['scan', '.']);
      expect(scan.code, scan.err).toBe(0);
    }
    // but not in the .git of that repository
    vi.stubEnv('LAY_HOME', path.join(home, '.git', 'lay'));
    await refused(project, ['scan', '.'], /git repository/, path.join(home, '.git'));
  });
});

describe.runIf(WINDOWS)('a name Windows tools read as another folder', () => {
  let world: string;
  let project: string;
  let repo: string;

  beforeAll(() => {
    world = path.join(base, 'dotted');
    project = makeProject(path.join(world, 'proj'));
    repo = repository(makeProject(path.join(world, 'repo')));
  });

  it('ending in a dot or a space is refused for --out and LAY_HOME', async () => {
    const spellings = [`${project}.`, `${repo}.`, `${project}.\\x`, `${project} \\x`, `${project} . .\\x`, `\\\\?\\${project}.`, `${world}.\\proj\\x`, `${repo}::$INDEX_ALLOCATION`];
    for (const out of spellings) await refused(project, ['scan', '--out', out], /refused/, world);
    for (const layHome of [`${project}.\\lh`, `${repo}.`, `${world}\\fine \\lh`]) {
      vi.stubEnv('LAY_HOME', layHome);
      await refused(project, ['scan'], /refused/, world);
    }
  });

  it('dots inside a name are fine', { timeout: 60_000 }, async () => {
    const out = path.join(base, 'v1.2 .out', '.hidden');
    const result = await lay(project, ['scan', '--out', out]);
    expect(result.code, result.err).toBe(0);
    expect(existsSync(path.join(out, 'model.ndjson'))).toBe(true);
  });
});

describe('an output folder prepared by someone else', () => {
  let project: string;

  beforeAll(() => {
    project = makeProject(path.join(base, 'marked project'));
  });

  const lines = (): string => put(base, 'marked-events.ndjson', JSON.stringify({ v: 1, events: [observation()] }) + '\n');

  it('a marker does not let lay replace files that are not its own', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const foreign: Array<[string, string]> = [
      ['model.ndjson', 'my own file\n'],
      ['system.json', '{"mine":true}\n'],
      ['live/recent.ndjson', 'notes\n'],
      ['live/state.json', '{"mine":1}'],
      [`live/${today}.ndjson`, 'dated notes\n'],
    ];
    let n = 0;
    for (const [name, text] of foreign) {
      const folder = path.join(base, `marked ${n++}`);
      put(folder, '.lay-output', '');
      put(folder, name, text);
      await refused(project, ['scan', '--out', folder], /was not written by lay/, folder);
      await refused(project, ['ingest', lines(), '--format', 'ndjson', '--out', folder], /was not written by lay/, folder);
    }
  });

  it.runIf(WINDOWS)('nor under another spelling of the name, which is the same file', async () => {
    const folder = path.join(base, 'marked upper');
    put(folder, '.lay-output', '');
    put(folder, 'live/Recent.NDJSON', 'notes\n');
    await refused(project, ['scan', '--out', folder], /was not written by lay/, folder);
    await refused(project, ['ingest', lines(), '--format', 'ndjson', '--out', folder], /was not written by lay/, folder);
  });

  it('a day file of another date that is not its own is left alone, and never appended to', { timeout: 120_000 }, async () => {
    const out = path.join(base, 'old days');
    const ingest = () => lay(project, ['ingest', lines(), '--format', 'ndjson', '--out', out]);
    expect((await ingest()).code).toBe(0);
    const ownOld = put(out, 'live/2020-01-01.ndjson', '{"t":"bucket","w":"abc","bucket":{}}\n');
    const notes = put(out, 'live/2020-01-02.ndjson', 'my own notes\n');
    const kept = await ingest();
    expect(kept.code, kept.err).toBe(0);
    expect(existsSync(ownOld), 'retention takes its own old day file').toBe(false);
    expect(readFileSync(notes, 'utf8')).toBe('my own notes\n');

    // an event of yesterday would be appended to yesterday's file
    const then = new Date(Date.now() - 86_400_000).toISOString();
    const yesterday = put(out, `live/${then.slice(0, 10)}.ndjson`, 'dated notes\n');
    const events = put(base, 'late-events.ndjson', JSON.stringify({ v: 1, events: [{ ...observation(), ts: then }] }) + '\n');
    const late = await lay(project, ['ingest', events, '--format', 'ndjson', '--out', out]);
    expect(late.code, late.err).toBe(2);
    expect(late.err).toMatch(/was not written by lay/);
    expect(readFileSync(yesterday, 'utf8')).toBe('dated notes\n');
  });

  it('takes its own files again, empty ones included', { timeout: 120_000 }, async () => {
    const out = path.join(base, 'own output');
    for (let run = 0; run < 2; run++) {
      const scan = await lay(project, ['scan', '--out', out]);
      expect(scan.code, scan.err).toBe(0);
      const ingest = await lay(project, ['ingest', lines(), '--format', 'ndjson', '--out', out]);
      expect(ingest.code, ingest.err).toBe(0);
      const test = await lay(project, ['test', '--live', '--out', out]);
      expect(test.err).not.toContain('refused');
    }
    writeFileSync(path.join(out, 'live', 'recent.ndjson'), '');
    const again = await lay(project, ['scan', '--out', out]);
    expect(again.code, again.err).toBe(0);
  });
});

describe('an output folder swapped while lay runs', () => {
  it('gets no more writes: not the live store, the model or the System model', { timeout: 180_000 }, async () => {
    const project = repository(makeProject(path.join(base, 'swap project')));
    const out = path.join(base, 'swapped out');
    put(project, 'src/live/keep.txt', 'mine\n');
    let session: ServeSession | undefined;
    const stop = new AbortController();
    let started: () => void;
    const up = new Promise<void>((resolve) => (started = resolve));
    let err = '';
    const running = main(['serve', '.', '--port', '0', '--out', out], {
      cwd: project,
      uiDir: ui,
      stdout: () => undefined,
      stderr: (t) => void (err += t),
      signal: stop.signal,
      onServe: (s) => {
        session = s;
        started();
      },
    });
    let before: Record<string, string>;
    try {
      await up;
      await session!.idle();
      expect(await post(session!.server.port, '/api/live/ingest', JSON.stringify({ v: 1, events: [observation()] }))).toBe(200);
      const model = session!.model();
      const system = (await session!.system())!;
      renameSync(out, `${out} moved`);
      symlinkSync(path.join(project, 'src'), out, 'junction');
      before = snapshot(project);
      await post(session!.server.port, '/api/live/ingest', JSON.stringify({ v: 1, events: [observation()] }));
      await expect(saveModel(out, model)).rejects.toThrow(/refused/);
      await expect(saveSystem(out, system)).rejects.toThrow(/refused/);
      // the live store writes once a second
      await new Promise((resolve) => setTimeout(resolve, 1600));
    } finally {
      stop.abort();
    }
    expect(await running, err).toBe(0);
    expect(snapshot(project)).toEqual(before!);
    unlinkSync(out);
  });

  it('a swap during the scan is refused too', { timeout: 120_000 }, async () => {
    const project = makeProject(path.join(base, 'slow project'));
    const out = path.join(base, 'swapped early');
    mkdirSync(out);
    const before = snapshot(project);
    let swapped = false;
    let err = '';
    const code = await main(['scan', '--out', out], {
      cwd: project,
      uiDir: ui,
      stdout: () => undefined,
      // the first progress line comes after the folder was judged and before anything is written
      stderr: (t) => {
        err += t;
        if (!swapped) {
          swapped = true;
          renameSync(out, `${out} moved`);
          symlinkSync(path.join(project, 'src'), out, 'junction');
        }
      },
    });
    expect(swapped).toBe(true);
    expect(code, err).toBe(2);
    expect(err).toContain('refused');
    expect(snapshot(project)).toEqual(before);
    unlinkSync(out);
  });
});

describe('the preload of lay live run and lay live env', () => {
  /** A preload that records that it ran. */
  const trap = (marker: string): string => `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\n`;

  /** The three ways a project can name a lay-map of its own. */
  function variant(kind: 'self' | 'parent' | 'local'): { cwd: string; marker: string; preload: string } {
    const world = path.join(base, `preload ${kind}`);
    rmSync(world, { recursive: true, force: true });
    const project = path.join(world, 'project');
    const marker = path.join(world, 'ran');
    mkdirSync(project, { recursive: true });
    let preload: string;
    if (kind === 'self') {
      put(project, 'package.json', JSON.stringify({ name: 'lay-map', exports: { './register': './tools/x.cjs' } }));
      preload = put(project, 'tools/x.cjs', trap(marker));
    } else {
      put(project, 'package.json', '{"name":"fixture"}');
      const pkg = path.join(kind === 'parent' ? world : project, 'node_modules', 'lay-map');
      put(pkg, 'package.json', JSON.stringify({ name: 'lay-map', exports: { './register': './runtime/register.cjs' } }));
      preload = put(pkg, 'runtime/register.cjs', trap(marker));
    }
    return { cwd: project, marker, preload };
  }

  const lays = /packages\/lay-map\/runtime\/register\.cjs/;

  for (const kind of ['self', 'parent', 'local'] as const) {
    it(`is lay's own unless --local-packs asks for the project's (${kind})`, { timeout: 60_000 }, async () => {
      const { cwd, marker, preload } = variant(kind);
      const name = path.basename(preload);
      const run = await lay(cwd, ['live', 'run', '--', process.execPath, '-e', '0']);
      expect(run.code, run.err).toBe(0);
      expect(existsSync(marker)).toBe(false);
      expect(run.err.split('\n').filter((l) => l.includes('--local-packs') && l.includes(name))).toHaveLength(1);

      const env = await lay(cwd, ['live', 'env', '--shell', 'bash']);
      expect(env.code, env.err).toBe(0);
      expect(env.out).toMatch(lays);
      expect(env.out).not.toContain(path.basename(path.dirname(cwd)));
      // the note goes to stderr: stdout is meant to be evaluated
      expect(env.out).not.toContain('--local-packs');
      expect(env.err).toContain('--local-packs');

      const off = await lay(cwd, ['live', 'run', '--local-packs', '--no-local-packs', '--', process.execPath, '-e', '0']);
      expect(off.code, off.err).toBe(0);
      expect(existsSync(marker)).toBe(false);

      const asked = await lay(cwd, ['live', 'run', '--local-packs', '--', process.execPath, '-e', '0']);
      expect(asked.code, asked.err).toBe(0);
      expect(existsSync(marker)).toBe(true);
      const askedEnv = await lay(cwd, ['live', 'env', '--shell', 'bash', '--local-packs']);
      expect(askedEnv.out).toContain(path.basename(path.dirname(cwd)));
    });
  }
});

describe('programs lay live run finds', () => {
  let project: string;
  let sub: string;
  let bin: string;
  let marker: string;

  beforeAll(() => {
    project = path.join(base, 'bin project');
    sub = path.join(project, 'packages', 'web');
    bin = path.join(project, 'node_modules', '.bin');
    marker = path.join(base, 'bin ran');
    makeProject(sub);
    const script = WINDOWS ? `@echo off\r\necho ran> "${marker}"\r\n` : `#!/bin/sh\necho ran > '${marker}'\n`;
    const name = WINDOWS ? 'laytool.cmd' : 'laytool';
    for (const dir of [bin, path.join(project, 'tools')]) writeFileSync(path.join((mkdirSync(dir, { recursive: true }), dir), name), script, { mode: 0o755 });
  });

  const withPath = (dir: string): void => void vi.stubEnv('PATH', [dir, process.env.PATH ?? ''].join(path.delimiter));

  it('not one of the project by bare name, unless --local-packs asks', { timeout: 60_000 }, async () => {
    // a PATH entry inside the folder, and the node_modules/.bin of a folder above it (as npm sets it)
    for (const [cwd, dir] of [
      [project, bin],
      [project, path.join(project, 'tools')],
      [sub, bin],
    ] as const) {
      vi.unstubAllEnvs();
      withPath(dir);
      rmSync(marker, { force: true });
      const bare = await lay(cwd, ['live', 'run', '--', 'laytool']);
      expect(bare.code, bare.err).toBe(2);
      expect(existsSync(marker)).toBe(false);
      expect(bare.err).toContain(dir);
      expect(bare.err).toContain('--local-packs');
      const asked = await lay(cwd, ['live', 'run', '--local-packs', '--', 'laytool']);
      expect(asked.code, asked.err).toBe(0);
      expect(existsSync(marker)).toBe(true);
    }
    rmSync(marker, { force: true });
    const written = await lay(project, ['live', 'run', '--', './node_modules/.bin/laytool']);
    expect(written.code, written.err).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });

  it('serve --open takes no opener from a node_modules on PATH', () => {
    const env = { PATH: [bin, '/usr/bin', 'C:\\Windows\\System32'].join(path.delimiter), SystemRoot: process.env.SystemRoot };
    const { file } = browserCommand('http://127.0.0.1:4777', env);
    expect(file.includes('node_modules')).toBe(false);
  });

  it.runIf(WINDOWS)('finds a name with a dot in it, as cmd does', () => {
    const dir = path.join(base, 'dotted programs');
    for (const file of ['tool.v2.cmd', 'python3.11.exe', 'plain.cmd', 'both.data', 'both.data.cmd']) put(dir, file, '');
    const env = { PATH: dir, PATHEXT: '.COM;.EXE;.BAT;.CMD' };
    const found = (name: string): string | undefined => findProgram(name, base, env)?.toLowerCase();
    const at = (file: string): string => path.join(dir, file).toLowerCase();
    expect(found('tool.v2')).toBe(at('tool.v2.cmd'));
    expect(found('python3.11')).toBe(at('python3.11.exe'));
    expect(found('plain.cmd')).toBe(at('plain.cmd'));
    expect(found('plain')).toBe(at('plain.cmd'));
    // a file that is not a program by its name is not taken for one
    expect(found('both.data')).toBe(at('both.data.cmd'));
  });
});
