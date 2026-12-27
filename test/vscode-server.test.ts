import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LayServers, type ServeChild, type Spawn, openAsked, servingUrl } from '../vscode/src/server.js';

const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const LINE = 'lay 0.3.0 · serving shop at http://127.0.0.1:4778 · watching for changes\n';

function fakeChild() {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const handlers: Record<string, (value: never) => void> = {};
  const child = {
    stdin: { end: vi.fn() },
    stdout,
    stderr,
    kill: vi.fn(),
    on: (event: string, cb: (value: never) => void) => void (handlers[event] = cb),
  };
  return {
    child: child as typeof child & ServeChild,
    out: (text: string) => void stdout.write(text),
    err: (text: string) => void stderr.write(text),
    close: (code: number | null) => handlers.close!(code as never),
    fail: (error: Error) => handlers.error!(error as never),
  };
}

let base: string;
let storage: string;
let children: ReturnType<typeof fakeChild>[];
let calls: { command: string; args: string[]; options: Parameters<Spawn>[2] }[];
let stops: [string, string][];
let lines: string[];

const servers = (spawnWith?: Spawn) =>
  new LayServers({
    execPath: 'C:/VS Code/Code.exe',
    cli: 'ext/lay/dist/cli.js',
    cwd: storage,
    env: { KEEP: 'me' },
    spawn:
      spawnWith ??
      ((command, args, options) => {
        calls.push({ command, args, options });
        children.push(fakeChild());
        return children.at(-1)!.child;
      }),
    onLine: (_folder, line) => lines.push(line),
    onStop: (folder, reason) => stops.push([folder, reason]),
  });

beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'lay-vscode-'));
  storage = path.join(base, 'global', 'storage');
  children = [];
  calls = [];
  stops = [];
  lines = [];
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(base, { recursive: true, force: true });
});

describe('openAsked', () => {
  it('reads which file the page wants open, and nothing else', () => {
    expect(openAsked('open in the editor: {"file":"src/ünï a.ts","line":3,"col":5}')).toEqual({ file: 'src/ünï a.ts', line: 3, col: 5 });
    expect(openAsked('open in the editor: {"file":"a.ts"}')).toEqual({ file: 'a.ts' });
    expect(openAsked('open in the editor: {"file":')).toBeUndefined();
    expect(openAsked('scanning open in the editor: {"file":"a.ts"}')).toBeUndefined();
    expect(openAsked(LINE.trim())).toBeUndefined();
  });
});

