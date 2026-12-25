/**
 * Access logs (builtin 'logfile'): Traefik JSON, nginx/Apache "combined" and Caddy JSON, imported once or
 * followed. Read from a line: time, method, host, path, status, duration, router/logger name and the
 * User-Agent (reduced to a sender id and dropped). Client addresses, users, referrers, query strings and
 * headers never reach an object.
 *
 * Re-importing is idempotent: the byte offset is remembered per hash of the file's first 4 KiB. A file
 * shorter than that is remembered by the hash of what it had, so it can still grow.
 */
import { createHash } from 'node:crypto';
import { realpathSync, watch, type FSWatcher } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import * as path from 'node:path';
import { compareStrings } from '../../model/types.js';
import { callerFromUserAgent, isRecord, normalizeHost, normalizeTarget } from '../normalize.js';
import {
  LIVE_VERSION,
  type CoverageClaim,
  type ImportLogFile,
  type ImportResult,
  type LiveConfig,
  type LiveSource,
  type LogFormat,
  type NormalizeOptions,
  type ParseLogLine,
  type WireObservation,
} from '../types.js';
import { ingestEnvelope } from './ingest.js';

const FORMATS: ReadonlySet<string> = new Set<LogFormat>(['traefik', 'nginx', 'caddy']);
/** Service of a Traefik request no router matched. It names no process, so it vouches for none. */
const NO_ROUTER = 'traefik';
const HEAD_BYTES = 4096;
const CHUNK_BYTES = 1_048_576;
const MAX_LINE_BYTES = 1_048_576;
const BATCH = 1000;
const POLL_MS = 1000;
const STATE_KEY = 'logfile:offsets';
const MAX_FILES = 100;

interface Entry {
  /** Request start, ms. */
  time: number;
  method: string;
  /** Request target as logged: path and query, or an absolute URL. */
  target: string;
  host?: string;
  scheme?: string;
  status?: number;
  durationMs?: number;
  service?: string;
  userAgent?: string;
}

// ---------------------------------------------------------------------------------------------
// Formats
// ---------------------------------------------------------------------------------------------

