import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runIngest } from '../src/live/cli.js';
import * as live from '../src/live/index.js';
import type { LiveCliDeps } from '../src/live/types.js';
import type { SystemModel } from '../src/system/types.js';

const system = { version: 1, generatedAt: '', root: '', rootName: 'x', packs: [], nodes: [], links: [], issues: [], styles: { nodes: {}, links: {} } } as unknown as SystemModel;
const deps: LiveCliDeps = { loadSystem: async () => system, now: () => new Date('2026-12-12T12:00:00.000Z') };

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'lay-live-sources-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('source registry', () => {
  it('loads every builtin source', async () => {
    for (const name of live.BUILTIN_SOURCES) expect((await live.loadSource(name, dir)).name).toBe(name);
  });
  it('says a source is unavailable instead of crashing', async () => {
    await writeFile(path.join(dir, 'bad.mjs'), 'export default { nope: true };\n');
    await expect(live.loadSource('./bad.mjs', dir)).rejects.toBeInstanceOf(live.SourceUnavailableError);
    await expect(live.loadSource('./none.mjs', dir)).rejects.toBeInstanceOf(live.SourceUnavailableError);
  });
});

describe('lay ingest through the collector modules', () => {
  const sink = () => {
    const io = { out: '', err: '', cwd: dir, stdout: (t: string) => void (io.out += t), stderr: (t: string) => void (io.err += t) };
    return io;
  };
  it('imports an nginx access log', async () => {
    await writeFile(path.join(dir, 'access.log'), '203.0.113.9 - - [12/Dec/2026:11:00:00 +0000] "GET /orders/17?k=v HTTP/1.1" 200 12 "-" "curl/8.0"\n');
    const io = sink();
    expect(await runIngest(['access.log', '--format', 'nginx', '--service', 'api'], io, deps), io.err).toBe(0);
    expect(io.out).toContain('1 lines, 1 accepted, 0 skipped');
  });
  it('imports OTLP JSON lines', async () => {
    const span = {
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
      kind: 2,
      startTimeUnixNano: `${Date.parse('2026-12-12T11:00:00Z')}000000`,
      endTimeUnixNano: `${Date.parse('2026-12-12T11:00:01Z')}000000`,
      attributes: [
        { key: 'http.request.method', value: { stringValue: 'GET' } },
        { key: 'url.path', value: { stringValue: '/x' } },
        { key: 'http.response.status_code', value: { intValue: '200' } },
      ],
    };
    const request = { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'api' } }] }, scopeSpans: [{ spans: [span] }] }] };
    await writeFile(path.join(dir, 'spans.jsonl'), `${JSON.stringify(request)}\n`);
    const io = sink();
    expect(await runIngest(['spans.jsonl', '--format', 'otlp'], io, deps), io.err).toBe(0);
    expect(io.out).toContain('1 lines, 1 accepted');
  });
});
