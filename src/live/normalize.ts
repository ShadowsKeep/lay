/**
 * Privacy normalization (contract: src/live/types.ts, sections 2 and 3).
 * Everything here is pure and idempotent; it runs again on the server whatever the client did.
 */
import {
  CALLER_HOSTS,
  CALLER_USER_AGENTS,
  CAPABILITY_HOSTS,
  DEFAULT_RETENTION_DAYS,
  IDENTITY_COLLECTION,
  KNOWN_SUBRESOURCE,
  LIVE_LIMITS,
  LIVE_VERSION,
  SAFE_ERROR,
  SECRET_MARKER,
  type CallerId,
  type Completeness,
  type IngestEnvelope,
  type NormalizeOptions,
  type NormalizePath,
  type NormalizeTarget,
  type NormalizedTarget,
  type ObservationAttrs,
  type ObservationSource,
  type ParseEnvelope,
  type ReporterInfo,
  type SanitizeObservation,
  type SanitizedObservation,
  type ScrubError,
  type TriggerKind,
  type WireObservation,
} from './types.js';

const ABSOLUTE_URL = /^[a-z][a-z0-9+.-]*:\/\//i;
const PLACEHOLDER = /^:(id|date)(\.[a-z]{2,5})?$/;
const SAFE_SEGMENT = /^[A-Za-z0-9_.~:!$*+,=-]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}(T.*)?$/;
const NUMBER = /^\+?\d[\d.-]*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ULID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const JWT = /^[\w-]{8,}\.[\w-]{4,}\.[\w-]{4,}$/;
const PREFIXED = /^(?:[a-z]{2,8}_){1,2}(?=[A-Za-z0-9]*[0-9A-Z])[A-Za-z0-9]{8,}$/;
/** "api_key=..." in a path is a query value by another name, and so is "token:...". */
const KEY_VALUE =
  /=|^(token|secret|password|passwd|pwd|jwt|sig|signature|api[-_]?key|access[-_]?token|refresh[-_]?token):(?!(reset|refresh|exchange|verify|rotate|revoke|create|generate|check|validate|lookup)$)./i;
/** Vendor keys whose dashes split them into words too short to look opaque. */
const VENDOR_KEY = /^(sk|pk|rk|glpat|sq0[a-z]{3})-(?=[A-Za-z0-9_-]*[A-Z0-9])[A-Za-z0-9_-]{16,}/;
const HOSTNAME = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/;
const IPV6 = /^[0-9a-f:.]+$/;
const EMAIL = /[^\s@/]+@[^\s@/]+\.[^\s@/]+/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Lowercase host name without userinfo, port, brackets or trailing dot. "" when it is not a host. */
export function normalizeHost(host: string): string {
  if (typeof host !== 'string') return '';
  let h = host.trim().toLowerCase();
  const at = h.lastIndexOf('@');
  if (at >= 0) h = h.slice(at + 1);
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    const inner = end < 0 ? '' : h.slice(1, end).split('%')[0]!;
    return inner.includes(':') && IPV6.test(inner) ? inner : '';
  }
  const colon = h.indexOf(':');
  if (colon >= 0) {
    if (h.indexOf(':', colon + 1) >= 0) {
      const bare = h.split('%')[0]!;
      return IPV6.test(bare) ? bare : '';
    }
    h = h.slice(0, colon);
  }
  h = h.replace(/\.+$/, '');
  if (!h || h.length > 253) return '';
  if (HOSTNAME.test(h)) return h;
  if (!/[^\x20-\x7e]/.test(h)) return '';
  try {
    const punycode = new URL(`http://${h}`).hostname;
    return HOSTNAME.test(punycode) ? punycode : '';
  } catch {
    return '';
  }
}

/** A word that looks like a generated identifier or secret. */
function isOpaqueWord(word: string): boolean {
  return (
    (word.length >= 8 && /^[0-9a-f]+$/i.test(word) && /\d/.test(word)) ||
    /^\d{6,}$/.test(word) ||
    (word.length >= 10 && /\d/.test(word) && /[a-z]/.test(word) && /[A-Z]/.test(word)) ||
    (word.length >= 20 && /\d/.test(word) && /[a-z]/i.test(word))
  );
}

