/**
 * The lay HTTP server (docs/DESIGN.md "src/server/index.ts" and "HTTP API").
 *
 * - JSON API over the current ModelIndex (`getIndex()` is called per request, so swapping the
 *   served index in watch mode takes effect immediately).
 * - SSE on /api/events: event "model" with a ModelEvent payload, "parts" with a PartsEvent, "security" with a SecurityEvent, comment pings every 25 s.
 * - System layer (src/system/types.ts): GET /api/system and /api/system/node?id=.
 * - /api/security and its buttons (src/security/service.ts). A route with `changes` answers only to lay's own page on
 *   this computer.
 * - POST /api/open, when an editor started lay: its own browser does not follow vscode: links, so the page asks here.
 * - Live traffic (src/live/http.ts), when a handler is given: /api/live/* and /v1/*, answered before
 *   the Host check below because that handler applies its own (the Android emulator alias and
 *   "live.allowedHosts" may send traffic).
 * - Static workbench UI from `uiDir` with SPA fallback to index.html.
 * - Binds 127.0.0.1 by default; when bound to a loopback address, requests whose Host header is
 *   not a loopback name are refused (DNS-rebinding protection: the API serves source code).
 * - /api/source only reads regular files inside `root` (lexical and real-path containment,
 *   case-insensitive on win32), and never a file that holds secrets (.env, key files).
 *
 * Only node built-ins are used.
 */
import { createReadStream, existsSync, promises as fsp, type Stats } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import type { EntityId, EntityKind, IssueKind, IssueSeverity, RelationKind } from '../model/types.js';
import { ISSUE_KINDS, RELATION_KINDS, STRUCTURE_KINDS, SYMBOL_KINDS } from '../model/types.js';
import type { SystemState, AggregateRequest, MetaResponse, ModelDiff, ModelEvent, OpenRequest, PartsEvent, SecurityEvent, SourceExcerpt, TableSortKey } from '../model/api.js';
import type { LiveHandler } from '../live/types.js';
import { ON_THE_NETWORK, Refused, type SecurityService } from '../security/service.js';
import { isSecretName } from '../system/runtime/secrets.js';
import { textOf } from '../text.js';
import {
  type ModelIndex,
  NotFoundError,
  aggregate,
  cycles,
  edgeDetail,
  entityDetail,
  findPaths,
  flow,
  issues,
  type IssuesQueryOptions,
  meta,
  relationDetail,
  search,
  summarize,
  table,
  tree,
} from '../query/index.js';
import { systemNodeDetail } from '../system/detail.js';
import { fileTouches } from '../system/touches.js';
import type { SystemModel } from '../system/types.js';

export interface ServerOptions {
  /** Default 4777; if taken, the next 10 ports are tried. 0 = any free port. */
  port?: number;
  /** Default 127.0.0.1 (never 0.0.0.0 by default). */
  host?: string;
  /** Absolute repo root, used by /api/source (reads must stay inside root). */
  root: string;
  /** Built UI directory (dist/ui). */
  uiDir: string;
  getIndex: () => ModelIndex;
  getDiff?: () => ModelDiff | undefined;
  /** The current System model; may wait for a scan in progress. Absent or undefined => /api/system is 404. */
  getSystem?: () => SystemModel | undefined | Promise<SystemModel | undefined>;
  /** The System model and its state, without waiting. Absent => /api/touches answers from the code alone and /api/meta has no `parts`. */
  peekSystem?: () => { model?: SystemModel; state: SystemState; failed?: string };
  /** The live traffic routes. The caller owns the handler and closes it. */
  live?: LiveHandler<http.IncomingMessage, http.ServerResponse>;
  /** The security check. The caller owns it and closes it. Absent => /api/security is 404. */
  security?: SecurityService;
  watching?: boolean;
  /** True while a scan saved earlier is served and the files are being read again behind it. */
  refreshing?: () => boolean;
  /** Why the background read of the files failed, if it did (shown next to the saved scan that is still served). */
  refreshFailed?: () => string | undefined;
  /** Asks the editor that started lay to open a file. Absent => /api/open is 404. */
  openFile?: (at: OpenRequest) => void;
  /** SSE keep-alive comment interval in ms (default 25000). */
  pingIntervalMs?: number;
  /** Where unexpected (500) errors are reported. Default: stderr. */
  log?: (line: string) => void;
}

export interface RunningServer {
  url: string;
  port: number;
  notify(event: ModelEvent): void;
  /** A scan of the System model has ended. The revision, which counts code models, stays. */
  notifyParts(event: PartsEvent): void;
  /** What the Security page shows has changed. */
  notifySecurity(revision: number): void;
  /** How many pages of lay are open and in view. */
  pages(): number;
  /** The routes that change something. */
  changing: readonly string[];
  close(): Promise<void>;
}