/** Parse a JSON line keeping only the listed keys (and array items): everything else is never held. */
function pickJson(line: string, keys: ReadonlySet<string>): Record<string, unknown> | undefined {
  if (!line.startsWith('{')) return undefined;
  try {
    const value: unknown = JSON.parse(line, function (this: unknown, key: string, item: unknown) {
      return key === '' || Array.isArray(this) || keys.has(key) ? item : undefined;
    });
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

const str = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const status = (value: unknown): number | undefined => {
  const n = num(value);
  return n !== undefined && Number.isInteger(n) && n >= 100 && n <= 599 ? n : undefined;
};
const isoTime = (value: unknown): number =>
  // Traefik writes nanoseconds; Date.parse is only specified for milliseconds.
  typeof value === 'string' ? Date.parse(value.replace(/(\.\d{3})\d+/, '$1')) : NaN;

const TRAEFIK_KEYS: ReadonlySet<string> = new Set([
  'StartUTC',
  'StartLocal',
  'time',
  'Duration',
  'RequestMethod',
  'RequestPath',
  'RequestHost',
  'RequestScheme',
  'DownstreamStatus',
  'OriginStatus',
  'ServiceName',
  'RouterName',
  'request_User-Agent',
]);

function traefik(line: string): Entry | undefined {
  const row = pickJson(line, TRAEFIK_KEYS);
  if (!row) return undefined;
  const method = str(row.RequestMethod);
  const target = str(row.RequestPath);
  if (!method || !target) return undefined;
  const upstream = str(row.ServiceName) ?? str(row.RouterName);
  if (upstream?.endsWith('@internal')) return undefined; // dashboard, ping and redirects, not an application
  const ns = num(row.Duration);
  const durationMs = ns === undefined ? undefined : Math.round(ns / 1e4) / 100;
  let time = isoTime(row.StartUTC ?? row.StartLocal);
  if (Number.isNaN(time)) time = isoTime(row.time) - Math.round(durationMs ?? 0); // "time" is when it was logged
  const entry: Entry = { time, method, target, service: upstream?.replace(/@[^@]*$/, '') ?? NO_ROUTER };
  const host = str(row.RequestHost);
  if (host) entry.host = host;
  const scheme = str(row.RequestScheme);
  if (scheme) entry.scheme = scheme;
  const code = status(row.DownstreamStatus) ?? status(row.OriginStatus);
  if (code !== undefined) entry.status = code;
  if (durationMs !== undefined) entry.durationMs = durationMs;
  const agent = str(row['request_User-Agent']);
  if (agent) entry.userAgent = agent;
  return entry;
}

const CADDY_KEYS: ReadonlySet<string> = new Set(['ts', 'duration', 'status', 'logger', 'request', 'method', 'host', 'uri', 'headers', 'User-Agent', 'tls']);
const CADDY_ACCESS = 'http.log.access';

function caddy(line: string, config: LiveConfig | undefined): Entry | undefined {
  const row = pickJson(line, CADDY_KEYS);
  if (!row || !isRecord(row.request)) return undefined;
  const logger = str(row.logger);
  // Caddy's error and admin logs carry a request too: only access logs count.
  if (logger && !logger.startsWith(CADDY_ACCESS)) return undefined;
  const method = str(row.request.method);
  const target = str(row.request.uri);
  if (!method || !target) return undefined;
  const seconds = num(row.duration);
  const durationMs = seconds === undefined ? undefined : Math.round(seconds * 1e5) / 100;
  const logged = num(row.ts) !== undefined ? Math.round((row.ts as number) * 1000) : isoTime(row.ts);
  // "http.log.access.shop" is the logger "shop"; live.services may also name the whole logger.
  const named = logger && config?.services && Object.hasOwn(config.services, logger) ? logger : logger?.slice(CADDY_ACCESS.length + 1);
  const entry: Entry = { time: logged - Math.round(durationMs ?? 0), method, target, service: named || 'caddy' };
  const host = str(row.request.host);
  if (host) entry.host = host;
  entry.scheme = row.request.tls ? 'https' : 'http';
  const code = status(row.status);
  if (code !== undefined) entry.status = code;
  if (durationMs !== undefined) entry.durationMs = durationMs;
  const headers = row.request.headers;
  const agent = isRecord(headers) && Array.isArray(headers['User-Agent']) ? str(headers['User-Agent'][0]) : undefined;
  if (agent) entry.userAgent = agent;
  return entry;
}

// $remote_addr - $remote_user [$time_local] "$request" $status $body_bytes_sent "$http_referer" "$http_user_agent"
// Only the time, the request line, the status and the User-Agent are captured.
const COMBINED = /^\S+ \S+ [^[\]]*\[([^\]]+)\] "((?:[^"\\]|\\.)*)" (\d{3}) (?:\d+|-)(?: "(?:[^"\\]|\\.)*" "((?:[^"\\]|\\.)*)")?/;
const LOG_TIME = /^(\d{2})\/([A-Z][a-z]{2})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/;
const REQUEST_LINE = /^([A-Z]{1,16}) (\S+) HTTP\/\d(?:\.\d)?$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function logTime(value: string): number {
  const m = LOG_TIME.exec(value);
  const month = m ? MONTHS.indexOf(m[2]!) : -1;
  if (!m || month < 0) return NaN;
  const local = Date.UTC(Number(m[3]), month, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6]));
  const offset = (Number(m[8]) * 60 + Number(m[9])) * 60_000;
  return m[7] === '+' ? local - offset : local + offset;
}

function combined(line: string): Entry | undefined {
  const m = COMBINED.exec(line);
  if (!m) return undefined;
  const request = REQUEST_LINE.exec(m[2]!);
  if (!request) return undefined;
  const entry: Entry = { time: logTime(m[1]!), method: request[1]!, target: request[2]! };
  const code = status(Number(m[3]));
  if (code !== undefined) entry.status = code;
  if (m[4] && m[4] !== '-') entry.userAgent = m[4];
  return entry;
}

