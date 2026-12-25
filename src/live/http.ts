/**
 * The live HTTP API as a mountable handler (the workbench server calls handle() first) and a standalone
 * listener for ingest. Order of checks: Host (DNS rebinding), Origin, content type, token. Request bodies
 * are never logged; errors never echo them.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import type { SystemModel } from '../system/types.js';
import type { Subject } from './attribute.js';
import { literalSegments, SystemGraph } from './graph.js';
import { matchOverlay, whereOnMap } from './match.js';
import { isRecord, parseEnvelope } from './normalize.js';
import { ingestEnvelope } from './sources/ingest.js';
import { resolveWindow } from './store.js';
import { liveReportFromStore } from './test.js';
import {
  INGEST_PATH,
  LIVE_LIMITS,
  TOKEN_HEADER,
  type CreateLiveHandler,
  type LiveConfig,
  type LiveRecentResponse,
  type LiveSourcesResponse,
  type LiveStreamEvent,
  type Observation,
  type OtlpDecoder,
  type StartLiveListener,
} from './types.js';

const PREFIX = '/api/live/';
const POST_ROUTES: ReadonlySet<string> = new Set([INGEST_PATH, '/v1/traces', '/v1/metrics', '/v1/logs']);
const GET_ROUTES: ReadonlySet<string> = new Set(['overlay', 'recent', 'where', 'test', 'sources', 'stream'].map((r) => `${PREFIX}${r}`));
const JSON_TYPE = 'application/json';
const PROTOBUF_TYPE = 'application/x-protobuf';
const STREAM_INTERVAL_MS = 1000;
const STREAM_PING_MS = 25_000;
const STREAM_REFRESH_MS = 2000;
const STREAM_RECENT = 50;
/** A workbench opens one stream per tab; past this something is piling them up. */
const MAX_STREAM_CLIENTS = 32;
/** A stream client this far behind is dropped rather than buffered for. */
const STREAM_BACKLOG_BYTES = 1_048_576;
const DRAIN_LIMIT_BYTES = 4 * LIVE_LIMITS.maxBodyBytes;
const DRAIN_LIMIT_MS = 2000;

const gunzipAsync = promisify(gunzip);

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function isLoopbackName(name: string): boolean {
  const host = name.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host);
}

/** A call as the page has it from "recent". */
function subjectOf(text: string | null): Subject {
  let o: unknown;
  try {
    o = JSON.parse(text ?? '');
  } catch {
    o = undefined;
  }
  const source = isRecord(o) && isRecord(o.source) ? o.source : {};
  if (!isRecord(o) || typeof o.kind !== 'string' || typeof source.service !== 'string') throw new HttpError(400, 'invalid call (an observation as JSON)');
  const word = (key: 'method' | 'scheme' | 'host' | 'route' | 'path') => (typeof (o as Record<string, unknown>)[key] === 'string' ? { [key]: (o as Record<string, string>)[key] } : {});
  const attrs = isRecord(o.attrs) ? Object.fromEntries(Object.entries(o.attrs).filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) : undefined;
  return {
    service: source.service,
    kind: o.kind,
    ...word('method'),
    ...word('scheme'),
    ...word('host'),
    ...word('route'),
    ...word('path'),
    ...(typeof o.port === 'number' ? { port: o.port } : {}),
    ...(attrs ? { attrs: attrs as Subject['attrs'] } : {}),
  };
}

/** The name part of a Host header. */
function hostName(header: string): string {
  const match = /^(\[[^\]]*\]|[^:]*)(:\d+)?$/.exec(header.trim());
  return match ? match[1]!.replace(/^\[|\]$/g, '').toLowerCase() : '';
}

function originAllowed(origin: string, config: LiveConfig): boolean {
  if (config.origins?.includes(origin)) return true;
  try {
    const url = new URL(origin);
    return (url.protocol === 'http:' || url.protocol === 'https:') && (isLoopbackName(url.hostname) || url.hostname === '10.0.2.2');
  } catch {
    return false;
  }
}

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

