import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIVE_USAGE, parseListen, preloadPath, runIngest, runLive, runLiveTest } from '../src/live/cli.js';
import { defaultOutDir } from '../src/store/outdir.js';
import type { LiveCliDeps, LiveCliIO } from '../src/live/types.js';
import type { SystemModel } from '../src/system/types.js';

const system = JSON.parse(readFileSync(new URL('./fixtures/live/system.json', import.meta.url), 'utf8')) as SystemModel;
const events = (JSON.parse(readFileSync(new URL('./fixtures/live/observations.json', import.meta.url), 'utf8')) as { events: object[] }).events;
const NOW = new Date('2026-12-12T12:00:00.000Z');
const deps: LiveCliDeps = { loadSystem: async () => system, now: () => NOW };

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'lay live cli '));
  for (const name of ['LAY_TOKEN', 'LAY_URL', 'NODE_OPTIONS']) vi.stubEnv(name, '');
  vi.stubEnv('LAY_DISABLE', '1');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

function io(extra: Partial<LiveCliIO> = {}): LiveCliIO & { out: string; err: string } {
  const sink = {
    out: '',
    err: '',
    cwd: root,
    stdout: (t: string) => void (sink.out += t),
    stderr: (t: string) => void (sink.err += t),
    ...extra,
  };
  return sink;
}
const ndjson = (list: object[]) => list.map((e) => JSON.stringify(e)).join('\n') + '\n';

describe('lay ingest and lay test --live', () => {
  it('imports once, then judges the assertions with the right exit code', async () => {
    const file = path.join(root, 'traffic.ndjson');
    await writeFile(file, ndjson(events));
    const first = io();
    expect(await runIngest(['traffic.ndjson', '--format', 'ndjson'], first, deps)).toBe(0);
    expect(first.out).toBe('ingest: 6 lines, 6 accepted, 0 already known, 0 rejected\n');
    const again = io();
    await runIngest(['traffic.ndjson', '--format', 'ndjson'], again, deps);
    expect(again.out).toContain('0 lines, 0 accepted');
    await appendFile(file, ndjson([events[0]!]) + 'not json\n');
    const grown = io();
    await runIngest(['traffic.ndjson', '--format', 'ndjson'], grown, deps);
    expect(grown.out).toContain('2 lines, 1 accepted, 0 already known, 1 rejected');

    const json = io();
    expect(await runLiveTest(['--live', '--json'], json, deps)).toBe(0);
    expect(JSON.parse(json.out)).toMatchObject({ ok: true, failed: 0 });
    expect(await runLiveTest(['--live', '--require-observable'], io(), deps)).toBe(1);
    const text = io();
    expect(await runLiveTest(['.', '--since', '2026-12-12T11:00:00Z', '--all'], text, deps)).toBe(0);
    expect(text.out).toContain('lay.ts');
  });

  it('accepts envelope lines and honours --out, which must be outside the project', async () => {
    await writeFile(path.join(root, 'e.ndjson'), JSON.stringify({ v: 1, events }) + '\n');
    const inside = io();
    expect(await runIngest(['e.ndjson', '--format', 'ndjson', '--out', 'elsewhere'], inside, deps)).toBe(2);
    expect(inside.err.trim().split('\n')).toHaveLength(1);
    expect(inside.err).toContain('inside the project');
    expect(existsSync(path.join(root, 'elsewhere'))).toBe(false);

    const elsewhere = `${root} out`;
    try {
      const sink = io();
      expect(await runIngest(['e.ndjson', '--format', 'ndjson', '--out', elsewhere], sink, deps)).toBe(0);
      expect(sink.out).toContain('6 accepted');
      expect(await readdir(path.join(elsewhere, 'live'))).toContain('2026-12-12.ndjson');
    } finally {
      await rm(elsewhere, { recursive: true, force: true, maxRetries: 5 });
    }
    expect(existsSync(path.join(root, '.lay'))).toBe(false);
  });

  it('still imports without a System model', async () => {
    await writeFile(path.join(root, 'e.ndjson'), ndjson(events));
    const sink = io();
    const broken: LiveCliDeps = { ...deps, loadSystem: async () => Promise.reject(new Error('scan failed')) };
    expect(await runIngest(['e.ndjson', '--format', 'ndjson'], sink, broken)).toBe(0);
    expect(sink.err).toContain('scan failed');
    expect(await runLiveTest([], io(), broken)).toBe(2);
  });

  it('returns 2 for usage and setup errors', async () => {
    for (const [run, argv] of [
      [runIngest, []],
      [runIngest, ['missing.log', '--format', 'nginx']],
      [runIngest, ['x', '--format', 'csv']],
      [runLiveTest, ['--window', '2y']],
      [runLiveTest, ['--since', 'yesterday']],
      [runLiveTest, ['--bogus']],
      [runLive, ['run']],
      [runLive, ['pull']],
      [runLive, ['env', '--shell', 'fish']],
      [runLive, ['--listen', 'host:port:x']],
    ] as const) {
      const sink = io();
      expect(await run([...argv], sink, deps), argv.join(' ')).toBe(2);
      expect(sink.err).toContain('lay: ');
    }
    const help = io();
    expect(await runLive(['--help'], help, deps)).toBe(0);
    expect(help.out).toBe(LIVE_USAGE);
  });
});

