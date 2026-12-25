/**
 * lay must not alter any project on the machine, nor run code a scanned project brings unless asked.
 *
 * A fixture repository (with a stale worktree entry, code packs and a live source module that each leave
 * a marker when they run) sits next to another repository. Every command that does not compare git refs
 * and every server endpoint runs against the first; afterwards both must be byte for byte what they were.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type CliIO, type ServeSession, browserCommand, main } from '../src/cli.js';
import { defaultOutDir } from '../src/store/outdir.js';
import { findProgram } from '../src/which.js';

const WINDOWS = process.platform === 'win32';
/** The account's real home, whatever HOME and USERPROFILE say. */
const REAL_LAY = path.join(os.userInfo().homedir, '.lay');
const realLayBefore = existsSync(REAL_LAY);

let base: string;
let project: string;
let other: string;
let markers: string;
let ui: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=lay', '-c', 'user.email=lay@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  });

function put(root: string, rel: string, text: string): void {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** Code that records that it ran. */
const leaveMarker = (dir: string, name: string): string => `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(path.join(dir, name))}, 'ran');\n`;

function makeProject(root: string, marks: string): void {
  mkdirSync(marks, { recursive: true });
  put(root, 'package.json', '{"name":"fixture","type":"module"}\n');
  put(root, 'src/a.ts', "import { pong } from './b.js';\nexport async function ping(): Promise<void> {\n  pong();\n  await fetch('https://api.stripe.com/v1/charges');\n}\n");
  put(root, 'src/b.ts', 'export function pong(): number {\n  return 1;\n}\n');
  put(root, 'lay.ts', "import { defineMap } from 'lay-map';\nexport default defineMap({ name: 'fixture', links: [{ from: 'fixture', to: 'Stripe', live: true }] });\n");
  put(root, 'lay.config.json', JSON.stringify({ packs: ['extra/config-pack.mjs'], live: { sources: ['./live-source.mjs'], retentionDays: 1 } }) + '\n');
  const pack = (name: string) => `export default { name: '${name}', detect: () => false, extract() {} };\n`;
  put(root, 'lay-packs/folder-pack.mjs', leaveMarker(marks, 'folder-pack') + pack('folder-pack'));
  put(root, 'extra/config-pack.mjs', leaveMarker(marks, 'config-pack') + pack('config-pack'));
  put(root, 'live-source.mjs', leaveMarker(marks, 'live-source') + "export default { name: 'mine', description: 'x', async pull() { return []; } };\n");
  put(root, 'node_modules/dep/package.json', '{"name":"dep","version":"1.0.0"}\n');
  put(root, 'node_modules/dep/index.js', 'export default 1;\n');
  // programs a careless lookup would pick up from the current folder
  if (WINDOWS) {
    const script = (name: string) => `@echo off\r\necho ran> "${path.join(marks, name)}"\r\n`;
    put(root, 'laytool.cmd', script('laytool'));
    put(root, 'node.cmd', script('node'));
    put(root, 'cmd.cmd', script('cmd'));
  }
  git(root, 'init', '-q');
  git(root, 'add', '-A', '-f');
  git(root, 'commit', '-q', '-m', 'fixture');
  // a worktree whose folder is gone: the entry is the person's to prune, not lay's
  const stale = `${root} stale worktree`;
  git(root, 'worktree', 'add', '-q', '--detach', stale);
  rmSync(stale, { recursive: true, force: true });
}

function makeOther(root: string): void {
  put(root, 'keep.txt', 'keep me\n');
  put(root, 'victim.txt', 'not yours\n');
  put(root, 'model.ndjson', 'my own file that happens to have this name\n');
  put(root, 'live/2000-01-01.ndjson', 'my own dated notes\n');
  put(root, 'node_modules/x/index.js', '1;\n');
  git(root, 'init', '-q');
  git(root, 'add', '-A', '-f');
  git(root, 'commit', '-q', '-m', 'other');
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

const ran = (dir: string): string[] => readdirSync(dir).sort();

interface Result {
  code: number;
  out: string;
  err: string;
}

async function lay(argv: string[], extra: Partial<CliIO> = {}): Promise<Result> {
  let out = '';
  let err = '';
  const code = await main(argv, { stdout: (t) => (out += t), stderr: (t) => (err += t), cwd: project, uiDir: ui, ...extra });
  return { code, out, err };
}

/** Run `serve` or `watch`, hand the session to `use`, stop it. */
async function served(argv: string[], use: (session: ServeSession) => Promise<void>): Promise<Result> {
  const stop = new AbortController();
  let started: (session: ServeSession) => void;
  const session = new Promise<ServeSession>((resolve) => (started = resolve));
  const done = lay(argv, { signal: stop.signal, onServe: (s) => started(s), openUrl: () => undefined });
  try {
    const first = await Promise.race([session, done]);
    if ('code' in first) return first;
    await use(first);
  } finally {
    stop.abort();
  }
  return done;
}

function http(port: number, url: string, options: { method?: string; body?: string; stream?: boolean } = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path: url, method: options.method ?? 'GET', ...(options.body !== undefined ? { headers: { 'content-type': 'application/json' } } : {}) },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
          // an event stream never ends: the first chunk is enough
          if (options.stream) {
            res.destroy();
            resolve({ status: res.statusCode ?? 0, body });
          }
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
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

beforeAll(() => {
  base = mkdtempSync(path.join(realpathSync.native(os.tmpdir()), 'lay no write '));
  project = path.join(base, 'project');
  other = path.join(base, 'other');
  markers = path.join(base, 'markers');
  ui = path.join(base, 'ui');
  makeProject(project, markers);
  makeOther(other);
  put(ui, 'index.html', '<!doctype html><title>x</title>');
  put(base, 'events.ndjson', JSON.stringify({ v: 1, events: [observation()] }) + '\n');
}, 120_000);

afterAll(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

beforeEach(() => {
  for (const name of ['LAY_TOKEN', 'LAY_URL', 'NODE_OPTIONS', 'TWENTY_API_URL', 'TWENTY_API_KEY']) vi.stubEnv(name, '');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('every command and endpoint', () => {
  it('leaves both projects byte for byte as they were and runs none of their code', { timeout: 300_000 }, async () => {
    const before = { project: snapshot(project), other: snapshot(other) };
    const events = path.join(base, 'events.ndjson');
    const expectExit = async (argv: string[], ...codes: number[]): Promise<Result> => {
      const result = await lay(argv);
      expect(codes, `lay ${argv.join(' ')}\n${result.out}\n${result.err}`).toContain(result.code);
      return result;
    };

    // a kit made from this project and installed: every scan below has its packs, and none of its code is allowed
    const kitFile = path.join(base, 'fixture.laykit.json');
    const exportKit = ['kit', 'export', '--from', '.', '--name', 'fixture', '--out'];
    await expectExit([...exportKit, path.join(project, 'fixture.laykit.json')], 2);
    await expectExit([...exportKit, path.join(other, 'victim.txt')], 2);
    await expectExit([...exportKit, kitFile], 0);
    await expectExit(['kit', 'import', kitFile, '--dry-run'], 0);
    await expectExit(['kit', 'import', kitFile], 0);
    await expectExit(['kit', 'list'], 0);
    await expectExit(['kit', 'show', 'fixture'], 0);
    await expectExit(['kit', 'export', 'fixture'], 0);
    await expectExit(['kit', 'trust', 'fixture/folder-pack', '--sha256', '0'.repeat(64)], 2);
    await expectExit(['kit', 'untrust', 'fixture/folder-pack'], 0);

    const scan = await expectExit(['scan', '.'], 0);
    expect(scan.err).toContain('installed code not allowed yet');
    expect(scan.err).toContain('fixture/folder-pack');
    expect(scan.err).toContain('fixture/config-pack');
    expect(scan.err).toContain('--local-packs');
    expect(scan.err).toContain('lay-packs/folder-pack.mjs');
    expect(scan.err).toContain('extra/config-pack.mjs');
    await expectExit(['check'], 0, 1);
    for (const query of [['search', 'ping'], ['show', 'ping'], ['deps', 'ping'], ['callers', 'pong'], ['flow', 'ping'], ['path', 'ping', 'pong'], ['summary', 'ping'], ['cycles'], ['table'], ['broken']]) {
      await expectExit(['query', ...query], 0);
    }
    await expectExit(['system'], 0);
    await expectExit(['system', '--only', 'http'], 0);
    await expectExit(['packs'], 0);
    await expectExit(['test'], 0, 1);
    await expectExit(['ingest', events, '--format', 'ndjson'], 0);
    await expectExit(['test', '--live'], 0, 1);
    await expectExit(['live', 'env', '--shell', 'bash'], 0);
    await expectExit(['live', 'run', '--', process.execPath, '-e', 'process.exit(0)'], 0);
    if (WINDOWS) {
      // bare names: PATH only, never the project's folder
      await expectExit(['live', 'run', '--', 'node', '-e', 'process.exit(0)'], 0);
      await expectExit(['live', 'run', '--', 'laytool'], 2);
    }
    const pulled = await expectExit(['live', 'pull', '--source', './live-source.mjs'], 2);
    expect(pulled.err).toContain('--local-packs');

    // lay live as the command runs it: its workbench and a second listener; take a post on each, stop
    {
      const stop = new AbortController();
      let out = '';
      let err = '';
      const running = main(['live', '--listen', '127.0.0.1:0'], { cwd: project, uiDir: ui, stdout: (t) => void (out += t), stderr: (t) => void (err += t), signal: stop.signal });
      try {
        await vi.waitFor(() => expect(out, err).toContain('workbench at'), { timeout: 60_000 });
        const listener = Number(/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(out)![1]);
        const workbench = Number(/workbench at http:\/\/127\.0\.0\.1:(\d+)/.exec(out)![1]);
        for (const port of [listener, workbench]) {
          expect((await http(port, '/api/live/ingest', { method: 'POST', body: JSON.stringify({ v: 1, events: [observation()] }) })).status).toBe(200);
          expect((await http(port, '/api/live/overlay')).status).toBe(200);
        }
        expect((await http(workbench, '/api/system')).status).toBe(200);
        await vi.waitFor(() => expect(err).toContain('live-source.mjs'), { timeout: 30_000 });
      } finally {
        stop.abort();
      }
      expect(await running, err).toBe(0);
    }

    const watched = await served(['watch', '.', '--port', '0'], async (session) => {
      await session.ready;
      await session.idle();
    });
    expect(watched.code, watched.err).toBe(0);

    const workbench = await served(['serve', '.', '--port', '0', '--open', '--rescan'], async (session) => {
      const port = session.server.port;
      await session.idle();
      const json = async (url: string, options?: Parameters<typeof http>[2]) => {
        const reply = await http(port, url, options);
        expect(reply.status, `${url}: ${reply.body.slice(0, 200)}`).toBe(200);
        return JSON.parse(reply.body || 'null');
      };
      const hits = (await json('/api/search?q=ping')) as Array<{ entity: { id: string } }>;
      const id = encodeURIComponent(hits[0]!.entity.id);
      const pong = encodeURIComponent('sym:src/b.ts#pong');
      const detail = await json(`/api/entity?id=${id}`);
      const relation = /"id":"(rel:[^"]+)"/.exec(JSON.stringify(detail))?.[1];
      if (relation) await json(`/api/relation?id=${encodeURIComponent(relation)}`);
      for (const url of [
        '/api/meta',
        '/api/tree',
        `/api/edge?from=${encodeURIComponent('file:src/a.ts')}&to=${encodeURIComponent('file:src/b.ts')}`,
        `/api/flow?id=${id}`,
        `/api/path?from=${id}&to=${pong}`,
        `/api/summary?id=${id}`,
        '/api/table',
        '/api/cycles',
        '/api/issues',
        '/api/source?file=src/a.ts&line=1',
        '/api/system',
        '/api/live/overlay',
        '/api/live/recent',
        '/api/live/test',
        '/api/live/sources',
      ]) {
        await json(url);
      }
      await json('/api/aggregate', { method: 'POST', body: '{}' });
      const system = (await json('/api/system')) as { nodes: Array<{ id: string }> };
      await json(`/api/system/node?id=${encodeURIComponent(system.nodes[0]!.id)}`);
      expect((await http(port, '/api/diff')).status).toBe(404);
      expect((await http(port, '/')).status).toBe(200);
      expect((await http(port, '/api/events', { stream: true })).status).toBe(200);
      expect((await http(port, '/api/live/stream', { stream: true })).status).toBe(200);
      await json('/api/live/ingest', { method: 'POST', body: JSON.stringify({ v: 1, events: [observation()] }) });
      await json('/v1/traces', { method: 'POST', body: '{"resourceSpans":[]}' });
      await json('/v1/metrics', { method: 'POST', body: '{}' });
      await json('/v1/logs', { method: 'POST', body: '{}' });
    });
    expect(workbench.code, workbench.err).toBe(0);

    // the desktop app's list of projects reads what was saved and scans nothing
    const projects = await expectExit(['projects', '--json', project, other], 0);
    expect(JSON.parse(projects.out).projects).toMatchObject([{ folder: project, counts: expect.any(Object) }, { folder: other }]);
    await expectExit(['kit', 'remove', 'fixture'], 0);

    expect(ran(markers)).toEqual([]);
    expect(snapshot(project)).toEqual(before.project);
    expect(snapshot(other)).toEqual(before.other);
    // the output did go somewhere: the folder under LAY_HOME
    const outDir = defaultOutDir(project);
    expect(readdirSync(outDir).sort()).toEqual(['.gitignore', '.lay-output', 'live', 'model.ndjson', 'system.json']);
    expect(existsSync(REAL_LAY)).toBe(realLayBefore);
  });

  it('runs the project code only when --local-packs asks for it', { timeout: 120_000 }, async () => {
    const copy = path.join(base, 'asked');
    const marks = path.join(base, 'asked markers');
    makeProject(copy, marks);
    const system = await lay(['packs', '--local-packs'], { cwd: copy });
    expect(system.code, system.err).toBe(0);
    expect(ran(marks)).toEqual(['config-pack', 'folder-pack']);
    const pull = await lay(['live', 'pull', '--source', './live-source.mjs', '--local-packs'], { cwd: copy });
    expect(pull.code, pull.err).toBe(0);
    expect(ran(marks)).toEqual(['config-pack', 'folder-pack', 'live-source']);
    // and --no-local-packs still wins
    rmSync(marks, { recursive: true });
    mkdirSync(marks);
    const none = await lay(['packs', '--local-packs', '--no-local-packs'], { cwd: copy });
    expect(none.code, none.err).toBe(0);
    expect(ran(marks)).toEqual([]);
  });
});

describe('output folders lay refuses', () => {
  /** Exit 2, one line on stderr, nothing on either project changed. */
  async function refused(argv: string[], saying: RegExp, extra: Partial<CliIO> = {}): Promise<void> {
    const before = { project: snapshot(project), other: snapshot(other) };
    const result = await lay(argv, extra);
    const what = `lay ${argv.join(' ')}\n${result.err}`;
    expect(result.code, what).toBe(2);
    expect(result.err.trim().split('\n'), what).toHaveLength(1);
    expect(result.err, what).toMatch(/^lay: refused: /);
    expect(result.err, what).toMatch(saying);
    expect(snapshot(project)).toEqual(before.project);
    expect(snapshot(other)).toEqual(before.other);
  }

  const writers = (out: string): string[][] => [
    ['scan', '--out', out],
    ['check', '--out', out],
    ['serve', '--port', '0', '--out', out],
    ['watch', '--port', '0', '--out', out],
    ['diff', 'HEAD', '--out', out],
    ['system', '--out', out],
    ['live', '--listen', '127.0.0.1:0', '--out', out],
    ['live', 'pull', '--source', './live-source.mjs', '--out', out],
    ['ingest', path.join(base, 'events.ndjson'), '--format', 'ndjson', '--out', out],
    ['test', '--live', '--out', out],
  ];

  it('the project itself and anything in it', { timeout: 60_000 }, async () => {
    for (const out of ['.', 'out here', path.join('src', 'deeper', 'still')]) {
      for (const argv of writers(out)) await refused(argv, out === '.' ? /--out \. is the project itself/ : /inside the project/);
    }
  });

  it('another git repository', async () => {
    for (const argv of writers(path.join(other, 'new folder'))) await refused(argv, /git repository/);
    await refused(['scan', '--out', other], /git repository/);
  });

  it('a folder with other things in it', async () => {
    const foreign = path.join(base, 'foreign');
    put(foreign, 'notes.txt', 'mine\n');
    put(foreign, 'model.ndjson', 'also mine\n');
    const before = snapshot(foreign);
    for (const argv of writers(foreign)) await refused(argv, /not empty and was not made by lay/);
    expect(snapshot(foreign)).toEqual(before);
  });

  it('a junction or symlink that leads to any of those', async () => {
    const foreign = path.join(base, 'linked foreign');
    put(foreign, 'notes.txt', 'mine\n');
    // [where the link leads, what lay says about the link, what it says about a new folder below it]
    const cases: Array<[string, RegExp, RegExp | undefined]> = [
      [path.join(project, 'src'), /inside the project/, /inside the project/],
      [other, /git repository/, /git repository/],
      // a new folder below a folder of other things is a new folder, so only the link itself is refused
      [foreign, /not empty/, undefined],
      [path.join(base, 'nowhere'), /leads nowhere/, /leads nowhere/],
    ];
    for (const [target, saying, below] of cases) {
      const link = path.join(base, 'junction');
      symlinkSync(target, link, 'junction');
      try {
        await refused(['scan', '--out', link], saying);
        if (below) await refused(['scan', '--out', path.join(link, 'sub')], below);
      } finally {
        unlinkSync(link);
      }
    }
  });

  it('LAY_HOME inside the project, or a default folder that leads into it', async () => {
    vi.stubEnv('LAY_HOME', path.join(project, '.lay'));
    await refused(['scan'], /inside the project/);
    await refused(['ingest', path.join(base, 'events.ndjson'), '--format', 'ndjson'], /inside the project/);
    vi.stubEnv('LAY_HOME', path.join(base, 'home'));
    const dir = defaultOutDir(project);
    mkdirSync(path.dirname(dir), { recursive: true });
    symlinkSync(path.join(project, 'src'), dir, 'junction');
    try {
      await refused(['scan'], /inside the project/);
    } finally {
      unlinkSync(dir);
    }
  });

  it('LAY_HOME inside the project, for kits and the list of projects', async () => {
    const file = path.join(base, 'rules.laykit.json');
    put(base, 'rules.laykit.json', JSON.stringify({ format: 'lay-kit-1', name: 'rules', packs: [{ name: 'rules', type: 'declarative', definition: { name: 'rules' } }] }));
    const before = snapshot(project);
    vi.stubEnv('LAY_HOME', path.join(project, '.lay'));
    const imported = await lay(['kit', 'import', file]);
    expect(imported.code, imported.err).toBe(2);
    expect(imported.err).toContain('does not write into repositories');
    expect((await lay(['kit', 'list'])).code).toBe(0);
    expect((await lay(['kit', 'remove', 'rules'])).code).toBe(2);
    expect((await lay(['projects', '--json', project])).code).toBe(0);
    expect(snapshot(project)).toEqual(before);
  });

  it('a live/ folder that is a junction', async () => {
    const out = path.join(base, 'junction live');
    mkdirSync(out);
    writeFileSync(path.join(out, '.lay-output'), '');
    symlinkSync(path.join(other, 'live'), path.join(out, 'live'), 'junction');
    for (const argv of writers(out)) await refused(argv, /is a link/);
    unlinkSync(path.join(out, 'live'));
  });

  it('a live file or model with a second name elsewhere', { timeout: 60_000 }, async () => {
    const out = path.join(base, 'hard linked');
    const events = path.join(base, 'events.ndjson');
    const ingest = ['ingest', events, '--format', 'ndjson', '--out', out];
    expect((await lay(ingest)).code).toBe(0);
    const recent = path.join(out, 'live', 'recent.ndjson');
    rmSync(recent);
    linkSync(path.join(other, 'victim.txt'), recent);
    await refused(ingest, /more than one hard link/);
    expect(readFileSync(path.join(other, 'victim.txt'), 'utf8')).toBe('not yours\n');
    unlinkSync(recent);

    linkSync(path.join(other, 'victim.txt'), path.join(out, 'model.ndjson'));
    await refused(['scan', '--out', out], /more than one hard link/);
    unlinkSync(path.join(out, 'model.ndjson'));
  });
});

describe('folders lay accepts', () => {
  it('writes into a new or empty folder, and only a folder it created gets a .gitignore', { timeout: 60_000 }, async () => {
    const empty = path.join(base, 'was empty');
    mkdirSync(empty);
    expect((await lay(['scan', '--out', empty])).code).toBe(0);
    expect(existsSync(path.join(empty, '.gitignore'))).toBe(false);
    expect((await lay(['scan', '--out', empty])).code).toBe(0);
    const fresh = path.join(base, 'was not there');
    expect((await lay(['scan', '--out', fresh])).code).toBe(0);
    expect(readFileSync(path.join(fresh, '.gitignore'), 'utf8')).toBe('*\n');
  });

  it('takes a folder an earlier lay wrote, without the marker', { timeout: 60_000 }, async () => {
    const first = path.join(base, 'first');
    expect((await lay(['scan', '--out', first])).code).toBe(0);
    const legacy = path.join(base, 'legacy');
    cpSync(first, legacy, { recursive: true });
    rmSync(path.join(legacy, '.lay-output'));
    const again = await lay(['scan', '--out', legacy]);
    expect(again.code, again.err).toBe(0);
    expect(existsSync(path.join(legacy, '.lay-output'))).toBe(true);
  });
});

describe('programs are looked up outside the project', () => {
  it('a bare name never comes from the current folder or a relative PATH entry', () => {
    const env = { PATH: ['', '.', 'relative'].join(path.delimiter), PATHEXT: '.CMD;.EXE' };
    if (WINDOWS) expect(findProgram('laytool', project, env)).toBeUndefined();
    expect(findProgram('package.json', project, env)).toBeUndefined();
    // outside Windows only a file that may be run is a program
    expect(findProgram('./package.json', project, env)).toBe(WINDOWS ? path.join(project, 'package.json') : undefined);
  });

  it.skipIf(WINDOWS)('a file that may not be run is passed over for a later one on PATH', () => {
    const [first, second] = [path.join(base, 'not runnable'), path.join(base, 'runnable')] as const;
    for (const [dir, mode] of [[first, 0o644], [second, 0o755]] as const) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'laytool'), '#!/bin/sh\n', { mode });
    }
    const env = { PATH: [first, second].join(path.delimiter) };
    expect(findProgram('laytool', project, env)).toBe(path.join(second, 'laytool'));
    expect(findProgram(path.join(first, 'laytool'), project, env)).toBeUndefined();
  });

  it('serve --open starts the browser with an absolute program from outside the project', () => {
    const { file, options } = browserCommand('http://127.0.0.1:4777');
    if (file) expect(path.isAbsolute(file)).toBe(true);
    expect(path.isAbsolute(options.cwd)).toBe(true);
    expect(path.relative(project, options.cwd).startsWith('..') || path.isAbsolute(path.relative(project, options.cwd))).toBe(true);
  });
});