export const parseLogLine: ParseLogLine = (line, format, options) => {
  const text = line.trim();
  if (!text) return null;
  const entry = format === 'traefik' ? traefik(text) : format === 'caddy' ? caddy(text, options.config) : format === 'nginx' ? combined(text) : undefined;
  if (!entry || !Number.isFinite(entry.time)) return null;
  const service = options.service ?? entry.service;
  const method = entry.method.toUpperCase();
  if (!service || method === 'CONNECT' || !/^[A-Z]{1,16}$/.test(method)) return null;
  if (!entry.target.startsWith('/') && !/^https?:\/\//i.test(entry.target)) return null; // "OPTIONS *"

  const logged = entry.host ? normalizeHost(entry.host) : '';
  const normalize: NormalizeOptions = {};
  if (logged) normalize.host = logged;
  if (options.config?.keepSegments) normalize.keepSegments = options.config.keepSegments;
  if (options.config?.capabilityHosts) normalize.capabilityHosts = options.config.capabilityHosts;
  const target = normalizeTarget(entry.target, normalize);

  const observation: WireObservation = {
    ts: new Date(entry.time).toISOString(),
    source: { collector: 'log', service, runtime: 'server' },
    kind: 'http-in',
    method,
    path: target.path,
    ok: !(entry.status !== undefined && entry.status >= 500),
    count: 1,
  };
  const host = logged || target.host;
  if (host) observation.host = host;
  const scheme = entry.scheme ?? target.scheme;
  if (scheme) observation.scheme = scheme.toLowerCase();
  if (entry.status !== undefined) observation.status = entry.status;
  if (entry.durationMs !== undefined && entry.durationMs >= 0) observation.durationMs = entry.durationMs;
  const caller = callerFromUserAgent(entry.userAgent);
  if (caller) observation.attrs = { caller };
  return observation;
};

// ---------------------------------------------------------------------------------------------
// Reading a file from where the last pass stopped
// ---------------------------------------------------------------------------------------------

/** Where the lines go: the store (lay ingest) or a LiveSink (lay live). */
interface Destination {
  /** Returns how many were accepted. */
  add(events: WireObservation[]): number;
  claim(claim: CoverageClaim): void;
  getState(key: string): string | undefined;
  setState(key: string, value: string): void;
  save(): Promise<void>;
}

interface FileState {
  /** Length of the hashed head. */
  n: number;
  h: string;
  offset: number;
  /** End of what this file has vouched for, and for whom. */
  to?: string;
  services: string[];
  /** The format it was read with, as long as not one line was of that format: another format starts again. */
  none?: LogFormat;
}

function loadStates(raw: string | undefined): FileState[] {
  try {
    const value: unknown = JSON.parse(raw ?? '[]');
    if (!Array.isArray(value)) return [];
    return value.filter(
      (s): s is FileState => isRecord(s) && typeof s.n === 'number' && typeof s.h === 'string' && typeof s.offset === 'number' && Array.isArray(s.services),
    );
  } catch {
    return [];
  }
}

async function readAt(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
}

interface Reading {
  file: string;
  format: LogFormat;
  service?: string;
  config?: LiveConfig;
  now: () => Date;
  to: Destination;
  total: ImportResult;
}

/**
 * Consume the complete lines that are new. With `toEnd`, a last line without a newline is taken too if it
 * parses (a follower waits for the newline instead).
 */
async function pass(reading: Reading, toEnd: boolean): Promise<void> {
  const { file, format, config, to, total } = reading;
  const parse = { now: reading.now().toISOString(), ...(reading.service ? { service: reading.service } : {}), ...(config ? { config } : {}) };
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const head = await readAt(handle, 0, Math.min(HEAD_BYTES, size));
    const hashOf = (n: number): string => createHash('sha256').update(head.subarray(0, n)).digest('hex');
    const states = loadStates(to.getState(STATE_KEY));
    // The longest remembered head that this file still starts with; a shorter file than the offset was rotated.
    const known = states.filter((s) => (s.none === undefined || s.none === format) && s.n > 0 && s.n <= head.length && s.offset <= size && hashOf(s.n) === s.h).sort((a, b) => b.n - a.n || b.offset - a.offset)[0];
    let offset = known?.offset ?? 0;
    if (offset >= size) {
      if (known && !total.lines) total.known = true;
      return;
    }
    delete total.known;

    let read = 0;
    let batch: WireObservation[] = [];
    let first = Infinity;
    let last = -Infinity;
    const services = new Set<string>(known?.services);
    const flush = (): void => {
      if (batch.length) total.accepted += to.add(batch);
      batch = [];
    };
    const take = (bytes: Buffer): boolean => {
      const line = bytes.toString('utf8');
      if (!line.trim()) return true;
      total.lines++;
      const observation = parseLogLine(line, format, parse);
      if (!observation) return false;
      read++;
      batch.push(observation);
      const time = Date.parse(observation.ts);
      first = Math.min(first, time);
      last = Math.max(last, time);
      const name = observation.source.service;
      if (!(format === 'traefik' && !reading.service && name === NO_ROUTER)) services.add(name);
      if (batch.length >= BATCH) flush();
      return true;
    };

    let rest: Buffer = Buffer.alloc(0);
    let position = offset;
    while (position < size) {
      const chunk = await readAt(handle, position, Math.min(CHUNK_BYTES, size - position));
      if (!chunk.length) break;
      position += chunk.length;
      const data = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      let start = 0;
      for (let end = data.indexOf(10, start); end >= 0; end = data.indexOf(10, start)) {
        take(data.subarray(start, end));
        offset += end - start + 1;
        start = end + 1;
      }
      rest = data.subarray(start);
      if (rest.length > MAX_LINE_BYTES) {
        offset += rest.length; // not a log line; never hold it
        rest = Buffer.alloc(0);
      }
    }
    if (toEnd && rest.length) {
      if (take(rest)) offset += rest.length;
      else total.lines--; // probably still being written: read it again next time
    }
    flush();

    let covered = known?.to;
    if (first <= last) {
      const previous = covered === undefined ? NaN : Date.parse(covered);
      const from = Number.isNaN(previous) ? first : Math.min(previous, first);
      const end = Math.min(Number.isNaN(previous) ? last : Math.max(previous, last), reading.now().getTime());
      if (from <= end) {
        covered = new Date(end).toISOString();
        for (const service of [...services].sort(compareStrings)) {
          if (config?.ignore?.services?.includes(service)) continue;
          // A reverse proxy sees every request that goes through it: exact, but only for callers outside.
          to.claim({
            collector: 'log',
            service,
            runtime: 'server',
            sees: ['http-in'],
            completeness: 'exact',
            externalOnly: true,
            from: new Date(from).toISOString(),
            to: covered,
          });
        }
      }
      const earliest = new Date(first).toISOString();
      const latest = new Date(last).toISOString();
      if (total.from === undefined || earliest < total.from) total.from = earliest;
      if (total.to === undefined || latest > total.to) total.to = latest;
    }
    total.read += read;
    total.skipped = total.lines - total.accepted;

    if (head.length) {
      const state: FileState = { n: head.length, h: hashOf(head.length), offset, services: [...services].sort(compareStrings) };
      if (covered !== undefined) state.to = covered;
      if (!read && (known ? known.none !== undefined : true)) state.none = format;
      const old = (s: FileState): boolean => (s.n === state.n && s.h === state.h) || (known !== undefined && s.n === known.n && s.h === known.h);
      to.setState(STATE_KEY, JSON.stringify([...states.filter((s) => !old(s)), state].slice(-MAX_FILES)));
    }
    await to.save();
  } finally {
    await handle.close();
  }
}