describe('lay live', () => {
  it('parses listen addresses', () => {
    expect(parseListen('4778')).toEqual({ host: '127.0.0.1', port: 4778 });
    expect(parseListen('0.0.0.0:9')).toEqual({ host: '0.0.0.0', port: 9 });
    expect(parseListen('[::1]:80')).toEqual({ host: '::1', port: 80 });
    expect(parseListen(':80')).toEqual({ host: '127.0.0.1', port: 80 });
    expect(parseListen('localhost')).toEqual({ host: 'localhost', port: 4777 });
    expect(parseListen('my-server:80')).toEqual({ host: 'my-server', port: 80 });
    expect(() => parseListen('a:999999')).toThrow();
    // a word alone is a slip, not a computer that asks for a token
    expect(() => parseListen('abc')).toThrow('invalid --listen "abc"');
  });

  it('refuses a non-loopback listener without a token', async () => {
    const sink = io();
    expect(await runLive(['--listen', '0.0.0.0:0'], sink, deps)).toBe(2);
    expect(sink.err).toContain('needs a token');
  });

  it('listens, stores what is posted and stops on the signal', async () => {
    const stop = new AbortController();
    const sink = io({ signal: stop.signal });
    const running = runLive(['--listen', '127.0.0.1:0'], sink, { ...deps, now: () => new Date() });
    await vi.waitFor(() => expect(sink.out).toContain('listening on'), { timeout: 10_000 });
    const url = /listening on (\S+)/.exec(sink.out)![1]!;
    expect(sink.out).toContain(`LAY_URL=${url}`);
    const reply = await fetch(`${url}/api/live/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ v: 1, events: [{ ...events[0], ts: new Date().toISOString() }] }),
    });
    expect(await reply.json()).toMatchObject({ accepted: 1 });
    stop.abort();
    expect(await running).toBe(0);
    expect((await readdir(path.join(defaultOutDir(root), 'live'))).some((n) => n.endsWith('.ndjson'))).toBe(true);
    expect(existsSync(path.join(root, '.lay'))).toBe(false);
    await expect(fetch(`${url}/api/live/recent`)).rejects.toThrow();
  });

  it('mounts the handler in the workbench when there is one', async () => {
    const stop = new AbortController();
    const sink = io({ signal: stop.signal });
    let closed = false;
    const running = runLive([], sink, {
      ...deps,
      serveWorkbench: async () => ({ url: 'http://127.0.0.1:4779', close: async () => void (closed = true) }),
    });
    await vi.waitFor(() => expect(sink.out).toContain('workbench at http://127.0.0.1:4779'), { timeout: 10_000 });
    expect(sink.out).toContain('LAY_URL=http://127.0.0.1:4779');
    stop.abort();
    expect(await running).toBe(0);
    expect(closed).toBe(true);
  });

  it('reports a source it cannot load and keeps running', async () => {
    const stop = new AbortController();
    const sink = io({ signal: stop.signal });
    await writeFile(path.join(root, 'broken.mjs'), 'export const nothing = 1;\n');
    const running = runLive(['--listen', '127.0.0.1:0', '--source', './broken.mjs', '--local-packs'], sink, deps);
    await vi.waitFor(() => expect(sink.err).toContain('is unavailable'), { timeout: 10_000 });
    stop.abort();
    expect(await running).toBe(0);
  });

  it('a --source that does not exist is refused, with the ones that do', async () => {
    for (const args of [['--source', 'twentyy'], ['pull', '--source', 'twentyy']]) {
      const sink = io();
      expect(await runLive(args, sink, deps)).toBe(2);
      expect(sink.err).toBe('lay: there is no source "twentyy" (ingest, otlp, logfile, proxy, twenty, or the path of a module)\n');
    }
  });

  it('pulls a local source module once', async () => {
    await writeFile(
      path.join(root, 'mine.mjs'),
      `export default { name: 'mine', description: 'x', async pull(ctx, window) {
         ctx.claim({ collector: 'mine', service: 'api', sees: ['http-out'], completeness: 'lower-bound', from: window.from, to: window.to });
         return [{ ts: '2026-12-12T11:00:00.000Z', source: { collector: 'mine', service: 'api' }, kind: 'http-out', host: 'api.stripe.com', path: '/v1/x', status: 200 }];
       } };\n`,
    );
    // a module file is code from the project: not without --local-packs
    const refused = io();
    expect(await runLive(['pull', '--source', './mine.mjs'], refused, deps)).toBe(2);
    expect(refused.err).toContain('--local-packs');
    expect(refused.err).toContain('./mine.mjs');
    expect(refused.out).toBe('');
    const sink = io();
    expect(await runLive(['pull', '--source', './mine.mjs', '--local-packs'], sink, deps)).toBe(0);
    expect(sink.out).toBe('./mine.mjs: 1 accepted, 0 rejected\n');
  });

  it('prints shell lines that append the preload', async () => {
    const bash = io();
    expect(await runLive(['env', '--shell', 'bash'], bash, deps)).toBe(0);
    expect(bash.out).toMatch(/^export NODE_OPTIONS="\$\{NODE_OPTIONS:\+\$NODE_OPTIONS \}--require \\".*\/register\.cjs\\""\nexport LAY_URL='http:\/\/127\.0\.0\.1:4777'\n$/);
    const powershell = io();
    await runLive(['env', '--shell', 'powershell', '--listen', '0.0.0.0:5000'], powershell, deps);
    expect(powershell.out).toContain('$env:NODE_OPTIONS = "$env:NODE_OPTIONS --require `"');
    expect(powershell.out).toContain("$env:LAY_URL = 'http://127.0.0.1:5000'");
    const cmd = io();
    await runLive(['env', '--shell', 'cmd'], cmd, deps);
    expect(cmd.out).toMatch(/^set "NODE_OPTIONS=--require ".*register\.cjs""\nset "LAY_URL=http:\/\/127\.0\.0\.1:4777"\n$/);
  });

  it("takes the project's own lay-map only when asked, and then the CommonJS file beside its shim", async () => {
    const pkg = path.join(root, 'node_modules', 'lay-map');
    await mkdir(path.join(pkg, 'runtime'), { recursive: true });
    await writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name: 'lay-map', exports: { './register': './runtime/register.mjs' } }));
    await writeFile(path.join(pkg, 'runtime', 'register.mjs'), '');
    await writeFile(path.join(pkg, 'runtime', 'register.cjs'), '');
    expect(realpathSync.native(preloadPath(root, true))).toBe(realpathSync.native(path.join(pkg, 'runtime', 'register.cjs')));
    const notes: string[] = [];
    expect(preloadPath(root, false, (line) => notes.push(line)).replace(/\\/g, '/')).toMatch(/packages\/lay-map\/runtime\/register\.cjs$/);
    expect(notes).toEqual([expect.stringContaining('--local-packs')]);
  });

  it('runs a command with the preload appended and passes its exit code on', async () => {
    vi.stubEnv('NODE_OPTIONS', '--no-deprecation');
    const out = path.join(root, 'env.json');
    const script = `require('fs').writeFileSync(process.argv[1], JSON.stringify([process.env.NODE_OPTIONS, process.env.LAY_URL, process.argv[2]])); process.exit(3)`;
    expect(await runLive(['run', '--', process.execPath, '-e', script, out, 'a b & "c"'], io(), deps)).toBe(3);
    const [options, url, argument] = JSON.parse(await readFile(out, 'utf8')) as string[];
    expect(options).toMatch(/^--no-deprecation --require ".*register\.cjs"$/);
    expect(url).toBe('http://127.0.0.1:4777');
    expect(argument).toBe('a b & "c"');
  });

  it.runIf(process.platform === 'win32')('passes arguments through .cmd scripts unharmed', async () => {
    const out = path.join(root, 'args.json');
    await mkdir(path.join(root, 'bin dir'), { recursive: true });
    await writeFile(path.join(root, 'bin dir', 'echo.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync(process.argv[2], JSON.stringify(process.argv.slice(3)));\n`);
    await writeFile(path.join(root, 'bin dir', 'tool.cmd'), `@"${process.execPath}" "%~dp0echo.mjs" %*\r\n`);
    const args = ['plain', 'two words', 'a&b', '100%', 'x^y', '(z)', 'q"uote'];
    expect(await runLive(['run', '--', path.join('bin dir', 'tool'), out, ...args], io(), deps)).toBe(0);
    expect(JSON.parse(await readFile(out, 'utf8'))).toEqual(args);
  });
});

