import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AggregateGraph,
  Cycle,
  EdgeDetail,
  EntityDetail,
  FlowNode,
  IssuesResponse,
  MetaResponse,
  ModelDiff,
  PathResult,
  RelationDetail,
  SearchHit,
  SourceExcerpt,
  Summary,
  SystemState,
  TableResult,
  TouchesResponse,
  TreeNode,
} from '../src/model/api.js';
import { diffModels } from '../src/diff/index.js';
import { ModelIndex, parseRules } from '../src/query/index.js';
import { type RunningServer, contentTypeFor, isInside, parseAggregateRequest, startServer } from '../src/server/index.js';
import type { SystemModel } from '../src/system/types.js';
import { P, fileId, sampleModel, sampleModelChanged, sampleSources, sym } from './helpers/sample-model.js';

const TMP_BASE = process.env.LAY_TEST_TMP || os.tmpdir();

let tmp: string;
let root: string;
let uiDir: string;
let server: RunningServer;
let current: ModelIndex;
let diff: ModelDiff | undefined;

const INDEX_HTML = '<!doctype html><html><head><title>lay test ui</title></head><body><div id="app"></div></body></html>';
const APP_JS = 'console.log("lay ui");\n';
const STYLE_CSS = 'body { color: red; }\n';
const SECRET = 'TOP-SECRET-OUTSIDE-ROOT';

function qs(params: Record<string, string | number | boolean | undefined>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined) continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

async function get<T = unknown>(p: string, init?: RequestInit, base = server.url): Promise<{ status: number; body: T; headers: Headers; text: string }> {
  const res = await fetch(base + p, init);
  const text = await res.text();
  let body: unknown = undefined;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  return { status: res.status, body: body as T, headers: res.headers, text };
}