/** Keep reading until the signal aborts: fs.watch wakes it, a poll covers what watching misses. */
function follow(reading: Reading, signal: AbortSignal | undefined, keepAlive: boolean, pollMs: number, onError: (error: Error) => void): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    let running = false;
    let again = false;
    let stopped = false;
    const run = async (): Promise<void> => {
      if (stopped) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      do {
        again = false;
        try {
          await pass(reading, false);
        } catch (error) {
          // Rotation leaves a moment without the file.
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') onError(error as Error);
        }
      } while (again && !stopped);
      running = false;
      if (stopped) resolve();
    };
    let watcher: FSWatcher | undefined;
    try {
      const name = path.basename(reading.file);
      // The long form of the path: watching a Windows 8.3 name ("PROGRA~1") trips an assertion in libuv
      // that ends the process (seen on Node 24).
      watcher = watch(realpathSync.native(path.dirname(reading.file)), { persistent: keepAlive }, (_event, changed) => {
        if (!changed || changed === name) void run();
      });
      watcher.on('error', () => watcher?.close());
    } catch {
      watcher = undefined; // polling is enough
    }
    const timer = setInterval(() => void run(), pollMs);
    if (!keepAlive) timer.unref();
    signal?.addEventListener(
      'abort',
      () => {
        stopped = true;
        clearInterval(timer);
        watcher?.close();
        if (!running) resolve();
      },
      { once: true },
    );
    void run();
  });
}

