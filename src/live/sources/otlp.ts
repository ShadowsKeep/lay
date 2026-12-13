/**
 * OTLP/HTTP traces (builtin 'otlp'): an ExportTraceServiceRequest, JSON or protobuf, reduced to HTTP
 * observations. SERVER spans become http-in, CLIENT spans http-out, everything else is skipped. Only an
 * allowlist of attributes is read; status messages, events and links are never looked at. The protobuf
 * reader is dependency-free and decodes just the fields used here.
 */
import { callerFromUserAgent, isRecord, normalizeHost, normalizePath, normalizeRoute, normalizeTarget, scrubError, safeLabel } from '../normalize.js';
import { compareStrings } from '../../model/types.js';
import type { CoverageClaim, LiveSource, NormalizeOptions, ObservationKind, OtlpDecoder, WireObservation } from '../types.js';

/** Stable names first, then their pre-1.20 equivalents. */
const SPAN_KEYS: ReadonlySet<string> = new Set([
  'http.request.method',
  'http.method',
  'http.response.status_code',
  'http.status_code',
  'url.full',
  'url.path',
  'http.url',
  'http.target',
  'server.address',
  'server.port',
  'net.peer.name',
  'net.peer.port',
  'net.peer.ip',
  'net.host.name',
  'net.host.port',
  'http.host',
  'http.route',
  'error.type',
  'user_agent.original',
  'http.user_agent',
]);
const RESOURCE_KEYS: ReadonlySet<string> = new Set(['service.name']);
const DEFAULT_SERVICE = 'unknown_service';
const MAX_TIME_MS = 4_102_444_800_000; // year 2100

const KINDS: Readonly<Record<string, ObservationKind>> = { '2': 'http-in', SPAN_KIND_SERVER: 'http-in', '3': 'http-out', SPAN_KIND_CLIENT: 'http-out' };

type Attrs = Record<string, string | number | boolean | undefined>;

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const records = (value: unknown): Array<Record<string, unknown>> => list(value).filter(isRecord);

function attributes(value: unknown, keys: ReadonlySet<string>): Attrs {
  const out: Attrs = {};
  for (const entry of records(value)) {
    const { key, value: any } = entry;
    if (typeof key !== 'string' || !keys.has(key) || !isRecord(any)) continue;
    if (typeof any.stringValue === 'string') out[key] = any.stringValue;
    else if (typeof any.intValue === 'number' || (typeof any.intValue === 'string' && /^-?\d{1,19}$/.test(any.intValue))) out[key] = Number(any.intValue);
    else if (typeof any.doubleValue === 'number') out[key] = any.doubleValue;
    else if (typeof any.boolValue === 'boolean') out[key] = any.boolValue;
  }
  return out;
}