function send(res: ServerResponse, status: number, body: string, type = JSON_TYPE, headers: Record<string, string> = {}): void {
  res.writeHead(status, {
    'content-type': type,
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  res.end(body);
}
const sendJson = (res: ServerResponse, status: number, value: unknown, headers?: Record<string, string>): void =>
  send(res, status, JSON.stringify(value), JSON_TYPE, headers);

/**
 * Reads and discards what is left of a refused request. Closing a socket with unread data resets it, and
 * the client would see that instead of the reply. Bounded in bytes and time.
 */
function drain(req: IncomingMessage): Promise<void> {
  if (req.complete || req.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    let size = 0;
    const done = (): void => {
      clearTimeout(timer);
      req.removeListener('data', count);
      resolve();
    };
    const count = (chunk: Buffer): void => {
      size += chunk.length;
      if (size > DRAIN_LIMIT_BYTES) done();
    };
    const timer = setTimeout(done, DRAIN_LIMIT_MS);
    req.on('data', count);
    req.once('end', done);
    req.once('error', done);
    req.once('close', done);
    req.resume();
  });
}

/** The body, refused past the limit. */
function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const tooLarge = (): void => {
      req.removeAllListeners('data');
      reject(new HttpError(413, 'request body too large'));
    };
    if (Number(req.headers['content-length']) > LIVE_LIMITS.maxBodyBytes) return tooLarge();
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > LIVE_LIMITS.maxBodyBytes) return tooLarge();
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => reject(new HttpError(400, 'request aborted')));
    req.on('aborted', () => reject(new HttpError(400, 'request aborted')));
  });
}

async function decodeBody(req: IncomingMessage): Promise<Buffer> {
  const encoding = (req.headers['content-encoding'] ?? 'identity').toLowerCase();
  if (encoding !== 'identity' && encoding !== 'gzip') throw new HttpError(415, 'unsupported content encoding');
  const body = await readBody(req);
  if (encoding !== 'gzip') return body;
  try {
    return await gunzipAsync(body, { maxOutputLength: LIVE_LIMITS.maxDecodedBytes });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new HttpError(413, 'decompressed body too large');
    throw new HttpError(400, 'invalid gzip body');
  }
}

function parseJsonBody(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid JSON');
  }
}

interface StreamClient {
  res: ServerResponse;
}

