/** Live traffic as the app mounts it: the server, `lay serve`, `lay live` / `lay ingest` and the model loader. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type CliIO, liveDeps, main, runServe } from '../src/cli.js';
import { SystemGraph } from '../src/live/graph.js';
import { DEFAULT_TWENTY_MAPPINGS } from '../src/live/sources/twenty-mappings.js';
import { createLiveHandler } from '../src/live/http.js';
import { openLiveStore } from '../src/live/store.js';
import { startServer } from '../src/server/index.js';
import { defaultOutDir } from '../src/store/outdir.js';
import { RUNTIME_ID } from '../src/system/packs/twenty/index.js';
import { loadProject, scanSystem } from '../src/system/project.js';
import { lightModel } from '../src/system/testing.js';
import { KEY, startMockTwenty } from './fixtures/live-twenty/mock-server.js';

const DEMO = fileURLToPath(new URL('../examples/system-demo', import.meta.url));

let root: string;
beforeEach(async () => {
  // Deliberately os.tmpdir(): on some Windows machines it is an 8.3 short path, which Node 24 cannot watch as is.
  root = await mkdtemp(path.join(os.tmpdir(), 'lay live wiring '));
  await mkdir(path.join(root, 'src'), { recursive: true });
  await writeFile(path.join(root, 'package.json'), '{"name":"wired","type":"module"}');
  await writeFile(path.join(root, 'src', 'a.ts'), "export async function ping(): Promise<void> {\n  await fetch('https://api.stripe.com/v1/charges');\n}\n");
  for (const name of ['LAY_TOKEN', 'LAY_URL']) vi.stubEnv(name, '');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

function cliIo(extra: Partial<CliIO> = {}): CliIO & { out: string; err: string } {
  const sink = { out: '', err: '', cwd: root, stdout: (t: string) => void (sink.out += t), stderr: (t: string) => void (sink.err += t), ...extra };
  return sink;
}

/** fetch() will not send a chosen Host header. */
function call(port: number, route: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: route, method: body === undefined ? 'GET' : 'POST', headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

const event = () => ({
  ts: new Date().toISOString(),
  source: { collector: 'node', service: 'wired', runtime: 'server' },
  kind: 'http-out',
  host: 'api.stripe.com',
  method: 'GET',
  path: '/v1/charges',
  status: 200,
});
const envelope = () => JSON.stringify({ v: 1, events: [event()] });
const JSON_TYPE = { 'content-type': 'application/json' };

describe('the live handler in the workbench server', () => {
  it('answers live routes under its own checks and leaves the workbench checks as they were', async () => {
    const store = await openLiveStore({ dir: path.join(root, 'live') });
    const live = createLiveHandler({ store, getSystem: async () => undefined, listener: { host: '127.0.0.1', port: 0, ingestOnly: false } });
    const server = await startServer({ port: 0, root, uiDir: root, getIndex: () => undefined, live, log: () => undefined });
    try {
      expect((await call(server.port, '/api/live/recent')).status).toBe(200);
      expect((await call(server.port, '/api/live/recent', { host: 'evil.example' })).status).toBe(403);
      expect((await call(server.port, '/api/system', { host: 'evil.example' })).status).toBe(403);
      // 10.0.2.2 is how an Android emulator reaches the computer: the workbench refuses it, ingest does not.
      const host = `10.0.2.2:${server.port}`;
      expect((await call(server.port, '/api/system', { host })).status).toBe(403);
      const taken = await call(server.port, '/api/live/ingest', { ...JSON_TYPE, host }, envelope());
      expect(JSON.parse(taken.body)).toMatchObject({ accepted: 1 });
      expect((await call(server.port, '/api/live/ingest', { ...JSON_TYPE, origin: 'https://evil.example' }, envelope())).status).toBe(403);
      expect((await call(server.port, '/api/live/nothing')).status).toBe(404);
      expect((await call(server.port, '/api/live/nothing', { host: 'evil.example' })).status).toBe(403);
    } finally {
      await live.close();
      await server.close();
      await store.close();
    }
  });
});

describe('lay serve', () => {
  it('takes traffic on its own port, shows it, and saves it when it stops', async () => {
    const outDir = defaultOutDir(root);
    const session = await runServe({ root, outDir, port: 0, watch: true, debounceMs: 30, uiDir: root, log: () => undefined });
    const port = Number(new URL(session.url).port);
    try {
      await session.ready;
      expect((await session.system())?.nodes.length).toBeGreaterThan(0);
      const taken = await call(port, '/api/live/ingest', JSON_TYPE, envelope());
      expect(JSON.parse(taken.body)).toMatchObject({ accepted: 1 });
      const overlay = JSON.parse((await call(port, '/api/live/overlay')).body) as { totals: { observations: number } };
      expect(overlay.totals.observations).toBe(1);
      // the watcher still reports files under the root as the caller spelled it
      const before = session.model();
      await writeFile(path.join(root, 'src', 'b.ts'), 'export const b = 1;\n');
      await vi.waitFor(() => expect(session.model()).not.toBe(before), { timeout: 30_000, interval: 50 });
      expect(JSON.stringify(session.model()?.entities)).toContain('src/b.ts');
    } finally {
      await session.stop();
    }
    const files = readdirSync(path.join(outDir, 'live'));
    const saved = files.filter((f) => f.endsWith('.ndjson')).map((f) => readFileSync(path.join(outDir, 'live', f), 'utf8'));
    expect(saved.join('')).toContain('api.stripe.com');
    await expect(call(port, '/api/live/recent')).rejects.toThrow();
  });
});

describe('lay live and lay ingest', () => {
  it('are dispatched, with usage in the help', async () => {
    const help = cliIo();
    expect(await main(['help'], help)).toBe(0);
    expect(help.out).toContain('lay live [dir]');
    expect(help.out).toContain('lay ingest <file>');
    const usage = cliIo();
    expect(await main(['live', '--help'], usage)).toBe(0);
    expect(usage.out).toContain('lay live pull');
    const env = cliIo();
    expect(await main(['live', 'env', '--shell', 'bash'], env)).toBe(0);
    expect(env.out).toContain("export LAY_URL='http://127.0.0.1:4777'");

    await writeFile(path.join(root, 'traffic.ndjson'), JSON.stringify(event()) + '\n');
    const ingest = cliIo();
    expect(await main(['ingest', 'traffic.ndjson', '--format', 'ndjson'], ingest)).toBe(0);
    expect(ingest.out).toBe('ingest: 1 lines, 1 accepted, 0 already known, 0 rejected\n');
    expect(existsSync(path.join(defaultOutDir(root), 'live'))).toBe(true);
    expect(existsSync(path.join(root, '.lay'))).toBe(false);
    const bad = cliIo();
    expect(await main(['ingest', 'traffic.ndjson'], bad)).toBe(2);
  });

  it('give a source its environment, options, state between runs, the model and a signal', async () => {
    await writeFile(path.join(root, 'lay.config.json'), JSON.stringify({ live: { sources: [{ use: './probe.mjs', options: { flavour: 'mint' } }] } }));
    await writeFile(
      path.join(root, 'probe.mjs'),
      `export default { name: 'probe', description: 'x', async pull(ctx, window) {
         const runs = Number(ctx.getState('runs') ?? 0) + 1;
         ctx.setState('runs', String(runs));
         const system = await ctx.getSystem();
         ctx.log(JSON.stringify({ runs, flavour: ctx.options.flavour, env: ctx.env('PROBE_VALUE'), nodes: system.nodes.length > 0, signal: ctx.signal instanceof AbortSignal }));
         return [];
       } };\n`,
    );
    vi.stubEnv('PROBE_VALUE', 'here');
    for (const runs of [1, 2]) {
      const io = cliIo();
      expect(await main(['live', 'pull', '--source', './probe.mjs', '--local-packs'], io)).toBe(0);
      expect(io.out).toBe('./probe.mjs: 0 accepted, 0 rejected\n');
      expect(io.err).toContain(JSON.stringify({ runs, flavour: 'mint', env: 'here', nodes: true, signal: true }));
    }
  });

  it('pull once from a Twenty server', async () => {
    const mock = await startMockTwenty({
      jobHeartbeats: {
        fields: ['functionName', 'lastStatus', 'lastRunAt', 'lastDurationMs'],
        rows: [{ id: 'r1', functionName: 'nightly-sweep', lastStatus: 'OK', lastRunAt: new Date(Date.now() - 60_000).toISOString(), lastDurationMs: 5 }],
      },
    });
    // never the real one: the adapter also reads TWENTY_API_URL / TWENTY_API_KEY
    vi.stubEnv('TWENTY_API_URL', '');
    vi.stubEnv('TWENTY_API_KEY', '');
    vi.stubEnv('LAY_TWENTY_URL', mock.url);
    vi.stubEnv('LAY_TWENTY_KEY', KEY);
    try {
      await writeFile(path.join(root, 'lay.config.json'), JSON.stringify({ live: { twenty: { replaceDefaults: true, objects: [DEFAULT_TWENTY_MAPPINGS[0]] } } }));
      const io = cliIo();
      expect(await main(['live', 'pull', '--source', 'twenty'], io)).toBe(0);
      expect(io.out).toBe('twenty: 1 accepted, 0 rejected\n');
      expect(io.out + io.err).not.toContain(KEY);
    } finally {
      await mock.close();
    }
  });

  it('share one System model per process', async () => {
    const deps = liveDeps(cliIo());
    const [first, second] = await Promise.all([deps.loadSystem(root, {}), deps.loadSystem(root, {})]);
    expect(second).toBe(first);
    expect(await deps.loadSystem(root, {})).toBe(first);
  });

  it('use the workbench model once the workbench runs', async () => {
    const io = cliIo({ uiDir: root });
    const deps = liveDeps(io);
    const store = await openLiveStore({ dir: path.join(defaultOutDir(root), 'live') });
    const handler = createLiveHandler({ store, getSystem: async () => undefined, listener: { host: '127.0.0.1', port: 0, ingestOnly: false } });
    const workbench = await deps.serveWorkbench!({ root, outDir: defaultOutDir(root), handler });
    try {
      const port = Number(new URL(workbench.url).port);
      const served = JSON.parse((await call(port, '/api/system')).body) as { generatedAt?: string };
      const loaded = await deps.loadSystem(root, {});
      expect(loaded).toBe(await deps.loadSystem(root, {}));
      // the same scan the workbench serves, not a second one
      expect(served.generatedAt).toBe(loaded?.generatedAt);
      expect(io.err.match(/^analyzing /gm)?.length ?? 0).toBeLessThanOrEqual(1);
    } finally {
      await handler.close();
      await workbench.close();
      await store.close();
    }
  });
});

describe('the Twenty adapter reporter', () => {
  const resolve = async (dir: string) => {
    const project = loadProject({ root: dir });
    const system = await scanSystem(project, await lightModel(dir));
    return { system, hit: new SystemGraph(system, project.config.live as never).resolveReporter('twenty') };
  };

  it('is the runtime node the twenty pack emits', async () => {
    const { system, hit } = await resolve(DEMO);
    expect(system.nodes.some((n) => n.id === RUNTIME_ID)).toBe(true);
    expect(hit).toEqual({ id: RUNTIME_ID });
  });

  it('stays that node beside a compose project and service of the same name', async () => {
    await writeFile(path.join(root, 'package.json'), '{"name":"crm","dependencies":{"twenty-sdk":"1.0.0"}}');
    await writeFile(path.join(root, 'docker-compose.yml'), 'name: twenty\nservices:\n  twenty:\n    image: twentycrm/twenty:latest\n');
    const { system, hit } = await resolve(root);
    const namesakes = system.nodes.filter((n) => n.name.toLowerCase() === 'twenty');
    expect(namesakes.length).toBeGreaterThan(1);
    expect(hit).toEqual({ id: RUNTIME_ID });
  });
});