/** The replacement for a decoded segment that is an identifier on its own, else undefined. */
function identifierShape(segment: string): string | undefined {
  if (DATE.test(segment)) return ':date';
  if (NUMBER.test(segment) || UUID.test(segment) || ULID.test(segment) || PREFIXED.test(segment)) return ':id';
  if (JWT.test(segment) && segment.startsWith('eyJ')) return ':id';
  if (KEY_VALUE.test(segment) || VENDOR_KEY.test(segment)) return ':id';
  const ext = /\.[a-z]{2,5}$/.exec(segment)?.[0] ?? '';
  const stem = ext ? segment.slice(0, -ext.length) : segment;
  if (stem.split(/[-_.~]/).some(isOpaqueWord)) return `:id${ext}`;
  if (stem.length >= 10 && /[A-Z]/.test(stem) && /[a-z]/.test(stem) && (stem.match(/\d+/g)?.length ?? 0) >= 2) return `:id${ext}`;
  return undefined;
}

function normalizeSegment(raw: string, keep: ReadonlySet<string>): string {
  if (keep.has(raw) || PLACEHOLDER.test(raw)) return raw;
  let segment: string;
  try {
    segment = decodeURIComponent(raw);
  } catch {
    return ':id';
  }
  if (segment.length > LIVE_LIMITS.maxSegmentLength || !SAFE_SEGMENT.test(segment)) return ':id';
  return identifierShape(segment) ?? segment;
}

/** Number of leading segments to keep for a capability-URL host, or undefined for an ordinary host. */
function capabilityPrefix(host: string, extra: Readonly<Record<string, number>> | undefined): number | undefined {
  const table: Record<string, number> = { ...CAPABILITY_HOSTS, ...extra };
  let keep: number | undefined;
  for (const [pattern, n] of Object.entries(table)) {
    const lower = pattern.toLowerCase();
    const hit = lower.startsWith('*.') ? host.endsWith(lower.slice(1)) : host === lower;
    if (hit && (keep === undefined || n < keep)) keep = n;
  }
  return keep;
}

