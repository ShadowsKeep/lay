/**
 * LIVE TRAFFIC: the frozen contract of src/live/**, packages/lay-map/runtime/** and ui/src/live/**.
 *
 * Live data is an OVERLAY on the System model (src/system/types.ts). It never adds to, changes or
 * replaces static evidence. It answers "did this connection fire, how often, and did it fail?" and it
 * must be able to answer "I could not have seen that".
 *
 * Principles every module obeys
 *  - Precision over recall. Attribution that is not certain is `shared`, `derived` or unmatched, never guessed.
 *  - Silence is only meaningful where a source could have seen the traffic (CoverageClaim).
 *  - Privacy by default. Never record bodies, headers, cookies, query-string values, user identifiers,
 *    User-Agent strings, client IPs or error messages. Normalize in the client AND again on the server.
 *  - Deterministic: same store + same System model + same `now` => byte-identical output. Pure functions
 *    never read the clock; `now` is passed in. Sort with compareStrings (src/model/types.ts).
 *  - Collectors bind 127.0.0.1 by default. A non-loopback listener requires a token and only ingests.
 *  - No new dependencies. Nothing here is imported by application production code.
 *
 * This file is imported type-only by the UI (types: [] / DOM lib): no node:* imports, Buffer or NodeJS.*.
 *
 * MODULE MAP (exact export names; annotate them with the signature types below)
 *
 *  lane "core"
 *    src/live/normalize.ts      normalizeHost(host): string, normalizeTarget: NormalizeTarget,
 *                               normalizePath: NormalizePath, normalizeRoute(template): string | undefined,
 *                               scrubError: ScrubError, callerFromUserAgent(ua): CallerId | undefined,
 *                               sanitizeObservation: SanitizeObservation, parseEnvelope: ParseEnvelope
 *    src/live/config.ts         loadLiveConfig: LoadLiveConfig
 *    src/live/store.ts          openLiveStore: OpenLiveStore, resolveWindow: ResolveWindow,
 *                               bucketKey(bucket): string
 *    src/live/match.ts          matchOverlay: MatchOverlay, matchPathPattern: MatchPathPattern
 *    src/live/issues.ts         liveIssues: LiveIssuesFn
 *    src/live/test.ts           liveTestReport: LiveTestReportFn, formatLiveTestReport(report): string
 *    src/live/http.ts           createLiveHandler: CreateLiveHandler<IncomingMessage, ServerResponse>,
 *                               startLiveListener: StartLiveListener
 *    src/live/cli.ts            runLive, runIngest, runLiveTest: LiveCommand; LIVE_USAGE: string
 *    src/live/sources/index.ts  BUILTIN_SOURCES: readonly string[], loadSource(name, baseDir): Promise<LiveSource>
 *                               (dynamic import with a computed specifier: a missing module is "unavailable")
 *    src/live/sources/ingest.ts ingestEnvelope: IngestEnvelopeFn, ingestSource: LiveSource
 *    src/live/index.ts          public re-exports of all of the above and of this file
 *    test/live-core*.test.ts, test/fixtures/live/**
 *  lane "collectors"
 *    src/live/sources/otlp.ts     otlpDecoder: OtlpDecoder, otlpSource: LiveSource
 *    src/live/sources/logfile.ts  parseLogLine: ParseLogLine, importLogFile: ImportLogFile, logfileSource: LiveSource
 *    src/live/sources/proxy.ts    proxySource: LiveSource
 *    packages/lay-map/runtime/**  register.cjs, register.mjs, normalize.cjs, web.mjs, web.d.ts, vite.mjs,
 *                                 vite.d.ts, README-runtime.md
 *    test/live-collectors*.test.ts, test/fixtures/live-logs/**
 *  lane "twenty"
 *    src/live/sources/twenty.ts           twentySource: LiveSource
 *    src/live/sources/twenty-mappings.ts  DEFAULT_TWENTY_MAPPINGS: readonly TwentyObjectMapping[],
 *                                         detectTwentyMappings(system: SystemModel): TwentyObjectMapping[]
 *    test/live-twenty*.test.ts, test/fixtures/live-twenty/**
 *  lane "ui"
 *    ui/src/live/** (NOT the existing ui/src/live.ts; do not create ui/src/live/index.ts, it would be shadowed)
 *
 * WHERE THIS CONTRACT OVERRIDES A LANE INSTRUCTION
 *  1. The Node preload is implemented in CommonJS (runtime/register.cjs; --require also covers eval
 *     workers). runtime/register.mjs is only the line `import './register.cjs';`. Tell users to run
 *     `--require "<absolute path with forward slashes>"` (printed by `lay live env`): a bare specifier
 *     makes node FAIL to start from a directory that cannot resolve it.
 *  2. /v1/traces accepts application/x-protobuf as well as JSON. The Ruby exporter only sends protobuf.
 *  3. The Twenty pull uses GraphQL with an explicit field selection. REST returns every field
 *     (messages, payloads), so it must not be used for record data.
 *  4. Live assertions are three-valued: pass, fail, unobservable (plus skip).
 *  5. Tests and demos must not pass an absolute Windows path to --import (ERR_UNSUPPORTED_ESM_URL_SCHEME).
 *     Spawn with --require "<abs path, forward slashes, quoted in NODE_OPTIONS>/register.cjs", or
 *     --import ${pathToFileURL(abs).href}.
 *
 * FINDING THE PRELOAD (`lay live env|run`): the `lay` package ships only dist/, so resolve the project's
 * own copy, createRequire(<root>/package.json).resolve('lay-map/register'), else
 * <lay install>/packages/lay-map/runtime/register.cjs when present (a lay checkout), else exit 2 saying to
 * install lay-map as a dev dependency.
 */
import type { SystemIssue, SystemModel, SystemNode } from '../system/types.js';

export const LIVE_VERSION = 1 as const;

export const TOKEN_HEADER = 'x-lay-token';
export const DEFAULT_LIVE_PORT = 4777;
export const DEFAULT_LIVE_URL = 'http://127.0.0.1:4777';
export const INGEST_PATH = '/api/live/ingest';

export const WINDOW_PRESETS = { '15m': 900_000, '1h': 3_600_000, '24h': 86_400_000, '7d': 604_800_000 } as const;
export type WindowPreset = keyof typeof WINDOW_PRESETS;
/** A preset, or "<iso>..<iso>". */
export type WindowSpec = WindowPreset | `${string}..${string}`;

export const LIVE_LIMITS = {
  /** Request body as sent (compressed or not). Over => 413. */
  maxBodyBytes: 1_048_576,
  /** After gzip (zlib maxOutputLength). Over => 413. */
  maxDecodedBytes: 8_388_608,
  maxEventsPerRequest: 5000,
  /** Requests per second per listener. Over => 429. */
  maxRequestsPerSecond: 200,
  maxSegments: 16,
  maxSegmentLength: 64,
  maxRouteLength: 300,
  /** Distinct bucket keys per minute; the rest collapse into path ":overflow". */
  maxKeysPerMinute: 2000,
  /** Raw observations kept for /recent and trace correlation. */
  ringSize: 2000,
  /** Client defaults. */
  clientFlushMs: 1000,
  clientBatch: 200,
  clientQueue: 1000,
  clientFlushTimeoutMs: 250,
} as const;

/** Idle heartbeat of runtime reporters: an envelope with `reporter` and possibly no events. */
export const HEARTBEAT_MS = 60_000;
/** Upper bounds (ms) of the duration histogram; one extra overflow slot follows. */
export const DURATION_BOUNDS_MS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000, 60000] as const;
export const DEFAULT_RETENTION_DAYS = 14;
export const DEFAULT_ERROR_RATE = 0.05;
export const DEFAULT_ERROR_MIN_COUNT = 20;
/** Fraction of a period a source must have been active before absence counts as evidence. */
export const DEFAULT_MIN_COVERAGE = 0.9;

// ---------------------------------------------------------------------------------------------
// 1. Observation: the wire and storage event
// ---------------------------------------------------------------------------------------------