export const DEFAULT_PORT = 4777;
export const DEFAULT_HOST = '127.0.0.1';
// The only files served out of node_modules. The UI bundle holds no copy of elkjs, so that lay does not
// ship one: the page asks for these.
const VENDOR_FILES = new Map(['elk-api.js', 'elk-worker.min.js', 'elk.bundled.js'].map((name) => [`/vendor/elkjs/${name}`, `elkjs/lib/${name}`]));
const require = createRequire(import.meta.url);
const OWN_CLI = fileURLToPath(new URL('../cli.js', import.meta.url));

const PORT_FALLBACKS = 10;
const DEFAULT_PING_MS = 25_000;
const MAX_BODY_BYTES = 8 * 1024 * 1024;
/** A button of the page says little. */
const MAX_CHANGE_BYTES = 64 * 1024;
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const DEFAULT_SOURCE_CONTEXT = 6;
const MAX_SOURCE_CONTEXT = 500;
const IS_WIN = process.platform === 'win32';

const ENTITY_KINDS: readonly EntityKind[] = [...STRUCTURE_KINDS, ...SYMBOL_KINDS, 'external'];
const TABLE_SORT_KEYS: readonly TableSortKey[] = ['name', 'kind', 'file', 'loc', 'fanIn', 'fanOut', 'exported'];
const ISSUE_SEVERITIES: readonly IssueSeverity[] = ['error', 'warn', 'info'];

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
};