const text = (attrs: Attrs, ...keys: string[]): string | undefined => {
  for (const key of keys) {
    const value = attrs[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
};

const integer = (attrs: Attrs, min: number, max: number, ...keys: string[]): number | undefined => {
  for (const key of keys) {
    const value = Number(attrs[key] ?? NaN);
    if (Number.isInteger(value) && value >= min && value <= max) return value;
  }
  return undefined;
};

/** Unix nanoseconds (decimal string or number) without losing the milliseconds to float rounding. */
function nanos(value: unknown): bigint | undefined {
  if (typeof value === 'string' && /^\d{1,20}$/.test(value)) return BigInt(value);
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return BigInt(Math.round(value));
  return undefined;
}

function hexId(value: unknown, length: number): string | undefined {
  if (typeof value !== 'string' || value.length !== length || !/^[0-9a-f]+$/i.test(value) || /^0+$/.test(value)) return undefined;
  return value.toLowerCase();
}

function serviceName(resource: unknown): string {
  const name = isRecord(resource) ? text(attributes(resource.attributes, RESOURCE_KEYS), 'service.name') : undefined;
  // eslint-disable-next-line no-control-regex
  const clean = name?.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim().slice(0, 120);
  return safeLabel(clean) ?? DEFAULT_SERVICE;
}

/**
 * http.route as a template lay can match: "<int:pk>" (Flask, Django) becomes ":pk". Regular expression
 * routes and optional groups are not templates and are left out.
 */
function templateOf(route: string | undefined): string | undefined {
  if (!route) return undefined;
  let template = route
    .trim()
    .replace(/\(\.:format\)$/, '')
    .replace(/<(?:[A-Za-z_]+:)?([A-Za-z_][A-Za-z0-9_]*)>/g, ':$1');
  if (/[\^\\|()<>]|\$$/.test(template)) return undefined;
  if (!template.startsWith('/')) template = `/${template}`;
  return normalizeRoute(template);
}

interface Span {
  service: string;
  kind: ObservationKind;
  raw: Record<string, unknown>;
  attrs: Attrs;
}

type Converted = { observation: WireObservation; end: number } | null;

function convert(span: Span, options: NormalizeOptions, peers: ReadonlyMap<string, string>): Converted {
  const { raw, attrs, kind, service } = span;
  const server = kind === 'http-in';
  const start = nanos(raw.startTimeUnixNano);
  if (start === undefined) return null;
  const startMs = Number(start / 1_000_000n);
  if (startMs <= 0 || startMs > MAX_TIME_MS) return null;
  const end = nanos(raw.endTimeUnixNano);
  const durationMs = end !== undefined && end >= start ? Math.round(Number(end - start) / 1e4) / 100 : undefined;

  const full = text(attrs, 'url.full', 'http.url');
  const url = full ? normalizeTarget(full, options) : undefined;
  let host: string | undefined;
  let port: number | undefined;
  if (server) {
    // Never net.peer.* here: on a server span that is the client's address.
    host = normalizeHost(text(attrs, 'server.address', 'net.host.name', 'http.host') ?? '') || url?.host;
    port = integer(attrs, 1, 65535, 'server.port', 'net.host.port') ?? url?.port;
  } else {
    host = url?.host || normalizeHost(text(attrs, 'server.address', 'net.peer.name', 'net.peer.ip') ?? '') || undefined;
    port = url?.port ?? integer(attrs, 1, 65535, 'server.port', 'net.peer.port') ?? (url?.scheme === 'https' ? 443 : url?.scheme === 'http' ? 80 : undefined);
  }

  const route = server ? templateOf(text(attrs, 'http.route')) : undefined;
  const rawPath = server ? text(attrs, 'url.path', 'http.target') : url ? undefined : text(attrs, 'url.path', 'http.target');
  const pathOptions = host ? { ...options, host } : options;
  let path = rawPath !== undefined ? normalizePath(rawPath, pathOptions) : url?.path;
  if (path === undefined && route !== undefined) path = normalizePath(route, pathOptions);
  if (path === undefined || (!server && !host)) return null;

  const status = integer(attrs, 100, 599, 'http.response.status_code', 'http.status_code');
  const errorType = text(attrs, 'error.type');
  let error = errorType !== undefined && !/^\d+$/.test(errorType) ? scrubError(errorType) : undefined;
  const code = isRecord(raw.status) ? raw.status.code : undefined;
  const failedSpan = code === 2 || code === 'STATUS_CODE_ERROR';
  if (error === undefined && status === undefined && failedSpan) error = 'error';
  const ok = error === undefined && (status === undefined || status < (server ? 500 : 400));

  const observation: WireObservation = {
    ts: new Date(startMs).toISOString(),
    source: { collector: 'otlp', service },
    kind,
    path,
    ok,
    count: 1,
  };
  const method = text(attrs, 'http.request.method', 'http.method')?.toUpperCase();
  if (method && /^[A-Z]{1,16}$/.test(method)) observation.method = method;
  if (url?.scheme) observation.scheme = url.scheme;
  if (host) observation.host = host;
  if (port !== undefined) observation.port = port;
  if (route !== undefined) observation.route = route;
  if (status !== undefined) observation.status = status;
  if (durationMs !== undefined) observation.durationMs = durationMs;
  if (error !== undefined) observation.error = error;
  const traceId = hexId(raw.traceId, 32);
  const spanId = hexId(raw.spanId, 16);
  const parentSpanId = hexId(raw.parentSpanId, 16);
  if (traceId) observation.traceId = traceId;
  if (spanId) observation.spanId = spanId;
  if (parentSpanId) observation.parentSpanId = parentSpanId;
  if (server) {
    const caller = callerFromUserAgent(text(attrs, 'user_agent.original', 'http.user_agent')); // then dropped
    const peer = parentSpanId ? peers.get(`${traceId}/${parentSpanId}`) : undefined;
    const extra: NonNullable<WireObservation['attrs']> = {};
    if (caller) extra.caller = caller;
    if (peer !== undefined && peer !== service) extra.peer = peer;
    if (extra.caller || extra.peer) observation.attrs = extra;
  }
  return { observation, end: startMs + (durationMs ?? 0) };
}

/**
 * `keepSegments` and `capabilityHosts` must come from the caller: a declared literal replaced by :id here
 * cannot be brought back at ingest.
 */
export function parseTraces(
  body: unknown,
  options: { now: string; keepSegments?: readonly string[]; capabilityHosts?: Readonly<Record<string, number>> },
): { observations: WireObservation[]; claims: CoverageClaim[]; rejected: number } {
  if (!isRecord(body)) throw new TypeError('an OTLP trace request must be an object');
  const normalize: NormalizeOptions = {};
  if (options.keepSegments) normalize.keepSegments = options.keepSegments;
  if (options.capabilityHosts) normalize.capabilityHosts = options.capabilityHosts;

  const spans: Span[] = [];
  const peers = new Map<string, string>(); // "trace/span" of a CLIENT span -> its service
  for (const resource of records(body.resourceSpans)) {
    const service = serviceName(resource.resource);
    // "instrumentationLibrarySpans" is the name before OTLP 0.19.
    for (const scope of [...records(resource.scopeSpans), ...records(resource.instrumentationLibrarySpans)]) {
      for (const raw of records(scope.spans)) {
        const kind = KINDS[String(raw.kind)];
        if (!kind) continue;
        const attrs = attributes(raw.attributes, SPAN_KEYS);
        if (text(attrs, 'http.request.method', 'http.method') === undefined) continue; // not HTTP
        spans.push({ service, kind, raw, attrs });
        const traceId = hexId(raw.traceId, 32);
        const spanId = hexId(raw.spanId, 16);
        if (kind === 'http-out' && spanId) peers.set(`${traceId}/${spanId}`, service);
      }
    }
  }

  const observations: WireObservation[] = [];
  const seen = new Map<string, { sees: Set<ObservationKind>; from: number; to: number }>();
  let rejected = 0;
  for (const span of spans) {
    const converted = convert(span, normalize, peers);
    if (!converted) {
      rejected++;
      continue;
    }
    observations.push(converted.observation);
    const start = Date.parse(converted.observation.ts);
    const entry = seen.get(span.service);
    if (entry) {
      entry.sees.add(span.kind);
      entry.from = Math.min(entry.from, start);
      entry.to = Math.max(entry.to, converted.end);
    } else seen.set(span.service, { sees: new Set([span.kind]), from: start, to: converted.end });
  }

  const now = Date.parse(options.now);
  const claims: CoverageClaim[] = [];
  for (const [service, entry] of [...seen].sort(([a], [b]) => compareStrings(a, b))) {
    const to = Math.min(entry.to, now);
    if (entry.from > to) continue;
    // An application may sample its traces: they prove that something happened, never that it did not.
    claims.push({
      collector: 'otlp',
      service,
      sees: [...entry.sees].sort(compareStrings),
      completeness: 'lower-bound',
      from: new Date(entry.from).toISOString(),
      to: new Date(to).toISOString(),
    });
  }
  return { observations, claims, rejected };
}

// ---------------------------------------------------------------------------------------------
// Protobuf: only the fields read above. Every wire type is checked, every length bounded, and each
// loop iteration consumes at least its tag, so bad input throws instead of looping. No recursion.
// ---------------------------------------------------------------------------------------------

const VARINT = 0;
const FIXED64 = 1;
const LEN = 2;
const FIXED32 = 5;

const bad = (what: string): Error => new Error(`malformed OTLP protobuf: ${what}`);
const utf8 = new TextDecoder();

class Reader {
  private pos: number;
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  private readonly end: number;

  constructor(bytes: Uint8Array, view: DataView, start: number, end: number) {
    this.bytes = bytes;
    this.view = view;
    this.pos = start;
    this.end = end;
  }

  private byte(): number {
    if (this.pos >= this.end) throw bad('truncated');
    return this.bytes[this.pos++]!;
  }

  private advance(length: number): number {
    if (length > this.end - this.pos) throw bad('length past the end');
    const start = this.pos;
    this.pos += length;
    return start;
  }

  /** A tag or a length: at most 32 bits. */
  private uint32(): number {
    let value = 0;
    for (let i = 0, factor = 1; i < 5; i++, factor *= 128) {
      const byte = this.byte();
      value += (byte & 0x7f) * factor;
      if (byte < 0x80) {
        if (value > 0xffffffff) break;
        return value;
      }
    }
    throw bad('varint too long');
  }

  int64(wire: number): bigint {
    if (wire !== VARINT) throw bad('expected a varint');
    let value = 0n;
    for (let i = 0; i < 10; i++) {
      const byte = this.byte();
      value |= BigInt(byte & 0x7f) << BigInt(7 * i);
      if (byte < 0x80) return BigInt.asIntN(64, value);
    }
    throw bad('varint too long');
  }

  fixed64(wire: number): bigint {
    if (wire !== FIXED64) throw bad('expected fixed64');
    return this.view.getBigUint64(this.advance(8), true);
  }

  double(wire: number): number {
    if (wire !== FIXED64) throw bad('expected a double');
    return this.view.getFloat64(this.advance(8), true);
  }

  message(wire: number): Reader {
    if (wire !== LEN) throw bad('expected a length-delimited field');
    const length = this.uint32();
    const start = this.advance(length);
    return new Reader(this.bytes, this.view, start, start + length);
  }

  raw(): Uint8Array {
    return this.bytes.subarray(this.pos, this.end);
  }

  private skip(wire: number): void {
    if (wire === VARINT) void this.int64(wire);
    else if (wire === FIXED64) this.advance(8);
    else if (wire === LEN) this.advance(this.uint32());
    else if (wire === FIXED32) this.advance(4);
    else throw bad(`unsupported wire type ${wire}`);
  }

  /** Visit every field; `visit` returns false for a field it did not consume. */
  fields(visit: (field: number, wire: number) => boolean): void {
    while (this.pos < this.end) {
      const tag = this.uint32();
      const field = Math.floor(tag / 8);
      const wire = tag % 8;
      if (field === 0) throw bad('field number 0');
      if (!visit(field, wire)) this.skip(wire);
    }
  }
}

const str = (reader: Reader): string => utf8.decode(reader.raw());
const hex = (reader: Reader): string => Buffer.from(reader.raw()).toString('hex');

function anyValue(reader: Reader): Record<string, unknown> {
  let out: Record<string, unknown> = {};
  reader.fields((field, wire) => {
    if (field === 1) out = { stringValue: str(reader.message(wire)) };
    else if (field === 2) out = { boolValue: reader.int64(wire) !== 0n };
    else if (field === 3) out = { intValue: String(reader.int64(wire)) };
    else if (field === 4) out = { doubleValue: reader.double(wire) };
    else return false; // arrays, maps and bytes are never read
    return true;
  });
  return out;
}

/** KeyValue; the value of an attribute outside the allowlist is not decoded at all. */
function keyValue(reader: Reader, keys: ReadonlySet<string>, into: unknown[]): void {
  let key = '';
  let value: Reader | undefined;
  reader.fields((field, wire) => {
    if (field === 1) key = str(reader.message(wire));
    else if (field === 2) value = reader.message(wire);
    else return false;
    return true;
  });
  if (value && keys.has(key)) into.push({ key, value: anyValue(value) });
}

function span(reader: Reader): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const attrs: unknown[] = [];
  reader.fields((field, wire) => {
    if (field === 1) out.traceId = hex(reader.message(wire));
    else if (field === 2) out.spanId = hex(reader.message(wire));
    else if (field === 4) out.parentSpanId = hex(reader.message(wire));
    else if (field === 6) out.kind = Number(reader.int64(wire));
    else if (field === 7) out.startTimeUnixNano = String(reader.fixed64(wire));
    else if (field === 8) out.endTimeUnixNano = String(reader.fixed64(wire));
    else if (field === 9) keyValue(reader.message(wire), SPAN_KEYS, attrs);
    else if (field === 15) {
      const status = reader.message(wire);
      status.fields((f, w) => {
        if (f !== 3) return false; // never the message (field 2)
        out.status = { code: Number(status.int64(w)) };
        return true;
      });
    } else return false;
    return true;
  });
  out.attributes = attrs;
  return out;
}

function resourceSpans(reader: Reader): Record<string, unknown> {
  const attrs: unknown[] = [];
  const scopes: unknown[] = [];
  reader.fields((field, wire) => {
    if (field === 1) {
      const resource = reader.message(wire);
      resource.fields((f, w) => {
        if (f !== 1) return false;
        keyValue(resource.message(w), RESOURCE_KEYS, attrs);
        return true;
      });
    } else if (field === 2 || field === 1000) {
      const scope = reader.message(wire);
      const spans: unknown[] = [];
      scope.fields((f, w) => {
        if (f !== 2) return false;
        spans.push(span(scope.message(w)));
        return true;
      });
      scopes.push({ spans });
    } else return false;
    return true;
  });
  return { resource: { attributes: attrs }, scopeSpans: scopes };
}

export function decodeProtobuf(bytes: Uint8Array): unknown {
  const reader = new Reader(bytes, new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), 0, bytes.byteLength);
  const out: unknown[] = [];
  reader.fields((field, wire) => {
    if (field !== 1) return false;
    out.push(resourceSpans(reader.message(wire)));
    return true;
  });
  return { resourceSpans: out };
}

export const otlpDecoder: OtlpDecoder = { parseTraces, decodeProtobuf };

export const otlpSource: LiveSource = {
  name: 'otlp',
  description: 'OpenTelemetry HTTP spans over OTLP/HTTP, protobuf or JSON (POST /v1/traces)',
  // Nothing to run: the collector's listener receives the traces and uses otlpDecoder.
  async start(ctx) {
    ctx.log('OTLP traces are received at POST /v1/traces (OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf or http/json)');
    return async () => {};
  },
};