/**
 *  http-out      a request this reporter made. durationMs = time to response HEADERS.
 *  http-in       a request this reporter served. durationMs = time to response finish.
 *  function-run  one execution of a logic/serverless function (attrs.function / functionId).
 *  job           one execution of a queue/cron job handler (same attrs).
 *  db-event      a data event that ran a handler (attrs.object, attrs.event, attrs.function).
 *  navigation    a UI screen change; route = destination template, attrs.from = previous template.
 *  message       a receipt with no path (e.g. a stored webhook delivery: attrs.caller, attrs.object).
 *  data-read / data-write   attrs.object was read / written by attrs.app (or source.service).
 *  connect       a TCP tunnel to host:port (proxy). Proves a connection, NOT a call: never counts
 *                towards liveMinCount.
 */
export type ObservationKind =
  | 'http-out'
  | 'http-in'
  | 'function-run'
  | 'job'
  | 'db-event'
  | 'navigation'
  | 'message'
  | 'data-read'
  | 'data-write'
  | 'connect'
  | (string & {});

export type CollectorName = 'node' | 'web' | 'otlp' | 'log' | 'twenty' | 'proxy' | (string & {});
export type RuntimeKind = 'server' | 'browser' | 'mobile';
export type TriggerKind = 'route' | 'cron' | 'db-event' | 'workflow' | 'unknown';

/** Known webhook senders and the host suffixes identifying their external node. */
export const CALLER_HOSTS = {
  stripe: ['stripe.com'],
  shippo: ['goshippo.com', 'shippo.com'],
  github: ['github.com'],
  svix: ['svix.com', 'resend.com', 'clerk.com'],
  resend: ['resend.com'],
  shopify: ['shopify.com', 'myshopify.com'],
  slack: ['slack.com'],
  twilio: ['twilio.com'],
  intercom: ['intercom.io', 'intercom.com'],
  zoom: ['zoom.us'],
  sendgrid: ['sendgrid.com'],
} as const;
export type CallerId = keyof typeof CALLER_HOSTS | 'browser' | 'cli' | 'bot';

/**
 * The ONLY use of a User-Agent: reduce it to a CallerId where it is read (client or log parser) and
 * discard the string. First match wins; no match => no caller.
 */