/** Raw HTTP request (no URL normalization, custom Host header). */
function raw(port: number, reqPath: string, opts: { method?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; text: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method: opts.method ?? 'GET', headers: opts.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

interface SseState {
  text: string;
  /** The read() in flight, kept across calls: an abandoned read() would swallow the next chunk. */
  pending?: Promise<ReadableStreamReadResult<Uint8Array>>;
}

/** Read an SSE stream until `until(text)` holds or the timeout elapses. */
async function readSse(reader: ReadableStreamDefaultReader<Uint8Array>, state: SseState, until: (text: string) => boolean, timeoutMs = 5000): Promise<string> {
  const decoder = new TextDecoder();
  const deadline = Date.now() + timeoutMs;
  while (!until(state.text)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(`SSE timeout; got: ${JSON.stringify(state.text)}`);
    state.pending ??= reader.read();
    const chunk = await Promise.race([state.pending, new Promise<null>((r) => setTimeout(() => r(null), remaining))]);
    if (!chunk) continue;
    state.pending = undefined;
    if (chunk.done) throw new Error(`SSE stream ended; got: ${JSON.stringify(state.text)}`);
    state.text += decoder.decode(chunk.value, { stream: true });
  }
  return state.text;
}

function writeTree(base: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(base, ...rel.split('/'));
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

beforeAll(async () => {
  tmp = mkdtempSync(path.join(TMP_BASE, 'lay server '));
  root = path.join(tmp, 'sample app (root)');
  const files: Record<string, string> = {};
  for (const [rel, lines] of Object.entries(sampleSources())) files[rel] = lines.join('\n') + '\n';
  files['crlf.ts'] = 'const a = 1;\r\nconst b = 2;\r\nconst c = 3;\r\n';
  files['empty.ts'] = '';
  writeTree(root, files);
  writeTree(tmp, { 'secret.txt': SECRET, 'outside/secret.txt': SECRET });
  writeTree(root + '-evil', { 'x.ts': SECRET });
  try {
    symlinkSync(path.join(tmp, 'outside'), path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch {
    /* link creation not permitted: the junction test is skipped below */
  }
  uiDir = path.join(tmp, 'ui dist');
  writeTree(uiDir, { 'index.html': INDEX_HTML, 'assets/app-1a2b.js': APP_JS, 'assets/style-3c4d.css': STYLE_CSS, 'favicon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>' });

  current = new ModelIndex(sampleModel());
  server = await startServer({
    port: 0,
    root,
    uiDir,
    getIndex: () => current,
    getDiff: () => diff,
    watching: true,
    pingIntervalMs: 100,
    log: () => {},
  });
});

afterAll(async () => {
  await server?.close();
  rmSync(tmp, { recursive: true, force: true });
  rmSync(root + '-evil', { recursive: true, force: true });
});

describe('POST /api/open', () => {
  const asked: unknown[] = [];
  let editor: RunningServer;
  beforeAll(async () => {
    editor = await startServer({ port: 0, root, uiDir, getIndex: () => current, openFile: (at) => void asked.push(at), log: () => {} });
  });
  afterAll(() => editor.close());
  const open = async (body: unknown, origin: string | undefined = editor.url, url = editor.url) => {
    asked.length = 0;
    const res = await fetch(`${url}/api/open`, { method: 'POST', headers: origin ? { Origin: origin } : {}, body: JSON.stringify(body) });
    return res.status;
  };

  it('asks the editor that started lay to open a file of the project', async () => {
    expect(await open({ file: 'crlf.ts', line: 3, col: 5 })).toBe(200);
    expect(asked).toEqual([{ file: 'crlf.ts', line: 3, col: 5 }]);
    expect(await open({ file: 'crlf.ts' })).toBe(200);
    expect(asked).toEqual([{ file: 'crlf.ts' }]);
  });

  it('refuses what is not a file of the project, and lines that are none', async () => {
    expect(await open({ file: '../outside.txt' })).toBe(403);
    expect(await open({ file: path.join(root, 'crlf.ts') })).toBe(403);
    expect(await open({ file: 'src/gone.ts' })).toBe(404);
    expect(await open({ file: 'src' })).toBe(404);
    for (const body of [{}, { file: 5 }, { file: 'crlf.ts', line: '3' }, { file: 'crlf.ts', line: 0 }, { file: 'crlf.ts', line: 1, col: 1.5 }, null]) expect(await open(body)).toBe(400);
    expect(asked).toEqual([]);
  });

  it('answers lay’s own page only: another site could open files over and over', async () => {
    expect(await open({ file: 'crlf.ts' }, 'https://example.com')).toBe(403);
    expect(await open({ file: 'crlf.ts' }, '')).toBe(403);
    expect(asked).toEqual([]);
  });

  it('is not there when no editor started lay', async () => {
    expect(await open({ file: 'crlf.ts' }, server.url, server.url)).toBe(404);
  });
});

describe('server basics', () => {
  it('binds 127.0.0.1 on the requested (free) port and reports a url without a trailing slash', () => {
    expect(server.url).toBe(`http://127.0.0.1:${server.port}`);
    expect(server.port).toBeGreaterThan(0);
  });

  it('GET /api/meta', async () => {
    const { status, body, headers } = await get<MetaResponse>('/api/meta');
    expect(status).toBe(200);
    expect(headers.get('content-type')).toMatch(/^application\/json/);
    expect(body.rootName).toBe('sample-app');
    expect(body.revision).toBe(0);
    expect(body.watching).toBe(true);
    expect(body.hasDiff).toBe(false);
    expect(body.counts.file).toBe(10);
    expect(body.counts.relations).toBeGreaterThan(20);
    expect(body.relationCounts.imports).toBeGreaterThan(0);
  });

  it('HEAD on a GET endpoint answers without a body', async () => {
    const res = await fetch(server.url + '/api/meta', { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });

  it('GET /api/tree (root and child)', async () => {
    const top = await get<TreeNode[]>('/api/tree');
    expect(top.status).toBe(200);
    expect(top.body.map((n) => n.id)).toEqual(expect.arrayContaining(['chunk:src', 'chunk:test', 'package:packages/shared']));
    const src = await get<TreeNode[]>(`/api/tree${qs({ id: 'chunk:src' })}`);
    expect(src.status).toBe(200);
    expect(src.body.map((n) => n.id)).toContain(fileId(P.INDEX));
    expect((await get(`/api/tree${qs({ id: 'chunk:nope' })}`)).status).toBe(404);
  });

  it('GET /api/entity with an encoded symbol id', async () => {
    const id = sym(P.USERS, 'fetchUser');
    const { status, body } = await get<EntityDetail>(`/api/entity${qs({ id })}`);
    expect(status).toBe(200);
    expect(body.entity.id).toBe(id);
    expect(body.entity.kind).toBe('function');
    expect(body.ancestors[0].id).toBe(fileId(P.USERS));
    expect(body.relations.length).toBeGreaterThan(0);
    const missing = await get<{ error: string }>(`/api/entity${qs({ id: 'sym:nope#x' })}`);
    expect(missing.status).toBe(404);
    expect(missing.body.error).toMatch(/not found/);
    const noId = await get<{ error: string }>('/api/entity');
    expect(noId.status).toBe(400);
    expect(noId.body.error).toMatch(/missing required parameter: id/);
  });

  it('GET /api/relation', async () => {
    const id = `calls|${sym(P.INDEX, 'main')}|${sym(P.USERS, 'fetchUser')}`;
    const { status, body } = await get<RelationDetail>(`/api/relation${qs({ id })}`);
    expect(status).toBe(200);
    expect(body.relation.id).toBe(id);
    expect(body.relation.evidence[0]).toMatchObject({ file: P.INDEX, line: 8 });
    expect(body.from.id).toBe(sym(P.INDEX, 'main'));
    expect((await get(`/api/relation${qs({ id: 'calls|a|b' })}`)).status).toBe(404);
  });

  it('GET /api/search with kinds and limit validation', async () => {
    const all = await get<SearchHit[]>(`/api/search${qs({ q: 'fetch' })}`);
    expect(all.status).toBe(200);
    expect(all.body.map((h) => h.entity.id)).toContain(sym(P.USERS, 'fetchUser'));
    const one = await get<SearchHit[]>(`/api/search${qs({ q: 'fetch', kinds: 'function,method', limit: 1 })}`);
    expect(one.body).toHaveLength(1);
    expect(['function', 'method']).toContain(one.body[0].entity.kind);
    const symbols = await get<SearchHit[]>(`/api/search${qs({ q: 'user', kinds: 'symbol' })}`);
    expect(symbols.body.length).toBeGreaterThan(0);
    expect(symbols.body.every((h) => !['file', 'chunk', 'package', 'project', 'external'].includes(h.entity.kind))).toBe(true);
    expect((await get<SearchHit[]>('/api/search')).body).toEqual([]);
    expect((await get(`/api/search${qs({ q: 'x', kinds: 'bogus' })}`)).status).toBe(400);
    expect((await get(`/api/search${qs({ q: 'x', limit: 'ten' })}`)).status).toBe(400);
  });

  it('POST /api/aggregate', async () => {
    const post = (body: string) => get<AggregateGraph>('/api/aggregate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    const top = await post(JSON.stringify({ expanded: [] }));
    expect(top.status).toBe(200);
    expect(top.body.root).toBe('project:.');
    expect(top.body.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(['chunk:src', 'chunk:test', 'package:packages/shared']));
    const expanded = await post(JSON.stringify({ expanded: ['chunk:src'], externals: true, hideTests: true }));
    expect(expanded.status).toBe(200);
    const ids = expanded.body.nodes.map((n) => n.id);
    expect(ids).toContain('chunk:src/api');
    expect(ids).not.toContain('chunk:test');
    expect(ids).toContain('ext:react');
    expect(expanded.body.edges.length).toBeGreaterThan(0);
    expect((await post('')).status).toBe(200); // empty body = defaults
    expect((await post('{bad json')).status).toBe(400);
    expect((await post('[]')).status).toBe(400);
    expect((await post(JSON.stringify({ expanded: 'chunk:src' }))).status).toBe(400);
    expect((await post(JSON.stringify({ expanded: [], kinds: ['nope'] }))).status).toBe(400);
    expect((await post(JSON.stringify({ expanded: [], externals: 'yes' }))).status).toBe(400);
    expect((await post(JSON.stringify({ expanded: [], root: 'chunk:missing' }))).status).toBe(404);
    const wrongMethod = await get<{ error: string }>('/api/aggregate');
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get('allow')).toBe('POST');
  });

  it('GET /api/edge (contract and exact mode)', async () => {
    const graph = (await get<AggregateGraph>('/api/aggregate', { method: 'POST', body: JSON.stringify({ expanded: ['chunk:src'] }) })).body;
    expect(graph.edges.length).toBeGreaterThan(0);
    for (const e of graph.edges) {
      const exact = await get<EdgeDetail>(`/api/edge${qs({ from: e.from, to: e.to, expanded: 'chunk:src' })}`);
      expect(exact.status).toBe(200);
      expect(exact.body.total).toBe(e.weight);
      for (const r of exact.body.relations) expect(r.relation.evidence.length).toBeGreaterThan(0);
    }
    const e = graph.edges[0];
    const contract = await get<EdgeDetail>(`/api/edge${qs({ from: e.from, to: e.to, kinds: 'imports,calls', externals: false, hideTests: 'true' })}`);
    expect(contract.status).toBe(200);
    expect(contract.body.from.id).toBe(e.from);
    expect((await get(`/api/edge${qs({ from: e.from })}`)).status).toBe(400);
    expect((await get(`/api/edge${qs({ from: e.from, to: e.to, hideTests: 'maybe' })}`)).status).toBe(400);
    expect((await get(`/api/edge${qs({ from: e.from, to: e.to, kinds: 'calls,bogus' })}`)).status).toBe(400);
  });

  it('GET /api/flow', async () => {
    const { status, body } = await get<FlowNode>(`/api/flow${qs({ id: sym(P.INDEX, 'main'), direction: 'out', kinds: 'calls', depth: 2 })}`);
    expect(status).toBe(200);
    expect(body.entity.id).toBe(sym(P.INDEX, 'main'));
    expect(body.children.map((c) => c.entity.id)).toContain(sym(P.USERS, 'fetchUser'));
    expect(body.children[0].via?.evidence[0].file).toBe(P.INDEX);
    const callers = await get<FlowNode>(`/api/flow${qs({ id: sym(P.USERS, 'fetchUser'), direction: 'in' })}`);
    expect(callers.body.children.map((c) => c.entity.id)).toContain(sym(P.INDEX, 'main'));
    expect((await get(`/api/flow${qs({ id: sym(P.INDEX, 'main'), direction: 'sideways' })}`)).status).toBe(400);
    expect((await get(`/api/flow${qs({ id: sym(P.INDEX, 'main'), depth: 'deep' })}`)).status).toBe(400);
    expect((await get(`/api/flow${qs({ id: 'sym:x#y' })}`)).status).toBe(404);
  });

  it('GET /api/path', async () => {
    const { status, body } = await get<PathResult>(`/api/path${qs({ from: sym(P.INDEX, 'main'), to: sym(P.CLIENT, 'fetchJson') })}`);
    expect(status).toBe(200);
    expect(body.paths.length).toBeGreaterThan(0);
    const first = body.paths[0];
    expect(first[0].entity.id).toBe(sym(P.INDEX, 'main'));
    expect(first[first.length - 1].entity.id).toBe(sym(P.CLIENT, 'fetchJson'));
    expect(first[1].via?.evidence.length).toBeGreaterThan(0);
    expect((await get(`/api/path${qs({ from: sym(P.INDEX, 'main') })}`)).status).toBe(400);
  });

  it('GET /api/summary', async () => {
    const { status, body } = await get<Summary>(`/api/summary${qs({ id: 'chunk:src/api' })}`);
    expect(status).toBe(200);
    expect(body.entity.id).toBe('chunk:src/api');
    expect(body.files).toBe(2);
    expect((await get('/api/summary')).status).toBe(400);
  });

  it('GET /api/table with validation', async () => {
    const { status, body } = await get<TableResult>(`/api/table${qs({ kind: 'function', sort: 'fanIn', dir: 'desc', limit: 3, offset: 0 })}`);
    expect(status).toBe(200);
    expect(body.rows.length).toBeLessThanOrEqual(3);
    expect(body.total).toBeGreaterThanOrEqual(body.rows.length);
    expect(body.rows.every((r) => r.entity.kind === 'function')).toBe(true);
    const sym_ = await get<TableResult>(`/api/table${qs({ kind: 'symbol', parent: 'chunk:src/api', q: 'user' })}`);
    expect(sym_.status).toBe(200);
    expect(sym_.body.rows.length).toBeGreaterThan(0);
    expect((await get(`/api/table${qs({ kind: 'bogus' })}`)).status).toBe(400);
    expect((await get(`/api/table${qs({ sort: 'size' })}`)).status).toBe(400);
    expect((await get(`/api/table${qs({ dir: 'up' })}`)).status).toBe(400);
    expect((await get(`/api/table${qs({ limit: '1.5' })}`)).status).toBe(400);
    expect((await get(`/api/table${qs({ parent: 'chunk:nope' })}`)).status).toBe(404);
  });

  it('GET /api/cycles', async () => {
    const { status, body } = await get<Cycle[]>('/api/cycles');
    expect(status).toBe(200);
    expect(body).toHaveLength(1);
    expect(body[0].files.map((f) => f.id)).toEqual([fileId(P.EVENTS), fileId(P.STORE)]);
    expect(body[0].loop.length).toBeGreaterThan(0);
  });

  it('unknown /api paths are JSON 404s, never the SPA fallback', async () => {
    for (const p of ['/api/nope', '/api', '/api/']) {
      const r = await get<{ error: string }>(p);
      expect(r.status).toBe(404);
      expect(r.headers.get('content-type')).toMatch(/^application\/json/);
      expect(typeof r.body.error).toBe('string');
    }
  });

  it('refuses non-loopback Host headers (DNS rebinding) but accepts localhost names', async () => {
    const evil = await raw(server.port, '/api/meta', { headers: { Host: 'evil.example.com' } });
    expect(evil.status).toBe(403);
    expect(JSON.parse(evil.text).error).toMatch(/forbidden host/);
    const evilPort = await raw(server.port, '/', { headers: { Host: `attacker.test:${server.port}` } });
    expect(evilPort.status).toBe(403);
    for (const h of [`localhost:${server.port}`, `127.0.0.1:${server.port}`, 'localhost', `[::1]:${server.port}`]) {
      expect((await raw(server.port, '/api/meta', { headers: { Host: h } })).status).toBe(200);
    }
  });
});

describe('broken links (issues)', () => {
  it('GET /api/meta carries issue counts, typecheck, dependenciesInstalled and hasRules', async () => {
    const { body } = await get<MetaResponse>('/api/meta');
    expect(body.issueCounts).toEqual({ error: 6, warn: 3, info: 2 });
    expect(body.typecheck).toEqual({ enabled: true, files: 10, ms: 120 });
    expect(body.dependenciesInstalled).toBe(true);
    expect(body.hasRules).toBe(false);
  });

  it('GET /api/issues: totals, facets, filters, paging', async () => {
    const all = await get<IssuesResponse>('/api/issues');
    expect(all.status).toBe(200);
    expect(all.body.total).toBe(11);
    expect(all.body.counts).toEqual({ error: 6, warn: 3, info: 2 });
    expect(all.body.issues).toHaveLength(11);
    expect(all.body.issues.map((i) => i.severity)).toEqual([...Array(6).fill('error'), ...Array(3).fill('warn'), ...Array(2).fill('info')]);
    expect(all.body.issues[0].scopeSummary).toBeTruthy();
    expect(all.body.typecheck.enabled).toBe(true);
    expect(all.body.dependenciesInstalled).toBe(true);
    expect(all.body).not.toHaveProperty('rulesErrors');

    const errs = await get<IssuesResponse>(`/api/issues${qs({ severity: 'error' })}`);
    expect(errs.body.total).toBe(6);
    expect(errs.body.counts).toEqual({ error: 6, warn: 3, info: 2 }); // the severity facet ignores the severity filter
    const two = await get<IssuesResponse>(`/api/issues${qs({ severity: 'warn,info', kind: 'import-cycle,unused-export' })}`);
    expect(two.body.issues.map((i) => i.kind).sort()).toEqual(['import-cycle', 'unused-export', 'unused-export']);
    const scoped = await get<IssuesResponse>(`/api/issues${qs({ scope: 'chunk:test' })}`);
    expect(scoped.body.issues.map((i) => i.kind)).toEqual(['undeclared-dependency']);
    const q = await get<IssuesResponse>(`/api/issues${qs({ q: 'LOCATION' })}`);
    expect(q.body.issues.map((i) => i.target)).toEqual(['location']);
    const page = await get<IssuesResponse>(`/api/issues${qs({ limit: 3, offset: 2 })}`);
    expect(page.body.total).toBe(11);
    expect(page.body.issues.map((i) => i.id)).toEqual(all.body.issues.slice(2, 5).map((i) => i.id));
    const countsOnly = await get<IssuesResponse>(`/api/issues${qs({ limit: 0 })}`);
    expect(countsOnly.body.issues).toEqual([]);
    expect(countsOnly.body.total).toBe(11);
    // An empty list parameter is no filter (the UI sends severity= when nothing is selected).
    expect((await get<IssuesResponse>('/api/issues?severity=&kind=')).body.total).toBe(11);
  });

  it('GET /api/issues validates its parameters', async () => {
    expect((await get(`/api/issues${qs({ severity: 'fatal' })}`)).status).toBe(400);
    expect((await get(`/api/issues${qs({ kind: 'import-cycle,bogus' })}`)).status).toBe(400);
    expect((await get(`/api/issues${qs({ limit: -1 })}`)).status).toBe(400);
    expect((await get(`/api/issues${qs({ offset: -5 })}`)).status).toBe(400);
    expect((await get(`/api/issues${qs({ limit: 'x' })}`)).status).toBe(400);
    expect((await get(`/api/issues${qs({ scope: 'chunk:nope' })}`)).status).toBe(404);
  });

  it('entity detail, tree and aggregate nodes carry issues', async () => {
    const d = await get<EntityDetail>(`/api/entity${qs({ id: fileId(P.CLIENT) })}`);
    expect(d.body.issueCounts).toEqual({ error: 1, warn: 0, info: 1 });
    expect(d.body.issues.map((i) => i.kind)).toEqual(['missing-member', 'unused-export']);
    const top = await get<TreeNode[]>('/api/tree');
    expect(top.body.find((n) => n.id === 'chunk:test')?.issues).toEqual({ error: 0, warn: 1, info: 0 });
    const graph = await get<AggregateGraph>('/api/aggregate', { method: 'POST', body: JSON.stringify({ expanded: [] }) });
    expect(graph.body.nodes.find((n) => n.id === 'chunk:src')?.issues).toEqual({ error: 6, warn: 2, info: 0 });
  });

  it('GET /api/edge honors root + expanded (same frontier as the aggregate)', async () => {
    const graph = (await get<AggregateGraph>('/api/aggregate', { method: 'POST', body: JSON.stringify({ root: 'chunk:src', expanded: ['chunk:src/state'] }) })).body;
    expect(graph.edges.length).toBeGreaterThan(0);
    for (const e of graph.edges) {
      const d = await get<EdgeDetail>(`/api/edge${qs({ from: e.from, to: e.to, root: 'chunk:src', expanded: 'chunk:src/state' })}`);
      expect(d.status).toBe(200);
      expect(d.body.total).toBe(e.weight);
    }
  });

  it('an index built with rules reports rule violations, hasRules and rule errors', async () => {
    const saved = current;
    try {
      const rules = parseRules(JSON.stringify({ rules: [{ name: 'no hooks to api', from: 'src/hooks/**', to: 'src/api/**' }], extra: 1 }), 'lay.rules.json');
      current = new ModelIndex(sampleModel(), { rules });
      expect((await get<MetaResponse>('/api/meta')).body.hasRules).toBe(true);
      const r = await get<IssuesResponse>(`/api/issues${qs({ kind: 'rule-violation' })}`);
      expect(r.body.total).toBe(4);
      expect(r.body.issues.every((i) => i.target === 'no hooks to api' && i.file === P.USE_USER)).toBe(true);
      expect(r.body.rulesErrors?.length).toBe(1);
      expect(r.body.rulesErrors?.[0]).toMatch(/extra/);
    } finally {
      current = saved;
    }
  });

  it('GET /api/diff includes newly broken and fixed issues', async () => {
    diff = diffModels(sampleModel(), sampleModelChanged());
    try {
      const d = await get<ModelDiff>('/api/diff');
      expect(d.body.stats.issuesAdded).toBe(2);
      expect(d.body.stats.issuesRemoved).toBe(2);
      expect(d.body.issues.added.map((i) => i.kind)).toEqual(['call-mismatch', 'unused-export']);
      expect(d.body.issues.removed.map((i) => i.kind)).toEqual(['missing-member', 'unused-export']);
    } finally {
      diff = undefined;
    }
  });
});

describe('/api/touches', () => {
  it('answers for a file in the scan, and says there is no System model on a server without one', async () => {
    const r = await get<TouchesResponse>(`/api/touches?file=${encodeURIComponent('src/api/users.ts')}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ file: 'src/api/users.ts', system: 'failed' });
    expect(r.body.usedByTotal).toBeGreaterThan(0);
  });

  it('says when what it answers from is an old scan', async () => {
    const stale = await startServer({ port: 0, root, uiDir, getIndex: () => current, refreshing: () => true, refreshFailed: () => 'boom', log: () => {} });
    try {
      const r = await get<TouchesResponse>('/api/touches?file=src%2Fapi%2Fusers.ts', undefined, stale.url);
      expect(r.body).toMatchObject({ refreshing: true, refreshFailed: 'boom' });
    } finally {
      await stale.close();
    }
  });

  it('is 404 for a file that is not in the scan and 400 without one', async () => {
    const unknown = await get<{ error: string }>('/api/touches?file=no%2Fsuch.ts');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toContain('not in the scan');
    expect((await get('/api/touches')).status).toBe(400);
  });

  it('finds a path with characters a URL gives a meaning to', async () => {
    const file = 'app/[id]/a #1&b,.ts';
    const model = sampleModel();
    model.entities.push({ ...model.entities.find((e) => e.kind === 'file')!, id: `file:${file}`, name: 'a #1&b,.ts', file });
    const before = current;
    current = new ModelIndex(model);
    try {
      const r = await get<TouchesResponse>(`/api/touches?file=${encodeURIComponent(file)}`);
      expect(r.status).toBe(200);
      expect(r.body.file).toBe(file);
    } finally {
      current = before;
    }
  });
});

describe('/api/source', () => {
  it('returns an excerpt with context, highlight and a forward-slash absPath', async () => {
    const { status, body } = await get<SourceExcerpt>(`/api/source${qs({ file: P.USERS, line: 20, context: 2 })}`);
    expect(status).toBe(200);
    const lines = sampleSources()[P.USERS];
    expect(body.file).toBe(P.USERS);
    expect(body.startLine).toBe(18);
    expect(body.highlight).toBe(20);
    expect(body.lines).toEqual(lines.slice(17, 22));
    expect(body.absPath).toBe(path.join(root, ...P.USERS.split('/')).replace(/\\/g, '/'));
    expect(body.absPath).not.toContain('\\');
  });

  it('defaults to 6 lines of context, clamps at both ends, strips CR', async () => {
    const top = await get<SourceExcerpt>(`/api/source${qs({ file: P.USERS, line: 1 })}`);
    expect(top.body.startLine).toBe(1);
    expect(top.body.lines).toHaveLength(7);
    const lines = sampleSources()[P.USERS];
    const beyond = await get<SourceExcerpt>(`/api/source${qs({ file: P.USERS, line: 9999, context: 1 })}`);
    expect(beyond.status).toBe(200);
    expect(beyond.body.highlight).toBe(lines.length);
    expect(beyond.body.lines).toEqual(lines.slice(-2));
    const crlf = await get<SourceExcerpt>(`/api/source${qs({ file: 'crlf.ts', line: 2, context: 5 })}`);
    expect(crlf.body.lines).toEqual(['const a = 1;', 'const b = 2;', 'const c = 3;']);
    const empty = await get<SourceExcerpt>(`/api/source${qs({ file: 'empty.ts' })}`);
    expect(empty.status).toBe(200);
    expect(empty.body.lines).toEqual([]);
  });

  it('accepts backslash-separated relative paths inside root', async () => {
    const { status, body } = await get<SourceExcerpt>(`/api/source${qs({ file: 'src\\api\\users.ts', line: 1 })}`);
    expect(status).toBe(200);
    expect(body.file).toBe(P.USERS);
  });

  it('400 for missing/invalid params, 404 for missing files and directories', async () => {
    expect((await get('/api/source')).status).toBe(400);
    expect((await get(`/api/source${qs({ file: P.USERS, line: 0 })}`)).status).toBe(400);
    expect((await get(`/api/source${qs({ file: P.USERS, line: 'x' })}`)).status).toBe(400);
    expect((await get(`/api/source${qs({ file: P.USERS, context: -1 })}`)).status).toBe(400);
    expect((await get(`/api/source${qs({ file: 'a\u0000b' })}`)).status).toBe(400);
    expect((await get(`/api/source${qs({ file: 'src/missing.ts' })}`)).status).toBe(404);
    expect((await get(`/api/source${qs({ file: 'src/api' })}`)).status).toBe(404);
  });

  it('403 for traversal and absolute paths (never leaks outside content)', async () => {
    const attempts = [
      '../secret.txt',
      '../../secret.txt',
      '..\\secret.txt',
      'src/../../secret.txt',
      'src/api/../../../secret.txt',
      `../${path.basename(root)}-evil/x.ts`,
      '.',
      '',
      path.join(tmp, 'secret.txt'),
      path.join(tmp, 'secret.txt').replace(/\\/g, '/'),
      '/etc/passwd',
      'C:/Windows/win.ini',
      'c:\\Windows\\win.ini',
      'C:secret.txt',
      '\\\\server\\share\\x.ts',
      '//server/share/x.ts',
      path.join(root, ...P.USERS.split('/')), // absolute even though inside root
    ];
    for (const file of attempts) {
      const r = await get<{ error: string }>(`/api/source${qs({ file })}`);
      if (file === '') {
        expect(r.status, file).toBe(400);
        continue;
      }
      expect(r.status, file).toBe(403);
      expect(r.text).not.toContain(SECRET);
      expect(typeof r.body.error).toBe('string');
    }
  });

  it('decodes the query only once: encoded traversal is still 403, double-encoded is just a missing file', async () => {
    const once = await raw(server.port, '/api/source?file=%2e%2e%2fsecret.txt');
    expect(once.status).toBe(403);
    const twice = await raw(server.port, '/api/source?file=%252e%252e%252fsecret.txt');
    expect(twice.status).toBe(404);
    expect(twice.text).not.toContain(SECRET);
  });

  it('403 for a junction/symlink inside root pointing outside', async () => {
    const { existsSync } = await import('node:fs');
    if (!existsSync(path.join(root, 'linked'))) return; // could not create links on this machine
    const r = await get(`/api/source${qs({ file: 'linked/secret.txt' })}`);
    expect(r.status).toBe(403);
    expect(r.text).not.toContain(SECRET);
  });

  it('works when the root is given with different drive-letter / path casing on win32', async () => {
    if (process.platform !== 'win32') return;
    const alt = await startServer({ port: 0, root: root.toUpperCase(), uiDir, getIndex: () => current, log: () => {} });
    try {
      const r = await get<SourceExcerpt>(`/api/source${qs({ file: P.USERS, line: 2 })}`, undefined, alt.url);
      expect(r.status).toBe(200);
      expect(r.body.lines.length).toBeGreaterThan(0);
      expect((await get(`/api/source${qs({ file: '../secret.txt' })}`, undefined, alt.url)).status).toBe(403);
    } finally {
      await alt.close();
    }
  });
});

describe('the parts of the System model', () => {
  const part = (id: string) => ({ id, kind: 'service', name: id, pack: 'compose' });
  const parts = (n: number): SystemModel => ({
    version: 1,
    generatedAt: '2026-01-01T00:00:00.000Z',
    root: '/r',
    rootName: 'r',
    packs: [
      { name: 'map', version: '1', applied: true, reason: '', nodes: 0, links: 0, issues: 0, ms: 1 },
      { name: 'compose', version: '1', applied: true, reason: '', nodes: n, links: 0, issues: 0, ms: 1 },
      { name: 'twenty', version: '1', applied: false, reason: '', nodes: 0, links: 0, issues: 0, ms: 1 },
    ],
    nodes: Array.from({ length: n }, (_, i) => part(`s${i}`)),
    links: [],
    issues: [],
    styles: { nodes: {}, links: {} },
  }) as SystemModel;
  const never = () => new Promise<SystemModel>(() => {});
  type Peek = () => { model?: SystemModel; state: SystemState; failed?: string };
  const withParts = async <T,>(peek: Peek | undefined, use: (s: RunningServer) => Promise<T>, getSystem: () => Promise<SystemModel | undefined> = never): Promise<T> => {
    const s = await startServer({ port: 0, root, uiDir, getIndex: () => current, getSystem, ...(peek ? { peekSystem: peek } : {}) });
    try {
      return await use(s);
    } finally {
      await s.close();
    }
  };
  const metaParts = (peek?: Peek) => withParts(peek, async (s) => (await get<MetaResponse>('/api/meta', undefined, s.url)).body.parts);

  it('are counted in the meta, which never waits for a scan', async () => {
    expect(await metaParts(() => ({ model: parts(3), state: 'ready' }))).toEqual({ state: 'ready', parts: 3, links: 0, packs: ['compose', 'map'], generatedAt: '2026-01-01T00:00:00.000Z' });
    expect(await metaParts(() => ({ state: 'pending' }))).toEqual({ state: 'pending' });
    expect(await metaParts(() => ({ model: parts(2), state: 'pending' }))).toMatchObject({ state: 'pending', parts: 2 });
    expect(await metaParts(() => ({ state: 'failed' }))).toEqual({ state: 'failed' });
    expect(await metaParts()).toBeUndefined();
  });

  it('come with the reason when they could not be read', async () => {
    const failed = 'my.json: not JSON';
    expect(await metaParts(() => ({ model: parts(1), state: 'failed', failed }))).toMatchObject({ state: 'failed', parts: 1, failed });
    await withParts(
      () => ({ state: 'failed', failed }),
      async (s) => expect((await get<{ error: string }>('/api/system', undefined, s.url)).body.error).toContain(failed),
      async () => undefined,
    );
  });

  it('are given at once with wait=0 when there are any, and waited for when there are none', async () => {
    await withParts(
      () => ({ model: parts(2), state: 'pending' }),
      async (s) => expect((await get<SystemModel>('/api/system?wait=0', undefined, s.url)).body.nodes).toHaveLength(2),
    );
    await withParts(
      () => ({ state: 'pending' }),
      async (s) => {
        const asked = get('/api/system?wait=0', undefined, s.url).catch(() => 'closed');
        expect(await Promise.race([asked, new Promise((r) => setTimeout(() => r('waiting'), 150))])).toBe('waiting');
      },
    );
  });

  it('have an event of their own, which leaves the revision alone', async () => {
    const ac = new AbortController();
    const res = await fetch(server.url + '/api/events', { signal: ac.signal });
    const before = (await get<MetaResponse>('/api/meta')).body.revision;
    const seen = readSse(res.body!.getReader(), { text: '' }, (t) => t.includes('event: parts'));
    server.notifyParts({ state: 'ready', changed: true });
    expect(await seen).toContain('event: parts\ndata: {"state":"ready","changed":true}\n\n');
    expect((await get<MetaResponse>('/api/meta')).body.revision).toBe(before);
    ac.abort();
  });
});

describe('diff and live events', () => {
  it('GET /api/diff is 404 until a diff is loaded', async () => {
    const none = await get<{ error: string }>('/api/diff');
    // a page that only wants to know is not told of a fault
    expect(await get('/api/diff?none=1')).toMatchObject({ status: 200, body: null });
    expect(none.status).toBe(404);
    expect(none.body.error).toMatch(/no diff/);
    diff = diffModels(sampleModel(), sampleModelChanged());
    const meta = await get<MetaResponse>('/api/meta');
    expect(meta.body.hasDiff).toBe(true);
    const d = await get<ModelDiff>('/api/diff');
    expect(d.status).toBe(200);
    expect(d.body.stats.entitiesAdded).toBeGreaterThan(0);
    expect(d.body.entities.removed.map((e) => e.id)).toContain(sym(P.CLIENT, 'loadToken'));
    diff = undefined;
  });

  it('SSE: connected comment, model event on notify(), swapped index served, pings', async () => {
    const ac = new AbortController();
    const res = await fetch(server.url + '/api/events', { signal: ac.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    expect(res.headers.get('cache-control')).toMatch(/no-cache/);
    const reader = res.body!.getReader();
    const state = { text: '' };
    await readSse(reader, state, (t) => t.includes(': connected'));

    // A second client receives the same event.
    const ac2 = new AbortController();
    const res2 = await fetch(server.url + '/api/events', { signal: ac2.signal });
    const reader2 = res2.body!.getReader();
    const state2 = { text: '' };
    await readSse(reader2, state2, (t) => t.includes(': connected'));

    const changed = sampleModelChanged();
    current = new ModelIndex(changed);
    const event = { revision: 1, changedFiles: [P.CLIENT, P.USERS], generatedAt: changed.generatedAt };
    server.notify(event);
    const text = await readSse(reader, state, (t) => /event: model\ndata: .*\n\n/.test(t));
    const m = /event: model\ndata: (.*)\n\n/.exec(text)!;
    expect(JSON.parse(m[1])).toEqual(event);
    const text2 = await readSse(reader2, state2, (t) => /event: model\ndata: .*\n\n/.test(t));
    expect(JSON.parse(/event: model\ndata: (.*)\n\n/.exec(text2)![1])).toEqual(event);

    const meta = await get<MetaResponse>('/api/meta');
    expect(meta.body.revision).toBe(1);
    expect(meta.body.generatedAt).toBe(changed.generatedAt);
    expect((await get(`/api/entity${qs({ id: sym(P.USERS, 'deleteUser') })}`)).status).toBe(200);
    expect((await get(`/api/entity${qs({ id: sym(P.CLIENT, 'loadToken') })}`)).status).toBe(404);

    await readSse(reader, state, (t) => t.includes(': ping\n\n'), 3000);
    ac.abort();
    ac2.abort();
    await reader.cancel().catch(() => undefined);
    await reader2.cancel().catch(() => undefined);
    current = new ModelIndex(sampleModel());
  });
});

describe('static UI', () => {
  it('serves index.html at / and files with correct content types', async () => {
    const index = await get('/');
    expect(index.status).toBe(200);
    expect(index.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(index.text).toBe(INDEX_HTML);
    const js = await get('/assets/app-1a2b.js');
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(js.headers.get('cache-control')).toMatch(/immutable/);
    expect(js.text).toBe(APP_JS);
    const css = await get('/assets/style-3c4d.css');
    expect(css.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect(css.text).toBe(STYLE_CSS);
    const svg = await get('/favicon.svg');
    expect(svg.headers.get('content-type')).toBe('image/svg+xml');
    expect(index.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('falls back to index.html for unknown non-/api paths (SPA routes)', async () => {
    for (const p of ['/map', '/some/deep/route?x=1', '/code/src/a.ts', '/index.html']) {
      const r = await get(p);
      expect(r.status, p).toBe(200);
      expect(r.text, p).toBe(INDEX_HTML);
    }
  });

  it('a file that is not there is a 404: a page left open over an update must not get HTML for its script', async () => {
    for (const p of ['/assets/missing.js', '/favicon.ico', '/API/meta']) expect((await get(p)).status, p).toBe(404);
  });

  it('never serves files outside uiDir', async () => {
    for (const p of ['/../secret.txt', '/..%2fsecret.txt', '/..%2f..%2fsecret.txt', '/%2e%2e/secret.txt', '/..\\secret.txt', '/C:/Windows/win.ini']) {
      const r = await raw(server.port, p);
      expect([200, 400, 404]).toContain(r.status);
      expect(r.text, p).not.toContain(SECRET);
    }
    expect((await raw(server.port, '/%E0%A4%A')).status).toBe(400);
  });

  it('HEAD works and other methods are 405', async () => {
    const head = await raw(server.port, '/assets/app-1a2b.js', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.text).toBe('');
    expect(head.headers['content-length']).toBe(String(Buffer.byteLength(APP_JS)));
    expect((await raw(server.port, '/', { method: 'POST' })).status).toBe(405);
    expect((await raw(server.port, '/api/meta', { method: 'DELETE' })).status).toBe(405);
  });

  // elkjs is not copied into lay: the page gets it from the installed package
  it('gives the page elkjs from node_modules', async () => {
    for (const name of ['elk-api.js', 'elk-worker.min.js', 'elk.bundled.js']) {
      const r = await raw(server.port, `/vendor/elkjs/${name}`);
      expect(r.status, name).toBe(200);
      expect(r.headers['content-type'], name).toContain('javascript');
      expect(r.text, name).toBe(readFileSync(createRequire(import.meta.url).resolve(`elkjs/lib/${name}`), 'utf8'));
    }
  });

  it('gives nothing else out of node_modules', async () => {
    for (const p of ['/vendor/elkjs/main.js', '/vendor/elkjs/', '/vendor/elkjs/../package.json', '/vendor/elkjs/%2e%2e/package.json', '/vendor/elkjs/..%2f..%2ftypescript%2fpackage.json', '/vendor/typescript/lib/typescript.js']) {
      const r = await raw(server.port, p);
      expect(r.status, p).toBe(404);
    }
  });

  it('serves a "UI not built" page when uiDir has no index.html', async () => {
    const s = await startServer({ port: 0, root, uiDir: path.join(tmp, 'no-such-ui'), getIndex: () => current, log: () => {} });
    try {
      const r = await get('/', undefined, s.url);
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toMatch(/^text\/html/);
      expect(r.text).toContain('UI not built: run npm run build');
      expect((await get('/whatever', undefined, s.url)).text).toContain('UI not built');
      expect((await get<MetaResponse>('/api/meta', undefined, s.url)).body.watching).toBe(false);
    } finally {
      await s.close();
    }
  });
});

describe('lifecycle and errors', () => {
  it('falls back to the next port when the requested one is taken', async () => {
    const blocker = net.createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', () => r()));
    const taken = (blocker.address() as net.AddressInfo).port;
    let s: RunningServer | undefined;
    try {
      s = await startServer({ port: taken, root, uiDir, getIndex: () => current, log: () => {} });
      expect(s.port).toBeGreaterThan(taken);
      expect(s.port).toBeLessThanOrEqual(taken + 10);
      expect((await get<MetaResponse>('/api/meta', undefined, s.url)).status).toBe(200);
    } finally {
      await s?.close();
      await new Promise<void>((r) => blocker.close(() => r()));
    }
  });

  it('500 with a JSON error when the index throws; the server keeps working', async () => {
    const logged: string[] = [];
    let fail = true;
    const s = await startServer({
      port: 0,
      root,
      uiDir,
      getIndex: () => {
        if (fail) throw new Error('boom');
        return current;
      },
      log: (l) => logged.push(l),
    });
    try {
      const r = await get<{ error: string }>('/api/meta', undefined, s.url);
      expect(r.status).toBe(500);
      expect(r.body.error).toBe('boom');
      expect(logged.join('\n')).toMatch(/boom/);
      fail = false;
      expect((await get('/api/meta', undefined, s.url)).status).toBe(200);
    } finally {
      await s.close();
    }
  });

  it('close() ends open SSE streams promptly and is idempotent', async () => {
    const s = await startServer({ port: 0, root, uiDir, getIndex: () => current, log: () => {} });
    const res = await fetch(s.url + '/api/events');
    const reader = res.body!.getReader();
    const state = { text: '' };
    await readSse(reader, state, (t) => t.includes(': connected'));
    const t0 = Date.now();
    await Promise.all([s.close(), s.close()]);
    expect(Date.now() - t0).toBeLessThan(3000);
    // The stream is finished (done) or errored, but never hangs.
    const end = await Promise.race([
      reader.read().then(
        (r) => (r.done ? 'done' : 'data'),
        () => 'error',
      ),
      new Promise((r) => setTimeout(() => r('hang'), 2000)),
    ]);
    expect(['done', 'error']).toContain(end);
  });
});

describe('helpers', () => {
  it('contentTypeFor', () => {
    expect(contentTypeFor('a/b/index.html')).toBe('text/html; charset=utf-8');
    expect(contentTypeFor('x.JS')).toBe('text/javascript; charset=utf-8');
    expect(contentTypeFor('x.mjs')).toBe('text/javascript; charset=utf-8');
    expect(contentTypeFor('x.css')).toBe('text/css; charset=utf-8');
    expect(contentTypeFor('x.js.map')).toBe('application/json; charset=utf-8');
    expect(contentTypeFor('x.woff2')).toBe('font/woff2');
    expect(contentTypeFor('x.bin')).toBe('application/octet-stream');
  });

  it('isInside handles separators, siblings with a shared prefix and win32 casing', () => {
    const base = path.join(tmp, 'a b');
    expect(isInside(base, path.join(base, 'c', 'd.ts'))).toBe(true);
    expect(isInside(base, base)).toBe(true);
    expect(isInside(base, base + '-evil')).toBe(false);
    expect(isInside(base, path.join(base, '..', 'x'))).toBe(false);
    if (process.platform === 'win32') expect(isInside(base.toUpperCase(), path.join(base.toLowerCase(), 'x'))).toBe(true);
  });

  it('parseAggregateRequest', () => {
    expect(parseAggregateRequest({})).toEqual({ expanded: [] });
    expect(parseAggregateRequest({ expanded: ['a'], kinds: ['calls', 'calls'], externals: true, hideTests: false, root: 'chunk:src' })).toEqual({
      expanded: ['a'],
      kinds: ['calls'],
      externals: true,
      hideTests: false,
      root: 'chunk:src',
    });
    expect(() => parseAggregateRequest(null)).toThrow(/JSON object/);
    expect(() => parseAggregateRequest({ expanded: [1] })).toThrow(/array of strings/);
    expect(() => parseAggregateRequest({ root: 5 })).toThrow(/root/);
  });
});

describe('content security policy', () => {
  it('lets the page load only its own files, so a hostile map cannot send data out', async () => {
    const policy = (await get('/')).headers.get('content-security-policy') ?? '';
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("script-src 'self'");
    expect(policy).toContain("connect-src 'self'");
    expect(policy).not.toMatch(/https?:|\*/);
  });
});