describe('the CI flow without a collector', () => {
  it('run with LAY_FILE, ingest it, test the window', async () => {
    const server = createServer((req, res) => res.writeHead(201).end('ok'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const file = path.join(root, 'traffic.ndjson');
      vi.stubEnv('LAY_DISABLE', '');
      vi.stubEnv('LAY_FILE', file);
      vi.stubEnv('LAY_SERVICE', 'web');
      await writeFile(path.join(root, 'lay.config.json'), JSON.stringify({ live: { hosts: { '127.0.0.1': 'compose:service:api' } } }));
      const script = `require('http').request({ host: '127.0.0.1', port: ${port}, method: 'POST', path: '/orders?k=hunter2', agent: false }, (r) => r.resume()).end()`;
      const live = { ...deps, now: () => new Date() };
      const start = new Date(Date.now() - 1000).toISOString();
      expect(await runLive(['run', '--', process.execPath, '-e', script], io(), live)).toBe(0);
      const end = new Date(Date.now() + 1000).toISOString();

      expect(await readFile(file, 'utf8')).not.toContain('hunter2');
      const ingested = io();
      expect(await runIngest([file, '--format', 'ndjson'], ingested, live), ingested.err).toBe(0);
      expect(ingested.out).toContain('1 accepted');
      const report = io();
      expect(await runLiveTest(['--window', `${start}..${end}`, '--json'], report, live), report.out + report.err).toBe(0);
      const { files } = JSON.parse(report.out) as { files: Array<{ assertions: Array<{ linkId?: string; status: string }> }> };
      const assertions = files.flatMap((f) => f.assertions);
      expect(assertions.find((a) => a.linkId?.endsWith('|compose:service:web|http:endpoint:api:POST /orders'))?.status).toBe('pass');
    } finally {
      server.close();
    }
  }, 30_000);
});