export const CALLER_USER_AGENTS: ReadonlyArray<readonly [RegExp, CallerId]> = [
  [/^Stripe\//i, 'stripe'],
  [/shippo/i, 'shippo'],
  [/^GitHub-Hookshot\//i, 'github'],
  [/^Svix-Webhooks\//i, 'svix'],
  [/^Shopify-Captain-Hook/i, 'shopify'],
  [/^Slack(bot)?\b/i, 'slack'],
  [/^TwilioProxy\//i, 'twilio'],
  [/^intercom-parsley/i, 'intercom'],
  [/^Zoom\b/i, 'zoom'],
  [/^SendGrid/i, 'sendgrid'],
  [/^curl\//i, 'cli'],
  [/bot\b|crawler|spider/i, 'bot'],
  [/^Mozilla\//, 'browser'],
];

export interface ObservationSource {
  collector: CollectorName;
  /** Reporter identity: OTel service.name, compose service, package name, app name, router name. */
  service: string;
  /** Random per-process id (never a hostname or user). */
  instance?: string;
  runtime?: RuntimeKind;
}

/**
 * The complete attribute allowlist. Any other key is dropped. String values are at most 120 chars,
 * hold no e-mail address and no control characters.
 */
export interface ObservationAttrs {
  /** Declared function / job name. */
  function?: string;
  /** Declared universalIdentifier (a code id, not a user id). */
  functionId?: string;
  /** App the function or write belongs to, when the reporter is a runtime hosting several. */
  app?: string;
  trigger?: TriggerKind;
  /** http-in / message: who called, when recognisable. */
  caller?: CallerId;
  /** Data object nameSingular. */
  object?: string;
  /** db-event / message: event name ("created", "person.updated", "invoice.paid"). */
  event?: string;
  /** navigation: previous route template (normalized). */
  from?: string;
  /** Peer service known from trace correlation (never from headers lay would have to inject). */
  peer?: string;
}

export interface Observation {
  /** ISO-8601 UTC with milliseconds. Start of the request / run. */
  ts: string;
  source: ObservationSource;
  kind: ObservationKind;
  /** Uppercase HTTP method. */
  method?: string;
  scheme?: string;
  /** http-out/connect: destination host. http-in: name from the Host header. Lowercase, no port. */
  host?: string;
  /** http-out/connect: destination port. http-in: the port the reporter listens on. */
  port?: number;
  /** Normalized path (see NormalizePath). Required for http-* kinds. */
  path?: string;
  /** Route TEMPLATE from a trusted source (Express route, OTel http.route, expo segments, a System match). */
  route?: string;
  status?: number;
  durationMs?: number;
  /** false for status >= 500, network errors and failed runs. 4xx: ok:true on http-in, ok:false on http-out. */
  ok: boolean;
  /** An error code or class name only (ECONNREFUSED, TimeoutError, client-aborted). Never a message. */
  error?: string;
  /** 32 hex. */
  traceId?: string;
  /** 16 hex. */
  spanId?: string;
  parentSpanId?: string;
  attrs?: ObservationAttrs;
  /** >= 1. Aggregated or sampled observations carry count > 1. */
  count: number;
}

/** What a collector sends. `ok`/`count` default (from status/error, 1). */
export type WireObservation = Omit<Observation, 'ok' | 'count'> & {
  ok?: boolean;
  count?: number;
  /** Idempotency key for pull sources (a hash, never a raw id). Checked and remembered by the store, not stored in buckets. */
  dedupeKey?: string;
};

export type SanitizedObservation = WireObservation & { ok: boolean; count: number };

// ---------------------------------------------------------------------------------------------
// 2. Normalization (src/live/normalize.ts; mirrored by packages/lay-map/runtime/normalize.cjs)
// ---------------------------------------------------------------------------------------------

export interface NormalizeOptions {
  /** Destination host, for the capability-URL rules when `raw` is only a path. */
  host?: string;
  /** Literal segments never replaced by the opaque / identity / secret heuristics. */
  keepSegments?: readonly string[];
  /** host (or "*.suffix") -> number of leading segments to keep. Added to CAPABILITY_HOSTS. */
  capabilityHosts?: Readonly<Record<string, number>>;
}

export interface NormalizedTarget {
  scheme?: string;
  host?: string;
  port?: number;
  path: string;
}

/**
 * Rules, in order. Output must be a fixed point (normalizing it again changes nothing).
 *  1. Absolute URL => scheme/host/port are split off (userinfo is never copied), the pathname is kept.
 *     "?" and "#" and everything after are cut. Matrix parameters (";...") are cut per segment. Empty
 *     segments are dropped; at most maxSegments are kept; result is "/" + segments joined by "/".
 *  2. A segment already equal to ":id", ":date" or ":id.<ext>" is kept.
 *  3. Percent-decode once. ":id" if decoding fails, it is longer than maxSegmentLength, or it has any
 *     character outside [A-Za-z0-9_.~:!$*+,=-] (covers "@", "/", spaces, "%", non-ASCII, quotes).
 *  4. ^\d{4}-\d{2}-\d{2}(T.*)?$ => ":date".
 *  5. Numbers and phones ^\+?\d[\d.-]*$, UUID, ULID, JWT, prefixed ids
 *     ^(?:[a-z]{2,8}_){1,2}(?=[A-Za-z0-9]*[0-9A-Z])[A-Za-z0-9]{8,}$ => ":id".
 *     JWT = ^[\w-]{8,}\.[\w-]{4,}\.[\w-]{4,}$ whose first part starts with "eyJ".
 *     Also ":id": anything with "=", "token:..." and the like, and vendor keys split by dashes (sk-...).
 *  6. ext = trailing \.[a-z]{2,5}; stem = the rest. ":id"+ext when a word of stem (split on - _ . ~) is
 *     opaque: hex >= 8 chars containing a digit; digits >= 6; >= 10 chars with digit, lower and upper;
 *     >= 20 chars with digit and letter. Also when stem >= 10 chars has upper, lower and >= 2 digit runs.
 *  7. Secret markers: after a segment matching SECRET_MARKER, a later segment is ":id" when it is
 *     >= 16 chars without - _ . or has a digit and >= 6 chars (version segments v1, v2 are kept).
 *  8. Identity collections: the segment after one matching IDENTITY_COLLECTION is ":id" unless it starts
 *     with ":" or matches KNOWN_SUBRESOURCE.
 *  9. Capability hosts: every segment after the kept prefix is ":id".
 * In route templates a parameter NAMED like a key or an id is ":id"; a reported route or previous screen
 * without any parameter goes through the path rules. Labels (service, attrs) holding credentials are
 * dropped, and an "error code" shaped like a key or id becomes "error".
 * NORMALIZE_VECTORS below is the shared conformance suite of both implementations.
 */
export type NormalizePath = (raw: string, options?: NormalizeOptions) => string;
export type NormalizeTarget = (raw: string, options?: NormalizeOptions) => NormalizedTarget;

export const SECRET_MARKER =
  /^(webhooks?|hooks?|catch|tokens?|reset|(reset|forgot|set|new)[-_]?password|password([-_]?reset)?|invites?|invitations?|verify([-_]?email)?|email[-_]?verification|confirm([-_]?email)?|confirmation|activate|activation|unsubscribe|secrets?|api[-_]?keys?|magic([-_]?link)?)$/i;
export const IDENTITY_COLLECTION = /^(u|users?|people|persons?|customers?|members?|contacts?|accounts?|profiles?)$/i;
export const KNOWN_SUBRESOURCE =
  /^(me|self|current|search|new|count|login|logout|register|signup|duplicates|groupBy|batch|bulk|export|import|merge|sync|upsert|settings|lookup|validate|verify|invite)$/;
export const CAPABILITY_HOSTS: Readonly<Record<string, number>> = {
  'hooks.slack.com': 1,
  'discord.com': 2, // /api/webhooks/:id/:id
  'discordapp.com': 2,
  'hooks.zapier.com': 2,
  '*.webhook.office.com': 1,
};

/** [input, expected normalizePath(input)]. */
export const NORMALIZE_VECTORS: ReadonlyArray<readonly [string, string]> = [
  ['', '/'],
  ['/a//b/', '/a/b'],
  ['/a;jsessionid=ABC123/b', '/a/b'],
  ['https://user:pw@Example.COM:8443/a/b?q=1#frag', '/a/b'],
  ['/rest/people/8f14e45f-ceea-467e-bd5d-2bfc9b0a1a11?depth=1&token=abc', '/rest/people/:id'],
  ['/users/12345/orders/42', '/users/:id/orders/:id'],
  ['/users/john-smith', '/users/:id'],
  ['/users/me', '/users/me'],
  ['/users/:id', '/users/:id'],
  ['/rest/people/duplicates', '/rest/people/duplicates'],
  ['/rest/batch/archivedImportSummaries', '/rest/batch/archivedImportSummaries'],
  ['/contacts/jane@example.com', '/contacts/:id'],
  ['/contacts/jane%40example.com', '/contacts/:id'],
  ['/files/My%20Report.pdf', '/files/:id'],
  ['/search/%E3%81%82', '/search/:id'],
  ['/v1/charges/ch_3Nz1AbCdEfGh', '/v1/charges/:id'],
  ['/v1/checkout/sessions/cs_test_a1B2c3D4e5F6', '/v1/checkout/sessions/:id'],
  ['/2010-04-01/Accounts/AC0123456789abcdef0123456789abcdef/Messages.json', '/:date/Accounts/:id/Messages.json'],
  ['/assets/app.3f9a8b2c1d.js', '/assets/:id.js'],
  ['/assets/:id.js', '/assets/:id.js'],
  ['/orders/1700000000', '/orders/:id'],
  ['/e/+15555550123', '/e/:id'],
  ['/reset/AbC123xyz789', '/reset/:id'],
  ['/webhooks/server/0b6c2f9e-1111-4222-8333-944455556666', '/webhooks/server/:id'],
  ['/api/webhooks/stripe', '/api/webhooks/stripe'],
  ['/s/acme/intake/shippo', '/s/acme/intake/shippo'],
  ['/acme/sync/assign-owner', '/acme/sync/assign-owner'],
  ['/api/v2/people', '/api/v2/people'],
  ['/oauth2/token', '/oauth2/token'],
  ['https://hooks.slack.com/services/T0AB/B0CD/XyZsecretSecret', '/services/:id/:id/:id'],
  ['https://discord.com/api/webhooks/123456/abcDEF', '/api/webhooks/:id/:id'],
];

/**
 * Error reducer. Error-like: a string `code` matching SAFE_ERROR, else `name` (DOMException has a numeric
 * code: use name). String: kept only if it matches SAFE_ERROR, else "error". undefined/null => undefined.
 */
export type ScrubError = (error: unknown) => string | undefined;
export const SAFE_ERROR = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

export interface SanitizeOptions extends NormalizeOptions {
  now: string;
  /** Oldest accepted age. Default retentionDays. Observations > 10 min in the future are rejected too. */
  maxAgeMs?: number;
  /** Added to ts (clock skew correction of a live push collector). */
  skewMs?: number;
}
export type RejectReason = 'not-an-object' | 'bad-ts' | 'bad-kind' | 'bad-source' | 'missing-path' | 'too-old' | 'in-future';
export type SanitizeResult = { ok: true; value: SanitizedObservation } | { ok: false; reason: RejectReason };

/**
 * The HTTP handler and runIngest add the literal segments of System endpoint paths and screen routes to
 * keepSegments, so that raw sources (logs, OTLP) keep declared literals.
 *
 * Validate + normalize + drop unknown keys. kind ^[a-z][a-z0-9-]{0,31}$, method ^[A-Z]{1,16}$, status
 * 100..599 (else dropped), count 1..1e6, service 1..120 chars without control chars or an e-mail address,
 * trace/span ids by their hex lengths (else dropped). Idempotent.
 */
export type SanitizeObservation = (raw: unknown, options: SanitizeOptions) => SanitizeResult;

// ---------------------------------------------------------------------------------------------
// 3. Ingest envelope: POST /api/live/ingest, one JSON object; also one line of LAY_FILE
// ---------------------------------------------------------------------------------------------

/**
 * How much of the traffic of a kind a source sees.
 *  exact          every occurrence while active. The only level that can prove absence.
 *  lower-bound    some occurrences may be missed (sampling, internal callers bypassing a proxy).
 *  last-run-only  only the latest run per subject (heartbeat rows).
 *  errors-only    only failures (error ledgers).
 *  connect-only   connections, not calls (proxy).
 */
export type Completeness = 'exact' | 'lower-bound' | 'last-run-only' | 'errors-only' | 'connect-only';

/** Runtime reporters declare themselves so that a quiet service still counts as observed. */
export interface ReporterInfo {
  collector: CollectorName;
  service: string;
  instance?: string;
  runtime?: RuntimeKind;
  sees: ObservationKind[];
  /** A reporter with LAY_SAMPLE < 1 MUST say lower-bound. */
  completeness: Completeness;
  /** Heartbeat interval, capped at 5 min. */
  intervalMs: number;
  /**
   * When capture started. The envelope vouches for [max(startedAt, sentAt - intervalMs), sentAt]; without
   * startedAt it vouches only for the span since this instance's previous envelope.
   */
  startedAt?: string;
}

export interface IngestEnvelope {
  v: typeof LIVE_VERSION;
  /** Client clock at send time. POSTed node/web envelopes off by > 5 s are skew-corrected (ts too). */
  sentAt?: string;
  /** Random id so a retried POST is not counted twice. */
  batchId?: string;
  /** Observations the client discarded (queue full). Surfaced in source status. */
  dropped?: number;
  reporter?: ReporterInfo;
  /** Raw, pre-aggregation. */
  events: WireObservation[];
}

export type ParseEnvelope = (json: unknown) => { ok: true; envelope: IngestEnvelope } | { ok: false; error: string };

export interface IngestResponse {
  ok: true;
  accepted: number;
  duplicates: number;
  rejected: number;
  reasons?: Partial<Record<RejectReason, number>>;
}

export type IngestEnvelopeFn = (
  store: LiveStore,
  envelope: IngestEnvelope,
  options: { now: string; /** POSTed live (apply skew) vs imported file (keep timestamps). */ live: boolean; config?: LiveConfig },
) => IngestResponse;

// ---------------------------------------------------------------------------------------------
// 4. Coverage and LiveStore (<outDir>/live/)
// ---------------------------------------------------------------------------------------------

/** "Source S could see these kinds for this reporter between from and to." */
export interface CoverageClaim {
  collector: CollectorName;
  service: string;
  runtime?: RuntimeKind;
  sees: ObservationKind[];
  completeness: Completeness;
  from: string;
  to: string;
  /** Sees only traffic from outside (a public reverse proxy): exact for external callers, lower-bound otherwise. */
  externalOnly?: boolean;
  /** When the source only sees listed subjects (ledger rows, log subscriptions): names / universalIdentifiers. */
  functions?: string[];
  functionIds?: string[];
}

export type StatusClass = '1xx' | '2xx' | '3xx' | '4xx' | '5xx' | 'ok' | 'error';

/** Per-minute aggregate. statusClass is from status, else ok/error. */
export interface LiveBucket {
  /** "2026-12-12T10:05Z". */
  minute: string;
  collector: CollectorName;
  service: string;
  runtime?: RuntimeKind;
  kind: ObservationKind;
  method?: string;
  scheme?: string;
  host?: string;
  port?: number;
  /** When route is set, path is omitted. */
  route?: string;
  path?: string;
  statusClass: StatusClass;
  attrs?: ObservationAttrs;
  count: number;
  errors: number;
  /** Observations with a duration (count-weighted). */
  timed: number;
  sumMs: number;
  maxMs: number;
  /** DURATION_BOUNDS_MS.length + 1 slots. */
  hist: number[];
  /** Status code or error name -> count. */
  statuses: Record<string, number>;
  firstTs: string;
  lastTs: string;
}
/**
 * bucketKey = minute, collector, service, kind, method, scheme, host, port, route|path, statusClass and
 * the sorted attrs: every dimension matching needs. Merging equal keys sums counts and histograms.
 */

/**
 * Persistence: <dir>/YYYY-MM-DD.ndjson (UTC day), append-only StoreLine deltas merged on load;
 * <dir>/state.json (source cursors, log offsets, seen dedupe keys and batch ids);
 * <dir>/recent.ndjson (ring of the last ringSize sanitized observations, rewritten when it doubles).
 * Retention deletes whole day files. A torn or unreadable line is skipped, never fatal. Several
 * processes may append; lines are written whole.
 */
export type StoreLine = { t: 'bucket'; bucket: LiveBucket } | { t: 'claim'; claim: CoverageClaim };

export interface ResolvedWindow {
  from: string;
  to: string;
  /** The spec it came from. */
  label: string;
}
/** undefined => "1h". Throws on a malformed spec or from >= to. */
export type ResolveWindow = (spec: string | undefined, now: string) => ResolvedWindow;

export interface LiveSnapshot {
  window: ResolvedWindow;
  revision: number;
  /** Buckets whose minute lies in [floor(from), to), sorted by bucketKey. */
  buckets: LiveBucket[];
  /** Clipped to the window; adjacent/overlapping claims that differ only in from/to are merged; sorted. */
  claims: CoverageClaim[];
  /** Ring entries inside the window, oldest first (used for samples and trace correlation). */
  recent: Observation[];
}

export interface LiveStore {
  readonly revision: number;
  /** Input must already be sanitized (ingestEnvelope does that). Skips seen dedupeKeys. */
  add(observations: readonly SanitizedObservation[]): { accepted: number; duplicates: number };
  claim(claim: CoverageClaim): void;
  snapshot(window: ResolvedWindow): LiveSnapshot;
  /** Newest first. */
  recent(limit: number): Observation[];
  getState(key: string): string | undefined;
  setState(key: string, value: string): void;
  subscribe(listener: (event: LiveStreamEvent, observations: Observation[]) => void): () => void;
  /** Re-read lines other processes appended (lay ingest while lay live runs). */
  refresh(): Promise<void>;
  flush(): Promise<void>;
  close(): Promise<void>;
}

export interface LiveStoreOptions {
  /** <outDir>/live. Omit for memory only (tests). */
  dir?: string;
  retentionDays?: number;
  ringSize?: number;
  flushMs?: number;
  /** The store's only clock. */
  now?: () => Date;
}
export type OpenLiveStore = (options?: LiveStoreOptions) => Promise<LiveStore>;

// ---------------------------------------------------------------------------------------------
// Configuration: lay.config.json "live" (read by src/live/config.ts, not by the System loader)
// ---------------------------------------------------------------------------------------------

export interface ServiceMapping {
  /** System node id or node name of the PROCESS (its own code is what an in-process collector sees). */
  node: string;
  /**
   * Node ids or "<prefix>*" patterns whose endpoints are also served by this process (inbound only), e.g.
   * Twenty app routes served by twenty-server. Default for a node named "twenty-server": ["twenty:*"].
   */
  serves?: string[];
}

export interface LiveSourceSpec {
  /** Builtin name, or a module path relative to the config file (default export = LiveSource). */
  use: string;
  options?: Record<string, unknown>;
}

export interface LiveConfig {
  /** Reporter identity (source.service; for logs, ServiceName without "@provider") -> node. */
  services?: Record<string, string | ServiceMapping>;
  /** "host" or "host:port" -> node id or name. */
  hosts?: Record<string, string>;
  /** pack -> URL prefix used when an endpoint node lacks servedPath. Default { "twenty": "/s" }. */
  servedPrefixes?: Record<string, string>;
  /** Extra sources started by `lay live`. 'ingest' and 'otlp' are always served. */
  sources?: Array<string | LiveSourceSpec>;
  /** Dropped before storing; already-stored matches are skipped when matching (totals.ignored). Path prefixes. */
  ignore?: { hosts?: string[]; paths?: string[]; services?: string[] };
  /** Extra allowed Origin values (loopback origins are always allowed). */
  origins?: string[];
  /** Extra accepted Host header names (loopback names and 10.0.2.2 are always accepted). A page served from
   * 10.0.2.2 may send cross-origin but not read. */
  allowedHosts?: string[];
  /** Name of the env var holding the ingest token. Default LAY_TOKEN. Tokens are never put in config. */
  tokenEnv?: string;
  retentionDays?: number;
  errorRate?: { threshold?: number; minCount?: number };
  minCoverage?: number;
  keepSegments?: string[];
  capabilityHosts?: Record<string, number>;
  twenty?: TwentySourceOptions;
}
/** Never throws for a missing default file; throws for a missing explicit one. Invalid fields are dropped. */
export type LoadLiveConfig = (root: string, configPath?: string) => LiveConfig;

/** Default ignore prefixes (dev-server noise), applied by clients and on ingest. */
export const DEFAULT_IGNORED_PATHS: readonly string[] = [
  '/__lay',
  '/api/live',
  '/v1/traces',
  '/_next/',
  '/@vite/',
  '/@fs/',
  '/node_modules/',
  '/_expo/',
  '/favicon.ico',
];

// ---------------------------------------------------------------------------------------------
// 5. Matching onto the System model (src/live/match.ts)
// ---------------------------------------------------------------------------------------------

/**
 * Path patterns: ":name" "[name]" "{name}" one segment; ":name?" "[[name]]" optional; "*" "[...rest]"
 * ":rest*" "*name" one or more trailing; "[[...rest]]" zero or more. An observed ":id" / ":date" /
 * ":id.ext" may only match a PARAMETER, never a literal. score compares specificity segment by segment
 * (literal 2 > param 1 > catch-all 0).
 */
export type MatchPathPattern = (pattern: string, path: string) => { score: number[] } | null;

/**
 * matchOverlay algorithm. Each step yields one answer or records why not; it never picks arbitrarily.
 *
 * A. REPORTER (source.service) -> node, first hit: config.services; node id equal; unique node of kind
 *    service|app|system|datastore|queue with that name (case-insensitive; prefer compose base projects, i.e.
 *    ids whose path prefix does not end in .yml/.yaml); unique node whose package.json name equals it.
 *    scope(node) = node, its descendants by `parent`, and for a package-backed node (file package.json or
 *    id "code:app:<dir>") the nodes whose file is under that directory. served = scope + `serves`.
 * B. DESTINATION of http-out / connect (host, port), first hit: config.hosts; loopback host -> the reporter
 *    seen serving http-in on that port, else the service publishing that compose port (attrs.ports);
 *    service/datastore/queue node named host (compose hostname; attrs.hosts aliases if present);
 *    external node by attrs.host (string | string[]; exact, then "*.suffix" with the longest suffix; two
 *    nodes => ambiguous-external); a reporter seen serving http-in with this Host name and port; otherwise a
 *    synthesized "live:external:<host>". Never import the http pack's serviceIdFor.
 * C. ENDPOINT (method, route|path) among kind 'endpoint' nodes: restricted to served(destination or
 *    reporter) when that resolved; none for an external destination. Pattern = attrs.servedPath, else
 *    servedPrefixes[pack] + attrs.path, else attrs.path. method '*'/'ANY'/absent matches all; HEAD matches
 *    GET. A route template is compared with templates (param names ignored). Highest score wins; a tie =>
 *    ambiguous-endpoint.
 * D. LINK of (sourceScope, target): non-'map' links with from in sourceScope, to = target and a kind that
 *    LINK_OBSERVERS lets this observation prove. link attrs.method/path are used only to CHOOSE among several
 *    candidates; if that would leave none, they are not applied. One => basis 'direct'. Several => every candidate gets the traffic with basis 'shared' (counts
 *    are not additive). None => a LiveOnlyLink from the reporter node to the target.
 * E. INBOUND http-in at endpoint E: E gets a node invocation. E -> handler links ('webhook'/'triggers') are
 *    'direct' unless status is 401, 403, 404, 405 or 429 (rejected before the handler). External -> E
 *    'webhook' link: 'direct' when attrs.caller matches that external (name, id suffix or CALLER_HOSTS);
 *    'derived' when there is no caller and it is E's only external caller; otherwise not marked. Internal
 *    callers are attributed from their own http-out, or from attrs.peer. No endpoint matches => unmatched
 *    'unknown-endpoint' and, unless status is 404, a LiveOnlyLink caller -> "live:endpoint:<service>
 *    <METHOD> <path>" (caller = matching external node, else "live:external:unknown-caller").
 * F. VANTAGE: a link reported by both its caller and its callee takes count = max(caller sum, callee sum)
 *    and the errors/latency of that side. Never add the two.
 * G. function-run / job / db-event: node of kind 'function' with attrs.universalIdentifier == attrs.functionId,
 *    else name == attrs.function inside the app (attrs.app, else source.service); unique or unmatched.
 *    Incoming 'triggers'/'webhook' links: with a known attrs.trigger only links of that trigger (cron: from
 *    a 'scheduler'; db-event: from an 'object', matching attrs.object; route: from an 'endpoint'); one =>
 *    'direct', several => 'shared'. Unknown trigger: exactly one incoming => 'derived', else none.
 * H. navigation: screen path = attrs.route ?? attrs.path ?? the text after ':screen:' in the id; 'navigates'
 *    link screen(attrs.from) -> screen(route). data-read/-write: 'object' node named attrs.object, links
 *    'reads'/'writes' from scope(app) ('shared' when several). message: with attrs.caller, the external's
 *    'webhook' links into scope(service): one 'derived', several 'shared'.
 * I. An unresolved reporter is synthesized as "live:service:<name>" (its destinations still resolve).
 * Every observation in the window ends up attributed, unmatched or ignored (see totals).
 */
export type MatchOverlay = (input: MatchInput) => LiveOverlay;

export interface MatchInput {
  system: SystemModel;
  snapshot: LiveSnapshot;
  config?: LiveConfig;
  now: string;
}

/**
 * Which observation kinds prove a traversal of a static link, by the side whose collector reports it.
 * A link kind not listed here (depends-on, defines, uses, renders, contains, extends, emits, subscribes)
 * is never live-silent and never live-testable unless traffic is seen. For an endpoint -> handler link the
 * http-in of the endpoint's server counts. 'connects' applies only when attrs.protocol is http or https.
 */
export const LINK_OBSERVERS: Readonly<Record<string, { atFrom: readonly ObservationKind[]; atTo: readonly ObservationKind[] }>> = {
  http: { atFrom: ['http-out', 'connect'], atTo: ['http-in'] },
  webhook: { atFrom: ['http-in'], atTo: ['http-in', 'message'] },
  triggers: { atFrom: [], atTo: ['function-run', 'job', 'db-event'] },
  navigates: { atFrom: ['navigation'], atTo: [] },
  writes: { atFrom: ['data-write'], atTo: [] },
  reads: { atFrom: ['data-read'], atTo: [] },
  connects: { atFrom: ['http-out', 'connect'], atTo: [] },
};

export interface LiveStats {
  /**
   * Calls / runs. 'connect' observations are counted in `connects`, never here. connects > 0 with count 0
   * IS traffic for silent-link (something connected) but never passes a live assertion: liveMinCount
   * defaults to 1 and is checked against count only, so connects alone => unobservable.
   */
  count: number;
  errors: number;
  connects?: number;
  firstSeen?: string;
  lastSeen?: string;
  /** From the histogram: the upper bound of the slot holding the quantile. */
  p50Ms?: number;
  p95Ms?: number;
  maxMs?: number;
  statuses: Record<string, number>;
  /** Collector names, sorted. */
  sources: string[];
  /** Reporter services, sorted. */
  services: string[];
}

/**
 *  direct   the observation identifies this link.
 *  derived  inferred from a single possible trigger/caller; shown as such.
 *  shared   seen between these ends but one of several links could have made it.
 */
export type LinkBasis = 'direct' | 'derived' | 'shared';

export interface LinkLiveStats extends LiveStats {
  linkId: string;
  basis: LinkBasis;
  /** One sentence, for derived/shared. */
  note?: string;
  /** Trace ids from the ring, at most 8. */
  traces?: string[];
}

export interface NodeLiveStats extends LiveStats {
  nodeId: string;
  /** Inbound requests / runs / screen views at the node (= count). Outbound traffic is on links. */
  invocations: number;
}

/** A synthesized node. id "live:external:<host>" | "live:service:<name>" | "live:endpoint:<service> <METHOD> <path>". */
export interface LiveNode extends SystemNode {
  pack: 'live';
}

export interface LiveOnlyLink {
  /** `live|${kind}|${from}|${to}` */
  id: string;
  /** Existing SystemNode id or a LiveNode id. */
  from: string;
  to: string;
  /** 'http' | 'webhook' | 'triggers' | 'navigates' | 'reads' | 'writes' | 'connects'. */
  kind: string;
  stats: LiveStats;
  /** The newest observation behind it. */
  sample: Observation;
  /** Trace ids from the ring, at most 8. */
  traces?: string[];
}

/** 'exact': covered >= minCoverage of the window by sources that can prove absence; 'partial': some coverage. */
export type CoverageLevel = 'exact' | 'partial' | 'none';

export interface CoverageSpan {
  level: CoverageLevel;
  /** Merged [from, to] periods of `exact` coverage, so shorter periods can be checked. */
  exact: Array<[string, string]>;
  /** Collectors that saw anything, at any completeness. */
  by: string[];
  /** Why it is not exact ("source active 5m of 24h", "only error ledgers"). */
  why?: string;
}

export interface NodeCoverage {
  nodeId: string;
  /** http-in of the process serving it. */
  inbound: CoverageSpan;
  /** http-out / navigation / data of the process whose own code it is. */
  outbound: CoverageSpan;
  /** function-run / job of this function. */
  runs: CoverageSpan;
}

/**
 * Link coverage (overlay.coverage.links, for every link whose kind is in LINK_OBSERVERS, 'map' links
 * included, judged by their end nodes):
 *  - atFrom kinds need a claim whose service has `from` in its SCOPE (never `serves`): a preload on
 *    twenty-server does not cover calls made by function child processes. (An endpoint `from` is covered by
 *    the http-in of the process serving it.)
 *  - atTo kinds need a claim whose served set has `to` and, for function claims that list subjects, lists it.
 *  - 'http': absence is proven by outbound coverage of `from`, not by inbound coverage of `to`.
 *  - `from` in a package that has screen nodes: screen/layout/component ends need a 'browser' or 'mobile'
 *    claim, endpoint/function ends a 'server' claim, and anything else needs both unless a 'mobile' claim
 *    exists. When unsure the level is 'partial'.
 *  - externalOnly claims are exact only for links from an external node.
 *  - NORMALIZATION GUARD: take an endpoint's served pattern, put ":id" for each parameter and run
 *    normalizePath. If the result changes (a declared literal such as /users/password or
 *    /webhooks/shippo-v2 looks like an id or secret), traffic for it may be unmatched, so links to or from
 *    that endpoint are at most 'partial', why "declared path is altered by normalization".
 */
export interface LinkCoverage extends CoverageSpan {
  linkId: string;
}

export type UnmatchedReason =
  | 'unknown-endpoint'
  | 'ambiguous-endpoint'
  | 'ambiguous-external'
  | 'ambiguous-node'
  | 'unknown-function'
  | 'ambiguous-function'
  | 'unknown-screen'
  | 'unknown-object'
  | 'missing-field';

/** Unattributable traffic, grouped by (reason, kind, service, method, host, route|path). Never dropped. */
export interface UnmatchedGroup {
  reason: UnmatchedReason;
  kind: ObservationKind;
  service: string;
  method?: string;
  host?: string;
  path?: string;
  count: number;
  lastSeen: string;
  /** Candidate node ids for ambiguous-*. */
  candidates?: string[];
  sample: Observation;
}

export interface LiveOverlay {
  version: typeof LIVE_VERSION;
  /** = MatchInput.now. */
  generatedAt: string;
  revision: number;
  window: ResolvedWindow;
  /** By static SystemLink id; only links with traffic. 'map' links are not here (liveTestReport rolls up). */
  links: Record<string, LinkLiveStats>;
  nodes: Record<string, NodeLiveStats>;
  liveNodes: LiveNode[];
  liveOnly: LiveOnlyLink[];
  coverage: { nodes: Record<string, NodeCoverage>; links: Record<string, LinkCoverage> };
  unmatched: UnmatchedGroup[];
  /** liveIssues(system, overlay, config). */
  issues: SystemIssue[];
  /** observations = attributed + unmatched + ignored (count-weighted). */
  totals: { observations: number; attributed: number; unmatched: number; ignored: number };
}

// ---------------------------------------------------------------------------------------------
// 6. Live issues (SystemIssue, pack 'live')
// ---------------------------------------------------------------------------------------------

/**
 *  live/unmodeled-connection  warn  a LiveOnlyLink (except unknown callers/endpoints): code lay cannot see,
 *                                   another language, or a missing pack.
 *  live/silent-link           info  an observable non-'map' link with no traffic (no calls, shared traffic or
 *                                   connects) whose coverage is 'exact'. Never from partial coverage.
 *  live/error-rate            warn  link or node with count >= minCount and errors/count > threshold.
 *  live/unknown-endpoint      warn  inbound requests no endpoint declares, when status != 404, or the caller
 *                                   is a known webhook sender, or the first segment matches a declared
 *                                   endpoint's (keeps scanner noise out).
 * id = `live/<kind>|<file>|<target>|<n>`; file/line/col/text from the link's first evidence, else the
 * from-node's file (line 1, col 1, text ""), else file "." ; node = from node; target = destination label.
 */
export type LiveIssueKind = 'live/unmodeled-connection' | 'live/silent-link' | 'live/error-rate' | 'live/unknown-endpoint';
export type LiveIssuesFn = (system: SystemModel, overlay: Omit<LiveOverlay, 'issues'>, config?: LiveConfig) => SystemIssue[];

// ---------------------------------------------------------------------------------------------
// 7. Live end-to-end test: `lay test --live`
// ---------------------------------------------------------------------------------------------

/**
 * Which assertions are live: links of pack 'map' with attrs.intended and (attrs.live === true or
 * liveWithin or liveMinCount); with `all`, every intended link. Flows: LiveFlowSpec (below).
 *
 * from/to match a node or ANY DESCENDANT of it (an app-level assertion is satisfied by its functions).
 * Traffic = overlay.links and overlay.liveOnly between them, or a static path of at most 3 non-'map' links
 * whose every hop has traffic (map kind 'reaches' or no kind). `now` = window.to.
 *  1. Traffic 'direct' (or 'derived' unless strict), newer than now - liveWithin, and count >=
 *     (liveMinCount ?? 1) => pass, even when the window is shorter than liveWithin and even when the static
 *     status is "missing" (say so in the message).
 *  2. Only 'shared' traffic, only connects, or only 'derived' with strict => unobservable.
 *  3. optional links (the map link's attrs.optional, see the change request) without traffic => skip.
 *  4. liveWithin longer than the window => unobservable: absence cannot be judged. (The CLI picks a window
 *     covering the largest liveWithin unless the user gave --window or --since.)
 *  5. Otherwise: coverage exact over >= minCoverage of [now - (liveWithin ?? window), now] => fail; else
 *     unobservable with the reason. A lower-bound / last-run-only / errors-only source can pass an
 *     assertion but can never fail it.
 * Flows: every consecutive step pair by the same rules; any fail => fail, else any unobservable =>
 * unobservable. correlated = one traceId appears on every step (ring only; informative unless the flow says
 * correlate: true, where uncorrelated => unobservable).
 */
export type LiveTestReportFn = (system: SystemModel, overlay: LiveOverlay, window: ResolvedWindow, options?: LiveTestOptions) => LiveTestReport;

export interface LiveTestOptions {
  /** 'derived' traffic is not proof. */
  strict?: boolean;
  /** unobservable makes ok false. */
  requireObservable?: boolean;
  /** Assert every intended map link and flow, live-annotated or not. */
  all?: boolean;
  minCoverage?: number;
  /** Overrides the flows read from the model. */
  flows?: LiveFlowSpec[];
}

/** A map flow. The map pack publishes these as JSON strings in attrs.liveFlows of its "map:file:<path>" node. */
export interface LiveFlowSpec {
  name: string;
  file: string;
  line: number;
  /** Resolved System node ids, in order. */
  steps: string[];
  within?: WindowPreset;
  minCount?: number;
  correlate?: boolean;
}

export type LiveAssertionStatus = 'pass' | 'fail' | 'unobservable' | 'skip';

export interface LiveAssertionResult {
  type: 'link' | 'flow';
  file: string;
  line: number;
  label: string;
  linkId?: string;
  status: LiveAssertionStatus;
  /** Always explains the status. */
  message: string;
  observed?: number;
  errors?: number;
  lastSeen?: string;
  basis?: LinkBasis;
  correlated?: boolean;
  within?: WindowPreset;
  minCount?: number;
}

export interface LiveTestFile {
  file: string;
  /** Sorted by line, then label. */
  assertions: LiveAssertionResult[];
  passed: number;
  failed: number;
  unobservable: number;
  skipped: number;
}

export interface LiveTestReport {
  version: typeof LIVE_VERSION;
  generatedAt: string;
  window: ResolvedWindow;
  files: LiveTestFile[];
  passed: number;
  failed: number;
  unobservable: number;
  skipped: number;
  /** failed == 0 && no problems && (!requireObservable || unobservable == 0). */
  ok: boolean;
  /** Why the map itself could not be tested: no map, unknown names, nothing marked live. Any entry makes ok false. */
  problems?: LiveMapFinding[];
  /** Things to read about the map that do not fail the run. */
  warnings?: LiveMapFinding[];
}

export interface LiveMapFinding {
  /** Map or source file; "." when it is about the project as a whole. */
  file: string;
  line: number;
  label: string;
  message: string;
}

// ---------------------------------------------------------------------------------------------
// 8. Sources (collectors and adapters), pluggable like packs
// ---------------------------------------------------------------------------------------------

export interface LiveSink {
  /** Sanitizes, ignores and stores (same path as HTTP ingest). */
  observe(observations: WireObservation[]): void;
  claim(claim: CoverageClaim): void;
}

export interface LiveSourceContext {
  /** Absolute scan root. */
  readonly root: string;
  readonly config: LiveConfig;
  /** LiveSourceSpec.options, or config.twenty for 'twenty'. */
  readonly options: Record<string, unknown>;
  /** Credentials come ONLY from here (the environment). Never log, store or return the values. */
  env(name: string): string | undefined;
  log(message: string): void;
  now(): Date;
  /** For pull(): declare what was visible. */
  claim(claim: CoverageClaim): void;
  getState(key: string): string | undefined;
  setState(key: string, value: string): void;
  getSystem?(): Promise<SystemModel | undefined>;
  signal?: AbortSignal;
}

/** A source implements start (push/subscribe/tail) and/or pull. Errors never crash `lay live`. */
export interface LiveSource {
  name: string;
  description: string;
  start?(ctx: LiveSourceContext, sink: LiveSink): Promise<() => Promise<void>>;
  pull?(ctx: LiveSourceContext, window: ResolvedWindow): Promise<WireObservation[]>;
}

export interface SourceStatus {
  name: string;
  state: 'idle' | 'running' | 'error' | 'unavailable';
  detail?: string;
  lastEventAt?: string;
  accepted: number;
  rejected: number;
  dropped?: number;
}

/**
 * OTLP/HTTP traces (builtin 'otlp'). SERVER spans (kind 2) => http-in, CLIENT (3) => http-out; other spans are
 * skipped. Stable and pre-1.20 HTTP attribute names; intValue number or string. Reads ONLY: method, status,
 * url.full/url.path/http.url/http.target (normalized), server.address/port, net.peer.*, http.route,
 * error.type, service.name, user_agent (-> caller, then discarded), and ids/times. status.message, events,
 * links and every other attribute are ignored. An http-in whose parent span is an http-out of another
 * service sets attrs.peer. Returned claims: per service, the kinds seen, completeness 'lower-bound' (an OTLP
 * app may sample), from the first to the last span.
 * decodeProtobuf is dependency-free and MUST check wire types, bound depth and never loop on bad input.
 */
export interface OtlpDecoder {
  parseTraces(
    body: unknown,
    /** The path rules must apply here: a declared literal replaced by :id cannot be brought back at ingest. */
    options: { now: string; keepSegments?: readonly string[]; capabilityHosts?: Readonly<Record<string, number>> },
  ): { observations: WireObservation[]; claims: CoverageClaim[]; rejected: number };
  /** ExportTraceServiceRequest -> the same object shape as the JSON encoding. Throws on malformed input. */
  decodeProtobuf(bytes: Uint8Array): unknown;
}

/**
 * Access logs (builtin 'logfile'): traefik JSON, nginx/apache combined, caddy JSON. Read only time, method,
 * host, path, status, duration (Traefik ns, Caddy s), ServiceName/logger, and the User-Agent (-> caller).
 * Client addresses, users, referrers and headers are never read into an object. Claims: collector 'log',
 * sees ['http-in'], completeness 'exact', externalOnly true, over the lines' time range. Re-import is
 * idempotent: an offset is remembered per hash of the file's first 4 KiB.
 */
export type LogFormat = 'traefik' | 'nginx' | 'caddy';
export type ParseLogLine = (
  line: string,
  format: LogFormat,
  options: { now: string; service?: string; config?: LiveConfig },
) => WireObservation | null;

export interface ImportResult {
  lines: number;
  accepted: number;
  skipped: number;
  from?: string;
  to?: string;
}
export type ImportLogFile = (
  file: string,
  format: LogFormat,
  store: LiveStore,
  options: { now: () => Date; service?: string; config?: LiveConfig; follow?: boolean; signal?: AbortSignal },
) => Promise<ImportResult>;

/**
 * 'proxy' (opt-in, never default): a forward proxy that tunnels CONNECT and forwards absolute-URI http,
 * emitting kind 'connect' with host and port ONLY. Binds loopback; a non-loopback bind requires a token sent
 * as the proxy password. Claims completeness 'connect-only'.
 */
export interface ProxySourceOptions {
  /** Default "127.0.0.1:4788". */
  listen?: string;
  /** Reporter identity of the traffic going through it. */
  service: string;
}

// --- 'twenty' ---------------------------------------------------------------------------------

/**
 * A Twenty object whose records describe app runs. Only the fields named here are ever selected (GraphQL,
 * POST <url>/graphql). A mapping naming a TWENTY_FORBIDDEN_FIELDS entry is rejected.
 */
export interface TwentyObjectMapping {
  singular: string;
  plural: string;
  /** App (source.service) when the mapping is app-specific. */
  app?: string;
  kind: 'function-run' | 'message';
  completeness: Completeness;
  timeField: string;
  /** Field naming the function; with functionSeparator, the prefix before it ("fn:step"). */
  functionField?: string;
  functionSeparator?: string;
  statusField?: string;
  /** 'always' = every row is a failed run (error ledgers), else the status values that are failures. */
  failure?: 'always' | string[];
  durationField?: string;
  triggerField?: string;
  eventField?: string;
  /** kind 'message': the sender, and the row values that mean "delivered by webhook". */
  caller?: CallerId;
  only?: Record<string, string>;
}

export const TWENTY_FORBIDDEN_FIELDS: readonly string[] = [
  'name',
  'message',
  'detailsJson',
  'payload',
  'payloadJson',
  'lastError',
  'errorMessage',
  'summaryJson',
  'stateJson',
  'eventId',
  'replayKey',
  'correlationKey',
  'sourceRecordId',
];

export interface TwentySourceOptions {
  /**
   * Env var NAMES. Lookup order: LAY_TWENTY_URL then TWENTY_API_URL; LAY_TWENTY_KEY then TWENTY_API_KEY.
   * From the project's own lay.config.json only names starting with LAY_ or TWENTY_ are taken, and not LAY_TOKEN
   * or LAY_URL (src/live/config.ts).
   */
  urlEnv?: string;
  keyEnv?: string;
  /** Added to the defaults (same plural overrides), or replacing them. */
  objects?: TwentyObjectMapping[];
  replaceDefaults?: boolean;
  pollSeconds?: number;
  pageSize?: number;
  /** Per object per pull. */
  maxPages?: number;
  /** Function universalIdentifiers to watch over the logs subscription. Log text is counted, never kept. */
  subscribeFunctions?: string[];
  /** Objects whose updatedAt + updatedBy{source name} are polled to attribute app writes. */
  writeObjects?: Array<{ singular: string; plural: string }>;
}

// ---------------------------------------------------------------------------------------------
// 9. HTTP API (src/live/http.ts, mounted by the server)
// ---------------------------------------------------------------------------------------------

/**
 *  POST /api/live/ingest  application/json (gzip ok)                 -> IngestResponse
 *  POST /v1/traces        application/json | application/x-protobuf  -> 200 "{}" | empty, same content type
 *  POST /v1/metrics, /v1/logs                                        -> 200, discarded unread
 *  GET  /api/live/overlay?window=15m|1h|24h|7d|<iso>..<iso>          -> LiveOverlay
 *  GET  /api/live/recent?limit= (default 100, max 500)               -> LiveRecentResponse
 *  GET  /api/live/test?window=                                       -> LiveTestReport
 *  GET  /api/live/sources                                            -> LiveSourcesResponse
 *  GET  /api/live/stream   SSE: event "live" LiveStreamEvent (<= 1/s), event "recent" {events} (<= 50
 *                          newest per second), comment ping every 25 s
 *  OPTIONS                 CORS preflight for allowed origins only
 * Errors are {"error": string}: 400, 401, 403, 404, 405, 413, 415, 429, 503 (no System model, no OTLP
 * decoder, or 32 event streams already open). A 10.0.2.2 Origin may POST but its GETs are 403.
 *
 * Checks, in order: Host header is a loopback name, 10.0.2.2, the listen host or config.allowedHosts (DNS
 * rebinding); Origin, when sent, is loopback or configured; POSTs need one of the content types above (blocks
 * no-preflight browser posts); token (timing-safe) when one is configured, always on non-loopback listeners.
 * The Host check applies to LOOPBACK listeners only; non-loopback listeners (whose clients use many names:
 * LAN IP, host.docker.internal) rely on the mandatory token instead. On a loopback listener the GET routes
 * need no token (the workbench has none). An ingestOnly listener answers 404 to every GET.
 */
export interface LiveListener {
  host: string;
  port: number;
  /** Forced true for non-loopback hosts. */
  ingestOnly: boolean;
}

export interface LiveHandlerOptions {
  store: LiveStore;
  getSystem: () => SystemModel | undefined | Promise<SystemModel | undefined>;
  listener: LiveListener;
  config?: LiveConfig;
  token?: string;
  now?: () => Date;
  log?: (line: string) => void;
  /** Default: loaded from ./sources/otlp.js on first use; when that fails /v1/traces answers 503. */
  otlp?: OtlpDecoder;
  sources?: () => SourceStatus[];
}

/** http.ts: LiveHandler<IncomingMessage, ServerResponse>. */
export interface LiveHandler<Req = unknown, Res = unknown> {
  /** false = not a live route: nothing was read or written. */
  handle(req: Req, res: Res): Promise<boolean>;
  close(): Promise<void>;
}
export type CreateLiveHandler<Req = unknown, Res = unknown> = (options: LiveHandlerOptions) => LiveHandler<Req, Res>;
/** Own node:http server around the handler (ingest-only extra listener, or `lay live` without a workbench). */
export type StartLiveListener = (options: LiveHandlerOptions) => Promise<{ url: string; port: number; close(): Promise<void> }>;

export interface LiveRecentResponse {
  /** Newest first. */
  events: Observation[];
  total: number;
}

export interface LiveStreamEvent {
  revision: number;
  at: string;
  accepted: number;
  services: string[];
}

export interface LiveSourcesResponse {
  listener: { url: string; ingestOnly: boolean };
  tokenRequired: boolean;
  sources: SourceStatus[];
  reporters: Array<{
    collector: CollectorName;
    service: string;
    lastSeen: string;
    sees: ObservationKind[];
    completeness: Completeness;
    /** Resolved System node, when it resolves. */
    nodeId?: string;
  }>;
}

// ---------------------------------------------------------------------------------------------
// 10. CLI (src/live/cli.ts, dispatched by src/cli-main.ts)
// ---------------------------------------------------------------------------------------------

export interface LiveCliIO {
  stdout(text: string): void;
  stderr(text: string): void;
  cwd: string;
  signal?: AbortSignal;
}

export interface LiveCliDeps {
  /** Scan or load the System model (keeps src/live independent of the System runtime). */
  loadSystem(root: string, options: { configPath?: string; outDir?: string; localPacks?: boolean; localCode?: boolean; installedPacks?: boolean }): Promise<SystemModel>;
  /** Start the workbench with the live handler mounted. Absent => `lay live` serves only the live API. */
  serveWorkbench?(options: {
    root: string;
    outDir: string;
    handler: LiveHandler;
    configPath?: string;
    localPacks?: boolean;
    localCode?: boolean;
    installedPacks?: boolean;
  }): Promise<{ url: string; close(): Promise<void> }>;
  now?(): Date;
}

/**
 * argv excludes the command words. Returns the exit code (0 ok, 1 failed assertions, 2 usage/setup error).
 *  runLive:     lay live [dir] [--listen host:port] [--token T] [--source name]... [--out dir] [--config f]
 *               lay live env [--shell bash|powershell|cmd]   print the NODE_OPTIONS / LAY_URL lines
 *               lay live run -- <cmd...>                     run cmd with the preload APPENDED to NODE_OPTIONS
 *               lay live pull --source <name> [--window w]   one-shot pull
 *               Always print the real listening URL. --listen on a non-loopback host without a token => 2.
 *  runIngest:   lay ingest <file> --format traefik|nginx|caddy|ndjson|otlp [--service n] [--out d] [--follow]
 *               (ndjson lines are IngestEnvelope or WireObservation objects; otlp is one JSON request per line)
 *  runLiveTest: lay test --live [dir] [--window 24h | --since <iso>] [--strict] [--require-observable] [--all]
 *               [--json]
 */
export type LiveCommand = (argv: string[], io: LiveCliIO, deps: LiveCliDeps) => Promise<number>;

// ---------------------------------------------------------------------------------------------
// 11. Runtime clients (packages/lay-map/runtime, zero dependencies)
// ---------------------------------------------------------------------------------------------

/**
 * register.cjs (NODE_OPTIONS --require). Env: LAY_URL (default DEFAULT_LIVE_URL), LAY_TOKEN, LAY_SERVICE
 * (default: nearest package.json name of argv[1], else "node"), LAY_FILE (append IngestEnvelope lines instead
 * of HTTP), LAY_SAMPLE (0..1, default 1), LAY_DISABLE=1, LAY_DEBUG=1.
 *  - diagnostics_channel only: http.client.request.start / response.finish / request.error,
 *    undici:request:create / headers / error, http.server.request.start / response.created (+ 'close') /
 *    response.finish. Never subscribe to undici:client:sendHeaders.
 *  - Client calls are emitted at response HEADERS; a later undici error is ignored.
 *  - EVERY subscriber body is in try/catch (a throwing subscriber kills the host app).
 *  - route = normalize(baseUrl) + route.path at finish, only when route.path is a string.
 *  - AsyncLocalStorage.enterWith at server request start gives outbound calls a parentSpanId.
 *  - Normalizes before anything leaves the process. Own http.Agent; skips its own requests.
 *  - EVERY envelope (flushes and heartbeats) carries `reporter` with `startedAt`.
 *  - reporter.sees includes 'http-in' only once the process has served a request: a worker or script must
 *    never vouch for a web server it is not.
 *  - Unref'd timers, bounded queue (drop oldest, report `dropped`), heartbeat every HEARTBEAT_MS, flush on
 *    beforeExit with clientFlushTimeoutMs, synchronous LAY_FILE write on 'exit'. No signal handlers.
 *  - Does not inject headers into the application's requests or change them in any way.
 *
 * web.mjs: installLay(options) patches fetch AND XMLHttpRequest (one record per call: a depth counter stops
 * fetch-over-XHR counting twice), flushes on an interval and on pagehide / background, returns uninstall.
 * No top-level side effects. vite.mjs: layVite(options), a Vite plugin with apply: 'serve' that injects the
 * client and proxies /__lay/ingest.
 */
export interface LayWebOptions {
  /** Default DEFAULT_LIVE_URL. */
  url?: string;
  service: string;
  token?: string;
  runtime?: 'browser' | 'mobile';
  /** Browser only: history.pushState/replaceState/popstate -> navigation. Default true in a browser. */
  captureNavigation?: boolean;
  flushMs?: number;
  /** Extra path prefixes to skip. */
  ignore?: string[];
}
export interface LayWebClient {
  installLay(options: LayWebOptions): () => void;
  /** For routers that expose templates (expo-router useSegments). The previous route is remembered. */
  recordNavigation(route: string): void;
}