describe('LayServers', () => {
  it('starts the bundled lay on VS Code’s Node, in a folder it creates, with no shell', async () => {
    const url = servers().url('/w/shop');
    children[0]!.out(LINE);
    await expect(url).resolves.toBe('http://127.0.0.1:4778');
    expect(calls[0]).toMatchObject({ command: 'C:/VS Code/Code.exe', args: ['ext/lay/dist/cli.js', 'serve', '/w/shop', '--watch'] });
    expect(calls[0]!.options.env).toMatchObject({ KEEP: 'me', ELECTRON_RUN_AS_NODE: '1', LAY_EXIT_WITH_PARENT: '1', LAY_NO_RESPAWN: '1', UV_THREADPOOL_SIZE: '16' });
    expect(calls[0]!.options).toMatchObject({ cwd: storage, stdio: 'pipe', windowsHide: true });
    expect(calls[0]!.options).not.toHaveProperty('shell');
    expect(existsSync(storage)).toBe(true);
  });

  it('reads the URL from the ready line, whatever the folder is called', () => {
    expect(servingUrl('lay 0.3.0 · serving shop at home at http://127.0.0.1:4778 · watching for changes')).toBe('http://127.0.0.1:4778');
    expect(servingUrl('scanning /w/serving at http://example.com')).toBeUndefined();
  });

  it('reads a ready line that arrives in two pieces, and passes lines on whole', async () => {
    const url = servers().url('/w/shop');
    children[0]!.out('scanning\nlay 0.3.0 · serving shop at http://127.0');
    children[0]!.out('.0.1:4779\n');
    await expect(url).resolves.toBe('http://127.0.0.1:4779');
    expect(lines).toEqual(['scanning', 'lay 0.3.0 · serving shop at http://127.0.0.1:4779']);
  });

  it('starts once per folder', async () => {
    const s = servers();
    const first = s.url('/w/shop');
    const second = s.url('/w/shop');
    void s.url('/w/other').catch(() => {});
    children[0]!.out(LINE);
    await expect(first).resolves.toBe(await second);
    expect(calls).toHaveLength(2);
  });

  it('says why lay stopped, and starts again when asked again', async () => {
    const s = servers();
    const url = s.url('/w/shop');
    children[0]!.err('lay: not a folder: /w/shop\n');
    await new Promise((resolve) => setImmediate(resolve));
    children[0]!.close(1);
    await expect(url).rejects.toThrow('not a folder');
    expect(stops).toEqual([['/w/shop', 'lay: not a folder: /w/shop']]);
    void s.url('/w/shop').catch(() => {});
    expect(calls).toHaveLength(2);
  });

  it('remembers why a folder’s lay stopped until it is started again, so nothing restarts it unasked', async () => {
    const s = servers();
    expect(s.stopped('/w/shop')).toBeUndefined();
    const url = s.url('/w/shop');
    children[0]!.close(134);
    await expect(url).rejects.toThrow();
    expect(s.stopped('/w/shop')).toBe('lay stopped (exit code 134)');
    void s.url('/w/shop').catch(() => {});
    expect(s.stopped('/w/shop')).toBeUndefined();
  });

  it('gives the error lines as the reason, not the progress lay writes beside them', async () => {
    const s = servers();
    const quiet = s.url('/w/a');
    children[0]!.err('  extracted facts in 49 ms\n[04:59:24] r1 · 1 file changed · 0 errors\n');
    await new Promise((resolve) => setImmediate(resolve));
    children[0]!.close(1);
    await expect(quiet).rejects.toThrow(/^lay stopped \(exit code 1\)$/);
    const broken = s.url('/w/b');
    children[1]!.err('  analysis done in 9 ms\nTypeError: boom\n    at run (cli.js:1:1)\n');
    await new Promise((resolve) => setImmediate(resolve));
    children[1]!.close(1);
    await expect(broken).rejects.toThrow(/^TypeError: boom$/);
  });

  it('names the exit code when lay said nothing, and the error when it could not start', async () => {
    const s = servers();
    const quiet = s.url('/w/a');
    children[0]!.close(3);
    await expect(quiet).rejects.toThrow('lay stopped (exit code 3)');
    const missing = s.url('/w/b');
    children[1]!.fail(new Error('spawn Code.exe ENOENT'));
    await expect(missing).rejects.toThrow('ENOENT');
  });

  it('says what to do when the project is too big for VS Code’s Node', async () => {
    const url = servers().url('/w/shop');
    children[0]!.err('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n');
    for (let i = 0; i < 40; i++) children[0]!.err(` ${i}: 00007FF6 node::OOMErrorHandler\n`);
    await new Promise((resolve) => setImmediate(resolve));
    children[0]!.close(134);
    await expect(url).rejects.toThrow('This project is too big for VS Code’s Node. Run it with: npm install -g @shadowskeep/lay');
  });

  it('gives the same advice when lay itself stops the read for memory', async () => {
    const url = servers().url('/w/shop');
    children[0]!.err('lay: lay stopped reading the code because it used more than the 16000 MB it may use. Narrow what is scanned with "include" or "exclude" in lay.config.json, or raise the ceiling with the LAY_MAX_MEMORY_MB setting.\n');
    await new Promise((resolve) => setImmediate(resolve));
    children[0]!.close(1);
    const error: Error = await url.then(() => new Error('served'), (e: Error) => e);
    expect(error.message).toContain('This project is too big for VS Code’s Node');
    expect(error.message).toContain('lay.config.json.');
    expect(error.message).not.toContain('LAY_MAX_MEMORY_MB');
  });

  it('dispose ends stdin during a start and kills only what is still there after 5 s', async () => {
    vi.useFakeTimers();
    const s = servers();
    const slow = s.url('/w/slow');
    const quick = s.url('/w/quick');
    slow.catch(() => {});
    quick.catch(() => {});
    const done = s.dispose();
    expect(children[0]!.child.stdin.end).toHaveBeenCalled();
    children[1]!.close(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(children[0]!.child.kill).toHaveBeenCalled();
    expect(children[1]!.child.kill).not.toHaveBeenCalled();
    children[0]!.close(null);
    await done;
    expect(stops).toEqual([]);
    await expect(s.url('/w/after')).rejects.toThrow();
    expect(calls).toHaveLength(2);
  });

  it('restart stops the running one first and reports no failure', async () => {
    const s = servers();
    const first = s.url('/w/shop');
    children[0]!.out(LINE);
    await first;
    const second = s.restart('/w/shop');
    expect(children[0]!.child.stdin.end).toHaveBeenCalled();
    children[0]!.close(0);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    children[1]!.out(LINE.replace('4778', '4780'));
    await expect(second).resolves.toBe('http://127.0.0.1:4780');
    expect(stops).toEqual([]);
  });

  it('starts nothing new for a folder until the lay being stopped there has gone', async () => {
    const s = servers();
    const first = s.url('/w/shop');
    children[0]!.out(LINE);
    await first;
    const restarted = s.restart('/w/shop');
    const asked = s.url('/w/shop'); // the view asks again while the old one is still closing
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls).toHaveLength(1);
    children[0]!.close(0);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    children[1]!.out(LINE.replace('4778', '4780'));
    await expect(restarted).resolves.toBe('http://127.0.0.1:4780');
    await expect(asked).resolves.toBe('http://127.0.0.1:4780');
    expect(calls).toHaveLength(2);
  });

  it.skipIf(!existsSync(CLI))('serves a folder with spaces and accents, and leaves no process behind', async () => {
    const folder = path.join(base, 'lay vs ünï');
    mkdirSync(folder);
    writeFileSync(path.join(folder, 'a.ts'), 'export const a = 1;\n');
    let child: ReturnType<typeof spawn> | undefined;
    const real = new LayServers({
      execPath: process.execPath,
      cli: CLI,
      cwd: storage,
      env: process.env,
      spawn: (command, args, options) => (child = spawn(command, args, options)) as unknown as ServeChild,
      onLine: (_folder, line) => lines.push(line),
      onStop: (f, reason) => stops.push([f, reason]),
    });
    const url = await real.url(folder);
    expect((await fetch(`${url}/api/meta`)).status).toBe(200);
    const asked = await fetch(`${url}/api/open`, { method: 'POST', headers: { Origin: url }, body: JSON.stringify({ file: 'a.ts', line: 1, col: 14 }) });
    expect(asked.status).toBe(200);
    await vi.waitFor(() => expect(lines.map(openAsked).filter(Boolean)).toEqual([{ file: 'a.ts', line: 1, col: 14 }]));
    await real.dispose();
    expect(child!.exitCode).toBe(0);
    expect(stops).toEqual([]);
  }, 60_000);
});