export const createLiveHandler: CreateLiveHandler<IncomingMessage, ServerResponse> = (options) => {
  const { store, listener } = options;
  const config = options.config ?? {};
  const now = options.now ?? (() => new Date());
  const log = options.log ?? (() => undefined);
  const loopback = isLoopbackName(listener.host);

  const clients = new Set<StreamClient>();
  let unsubscribe: (() => void) | undefined;
  let pending: { revision: number; accepted: number; services: Set<string>; events: Observation[] } | undefined;
  let emitTimer: NodeJS.Timeout | undefined;
  let pingTimer: NodeJS.Timeout | undefined;
  let refreshTimer: NodeJS.Timeout | undefined;
  let lastEmit = 0;
  let closed = false;

  let rateStart = 0;
  let rateCount = 0;
  let lastRefresh = 0;
  let decoder: OtlpDecoder | undefined = options.otlp;
  const segments = new WeakMap<SystemModel, string[]>();

  const rateLimit = (): void => {
    const time = performance.now();
    if (time - rateStart >= 1000) {
      rateStart = time;
      rateCount = 0;
    }
    if (++rateCount > LIVE_LIMITS.maxRequestsPerSecond) throw new HttpError(429, 'too many requests');
  };

  const system = async (): Promise<SystemModel | undefined> => {
    try {
      return await options.getSystem();
    } catch (err) {
      log(`live: the System model is unavailable (${(err as Error).name})`);
      return undefined;
    }
  };
  const requireSystem = async (): Promise<SystemModel> => {
    const model = await system();
    if (!model) throw new HttpError(503, 'no System model yet');
    return model;
  };
  /** Config with the model's literal path segments, so ids in them are not mistaken for data. */
  const ingestConfig = async (): Promise<LiveConfig> => {
    const model = await system();
    if (!model) return config;
    let literals = segments.get(model);
    if (!literals) segments.set(model, (literals = literalSegments(model, config)));
    return { ...config, keepSegments: [...(config.keepSegments ?? []), ...literals] };
  };
  /** Lines another process (`lay ingest`) appended. */
  const refresh = async (): Promise<void> => {
    if (performance.now() - lastRefresh < 1000 && lastRefresh) return;
    lastRefresh = performance.now();
    await store.refresh().catch((err: Error) => log(`live: could not re-read the store (${err.name})`));
  };

  // --- SSE ----------------------------------------------------------------------------------------

  const write = (chunk: string): void => {
    for (const client of clients) {
      if (client.res.writableLength > STREAM_BACKLOG_BYTES) client.res.destroy();
      else client.res.write(chunk);
    }
  };
  const emit = (): void => {
    emitTimer = undefined;
    if (!pending) return;
    lastEmit = performance.now();
    const event: LiveStreamEvent = { revision: pending.revision, at: now().toISOString(), accepted: pending.accepted, services: [...pending.services].sort() };
    let chunk = `event: live\ndata: ${JSON.stringify(event)}\n\n`;
    if (pending.events.length) {
      const events = pending.events.sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0)).slice(0, STREAM_RECENT);
      chunk += `event: recent\ndata: ${JSON.stringify({ events })}\n\n`;
    }
    pending = undefined;
    write(chunk);
  };
  const stopStreaming = (): void => {
    unsubscribe?.();
    unsubscribe = undefined;
    clearTimeout(emitTimer);
    clearInterval(pingTimer);
    clearInterval(refreshTimer);
    emitTimer = undefined;
    pending = undefined;
  };
  const startStreaming = (): void => {
    if (unsubscribe) return;
    unsubscribe = store.subscribe((event, observations) => {
      pending ??= { revision: event.revision, accepted: 0, services: new Set(), events: [] };
      pending.revision = event.revision;
      pending.accepted += event.accepted;
      for (const service of event.services) pending.services.add(service);
      pending.events = pending.events.concat(observations.slice(-STREAM_RECENT)).slice(-4 * STREAM_RECENT);
      emitTimer ??= setTimeout(emit, Math.max(0, lastEmit + STREAM_INTERVAL_MS - performance.now()));
    });
    pingTimer = setInterval(() => write(': ping\n\n'), STREAM_PING_MS);
    refreshTimer = setInterval(() => void refresh(), STREAM_REFRESH_MS);
    pingTimer.unref();
    refreshTimer.unref();
  };
  const stream = (req: IncomingMessage, res: ServerResponse): void => {
    if (clients.size >= MAX_STREAM_CLIENTS) throw new HttpError(503, 'too many event streams');
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write(`retry: 2000\n: connected\n\n`);
    const client = { res };
    clients.add(client);
    startStreaming();
    const drop = (): void => {
      clients.delete(client);
      if (!clients.size) stopStreaming();
    };
    res.on('close', drop);
    req.on('error', drop);
  };

  // --- routes -------------------------------------------------------------------------------------

  const ingest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const json = parseJsonBody(await decodeBody(req));
    if (isRecord(json) && Array.isArray(json.events) && json.events.length > LIVE_LIMITS.maxEventsPerRequest) {
      throw new HttpError(413, `too many events (max ${LIVE_LIMITS.maxEventsPerRequest})`);
    }
    const parsed = parseEnvelope(json);
    if (!parsed.ok) throw new HttpError(400, parsed.error);
    sendJson(res, 200, ingestEnvelope(store, parsed.envelope, { now: now().toISOString(), live: true, config: await ingestConfig() }));
  };

  const otlp = async (): Promise<OtlpDecoder> => {
    if (decoder) return decoder;
    try {
      const specifier = './sources/otlp.js';
      decoder = ((await import(/* @vite-ignore */ specifier)) as { otlpDecoder?: OtlpDecoder }).otlpDecoder;
    } catch {
      decoder = undefined;
    }
    if (!decoder) throw new HttpError(503, 'OTLP support is not available');
    return decoder;
  };

  const traces = async (req: IncomingMessage, res: ServerResponse, type: string): Promise<void> => {
    const body = await decodeBody(req);
    const parser = await otlp();
    const at = now().toISOString();
    const merged = await ingestConfig();
    let result: ReturnType<OtlpDecoder['parseTraces']>;
    try {
      const rules = { now: at, keepSegments: merged.keepSegments ?? [], capabilityHosts: merged.capabilityHosts ?? {} };
      result = parser.parseTraces(type === PROTOBUF_TYPE ? parser.decodeProtobuf(body) : parseJsonBody(body), rules);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, 'invalid trace request');
    }
    ingestEnvelope(store, { v: 1, events: result.observations }, { now: at, live: true, config: merged });
    for (const claim of result.claims) if (!merged.ignore?.services?.includes(claim.service)) store.claim(claim);
    send(res, 200, type === PROTOBUF_TYPE ? '' : '{}', type);
  };

  const windowOf = (url: URL, fallback?: string) => {
    try {
      return resolveWindow(url.searchParams.get('window') ?? fallback, now().toISOString());
    } catch {
      throw new HttpError(400, 'invalid window (15m, 1h, 24h, 7d or <iso>..<iso>)');
    }
  };

  const sourcesResponse = async (req: IncomingMessage): Promise<LiveSourcesResponse> => {
    const at = now().toISOString();
    const model = await system();
    const graph = model ? new SystemGraph(model, config) : undefined;
    const reporters = new Map<string, LiveSourcesResponse['reporters'][number]>();
    for (const claim of store.snapshot(resolveWindow('24h', at)).claims) {
      const key = `${claim.service}\u0000${claim.collector}`;
      const known = reporters.get(key);
      const sees = [...new Set([...(known?.sees ?? []), ...claim.sees])].sort();
      const latest = !known || claim.to >= known.lastSeen;
      const nodeId = graph?.resolveReporter(claim.service)?.id;
      reporters.set(key, {
        collector: claim.collector,
        service: claim.service,
        lastSeen: latest ? claim.to : known.lastSeen,
        sees,
        completeness: latest ? claim.completeness : known.completeness,
        ...(nodeId ? { nodeId } : {}),
      });
    }
    return {
      listener: { url: `http://${req.headers.host ?? `${listener.host}:${listener.port}`}`, ingestOnly: listener.ingestOnly },
      tokenRequired: !!options.token || !loopback,
      sources: options.sources?.() ?? [],
      reporters: [...reporters.keys()].sort().map((k) => reporters.get(k)!),
    };
  };

  const get = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    const route = url.pathname.slice(PREFIX.length);
    if (route === 'stream') return stream(req, res);
    await refresh();
    if (route === 'recent') {
      const raw = url.searchParams.get('limit');
      const limit = raw === null ? 100 : Number(raw);
      if (!Number.isInteger(limit) || limit < 0) throw new HttpError(400, 'invalid limit');
      const all = store.recent(Number.MAX_SAFE_INTEGER);
      const body: LiveRecentResponse = { events: all.slice(0, Math.min(limit, 500)), total: all.length };
      return sendJson(res, 200, body);
    }
    if (route === 'sources') return sendJson(res, 200, await sourcesResponse(req));
    const model = await requireSystem();
    const at = now().toISOString();
    if (route === 'where') {
      const call = subjectOf(url.searchParams.get('call'));
      return sendJson(res, 200, whereOnMap({ system: model, snapshot: store.snapshot(resolveWindow('24h', at)), config }, call));
    }
    if (route === 'overlay') {
      const window = windowOf(url);
      return sendJson(res, 200, matchOverlay({ system: model, snapshot: store.snapshot(window), config, now: at }));
    }
    const spec = url.searchParams.get('window');
    if (spec !== null) windowOf(url);
    return sendJson(res, 200, liveReportFromStore(model, store, { config, now: at, ...(spec !== null ? { window: spec } : {}) }));
  };

  const tokenOk = (req: IncomingMessage): boolean => {
    if (!options.token) return false;
    const header = req.headers[TOKEN_HEADER];
    return typeof header === 'string' && timingSafeEqual(digest(header), digest(options.token));
  };

  const route = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    if (loopback) {
      const name = hostName(req.headers.host ?? '');
      const allowed = isLoopbackName(name) || name === '10.0.2.2' || name === listener.host.toLowerCase() || !!config.allowedHosts?.some((h) => h.toLowerCase() === name);
      if (!allowed) throw new HttpError(403, 'host not allowed');
    }
    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (!originAllowed(origin, config)) throw new HttpError(403, 'origin not allowed');
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      if (origin === undefined) throw new HttpError(405, 'method not allowed');
      res.writeHead(204, {
        'access-control-allow-methods': 'GET, POST',
        'access-control-allow-headers': `content-type, content-encoding, ${TOKEN_HEADER}`,
        'access-control-max-age': '600',
        ...(req.headers['access-control-request-private-network'] === 'true' ? { 'access-control-allow-private-network': 'true' } : {}),
      });
      res.end();
      return;
    }

    const reading = req.method === 'GET' || req.method === 'HEAD';
    if (reading && (listener.ingestOnly || !loopback)) throw new HttpError(404, 'not found');
    // The Android emulator's name for this machine is an ordinary address on many LANs: a page there may
    // send, but cross-origin it may not read what was recorded.
    if (reading && origin !== undefined && !config.origins?.includes(origin) && new URL(origin).hostname === '10.0.2.2') {
      res.removeHeader('access-control-allow-origin');
      throw new HttpError(403, 'origin not allowed');
    }

    if (POST_ROUTES.has(url.pathname)) {
      if (req.method !== 'POST') throw new HttpError(405, 'method not allowed');
      const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      const binary = url.pathname !== INGEST_PATH;
      if (type !== JSON_TYPE && !(binary && type === PROTOBUF_TYPE)) throw new HttpError(415, 'unsupported content type');
      if ((options.token || !loopback) && !tokenOk(req)) throw new HttpError(401, `missing or wrong ${TOKEN_HEADER} header`);
      rateLimit();
      if (url.pathname === INGEST_PATH) return ingest(req, res);
      if (url.pathname === '/v1/traces') return traces(req, res, type);
      // Metrics and logs are accepted so exporters stay quiet, and dropped unread.
      req.resume();
      return send(res, 200, type === PROTOBUF_TYPE ? '' : '{}', type);
    }

    if (req.method !== 'GET') throw new HttpError(405, 'method not allowed');
    return get(req, res, url);
  };

  return {
    async handle(req, res) {
      let url: URL;
      try {
        url = new URL(req.url ?? '/', 'http://live.invalid');
      } catch {
        return false;
      }
      if (!POST_ROUTES.has(url.pathname) && !GET_ROUTES.has(url.pathname)) return false;
      try {
        if (closed) throw new HttpError(503, 'shutting down');
        await route(req, res, url);
      } catch (err) {
        const known = err instanceof HttpError;
        if (!known) log(`live: ${req.method} ${url.pathname} failed (${(err as Error).name})`);
        if (res.headersSent) res.destroy();
        else {
          await drain(req);
          if (!req.complete) res.setHeader('connection', 'close');
          sendJson(res, known ? err.status : 500, { error: known ? err.message : 'internal error' });
        }
      }
      return true;
    },
    async close() {
      closed = true;
      stopStreaming();
      for (const client of clients) client.res.end();
      clients.clear();
    },
  };
};

export const startLiveListener: StartLiveListener = async (options) => {
  const { listener } = options;
  if (!isLoopbackName(listener.host)) {
    if (!options.token) throw new Error(`listening on ${listener.host} needs a token (--token or the LAY_TOKEN variable)`);
    listener.ingestOnly = true;
  }
  const handler = createLiveHandler(options);
  const server = createServer((req, res) => {
    void handler.handle(req, res).then((handled) => {
      if (!handled) sendJson(res, 404, { error: 'not found' });
    });
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  const bare = listener.host.replace(/^\[|\]$/g, '');
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(listener.port, bare, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : listener.port;
  listener.port = port;
  return {
    url: `http://${bare.includes(':') ? `[${bare}]` : bare}:${port}`,
    port,
    async close() {
      await handler.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
};