/** Content type for a static file path (by extension). */
export function contentTypeFor(file: string): string {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

const NOT_BUILT_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>lay</title>
<style>body{font:14px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;margin:3rem;color:#ddd;background:#1b1d21}code{color:#9cdcfe}</style>
</head>
<body>
<h1>lay</h1>
<p><code>UI not built: run npm run build</code></p>
<p>The JSON API is available under <code>/api/</code> (for example <a href="/api/meta" style="color:#9cdcfe">/api/meta</a>).</p>
</body>
</html>
`;

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

/** An error with an HTTP status, rendered as `{ "error": message }`. */
export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

function badRequest(message: string): HttpError {
  return new HttpError(400, message);
}

function isNotFound(err: unknown): boolean {
  return err instanceof NotFoundError || (err instanceof Error && err.name === 'NotFoundError');
}

// ---------------------------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------------------------

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function pathKey(p: string): string {
  const s = path.resolve(p);
  return IS_WIN ? s.toLowerCase() : s;
}

/** True if `child` equals `parent` or lies below it (case-insensitive on win32). */
export function isInside(parent: string, child: string): boolean {
  const p = pathKey(parent);
  const c = pathKey(child);
  if (c === p) return true;
  const withSep = p.endsWith(path.sep) ? p : p + path.sep;
  return c.startsWith(withSep);
}

/** Absolute in either POSIX or Windows terms (drive letters, UNC, leading slash or backslash). */
function isAbsoluteLike(p: string): boolean {
  return p.startsWith('/') || p.startsWith('\\') || /^[A-Za-z]:/.test(p) || path.isAbsolute(p) || path.win32.isAbsolute(p) || path.posix.isAbsolute(p);
}

async function statOrUndefined(p: string): Promise<Stats | undefined> {
  try {
    return await fsp.stat(p);
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// /api/source
// ---------------------------------------------------------------------------------------------

/**
 * A file inside `root`: 403 for absolute paths and anything that resolves (lexically or through links) outside
 * root, 404 for what is not there or not a file. `readable`: also 403 for secret files, by name.
 */
async function projectFile(root: string, file: string, readable: boolean): Promise<{ abs: string; real: string; rel: string; size: number }> {
  if (file.includes('\0')) throw badRequest('invalid file parameter');
  if (isAbsoluteLike(file)) throw new HttpError(403, 'forbidden: file must be a path relative to the project root');
  const rootAbs = path.resolve(root);
  const abs = path.resolve(rootAbs, toPosix(file));
  if (!isInside(rootAbs, abs) || pathKey(abs) === pathKey(rootAbs)) {
    throw new HttpError(403, 'forbidden: path escapes the project root');
  }
  let realRoot: string;
  try {
    realRoot = await fsp.realpath(rootAbs);
  } catch {
    throw new HttpError(404, `project root not found: ${toPosix(rootAbs)}`);
  }
  const rel = toPosix(path.relative(rootAbs, abs));
  if (readable && isSecretName(abs)) throw new HttpError(403, `forbidden: ${rel} holds secrets and is never shown`);
  let realFile: string;
  try {
    realFile = await fsp.realpath(abs);
  } catch {
    throw new HttpError(404, `file not found: ${rel}`);
  }
  if (!isInside(realRoot, realFile)) throw new HttpError(403, 'forbidden: path escapes the project root');
  // Again on the real file: a link or a Windows short name can point at a secrets file.
  if (readable && isSecretName(realFile)) throw new HttpError(403, `forbidden: ${rel} holds secrets and is never shown`);
  const st = await statOrUndefined(realFile);
  if (!st || !st.isFile()) throw new HttpError(404, `not a file: ${rel}`);
  return { abs, real: realFile, rel, size: st.size };
}

/** Read an excerpt of a file inside `root`, unless it holds secrets. */
export async function readSourceExcerpt(root: string, file: string, line?: number, context?: number): Promise<SourceExcerpt> {
  const { abs, real, rel, size } = await projectFile(root, file, true);
  if (size > MAX_SOURCE_BYTES) throw badRequest(`file too large to preview: ${rel}`);

  const text = textOf(await fsp.readFile(real));
  const all = text.split(/\r?\n/);
  if (all.length > 0 && all[all.length - 1] === '' && /\n$/.test(text)) all.pop();
  if (text === '') all.length = 0;
  const total = all.length;
  const ctx = Math.max(0, Math.min(MAX_SOURCE_CONTEXT, context ?? DEFAULT_SOURCE_CONTEXT));
  const highlight = Math.max(1, Math.min(line ?? 1, Math.max(1, total)));
  const startLine = Math.max(1, highlight - ctx);
  const endLine = Math.min(total, highlight + ctx);
  return {
    file: rel,
    absPath: toPosix(abs),
    startLine,
    lines: endLine >= startLine ? all.slice(startLine - 1, endLine) : [],
    highlight,
  };
}

// ---------------------------------------------------------------------------------------------
// Query parameter parsing
// ---------------------------------------------------------------------------------------------

class Params {
  constructor(private readonly sp: URLSearchParams) {}

  has(name: string): boolean {
    return this.sp.has(name);
  }

  /** Value, or undefined when absent/empty. */
  str(name: string): string | undefined {
    const v = this.sp.get(name);
    return v === null || v === '' ? undefined : v;
  }

  required(name: string): string {
    const v = this.str(name);
    if (v === undefined) throw badRequest(`missing required parameter: ${name}`);
    return v;
  }

  int(name: string): number | undefined {
    const v = this.str(name);
    if (v === undefined) return undefined;
    if (!/^[+-]?\d+$/.test(v.trim())) throw badRequest(`parameter ${name} must be an integer, got ${JSON.stringify(v)}`);
    const n = Number(v.trim());
    if (!Number.isSafeInteger(n)) throw badRequest(`parameter ${name} is out of range`);
    return n;
  }

  /** A number of things: 0 or more. */
  count(name: string): number | undefined {
    const n = this.int(name);
    if (n !== undefined && n < 0) throw badRequest(`parameter ${name} must be >= 0`);
    return n;
  }

  bool(name: string): boolean | undefined {
    const raw = this.sp.get(name);
    if (raw === null) return undefined;
    const v = raw.trim().toLowerCase();
    if (v === 'true' || v === '1' || v === 'yes' || v === 'on') return true;
    if (v === 'false' || v === '0' || v === 'no' || v === 'off' || v === '') return false;
    throw badRequest(`parameter ${name} must be true or false, got ${JSON.stringify(raw)}`);
  }

  /** Comma-separated and/or repeated values, trimmed, empties dropped. */
  list(name: string): string[] {
    const out: string[] = [];
    for (const v of this.sp.getAll(name)) {
      for (const part of v.split(',')) {
        const t = part.trim();
        if (t) out.push(t);
      }
    }
    return out;
  }

  oneOf<T extends string>(name: string, allowed: readonly T[]): T | undefined {
    const v = this.str(name);
    if (v === undefined) return undefined;
    if (!(allowed as readonly string[]).includes(v)) throw badRequest(`parameter ${name} must be one of ${allowed.join(', ')}, got ${JSON.stringify(v)}`);
    return v as T;
  }

  /** Comma-joined / repeated values that must all be in `allowed`; undefined when none given. Order follows `allowed`. */
  listOf<T extends string>(name: string, allowed: readonly T[]): T[] | undefined {
    const list = this.list(name);
    if (!list.length) return undefined;
    for (const v of list) {
      if (!(allowed as readonly string[]).includes(v)) throw badRequest(`unknown value in ${name}: ${JSON.stringify(v)} (allowed: ${allowed.join(', ')})`);
    }
    return allowed.filter((a) => list.includes(a));
  }

  relationKinds(name: string): RelationKind[] | undefined {
    const list = this.list(name);
    return list.length ? validateRelationKinds(list, name) : undefined;
  }

  entityKinds(name: string): EntityKind[] | undefined {
    const list = this.list(name);
    if (!list.length) return undefined;
    const out = new Set<EntityKind>();
    for (const k of list) {
      if (k === 'symbol') SYMBOL_KINDS.forEach((s) => out.add(s));
      else if (k === 'structure') STRUCTURE_KINDS.forEach((s) => out.add(s));
      else if ((ENTITY_KINDS as readonly string[]).includes(k)) out.add(k as EntityKind);
      else throw badRequest(`unknown entity kind in ${name}: ${JSON.stringify(k)}`);
    }
    return ENTITY_KINDS.filter((k) => out.has(k));
  }
}

function validateRelationKinds(list: readonly string[], name: string): RelationKind[] {
  for (const k of list) {
    if (!(RELATION_KINDS as readonly string[]).includes(k)) throw badRequest(`unknown relation kind in ${name}: ${JSON.stringify(k)}`);
  }
  return [...new Set(list)] as RelationKind[];
}

function stringArray(v: unknown, name: string): string[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw badRequest(`${name} must be an array of strings`);
  return v as string[];
}

/** Validate a POST /api/aggregate body. */
export function parseAggregateRequest(body: unknown): AggregateRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('body must be a JSON object (AggregateRequest)');
  const b = body as Record<string, unknown>;
  const req: AggregateRequest = { expanded: b.expanded === undefined || b.expanded === null ? [] : stringArray(b.expanded, 'expanded') };
  if (b.root !== undefined && b.root !== null && b.root !== '') {
    if (typeof b.root !== 'string') throw badRequest('root must be a string');
    req.root = b.root;
  }
  if (b.kinds !== undefined && b.kinds !== null) {
    // an empty list is an answer too: no kind of link
    req.kinds = validateRelationKinds(stringArray(b.kinds, 'kinds'), 'kinds');
  }
  for (const key of ['externals', 'hideTests'] as const) {
    const v = b[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'boolean') throw badRequest(`${key} must be a boolean`);
    req[key] = v;
  }
  if (b.maxNodes !== undefined && b.maxNodes !== null) {
    if (typeof b.maxNodes !== 'number' || !Number.isInteger(b.maxNodes) || b.maxNodes < 0) throw badRequest('maxNodes must be a whole number, 0 or more');
    req.maxNodes = b.maxNodes;
  }
  return req;
}

// ---------------------------------------------------------------------------------------------
// Host check
// ---------------------------------------------------------------------------------------------

function isLoopbackName(h: string): boolean {
  return h === 'localhost' || h === '::1' || h === '[::1]' || /^127(\.\d{1,3}){3}$/.test(h) || h.endsWith('.localhost');
}

/** True when a server bound to `host` is for this computer only. Otherwise the Host header is not checked. */
export function isLoopbackBind(host: string): boolean {
  return isLoopbackName(host.toLowerCase());
}

function hostnameOf(hostHeader: string): string {
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    return end >= 0 ? h.slice(0, end + 1) : h;
  }
  const colon = h.lastIndexOf(':');
  return colon >= 0 ? h.slice(0, colon) : h;
}

// ---------------------------------------------------------------------------------------------
// Response helpers
// ---------------------------------------------------------------------------------------------

/** The workbench loads everything from this server; the policy blocks any outside request a pack could cause. */
const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
} as const;

function sendJson(res: http.ServerResponse, status: number, body: unknown, head = false, extra?: Record<string, string>): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const text = JSON.stringify(body);
  res.writeHead(status, {
    ...BASE_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(text)),
    'Cache-Control': 'no-store',
    ...extra,
  });
  res.end(head ? undefined : text);
}

function sendError(res: http.ServerResponse, status: number, message: string, extra?: Record<string, string>): void {
  sendJson(res, status, { error: message }, false, extra);
}

function readBody(req: http.IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        reject(new HttpError(413, `request body too large (max ${limit} bytes)`));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

async function readJson(req: http.IncomingMessage, limit = MAX_BODY_BYTES): Promise<unknown> {
  const text = await readBody(req, limit);
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text);
  } catch {
    throw badRequest('body is not valid JSON');
  }
}

/** Browsers name the page's address with every POST; only lay's own page has this server's. */
function fromOwnPage(req: http.IncomingMessage): boolean {
  try {
    return new URL(req.headers.origin ?? '').host === req.headers.host;
  } catch {
    return false;
  }
}

/** The body of a request that changes something, when it comes from lay's own page on this computer. */
async function changeOf(req: http.IncomingMessage, isLocal: boolean): Promise<unknown> {
  if (!isLocal) throw new HttpError(403, ON_THE_NETWORK);
  if (!fromOwnPage(req)) throw new HttpError(403, 'forbidden: only lay’s own page may ask this');
  // a form of another site cannot send this type
  if (!/^application\/json\s*(?:;|$)/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'the body must be application/json');
  return readJson(req, MAX_CHANGE_BYTES).catch((err: unknown) => {
    throw err instanceof HttpError ? badRequest(err.message) : err;
  });
}

function parseOpenRequest(body: unknown): OpenRequest {
  const { file, line, col } = (body ?? {}) as Record<string, unknown>;
  if (typeof file !== 'string' || !file) throw badRequest('file must be a path');
  for (const n of [line, col]) if (n !== undefined && !(Number.isInteger(n) && (n as number) > 0)) throw badRequest('line and col must be whole numbers from 1');
  return { file, line: line as number | undefined, col: col as number | undefined };
}

// ---------------------------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------------------------

interface RouteContext {
  ix: () => ModelIndex;
  params: Params;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  /** Of a route with `changes`. */
  change?: unknown;
}

type RouteHandler = (ctx: RouteContext) => unknown | Promise<unknown>;

interface Route {
  method: 'GET' | 'POST';
  handler: RouteHandler;
  /** The handler writes the response itself (SSE). */
  raw?: boolean;
  /** It changes something: every request goes through `changeOf` first. */
  changes?: true;
}

function listenOnce(server: http.Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error): void => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

function urlHost(host: string): string {
  if (host === '0.0.0.0' || host === '') return '127.0.0.1';
  if (host === '::') return '[::1]';
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

function partsOf({ model, state, failed }: { model?: SystemModel; state: SystemState; failed?: string }): NonNullable<MetaResponse['parts']> {
  const how = { state, ...(failed ? { failed } : {}) };
  if (!model) return how;
  const packs = model.packs.filter((p) => p.applied).map((p) => p.name).sort();
  return { ...how, parts: model.nodes.length, links: model.links.length, packs, generatedAt: model.generatedAt };
}

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const host = options.host ?? DEFAULT_HOST;
  const requestedPort = options.port ?? DEFAULT_PORT;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) throw new Error(`invalid port: ${requestedPort}`);
  const root = path.resolve(options.root);
  const uiDir = path.resolve(options.uiDir);
  const pingMs = options.pingIntervalMs ?? DEFAULT_PING_MS;
  const log = options.log ?? ((line: string) => process.stderr.write(line.endsWith('\n') ? line : line + '\n'));
  const checkHost = isLoopbackBind(host);
  const allowedHost = host.toLowerCase();

  let revision = 0;
  let closing: Promise<void> | undefined;
  const clients = new Set<http.ServerResponse>();
  /** Those of them that are a page of lay. */
  const pages = new Set<http.ServerResponse>();

  const security = (): SecurityService => {
    if (!options.security) throw new HttpError(404, 'this server has no security check');
    return options.security;
  };

  const currentSystem = async (): Promise<SystemModel> => {
    const system = await options.getSystem?.();
    if (!system) {
      const why = options.peekSystem?.().failed;
      throw new HttpError(404, options.getSystem ? `no System model: the System scan failed ${why ? `(${why})` : '(see the server log)'}` : 'this server has no System model');
    }
    return system;
  };

  const routes: Record<string, Route> = {
    '/api/meta': {
      method: 'GET',
      handler: ({ ix }) => ({
        ...meta(ix(), { revision, watching: !!options.watching, hasDiff: !!options.getDiff?.(), refreshing: !!options.refreshing?.(), ...(options.refreshFailed?.() ? { refreshFailed: options.refreshFailed() } : {}) }),
        ...(options.peekSystem ? { parts: partsOf(options.peekSystem()) } : {}),
        ...(options.security ? { security: options.security.brief() } : {}),
        ...(existsSync(OWN_CLI) ? { own: { node: process.execPath, cli: OWN_CLI } } : {}),
      }),
    },
    '/api/touches': {
      method: 'GET',
      handler: ({ ix, params }) => {
        const file = params.required('file');
        const { model, state } = options.peekSystem?.() ?? { state: 'failed' as const };
        const touched = fileTouches(ix(), model, state, file);
        if (!touched) throw new HttpError(404, `not in the scan: ${file}`);
        const failure = options.refreshFailed?.();
        return { ...touched, ...(options.refreshing?.() ? { refreshing: true } : {}), ...(failure ? { refreshFailed: failure } : {}) };
      },
    },
    '/api/tree': { method: 'GET', handler: ({ ix, params }) => tree(ix(), params.str('id')) },
    '/api/entity': { method: 'GET', handler: ({ ix, params }) => entityDetail(ix(), params.required('id')) },
    '/api/relation': { method: 'GET', handler: ({ ix, params }) => relationDetail(ix(), params.required('id')) },
    '/api/search': {
      method: 'GET',
      handler: ({ ix, params }) => {
        const opts: { kinds?: EntityKind[]; limit?: number } = {};
        const kinds = params.entityKinds('kinds');
        const limit = params.count('limit');
        if (kinds) opts.kinds = kinds;
        if (limit !== undefined) opts.limit = limit;
        return search(ix(), params.str('q') ?? '', opts);
      },
    },
    '/api/aggregate': {
      method: 'POST',
      handler: async ({ ix, req }) => {
        return aggregate(ix(), parseAggregateRequest(await readJson(req)));
      },
    },
    '/api/edge': {
      method: 'GET',
      handler: ({ ix, params }) => {
        const from = params.required('from');
        const to = params.required('to');
        const req: Omit<AggregateRequest, 'expanded' | 'root'> & { expanded?: EntityId[]; root?: EntityId } = {};
        const kinds = params.relationKinds('kinds');
        const externals = params.bool('externals');
        const hideTests = params.bool('hideTests');
        if (kinds) req.kinds = kinds;
        if (externals !== undefined) req.externals = externals;
        if (hideTests !== undefined) req.hideTests = hideTests;
        const maxNodes = params.count('maxNodes');
        if (maxNodes !== undefined) req.maxNodes = maxNodes;
        // Optional exact mode (same frontier as the aggregate request that drew the edge).
        if (params.has('expanded')) req.expanded = params.list('expanded');
        const root = params.str('root');
        if (root !== undefined) req.root = root;
        return edgeDetail(ix(), from, to, req);
      },
    },
    '/api/flow': {
      method: 'GET',
      handler: ({ ix, params }) => {
        const opts: { id: EntityId; direction: 'out' | 'in'; kinds?: RelationKind[]; depth?: number } = {
          id: params.required('id'),
          direction: params.oneOf('direction', ['out', 'in'] as const) ?? 'out',
        };
        const kinds = params.relationKinds('kinds');
        const depth = params.count('depth');
        if (kinds) opts.kinds = kinds;
        if (depth !== undefined) opts.depth = depth;
        return flow(ix(), opts);
      },
    },
    '/api/path': {
      method: 'GET',
      handler: ({ ix, params }) => {
        const from = params.required('from');
        const to = params.required('to');
        const opts: { kinds?: RelationKind[]; max?: number } = {};
        const kinds = params.relationKinds('kinds');
        const max = params.count('max');
        if (kinds) opts.kinds = kinds;
        if (max !== undefined) opts.max = max;
        return findPaths(ix(), from, to, opts);
      },
    },
    '/api/summary': { method: 'GET', handler: ({ ix, params }) => summarize(ix(), params.required('id')) },
    '/api/table': {
      method: 'GET',
      handler: ({ ix, params }) => {
        const opts: Parameters<typeof table>[1] = {};
        const kind = params.oneOf('kind', [...ENTITY_KINDS, 'symbol', 'structure'] as const);
        const parent = params.str('parent');
        const sort = params.oneOf('sort', TABLE_SORT_KEYS);
        const dir = params.oneOf('dir', ['asc', 'desc'] as const);
        const limit = params.count('limit');
        const offset = params.count('offset');
        const q = params.str('q');
        if (kind) opts.kind = kind;
        if (parent) opts.parent = parent;
        if (sort) opts.sort = sort;
        if (dir) opts.dir = dir;
        if (limit !== undefined) opts.limit = limit;
        if (offset !== undefined) opts.offset = offset;
        if (q !== undefined) opts.q = q;
        return table(ix(), opts);
      },
    },
    '/api/cycles': { method: 'GET', handler: ({ ix }) => cycles(ix()) },
    '/api/issues': {
      method: 'GET',
      handler: ({ ix, params }) => {
        const opts: IssuesQueryOptions = {};
        const severity = params.listOf<IssueSeverity>('severity', ISSUE_SEVERITIES);
        const kind = params.listOf<IssueKind>('kind', ISSUE_KINDS);
        const scope = params.str('scope');
        const q = params.str('q');
        const limit = params.count('limit');
        const offset = params.count('offset');
        if (severity) opts.severity = severity;
        if (kind) opts.kind = kind;
        if (scope !== undefined) opts.scope = scope;
        if (q !== undefined) opts.q = q;
        if (limit !== undefined) opts.limit = limit;
        if (offset !== undefined) opts.offset = offset;
        return issues(ix(), opts);
      },
    },
    '/api/source': {
      method: 'GET',
      handler: ({ params }) => {
        const line = params.int('line');
        if (line !== undefined && line < 1) throw badRequest('parameter line must be >= 1');
        const context = params.count('context');
        return readSourceExcerpt(root, params.required('file'), line, context);
      },
    },
    '/api/diff': {
      method: 'GET',
      handler: ({ params }) => {
        const d = options.getDiff?.();
        // none=1: for one who only wants to know if there is one
        if (!d && params.bool('none')) return null;
        if (!d) throw new HttpError(404, 'no diff loaded (start with: lay serve --diff <git-ref>)');
        return d;
      },
    },
    // wait=0: the last model at once, when there is one
    '/api/system': { method: 'GET', handler: ({ params }) => (params.bool('wait') === false ? options.peekSystem?.().model : undefined) ?? currentSystem() },
    '/api/system/node': {
      method: 'GET',
      handler: async ({ params }) => {
        const id = params.required('id');
        const detail = systemNodeDetail(await currentSystem(), id);
        if (!detail) throw new HttpError(404, `no such System node: ${id}`);
        return detail;
      },
    },
    '/api/security': { method: 'GET', handler: () => security().answer() },
    '/api/security/check': { method: 'POST', changes: true, handler: ({ change }) => security().check(change) },
    '/api/security/snooze': { method: 'POST', changes: true, handler: ({ change }) => security().snooze(change) },
    '/api/security/unsnooze': { method: 'POST', changes: true, handler: ({ change }) => security().unsnooze(change) },
    '/api/security/settings': { method: 'POST', changes: true, handler: ({ change }) => security().settings(change) },
    '/api/open': {
      method: 'POST',
      handler: async ({ req }) => {
        if (!options.openFile) throw new HttpError(404, 'no editor started lay');
        if (!fromOwnPage(req)) throw new HttpError(403, 'forbidden: only lay’s own page may ask this');
        const { file, ...at } = parseOpenRequest(await readJson(req));
        options.openFile({ file: (await projectFile(root, file, false)).rel, ...at });
        return {};
      },
    },
    '/api/events': { method: 'GET', raw: true, handler: ({ req, res, params }) => openEvents(req, res, params.has('page')) },
  };

  function openEvents(req: http.IncomingMessage, res: http.ServerResponse, saysPage: boolean): void {
    if (closing) {
      sendError(res, 503, 'server is shutting down');
      return;
    }
    res.writeHead(200, {
      ...BASE_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    req.socket.setNoDelay(true);
    req.socket.setKeepAlive(true);
    res.write(`retry: 3000\n: connected r${revision}\n\n`);
    clients.add(res);
    // a page of another site can open this too, but the browser says so
    const isPage = saysPage && ['same-origin', undefined].includes(req.headers['sec-fetch-site'] as string | undefined);
    if (isPage) pages.add(res);
    const drop = (): void => {
      clients.delete(res);
      pages.delete(res);
    };
    req.on('close', drop);
    res.on('close', drop);
    res.on('error', drop);
    if (isPage) options.security?.pageOpened();
  }

  function broadcast(chunk: string): void {
    for (const c of clients) {
      if (c.writableEnded || c.destroyed) {
        clients.delete(c);
        continue;
      }
      try {
        c.write(chunk);
      } catch {
        clients.delete(c);
      }
    }
  }

  async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const route = Object.prototype.hasOwnProperty.call(routes, url.pathname) ? routes[url.pathname] : undefined;
    if (!route) {
      sendError(res, 404, `unknown endpoint: ${url.pathname}`);
      return;
    }
    const head = method === 'HEAD' && route.method === 'GET' && !route.raw;
    if (method !== route.method && !head) {
      sendError(res, 405, `method ${method} not allowed on ${url.pathname} (use ${route.method})`, { Allow: route.method });
      return;
    }
    const ctx: RouteContext = { ix: options.getIndex, params: new Params(url.searchParams), req, res };
    if (route.raw) {
      await route.handler(ctx);
      return;
    }
    if (route.changes) ctx.change = await changeOf(req, checkHost);
    const result = await route.handler(ctx);
    sendJson(res, 200, result, head);
  }

  async function handleStatic(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      sendError(res, 405, `method ${method} not allowed`, { Allow: 'GET, HEAD' });
      return;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(url.pathname);
    } catch {
      throw badRequest('malformed URL path');
    }
    if (decoded.includes('\0')) throw badRequest('malformed URL path');
    if (decoded.startsWith('/vendor/')) {
      await serveVendor(res, decoded, method === 'HEAD');
      return;
    }
    const indexFile = path.join(uiDir, 'index.html');
    const indexStat = await statOrUndefined(indexFile);
    if (!indexStat || !indexStat.isFile()) {
      const body = method === 'HEAD' ? undefined : NOT_BUILT_HTML;
      res.writeHead(200, {
        ...BASE_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': String(Buffer.byteLength(NOT_BUILT_HTML)),
        'Cache-Control': 'no-store',
      });
      res.end(body);
      return;
    }
    const rel = toPosix(decoded).replace(/^\/+/, '');
    if (rel !== '' && !rel.endsWith('/')) {
      const abs = path.resolve(uiDir, rel);
      if (isInside(uiDir, abs) && pathKey(abs) !== pathKey(uiDir)) {
        const st = await statOrUndefined(abs);
        if (st && st.isFile()) {
          await sendFile(res, abs, st, method === 'HEAD', /^assets\//.test(rel) ? 'public, max-age=31536000, immutable' : 'no-cache');
          return;
        }
      }
    }
    // A file that is not there is told, not answered with the page: a page left open over an update asks for the
    // scripts of the older one. Addresses of the page itself have no file name in their first part.
    if (/^assets(?:\/|$)|^api(?:\/|$)|^[^/]+\.[a-z0-9]+$/i.test(rel)) return sendError(res, 404, 'not found');
    // SPA fallback: every other path serves index.html.
    await sendFile(res, indexFile, indexStat, method === 'HEAD', 'no-cache');
  }

  async function serveVendor(res: http.ServerResponse, decoded: string, head: boolean): Promise<void> {
    const file = VENDOR_FILES.get(decoded);
    const found = file && require.resolve(file);
    if (!found) sendError(res, 404, 'not found');
    else await sendFile(res, found, await fsp.stat(found), head, 'no-cache');
  }

  async function sendFile(res: http.ServerResponse, file: string, st: Stats, head: boolean, cacheControl: string): Promise<void> {
    res.writeHead(200, {
      ...BASE_HEADERS,
      'Content-Type': contentTypeFor(file),
      'Content-Length': String(st.size),
      'Cache-Control': cacheControl,
      'Last-Modified': st.mtime.toUTCString(),
    });
    if (head) {
      res.end();
      return;
    }
    try {
      await pipeline(createReadStream(file), res);
    } catch {
      res.destroy();
    }
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const rawUrl = req.url ?? '/';
    let url: URL;
    try {
      url = rawUrl.startsWith('/') ? new URL(`http://localhost${rawUrl}`) : new URL(rawUrl);
    } catch {
      sendError(res, 400, 'malformed request URL');
      return;
    }
    // Before the Host check: the live handler does its own, and answers false for every other path.
    if (options.live && (await options.live.handle(req, res))) return;
    if (checkHost && req.headers.host) {
      const name = hostnameOf(req.headers.host);
      if (!isLoopbackName(name) && name !== allowedHost) {
        sendError(res, 403, `forbidden host: ${name} (lay only answers to localhost)`);
        return;
      }
    }
    try {
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) await handleApi(req, res, url);
      else await handleStatic(req, res, url);
    } catch (err) {
      if (err instanceof HttpError || err instanceof Refused) sendError(res, err.status, err.message);
      else if (isNotFound(err)) sendError(res, 404, (err as Error).message);
      else {
        const message = err instanceof Error ? err.message : String(err);
        log(`lay server: ${req.method} ${url.pathname} failed: ${err instanceof Error && err.stack ? err.stack : message}`);
        sendError(res, 500, message || 'internal error');
      }
    }
  }

  const server = http.createServer((req, res) => {
    void handle(req, res);
  });
  server.on('clientError', (_err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });

  // Listen, falling back to the next ports when the requested one is taken.
  const attempts = requestedPort === 0 ? 1 : Math.min(PORT_FALLBACKS + 1, 65536 - requestedPort);
  let lastErr: unknown;
  let listening = false;
  for (let i = 0; i < attempts; i++) {
    try {
      await listenOnce(server, requestedPort + i, host);
      listening = true;
      break;
    } catch (err) {
      lastErr = err;
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    }
  }
  if (!listening) {
    const last = requestedPort + attempts - 1;
    const e = new Error(`could not listen on ${host}: ports ${requestedPort}-${last} are in use`);
    (e as Error & { cause?: unknown }).cause = lastErr;
    throw e;
  }
  const port = (server.address() as AddressInfo).port;

  const pingTimer = setInterval(() => broadcast(': ping\n\n'), Math.max(10, pingMs));
  pingTimer.unref();

  return {
    url: `http://${urlHost(host)}:${port}`,
    port,
    notify(event: ModelEvent): void {
      if (typeof event.revision === 'number' && Number.isFinite(event.revision)) revision = event.revision;
      broadcast(`event: model\ndata: ${JSON.stringify(event)}\n\n`);
    },
    notifyParts(event: PartsEvent): void {
      broadcast(`event: parts\ndata: ${JSON.stringify(event)}\n\n`);
    },
    notifySecurity(changed: number): void {
      broadcast(`event: security\ndata: ${JSON.stringify({ revision: changed } satisfies SecurityEvent)}\n\n`);
    },
    pages: () => pages.size,
    changing: Object.keys(routes).filter((name) => routes[name].changes),
    close(): Promise<void> {
      if (closing) return closing;
      closing = new Promise<void>((resolve) => {
        clearInterval(pingTimer);
        for (const c of clients) {
          try {
            c.end();
          } catch {
            /* ignore */
          }
        }
        clients.clear();
        pages.clear();
        server.close(() => resolve());
        server.closeAllConnections();
      });
      return closing;
    },
  };
}