/** nginx's combined format names neither host nor router, so the reporter has to be told. */
function requireService(file: string, format: LogFormat, service: string | undefined, config: LiveConfig | undefined): string | undefined {
  if (service || format !== 'nginx') return service;
  const name = path.basename(file);
  if (config?.services && Object.hasOwn(config.services, name)) return name;
  throw new Error(`nginx/Apache combined logs do not say which service they belong to: pass --service <name> (or map "${name}" in lay.config.json live.services)`);
}

export const importLogFile: ImportLogFile = async (file, format, store, options) => {
  if (!FORMATS.has(format)) throw new Error(`unknown log format "${format}" (traefik, nginx or caddy)`);
  const config = options.config;
  const service = requireService(file, format, options.service, config);
  const reading: Reading = {
    file,
    format,
    ...(service ? { service } : {}),
    ...(config ? { config } : {}),
    now: options.now,
    total: { lines: 0, accepted: 0, skipped: 0, read: 0 },
    to: {
      add: (events) => ingestEnvelope(store, { v: LIVE_VERSION, events }, { now: options.now().toISOString(), live: false, ...(config ? { config } : {}) }).accepted,
      claim: (claim) => store.claim(claim),
      getState: (key) => store.getState(key),
      setState: (key, value) => store.setState(key, value),
      save: () => store.flush(),
    },
  };
  if (!options.follow) {
    await pass(reading, true);
    return reading.total;
  }
  await pass(reading, false); // a missing or unreadable file fails here, before following
  let failure: Error | undefined;
  await follow(reading, options.signal, true, POLL_MS, (error) => (failure ??= error));
  if (failure) throw failure;
  return reading.total;
};

export const logfileSource: LiveSource = {
  name: 'logfile',
  description: 'Follows a Traefik, nginx/Apache or Caddy access log (options: file, format, service, follow)',
  async start(ctx, sink) {
    const { file, format, service: named, follow: following, pollMs } = ctx.options;
    if (typeof file !== 'string' || !file || typeof format !== 'string' || !FORMATS.has(format)) {
      throw new Error('the logfile source needs options.file and options.format (traefik, nginx or caddy)');
    }
    const resolved = path.resolve(ctx.root, file);
    const service = requireService(resolved, format as LogFormat, typeof named === 'string' && named ? named : undefined, ctx.config);
    const reading: Reading = {
      file: resolved,
      format: format as LogFormat,
      ...(service ? { service } : {}),
      config: ctx.config,
      now: () => ctx.now(),
      total: { lines: 0, accepted: 0, skipped: 0, read: 0 },
      to: {
        add: (events) => {
          sink.observe(events);
          return events.length;
        },
        claim: (claim) => sink.claim(claim),
        getState: (key) => ctx.getState(key),
        setState: (key, value) => ctx.setState(key, value),
        save: async () => {},
      },
    };
    const report = (error: Error): void => ctx.log(`logfile: ${error.message}`);
    try {
      await pass(reading, false);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      ctx.log(`logfile: waiting for ${file}`);
    }
    if (following === false) return async () => {};

    const stop = new AbortController();
    const abort = (): void => stop.abort();
    ctx.signal?.addEventListener('abort', abort, { once: true });
    const interval = typeof pollMs === 'number' && pollMs >= 10 ? pollMs : POLL_MS;
    const done = follow(reading, stop.signal, false, interval, report);
    return async () => {
      ctx.signal?.removeEventListener('abort', abort);
      stop.abort();
      await done;
    };
  },
};