function normalizeSegments(path: string, host: string | undefined, options: NormalizeOptions): string {
  const keep = new Set(options.keepSegments ?? []);
  const cut = path.split(/[?#]/)[0]!;
  let segments: string[] = [];
  for (const part of cut.split('/')) {
    const segment = part.split(';')[0]!;
    if (!segment) continue;
    segments.push(normalizeSegment(segment, keep));
    if (segments.length >= LIVE_LIMITS.maxSegments) break;
  }

  // Secret markers: what follows "webhook", "token", "reset"... is likely the secret itself.
  let armed = false;
  segments = segments.map((s) => {
    const secret =
      armed && !s.startsWith(':') && !keep.has(s) && !/^v\d+$/i.test(s) && ((s.length >= 16 && !/[-_.]/.test(s)) || (/\d/.test(s) && s.length >= 6));
    armed ||= SECRET_MARKER.test(s);
    return secret ? ':id' : s;
  });

  // Identity collections: what follows "users", "customers"... names a person or account.
  const before = segments;
  segments = before.map((s, i) =>
    i > 0 && IDENTITY_COLLECTION.test(before[i - 1]!) && !s.startsWith(':') && !keep.has(s) && !KNOWN_SUBRESOURCE.test(s) ? ':id' : s,
  );

  if (host) {
    const prefix = capabilityPrefix(host, options.capabilityHosts);
    if (prefix !== undefined) segments = segments.map((s, i) => (i < prefix ? s : ':id'));
  }
  return '/' + segments.join('/');
}

export const normalizeTarget: NormalizeTarget = (raw, options = {}) => {
  let path = typeof raw === 'string' ? raw : '';
  const target: NormalizedTarget = { path: '/' };
  if (ABSOLUTE_URL.test(path)) {
    let url: URL | undefined;
    try {
      url = new URL(path);
    } catch {
      url = undefined;
    }
    if (url) {
      target.scheme = url.protocol.slice(0, -1).toLowerCase();
      const host = normalizeHost(url.hostname);
      if (host) target.host = host;
      if (url.port) target.port = Number(url.port);
      path = url.pathname;
    } else {
      // Unparseable: drop the authority (it may carry credentials) and keep the path.
      path = path.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '');
    }
  }
  const host = target.host ?? (options.host ? normalizeHost(options.host) : '');
  target.path = normalizeSegments(path, host || undefined, options);
  return target;
};

export const normalizePath: NormalizePath = (raw, options) => normalizeTarget(raw, options).path;

/** A parameter segment in any of the supported template syntaxes, optionally with a file extension. */
const PARAM_SEGMENT =
  /^(:[A-Za-z0-9_.-]+[?*+]?|\{\*?[A-Za-z0-9_.-]+[?*+]?\}|\[{1,2}(\.\.\.)?[A-Za-z0-9_.-]+\]{1,2}|\*[A-Za-z0-9_]*)(\.[a-z0-9]{2,5})?$/;

/** True for "*", "[...rest]", ":rest*", "{*rest}": a segment that swallows the rest of the path. */
export function isCatchAllSegment(segment: string): boolean {
  return segment.startsWith('*') || segment.startsWith('{*') || /^\[{1,2}\.\.\./.test(segment) || /^(:[^.]+[*+]|\{[^}]+[*+]\})$/.test(segment);
}

/** A parameter is code ("userId"); one named like a key or an id is data that ended up in a template. */
function isSecretName(segment: string): boolean {
  const name = segment.replace(/\.[a-z0-9]{2,5}$/, '').replace(/^[:*{[.]+|[\]}?*+]+$/g, '');
  return name.split(/[-_.]/).some(isOpaqueWord) || VENDOR_KEY.test(name) || (PREFIXED.test(name) && /\d/.test(name));
}

/**
 * A route TEMPLATE from a trusted source. Parameters are kept in their own syntax; literals that look
 * like identifiers are replaced anyway, in case a concrete path was passed by mistake.
 */
export function normalizeRoute(template: string): string | undefined {
  if (typeof template !== 'string' || !template || template.length > LIVE_LIMITS.maxRouteLength) return undefined;
  if (CONTROL.test(template) || /\s/.test(template) || template.includes('@') || ABSOLUTE_URL.test(template)) return undefined;
  // Rails "(.:format)", fragments, and a real query string (a "?" not marking an optional parameter).
  const cut = template
    .replace(/\(\.:format\)$/, '')
    .replace(/#.*$/, '')
    .replace(/\?(?!\/|$)[\s\S]*$/, '');
  const segments: string[] = [];
  for (let raw of cut.split('/')) {
    if (!raw || /^\(.*\)$/.test(raw)) continue; // empty, or a route group "(tabs)"
    raw = raw.replace(/^(:[A-Za-z0-9_]+)\(.*\)([?*+]?)$/, '$1$2'); // Express ":id(\d+)"
    if (PARAM_SEGMENT.test(raw)) segments.push(isSecretName(raw) ? ':id' : raw);
    else {
      const literal = raw.replace(/\?$/, '');
      if (!literal) continue;
      if (PLACEHOLDER.test(literal)) segments.push(literal);
      else if (literal.length > LIVE_LIMITS.maxSegmentLength || !SAFE_SEGMENT.test(literal)) segments.push(':id');
      else segments.push(identifierShape(literal) ?? literal);
    }
    if (segments.length >= LIVE_LIMITS.maxSegments) break;
  }
  return '/' + segments.join('/');
}

/** An error code or class name, and not a key or token that happens to have the same alphabet. */
// Codes become object keys downstream: "constructor" and friends would corrupt the counts.
const isErrorCode = (value: unknown): value is string =>
  typeof value === 'string' && SAFE_ERROR.test(value) && !(value in Object.prototype) && identifierShape(value) === undefined;

export const scrubError: ScrubError = (error) => {
  if (error === undefined || error === null) return undefined;
  if (typeof error === 'string') return isErrorCode(error) ? error : 'error';
  if (typeof error === 'object') {
    const { code, name } = error as { code?: unknown; name?: unknown };
    if (isErrorCode(code)) return code;
    if (isErrorCode(name)) return name;
  }
  return 'error';
};

/** Reduce a User-Agent to a sender id. Callers must discard the string afterwards. */
export function callerFromUserAgent(ua: unknown): CallerId | undefined {
  if (typeof ua !== 'string' || !ua) return undefined;
  for (const [pattern, id] of CALLER_USER_AGENTS) if (pattern.test(ua)) return id;
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Observations
// ---------------------------------------------------------------------------------------------

const KIND = /^[a-z][a-z0-9-]{0,31}$/;
const METHOD = /^[A-Z]{1,16}$/;
const SCHEME = /^[a-z][a-z0-9+.-]{0,15}$/;
const DEDUPE_KEY = /^[A-Za-z0-9_.:|=+/-]{1,200}$/;
const INSTANCE = /^[A-Za-z0-9_.:-]{1,64}$/;
const BATCH_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const TRIGGERS: ReadonlySet<string> = new Set<TriggerKind>(['route', 'cron', 'db-event', 'workflow', 'unknown']);
const CALLERS: ReadonlySet<string> = new Set<string>([...Object.keys(CALLER_HOSTS), 'browser', 'cli', 'bot']);
const ATTR_KEYS = ['function', 'functionId', 'app', 'trigger', 'caller', 'object', 'event', 'from', 'peer'] as const;
const FUTURE_TOLERANCE_MS = 10 * 60_000;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;

/** Milliseconds of an ISO time with an explicit zone, else undefined (local times would not be deterministic). */
export function parseIsoTime(value: unknown): number | undefined {
  if (typeof value !== 'string' || !ISO_TIME.test(value)) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/** Credentials that must not ride along in a name: authorization values, JWTs, vendor keys, URL userinfo and queries. */
const CREDENTIAL =
  /\b(bearer|basic)\s+(?=[A-Za-z0-9+/=._-]*\d)[A-Za-z0-9+/=._-]{8,}|eyJ[\w-]{6,}\.[\w-]{4,}\.|(^|[^A-Za-z0-9])((sk|pk|rk)_(live|test)_|gh[pousr]_|github_pat_|glpat-|whsec_|xox[abposr]-|sk-(proj|ant)-)[A-Za-z0-9_-]{8,}|\bAKIA[0-9A-Z]{16}|:\/\/[^\s/?#]*@|[?&][^\s&=?]{1,64}=[^\s&]/i;

/** A short label safe to store: no control characters, e-mail address or credential. */
export function safeLabel(value: unknown, max = 120): string | undefined {
  if (typeof value !== 'string' || !value || value.length > max || CONTROL.test(value) || EMAIL.test(value) || CREDENTIAL.test(value)) return undefined;
  return value;
}

function sanitizeSource(raw: unknown): ObservationSource | undefined {
  if (!isRecord(raw)) return undefined;
  const collector = typeof raw.collector === 'string' && KIND.test(raw.collector) ? raw.collector : undefined;
  const service = safeLabel(raw.service);
  if (!collector || !service) return undefined;
  const source: ObservationSource = { collector, service };
  if (typeof raw.instance === 'string' && INSTANCE.test(raw.instance) && safeLabel(raw.instance) !== undefined) source.instance = raw.instance;
  if (raw.runtime === 'server' || raw.runtime === 'browser' || raw.runtime === 'mobile') source.runtime = raw.runtime;
  return source;
}

/**
 * A route or previous screen as reported. Without a single parameter it may just as well be a concrete
 * path, so the path rules (secret links, identity collections) apply to it too.
 */
function trustedRoute(value: string, options: NormalizeOptions): string | undefined {
  const route = normalizeRoute(value);
  if (route === undefined) return undefined;
  const templated = route.split('/').some((s) => PARAM_SEGMENT.test(s) && !PLACEHOLDER.test(s));
  return templated ? route : normalizePath(route, options);
}

function sanitizeAttrs(raw: unknown, options: NormalizeOptions): ObservationAttrs | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const key of ATTR_KEYS) {
    let value = safeLabel(raw[key]);
    if (value === undefined) continue;
    if (key === 'from') value = trustedRoute(value, options);
    else if (key === 'trigger' && !TRIGGERS.has(value)) continue;
    else if (key === 'caller' && !CALLERS.has(value)) continue;
    if (value !== undefined) out[key] = value;
  }
  return Object.keys(out).length ? (out as ObservationAttrs) : undefined;
}

function hexId(value: unknown, length: number): string | undefined {
  if (typeof value !== 'string' || value.length !== length) return undefined;
  const lower = value.toLowerCase();
  return /^[0-9a-f]+$/.test(lower) && !/^0+$/.test(lower) ? lower : undefined;
}

export const sanitizeObservation: SanitizeObservation = (raw, options) => {
  if (!isRecord(raw)) return { ok: false, reason: 'not-an-object' };
  const parsed = parseIsoTime(raw.ts);
  const now = Date.parse(options.now);
  if (parsed === undefined) return { ok: false, reason: 'bad-ts' };
  const time = parsed + (options.skewMs ?? 0);
  if (now - time > (options.maxAgeMs ?? DEFAULT_RETENTION_DAYS * 86_400_000)) return { ok: false, reason: 'too-old' };
  if (time - now > FUTURE_TOLERANCE_MS) return { ok: false, reason: 'in-future' };
  const kind = typeof raw.kind === 'string' && KIND.test(raw.kind) ? raw.kind : undefined;
  if (!kind) return { ok: false, reason: 'bad-kind' };
  const source = sanitizeSource(raw.source);
  if (!source) return { ok: false, reason: 'bad-source' };

  const rawHost = typeof raw.host === 'string' ? normalizeHost(raw.host) : '';
  let target: NormalizedTarget | undefined;
  if (typeof raw.path === 'string') {
    const normalize: NormalizeOptions = {};
    if (rawHost) normalize.host = rawHost;
    if (options.keepSegments) normalize.keepSegments = options.keepSegments;
    if (options.capabilityHosts) normalize.capabilityHosts = options.capabilityHosts;
    target = normalizeTarget(raw.path, normalize);
  }
  const isHttp = kind.startsWith('http-');
  if (isHttp && !target) return { ok: false, reason: 'missing-path' };

  const method = typeof raw.method === 'string' && METHOD.test(raw.method.toUpperCase()) ? raw.method.toUpperCase() : undefined;
  const scheme = typeof raw.scheme === 'string' && SCHEME.test(raw.scheme.toLowerCase()) ? raw.scheme.toLowerCase() : target?.scheme;
  const host = rawHost || target?.host;
  const port = isPort(raw.port) ? raw.port : target?.port;
  const literals: NormalizeOptions = {};
  if (options.keepSegments) literals.keepSegments = options.keepSegments;
  if (options.capabilityHosts) literals.capabilityHosts = options.capabilityHosts;
  let route = typeof raw.route === 'string' ? trustedRoute(raw.route, host ? { ...literals, host } : literals) : undefined;
  // A catch-all route identifies nothing: keep the concrete (normalized) path instead.
  if (route && isHttp && route.split('/').some(isCatchAllSegment)) route = undefined;
  const status = typeof raw.status === 'number' && Number.isInteger(raw.status) && raw.status >= 100 && raw.status <= 599 ? raw.status : undefined;
  const durationMs =
    typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs) && raw.durationMs >= 0 ? Math.min(Math.round(raw.durationMs), 1e9) : undefined;
  const error = scrubError(raw.error);
  const ok =
    typeof raw.ok === 'boolean' ? raw.ok : !(error !== undefined || (status !== undefined && (status >= 500 || (status >= 400 && kind === 'http-out'))));
  const rawCount = typeof raw.count === 'number' && Number.isFinite(raw.count) ? Math.floor(raw.count) : 1;
  const count = rawCount < 1 ? 1 : Math.min(rawCount, 1_000_000);

  const value: SanitizedObservation = { ts: new Date(time).toISOString(), source, kind, ok, count } as SanitizedObservation;
  if (method) value.method = method;
  if (scheme) value.scheme = scheme;
  if (host) value.host = host;
  if (port !== undefined) value.port = port;
  if (target) value.path = target.path;
  if (route) value.route = route;
  if (status !== undefined) value.status = status;
  if (durationMs !== undefined) value.durationMs = durationMs;
  if (error !== undefined) value.error = error;
  const traceId = hexId(raw.traceId, 32);
  const spanId = hexId(raw.spanId, 16);
  const parentSpanId = hexId(raw.parentSpanId, 16);
  if (traceId) value.traceId = traceId;
  if (spanId) value.spanId = spanId;
  if (parentSpanId) value.parentSpanId = parentSpanId;
  const attrs = sanitizeAttrs(raw.attrs, literals);
  if (attrs) value.attrs = attrs;
  if (typeof raw.dedupeKey === 'string' && DEDUPE_KEY.test(raw.dedupeKey)) value.dedupeKey = raw.dedupeKey;
  return { ok: true, value };
};

function isPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535;
}

// ---------------------------------------------------------------------------------------------
// Envelope
// ---------------------------------------------------------------------------------------------

const COMPLETENESS: ReadonlySet<string> = new Set<Completeness>(['exact', 'lower-bound', 'last-run-only', 'errors-only', 'connect-only']);
const MAX_REPORTER_INTERVAL_MS = 5 * 60_000;

function parseReporter(raw: unknown): ReporterInfo | undefined {
  if (!isRecord(raw)) return undefined;
  const source = sanitizeSource(raw);
  if (!source) return undefined;
  if (!Array.isArray(raw.sees) || typeof raw.completeness !== 'string' || !COMPLETENESS.has(raw.completeness)) return undefined;
  const sees = [...new Set(raw.sees.filter((k): k is string => typeof k === 'string' && KIND.test(k)))].slice(0, 16);
  if (typeof raw.intervalMs !== 'number' || !(raw.intervalMs > 0)) return undefined;
  const reporter: ReporterInfo = {
    ...source,
    sees,
    completeness: raw.completeness as Completeness,
    intervalMs: Math.min(raw.intervalMs, MAX_REPORTER_INTERVAL_MS),
  };
  const startedAt = parseIsoTime(raw.startedAt);
  if (startedAt !== undefined) reporter.startedAt = new Date(startedAt).toISOString();
  return reporter;
}

/** Validate the envelope shape; events themselves are sanitized one by one at ingest. */
export const parseEnvelope: ParseEnvelope = (json) => {
  if (!isRecord(json)) return { ok: false, error: 'body must be a JSON object' };
  if (json.v !== LIVE_VERSION) return { ok: false, error: `unsupported envelope version (expected ${LIVE_VERSION})` };
  if (!Array.isArray(json.events)) return { ok: false, error: 'events must be an array' };
  if (json.events.length > LIVE_LIMITS.maxEventsPerRequest) return { ok: false, error: `too many events (max ${LIVE_LIMITS.maxEventsPerRequest})` };
  const envelope: IngestEnvelope = { v: LIVE_VERSION, events: json.events as WireObservation[] };
  const sentAt = parseIsoTime(json.sentAt);
  if (sentAt !== undefined) envelope.sentAt = new Date(sentAt).toISOString();
  if (typeof json.batchId === 'string' && BATCH_ID.test(json.batchId)) envelope.batchId = json.batchId;
  if (typeof json.dropped === 'number' && Number.isInteger(json.dropped) && json.dropped > 0) envelope.dropped = json.dropped;
  const reporter = parseReporter(json.reporter);
  if (reporter) envelope.reporter = reporter;
  return { ok: true, envelope };
};
