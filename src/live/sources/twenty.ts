/**
 * The 'twenty' live source: reads what a Twenty workspace already records about its apps, using only the read
 * side of the API. It never changes the server.
 *
 *  pull()   one window: one GraphQL query per mapped object (POST <url>/graphql, explicit field selection; REST
 *           would return every field, messages and payloads included).
 *  start()  polls the same objects, and counts runs on the function log subscription (GraphQL over SSE,
 *           POST <url>/metadata) for live.twenty.subscribeFunctions. The log text is discarded unread.
 *
 * Privacy: observations are built field by field from the mapping; record ids are only hashed, page cursors
 * (which encode ids) are never stored, the URL and the API key are never logged, and server error messages are
 * never repeated.
 *
 * Twenty throttles API keys per WORKSPACE (100 requests a minute by default, shared by every integration), so
 * requests are sequential, held to 20 a minute by default and backed off.
 */
import { createHash } from 'node:crypto';
import { compareStrings } from '../../model/types.js';
import type { SystemModel } from '../../system/types.js';
import type {
  CoverageClaim,
  LiveSink,
  LiveSource,
  LiveSourceContext,
  ResolvedWindow,
  TriggerKind,
  TwentyObjectMapping,
  TwentySourceOptions,
  WireObservation,
} from '../types.js';
import { detectTwentyMappings, indexTwentySystem, isIdentifier, resolveTwentyMappings, safeName } from './twenty-mappings.js';
import type { TwentyFunctionRef, TwentySystemIndex } from './twenty-mappings.js';

const DEFAULT_PAGE_SIZE = 60;
/** QUERY_MAX_RECORDS in twenty-shared. */
const MAX_PAGE_SIZE = 200;
const DEFAULT_MAX_PAGES = 5;
const DEFAULT_POLL_SECONDS = 300;
const MIN_POLL_SECONDS = 30;
/** Re-read on every poll, for rows written late and server clock skew. Dedupe keys absorb the repeats. */
const OVERLAP_MS = 5 * 60_000;
const FIRST_POLL_LOOKBACK_MS = 86_400_000;
/** An object that is missing or unreadable is not asked for again for this long. */
const UNAVAILABLE_MS = 3_600_000;
const REQUEST_TIMEOUT_MS = 30_000;
const RATE_BACKOFF_MS = [5_000, 20_000, 60_000];
const MAX_RATE_WAIT_MS = 120_000;
const MAX_SUBSCRIPTIONS = 50;
const MAX_SSE_EVENT = 4 * 1024 * 1024;
const MAX_INTERVALS = 50;
/** Row statuses that may still change; a poll leaves fresh ones for the next poll. */
const PENDING = new Set(['RECEIVED', 'PENDING', 'PROCESSING', 'RUNNING', 'QUEUED']);
/** Identifier-like: free text (a title, a person's name) does not qualify as a function or event name. */
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:/-]{0,119}$/;
const STATUS = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const TRIGGERS: Readonly<Record<string, TriggerKind>> = {
  route: 'route',
  cron: 'cron',
  'db-event': 'db-event',
  'database-event': 'db-event',
  databaseevent: 'db-event',
  workflow: 'workflow',
  'workflow-action': 'workflow',
};
/** 2.x names first; 1.x called functions "serverless". */
const SUBSCRIPTIONS = [
  { field: 'logicFunctionLogs', input: 'LogicFunctionLogsInput' },
  { field: 'serverlessFunctionLogs', input: 'ServerlessFunctionLogsInput' },
] as const;

export type TwentyErrorCode =
  | 'missing-credentials'
  | 'bad-url'
  | 'unauthorized'
  | 'forbidden'
  | 'rate-limited'
  | 'network'
  | 'http'
  | 'invalid-response'
  | 'aborted';

/** Messages are written here, from codes and schema names only. Never the URL, the key or server text. */
export class TwentySourceError extends Error {
  readonly code: TwentyErrorCode;
  constructor(code: TwentyErrorCode, message: string) {
    super(message);
    this.name = 'TwentySourceError';
    this.code = code;
  }
}

/** Test seams; the defaults are what `lay live` uses. */
export interface TwentySourceDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  requestsPerMinute?: number;
  spacingMs?: number;
  /** How often a connected log subscription reports its coverage. */
  claimIntervalMs?: number;
  /** A stream silent this long (Twenty pings every ~12 s) is dropped and reconnected. */
  staleStreamMs?: number;
  reconnectMs?: number;
}

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done);
  });

interface Settings {
  urlEnvs: string[];
  keyEnvs: string[];
  pageSize: number;
  maxPages: number;
  pollMs: number;
  subscribe: string[];
  writeObjects: Array<{ singular: string; plural: string }>;
  configured: unknown[];
  replaceDefaults: boolean;
}

/** Caches of one source instance for one Twenty URL. */
interface Memory {
  requests: number[];
  unavailable: Map<string, number>;
  /** plural -> optional fields this server does not have. */
  missing: Map<string, Set<string>>;
  /** functionId -> ms since when its log subscription has been connected. */
  connected: Map<string, number>;
  logged: Set<string>;
}

interface Session {
  ctx: LiveSourceContext;
  base: string;
  /** Namespaces the persisted state without storing the URL. */
  origin: string;
  key: string;
  settings: Settings;
  memory: Memory;
  signal: AbortSignal;
  deps: Required<TwentySourceDeps>;
}

interface Collected {
  observations: WireObservation[];
  claims: CoverageClaim[];
  cursors: Array<[string, string]>;
}

interface Range {
  since(name: string): number;
  until: number;
  /** Polls read oldest first and resume where they stopped; a one-shot pull keeps the newest rows. */
  polling: boolean;
}

interface GraphQLError {
  message?: unknown;
  extensions?: { code?: unknown; subCode?: unknown };
}
interface GraphQLBody {
  data?: Record<string, unknown> | null;
  errors?: GraphQLError[];
}

/** A problem with one object; the others are still read. */
class ObjectProblem {
  readonly type: 'missing-object' | 'missing-field' | 'forbidden' | 'failed';
  readonly detail: string;
  constructor(type: ObjectProblem['type'], detail: string) {
    this.type = type;
    this.detail = detail;
  }
}

// ---------------------------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------------------------

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

const graphQLErrors = (value: unknown): GraphQLError[] => (Array.isArray(value) ? (value.filter((e) => record(e) !== undefined) as GraphQLError[]) : []);

function readSettings(ctx: LiveSourceContext): Settings {
  const raw = { ...(ctx.config?.twenty ?? {}), ...(ctx.options ?? {}) } as TwentySourceOptions & Record<string, unknown>;
  // Strict: a key pasted where a variable NAME belongs must never reach a message.
  const envName = (value: unknown): string | undefined =>
    typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(value) ? value : undefined;
  const bounded = (value: unknown, fallback: number, min: number, max: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : fallback;
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const urlEnv = envName(raw.urlEnv);
  const keyEnv = envName(raw.keyEnv);
  return {
    urlEnvs: urlEnv ? [urlEnv] : ['LAY_TWENTY_URL', 'TWENTY_API_URL'],
    keyEnvs: keyEnv ? [keyEnv] : ['LAY_TWENTY_KEY', 'TWENTY_API_KEY'],
    pageSize: bounded(raw.pageSize, DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE),
    maxPages: bounded(raw.maxPages, DEFAULT_MAX_PAGES, 1, 100),
    pollMs: bounded(raw.pollSeconds, DEFAULT_POLL_SECONDS, MIN_POLL_SECONDS, 86_400) * 1000,
    subscribe: [...new Set(list(raw.subscribeFunctions).filter((v): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v)))],
    writeObjects: list(raw.writeObjects).flatMap((entry) => {
      const o = record(entry);
      return o && isIdentifier(o.singular) && isIdentifier(o.plural) ? [{ singular: o.singular, plural: o.plural }] : [];
    }),
    configured: list(raw.objects),
    replaceDefaults: raw.replaceDefaults === true,
  };
}

/** The server root: userinfo, query and a trailing /graphql, /rest or /metadata are removed. */
export function twentyBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new TwentySourceError('bad-url', 'The Twenty URL is not a valid URL (expected http(s)://host).');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TwentySourceError('bad-url', 'The Twenty URL must start with http:// or https://.');
  }
  const path = url.pathname.replace(/\/+$/, '').replace(/\/(graphql|rest|metadata)$/i, '');
  return `${url.protocol}//${url.host}${path}`;
}

const sha = (...parts: string[]): string => createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32);

function logOnce(session: Session, message: string): void {
  if (session.memory.logged.has(message)) return;
  session.memory.logged.add(message);
  session.ctx.log(`twenty: ${message}`);
}

async function loadSystem(session: Session): Promise<SystemModel | undefined> {
  try {
    return await session.ctx.getSystem?.();
  } catch {
    logOnce(session, 'the System model is not available; function names are not tied to apps');
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------

const errorName = (error: unknown): string => {
  const e = error as { name?: unknown; cause?: { code?: unknown } } | undefined;
  const code = e?.cause?.code ?? e?.name;
  return typeof code === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(code) ? code : 'error';
};

/** A sliding window of one minute, plus a small gap between requests. */
async function throttle(session: Session): Promise<void> {
  const times = session.memory.requests;
  const { requestsPerMinute, spacingMs, sleep } = session.deps;
  const now = Date.now();
  while (times.length > 0 && now - times[0]! >= 60_000) times.shift();
  if (times.length >= requestsPerMinute) {
    await sleep(60_000 - (now - times[0]!), session.signal);
    times.shift();
  } else if (times.length > 0 && now - times[times.length - 1]! < spacingMs) {
    await sleep(spacingMs - (now - times[times.length - 1]!), session.signal);
  }
  times.push(Date.now());
}

function retryAfterMs(header: string | null): number | undefined {
  if (header === null || header.trim() === '') return undefined;
  if (/^\d+$/.test(header.trim())) return Number(header.trim()) * 1000;
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

async function backOff(session: Session, attempt: number, retryAfter?: number): Promise<void> {
  const wait = retryAfter ?? RATE_BACKOFF_MS[attempt];
  if (attempt >= RATE_BACKOFF_MS.length || wait === undefined || wait > MAX_RATE_WAIT_MS) {
    throw new TwentySourceError('rate-limited', 'Twenty is rate limiting this API key (the limit is shared by the whole workspace).');
  }
  await session.deps.sleep(wait, session.signal);
  if (session.signal.aborted) throw new TwentySourceError('aborted', 'stopped');
}

const isRateLimit = (e: GraphQLError): boolean =>
  e.extensions?.subCode === 'LIMIT_REACHED' ||
  e.extensions?.code === 'LIMIT_REACHED' ||
  /limit reached|rate limit|too many requests/i.test(String(e.message ?? ''));

const unauthorized = (session: Session): TwentySourceError =>
  new TwentySourceError(
    'unauthorized',
    `Twenty rejected the API key (unauthorized). Check ${session.settings.keyEnvs.join(' / ')} and that the key has not expired or been revoked.`,
  );

const redirected = (session: Session): TwentySourceError =>
  new TwentySourceError('bad-url', `The Twenty URL redirects; set ${session.settings.urlEnvs.join(' / ')} to the final address.`);

/** One query. HTTP and authentication problems throw; other GraphQL errors are returned. */
async function graphql(session: Session, query: string, variables: Record<string, unknown>): Promise<GraphQLBody> {
  for (let attempt = 0; ; attempt += 1) {
    await throttle(session);
    if (session.signal.aborted) throw new TwentySourceError('aborted', 'stopped');
    let response: Response;
    let body: GraphQLBody | undefined;
    try {
      response = await session.deps.fetch(`${session.base}/graphql`, {
        method: 'POST',
        redirect: 'manual',
        headers: { authorization: `Bearer ${session.key}`, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.any([session.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      });
      const text = await response.text();
      try {
        body = record(JSON.parse(text)) as GraphQLBody | undefined;
      } catch {
        body = undefined;
      }
    } catch (error) {
      if (session.signal.aborted) throw new TwentySourceError('aborted', 'stopped');
      throw new TwentySourceError('network', `Could not reach Twenty (${errorName(error)}).`);
    }

    const errors = graphQLErrors(body?.errors);
    if (response.status === 429 || errors.some(isRateLimit)) {
      await backOff(session, attempt, retryAfterMs(response.headers.get('retry-after')));
      continue;
    }
    if (response.status >= 300 && response.status < 400) throw redirected(session);
    if (response.status === 401 || errors.some((e) => e.extensions?.code === 'UNAUTHENTICATED')) throw unauthorized(session);
    if (response.status === 403) {
      throw new TwentySourceError('forbidden', 'Twenty refused the request (HTTP 403). Check the API key role, or a proxy in front of Twenty.');
    }
    if (errors.length > 0) return { errors };
    if (!response.ok) throw new TwentySourceError('http', `Twenty answered HTTP ${response.status}.`);
    if (!body) throw new TwentySourceError('invalid-response', 'Twenty did not answer with JSON. Is the URL the server root?');
    return body;
  }
}

/** Server messages only select a category; the one thing taken from them is a schema field name. */
function classify(errors: GraphQLError[], plural: string): ObjectProblem {
  const error = errors[0];
  const message = String(error?.message ?? '');
  const raw = error?.extensions?.code;
  const code = typeof raw === 'string' && /^[A-Z_]{1,40}$/.test(raw) ? raw : 'error';
  if (code === 'FORBIDDEN') return new ObjectProblem('forbidden', code);
  const unknown = /Cannot query field "([A-Za-z0-9_]{1,100})" on type "([A-Za-z0-9_]{1,100})"/.exec(message);
  if (unknown) {
    return unknown[1] === plural && unknown[2] === 'Query'
      ? new ObjectProblem('missing-object', plural)
      : new ObjectProblem('missing-field', unknown[1]!);
  }
  const undefinedField = /Field "([A-Za-z0-9_]{1,100})" is not defined by type/.exec(message);
  if (undefinedField) return new ObjectProblem('missing-field', undefinedField[1]!);
  return new ObjectProblem('failed', code);
}

interface Query {
  plural: string;
  timeField: string;
  fields: string;
  /** Extra filter clauses, as GraphQL literals written here (never from data). */
  filters: string[];
}

/** Cursor pagination over one object. Cursors encode record ids, so they stay in memory. */
async function fetchRows(
  session: Session,
  query: Query,
  since: number,
  range: Range,
): Promise<{ rows: Array<Record<string, unknown>>; truncated: boolean }> {
  const { plural, timeField, fields } = query;
  const filter = [
    `{${timeField}: {gte: ${JSON.stringify(new Date(since).toISOString())}}}`,
    `{${timeField}: {lte: ${JSON.stringify(new Date(range.until).toISOString())}}}`,
    ...query.filters,
  ].join(', ');
  const order = range.polling ? 'AscNullsLast' : 'DescNullsLast';
  const rows: Array<Record<string, unknown>> = [];
  let after: string | undefined;
  for (let page = 0; page < session.settings.maxPages; page += 1) {
    const args = [
      `first: ${session.settings.pageSize}`,
      ...(after === undefined ? [] : ['after: $after']),
      `filter: {and: [${filter}]}`,
      `orderBy: [{${timeField}: ${order}}]`,
    ].join(', ');
    const body = await graphql(
      session,
      `query LayTwenty${after === undefined ? '' : '($after: String)'} { ${plural}(${args}) { edges { node { ${fields} } } pageInfo { hasNextPage endCursor } } }`,
      after === undefined ? {} : { after },
    );
    if (body.errors) throw classify(body.errors, plural);
    const connection = record(body.data?.[plural]);
    const edges = connection?.edges;
    if (!Array.isArray(edges)) throw new TwentySourceError('invalid-response', `Twenty returned no record list for ${plural}.`);
    for (const edge of edges) {
      const node = record(record(edge)?.node);
      if (node) rows.push(node);
    }
    const pageInfo = record(connection?.pageInfo);
    if (pageInfo?.hasNextPage !== true) return { rows, truncated: false };
    const next = pageInfo.endCursor;
    if (typeof next !== 'string' || next === '' || next === after) break;
    after = next;
  }
  return { rows, truncated: true };
}

// ---------------------------------------------------------------------------------------------
// Rows -> observations
// ---------------------------------------------------------------------------------------------

function isoTime(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

const matching = (value: unknown, pattern: RegExp): string | undefined =>
  typeof value === 'string' && pattern.test(value) ? value : undefined;

function duration(value: unknown): number | undefined {
  const ms = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  return Number.isFinite(ms) && ms >= 0 && ms <= 7 * 86_400_000 ? Math.round(ms) : undefined;
}

interface Row {
  observation: WireObservation;
  ref: TwentyFunctionRef;
}

function toObservation(mapping: TwentyObjectMapping, row: Record<string, unknown>, ts: string, index: TwentySystemIndex): Row | undefined {
  const status = mapping.statusField === undefined ? undefined : matching(row[mapping.statusField], STATUS);
  const failedByStatus = Array.isArray(mapping.failure) && status !== undefined && mapping.failure.includes(status);
  const failed = mapping.failure === 'always' || failedByStatus;
  const event = mapping.eventField === undefined ? undefined : matching(row[mapping.eventField], NAME);
  const durationMs = mapping.durationField === undefined ? undefined : duration(row[mapping.durationField]);
  const trigger = mapping.triggerField === undefined ? undefined : TRIGGERS[String(row[mapping.triggerField]).toLowerCase()];

  let name: string | undefined;
  if (mapping.functionField !== undefined) {
    const value = row[mapping.functionField];
    const head = typeof value === 'string' && mapping.functionSeparator !== undefined ? value.split(mapping.functionSeparator)[0] : value;
    name = matching(head, NAME);
  }
  if (mapping.kind === 'function-run' && name === undefined) return undefined;

  const ref = name === undefined ? {} : index.function(name, mapping.app);
  const app = ref.app ?? mapping.app;
  const attrs = {
    ...(name === undefined ? {} : { function: name }),
    ...(ref.functionId === undefined ? {} : { functionId: ref.functionId }),
    ...(app === undefined ? {} : { app }),
    ...(trigger === undefined ? {} : { trigger }),
    ...(mapping.kind === 'message' ? { object: mapping.singular } : {}),
    ...(event === undefined ? {} : { event }),
    ...(mapping.caller === undefined ? {} : { caller: mapping.caller }),
  };

  // Which run a row describes. Two objects reporting one run share a key: a heartbeat and a run log carry the
  // same start time. "fn:step" rows are steps of a run, so they count once per function and minute.
  let identity: string;
  if (mapping.kind === 'message') identity = sha('row', mapping.plural, String(row.id ?? ''), ts);
  else if (mapping.functionSeparator !== undefined) identity = sha('step', name!, ts.slice(0, 16));
  else identity = sha('run', name!, ts);

  return {
    ref: name === undefined ? ref : { ...ref, name },
    observation: {
      ts,
      source: { collector: 'twenty', service: app ?? 'twenty', runtime: 'server' },
      kind: mapping.kind,
      ok: !failed,
      ...(failedByStatus ? { error: status! } : {}),
      ...(durationMs === undefined ? {} : { durationMs }),
      attrs,
      count: 1,
      dedupeKey: `twenty:${identity}`,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Log subscription bookkeeping: which periods it already counted
// ---------------------------------------------------------------------------------------------

const intervalKey = (session: Session, functionId: string): string => `twenty:sse:${session.origin}:${functionId}`;

function intervals(session: Session, functionId: string): Array<[string, string]> {
  try {
    const value: unknown = JSON.parse(session.ctx.getState(intervalKey(session, functionId)) ?? '[]');
    return Array.isArray(value) ? (value as Array<[string, string]>).filter((i) => Array.isArray(i) && i.length === 2) : [];
  } catch {
    return [];
  }
}

function rememberInterval(session: Session, functionId: string, from: string, to: string): void {
  const all = intervals(session, functionId);
  const last = all[all.length - 1];
  if (last && last[1] === from) last[1] = to;
  else all.push([from, to]);
  session.ctx.setState(intervalKey(session, functionId), JSON.stringify(all.slice(-MAX_INTERVALS)));
}

/** True when the log subscription saw (or is seeing) the run that started at `ts`. */
function countedByLogs(session: Session, functionId: string | undefined, ts: string): boolean {
  if (functionId === undefined || !session.settings.subscribe.includes(functionId)) return false;
  const since = session.memory.connected.get(functionId);
  if (since !== undefined && Date.parse(ts) >= since) return true;
  return intervals(session, functionId).some(([from, to]) => ts >= from && ts <= to);
}

// ---------------------------------------------------------------------------------------------
// One pass over all mapped objects
// ---------------------------------------------------------------------------------------------

/** Coverage: one claim per service seen (or the object's app when it had no rows). */
function claimsFor(
  mapping: Pick<TwentyObjectMapping, 'app' | 'completeness'> & { kind: string },
  rows: Row[],
  from: number,
  to: number,
): CoverageClaim[] {
  if (from >= to) return [];
  const services = new Map<string, TwentyFunctionRef[]>();
  for (const row of rows) {
    const service = row.observation.source.service;
    const list = services.get(service);
    if (list) list.push(row.ref);
    else services.set(service, [row.ref]);
  }
  if (services.size === 0) {
    // A heartbeat table without rows proves nothing: the app may not be writing it at all.
    if (mapping.completeness === 'last-run-only' || mapping.kind === 'data-write') return [];
    services.set(mapping.app ?? 'twenty', []);
  }
  const sorted = (values: Array<string | undefined>): string[] => [...new Set(values.filter((v): v is string => v !== undefined))].sort(compareStrings);
  return [...services.keys()].sort(compareStrings).map((service) => {
    const refs = services.get(service)!;
    const claim: CoverageClaim = {
      collector: 'twenty',
      service,
      runtime: 'server',
      sees: [mapping.kind],
      completeness: mapping.completeness,
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
    };
    if (mapping.completeness === 'last-run-only') {
      claim.functions = sorted(refs.map((r) => r.name));
      const ids = sorted(refs.map((r) => r.functionId));
      if (ids.length > 0) claim.functionIds = ids;
    }
    return claim;
  });
}

const latest = (times: string[]): number => times.reduce((max, t) => Math.max(max, Date.parse(t)), Number.NEGATIVE_INFINITY);
const earliest = (times: string[]): number => times.reduce((min, t) => Math.min(min, Date.parse(t)), Number.POSITIVE_INFINITY);

/** Coverage of a fetched range; a truncated one only covers as far as rows were read. */
function fetchedRange(times: string[], truncated: boolean, since: number, range: Range): [number, number] {
  if (!truncated) return [since, range.until];
  if (times.length === 0) return [since, since];
  return range.polling ? [since, latest(times)] : [earliest(times), range.until];
}

/** Where the next poll starts. */
function nextCursor(times: string[], truncated: boolean, since: number, range: Range): string {
  if (!truncated) return new Date(Math.max(since, range.until - OVERLAP_MS)).toISOString();
  const last = times.length > 0 ? latest(times) : since;
  // More rows than a poll can read share one instant: step over it rather than re-reading it forever.
  return new Date(last > since ? last : since + 1).toISOString();
}

async function readMapping(session: Session, original: TwentyObjectMapping, index: TwentySystemIndex, range: Range, out: Collected): Promise<void> {
  const { plural } = original;
  const missing = session.memory.missing.get(plural) ?? new Set<string>();
  session.memory.missing.set(plural, missing);
  const since = range.since(plural);
  if (since >= range.until) return;

  for (;;) {
    const mapping: TwentyObjectMapping = { ...original };
    if (mapping.durationField !== undefined && missing.has(mapping.durationField)) delete mapping.durationField;
    if (mapping.triggerField !== undefined && missing.has(mapping.triggerField)) delete mapping.triggerField;
    if (mapping.eventField !== undefined && missing.has(mapping.eventField)) delete mapping.eventField;
    const only = Object.entries(mapping.only ?? {});
    const fields = [
      'id',
      mapping.timeField,
      mapping.functionField,
      mapping.statusField,
      mapping.durationField,
      mapping.triggerField,
      mapping.eventField,
      ...only.map(([field]) => field),
    ].filter((f): f is string => f !== undefined);

    let fetched: Awaited<ReturnType<typeof fetchRows>>;
    try {
      fetched = await fetchRows(session, { plural, timeField: mapping.timeField, fields: [...new Set(fields)].join(' '), filters: [] }, since, range);
    } catch (error) {
      const optional = [mapping.durationField, mapping.triggerField, mapping.eventField];
      if (error instanceof ObjectProblem && error.type === 'missing-field' && optional.includes(error.detail)) {
        missing.add(error.detail);
        logOnce(session, `${plural} has no field "${error.detail}"; reading it without`);
        continue;
      }
      throw error;
    }

    const times: string[] = [];
    const rows: Row[] = [];
    let unnamed = 0;
    for (const raw of fetched.rows) {
      const ts = isoTime(raw[mapping.timeField]);
      if (ts === undefined) continue;
      times.push(ts);
      // Applied here: whether a value is a string or an enum literal in a filter depends on the field type.
      if (only.some(([field, value]) => String(raw[field]) !== value)) continue;
      const status = mapping.statusField === undefined ? '' : String(raw[mapping.statusField]);
      if (range.polling && PENDING.has(status) && Date.parse(ts) > range.until - OVERLAP_MS) continue;
      const row = toObservation(mapping, raw, ts, index);
      if (!row) {
        unnamed += 1;
        continue;
      }
      // A successful run the log subscription already counted; failures stay, only the record knows them.
      if (row.observation.ok !== false && row.observation.kind === 'function-run' && countedByLogs(session, row.ref.functionId, ts)) continue;
      rows.push(row);
    }
    if (unnamed > 0) logOnce(session, `${plural}: rows without a recognizable function name were skipped`);
    if (fetched.truncated && !range.polling) logOnce(session, `${plural}: more records than maxPages x pageSize; only the newest were read`);
    for (const row of rows) out.observations.push(row.observation);
    const [from, to] = fetchedRange(times, fetched.truncated, since, range);
    out.claims.push(...claimsFor(mapping, rows, from, to));
    if (range.polling) out.cursors.push([plural, nextCursor(times, fetched.truncated, since, range)]);
    return;
  }
}

/**
 * Records last changed by an app: app -> object writes. Only the last writer of a record is visible, and only
 * actors of source APPLICATION are asked for, so no person's name is transferred.
 */
async function readWrites(
  session: Session,
  object: { singular: string; plural: string },
  index: TwentySystemIndex,
  range: Range,
  out: Collected,
): Promise<void> {
  const { singular, plural } = object;
  const cursorName = `write:${plural}`;
  const since = range.since(cursorName);
  if (since >= range.until) return;
  const fetched = await fetchRows(
    session,
    { plural, timeField: 'updatedAt', fields: 'id updatedAt updatedBy { source name }', filters: ['{updatedBy: {source: {in: [APPLICATION]}}}'] },
    since,
    range,
  );
  const times: string[] = [];
  const rows: Row[] = [];
  for (const raw of fetched.rows) {
    const ts = isoTime(raw.updatedAt);
    if (ts === undefined) continue;
    times.push(ts);
    const actor = record(raw.updatedBy);
    if (actor?.source !== 'APPLICATION') continue;
    const actorName = safeName(actor.name);
    if (actorName === undefined) continue;
    const app = index.appName(actorName);
    rows.push({
      ref: {},
      observation: {
        ts,
        source: { collector: 'twenty', service: app, runtime: 'server' },
        kind: 'data-write',
        ok: true,
        attrs: { object: singular, app },
        count: 1,
        dedupeKey: `twenty:${sha('write', plural, String(raw.id ?? ''), ts)}`,
      },
    });
  }
  for (const row of rows) out.observations.push(row.observation);
  const [from, to] = fetchedRange(times, fetched.truncated, since, range);
  out.claims.push(...claimsFor({ completeness: 'lower-bound', kind: 'data-write' }, rows, from, to));
  if (range.polling) out.cursors.push([cursorName, nextCursor(times, fetched.truncated, since, range)]);
}

async function collect(session: Session, range: Range): Promise<Collected> {
  const system = await loadSystem(session);
  const index = indexTwentySystem(system);
  const { settings, memory } = session;
  const { mappings, rejected } = resolveTwentyMappings(system ? detectTwentyMappings(system) : [], settings.configured, settings.replaceDefaults);
  for (const problem of rejected) logOnce(session, `configured object ignored, ${problem}`);

  const out: Collected = { observations: [], claims: [], cursors: [] };
  const jobs: Array<{ key: string; label: string; run: () => Promise<void> }> = [];
  for (const mapping of mappings) {
    jobs.push({ key: mapping.plural, label: mapping.plural, run: () => readMapping(session, mapping, index, range, out) });
  }
  for (const object of settings.writeObjects) {
    jobs.push({ key: `write:${object.plural}`, label: object.plural, run: () => readWrites(session, object, index, range, out) });
  }

  let answered = 0;
  let forbidden = 0;
  let failure: TwentySourceError | undefined;
  for (const job of jobs) {
    const retryAt = memory.unavailable.get(job.key);
    if (retryAt !== undefined && Date.now() < retryAt) continue;
    try {
      await job.run();
      answered += 1;
      memory.unavailable.delete(job.key);
    } catch (error) {
      if (error instanceof ObjectProblem) {
        if (error.type === 'failed') {
          logOnce(session, `${job.label} could not be read (${error.detail})`);
          continue;
        }
        memory.unavailable.set(job.key, Date.now() + UNAVAILABLE_MS);
        if (error.type === 'forbidden') {
          forbidden += 1;
          logOnce(session, `the API key's role may not read ${job.label}; skipped`);
        } else if (error.type === 'missing-object') {
          logOnce(session, `no ${job.label} in this workspace (or not visible to this key); skipped`);
        } else {
          logOnce(session, `${job.label} has no field "${error.detail}"; skipped`);
        }
        continue;
      }
      if (!(error instanceof TwentySourceError)) throw error;
      // Wrong key or address: nothing else will work either.
      if (error.code === 'unauthorized' || error.code === 'bad-url' || error.code === 'aborted') throw error;
      // Rate limit or transport trouble: keep what was read, ask for the rest next time.
      failure = error;
      break;
    }
  }
  if (failure) {
    if (answered === 0) throw failure;
    session.ctx.log(`twenty: stopped early. ${failure.message}`);
  } else if (answered === 0 && forbidden > 0) {
    throw new TwentySourceError('forbidden', "The API key's role may not read any of the configured objects.");
  }

  const seen = new Set<string>();
  out.observations = out.observations
    .filter((o) => {
      if (seen.has(o.dedupeKey!)) return false;
      seen.add(o.dedupeKey!);
      return true;
    })
    .sort((a, b) => compareStrings(a.ts, b.ts) || compareStrings(a.dedupeKey!, b.dedupeKey!));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Function log subscription (GraphQL over SSE, one request per function)
// ---------------------------------------------------------------------------------------------

/** Incremental server-sent events parser. Oversized data (logs are unbounded) is dropped, not buffered. */
function sseParser(onEvent: (event: string, data: string, truncated: boolean) => void): (chunk: string) => void {
  let buffer = '';
  let event = '';
  let data: string[] = [];
  let size = 0;
  let truncated = false;
  let skipping = false;
  return (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end).replace(/\r$/, '');
      buffer = buffer.slice(end + 1);
      if (skipping) {
        skipping = false;
      } else if (line === '') {
        if (event !== '') onEvent(event, data.join('\n'), truncated);
        event = '';
        data = [];
        size = 0;
        truncated = false;
      } else if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        size += line.length;
        if (size > MAX_SSE_EVENT) truncated = true;
        else data.push(line.slice(5).replace(/^ /, ''));
      }
    }
    if (buffer.length > MAX_SSE_EVENT) {
      if (!skipping && buffer.startsWith('data:')) truncated = true;
      skipping = true;
      buffer = '';
    }
  };
}

type StreamEnd = { next: 'reconnect'; alive: boolean } | { next: 'other-name' } | { next: 'give-up'; reason: string };

function refusal(errors: GraphQLError[]): StreamEnd {
  if (errors.some((e) => e.extensions?.code === 'UNAUTHENTICATED')) return { next: 'give-up', reason: 'the API key was rejected' };
  if (errors.some((e) => e.extensions?.code === 'FORBIDDEN')) {
    return { next: 'give-up', reason: "the API key's role may not watch function logs (it needs the Workflows permission)" };
  }
  if (errors.some((e) => e.extensions?.code === 'GRAPHQL_VALIDATION_FAILED' || /Cannot query field|Unknown type/.test(String(e.message ?? '')))) {
    return { next: 'other-name' };
  }
  return { next: 'reconnect', alive: false };
}

/** One connection: every "next" event is one run. Coverage is vouched only up to the last byte received. */
async function streamOnce(
  session: Session,
  sink: LiveSink,
  subscription: (typeof SUBSCRIPTIONS)[number],
  functionId: string,
  ref: TwentyFunctionRef,
): Promise<StreamEnd> {
  const { ctx, deps } = session;
  const connection = new AbortController();
  const connectTimer = setTimeout(() => connection.abort(), REQUEST_TIMEOUT_MS);
  let body: ReadableStream<Uint8Array>;
  try {
    const response = await deps.fetch(`${session.base}/metadata`, {
      method: 'POST',
      redirect: 'manual',
      headers: { authorization: `Bearer ${session.key}`, 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({
        query: `subscription LayTwentyLogs($input: ${subscription.input}!) { ${subscription.field}(input: $input) { logs } }`,
        variables: { input: { universalIdentifier: functionId } },
      }),
      signal: AbortSignal.any([session.signal, connection.signal]),
    });
    if (response.status === 401 || response.status === 403) {
      connection.abort();
      return { next: 'give-up', reason: `Twenty refused the subscription (HTTP ${response.status})` };
    }
    if (response.status >= 300 && response.status < 400) {
      connection.abort();
      return { next: 'give-up', reason: redirected(session).message };
    }
    if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
      // Errors before the stream starts arrive as ordinary JSON.
      let answer: Record<string, unknown> | undefined;
      try {
        answer = record(await response.json());
      } catch {
        answer = undefined;
      }
      return refusal(graphQLErrors(answer?.errors));
    }
    body = response.body;
  } catch {
    return { next: 'reconnect', alive: false };
  } finally {
    clearTimeout(connectTimer);
  }

  const app = ref.app;
  const service = app ?? 'twenty';
  const connectedAt = ctx.now().getTime();
  let lastByte = connectedAt;
  let claimedTo = connectedAt;
  let alive = false;
  let ended: StreamEnd | undefined;
  session.memory.connected.set(functionId, connectedAt);

  const claim = (): void => {
    // A stream that was refused saw nothing, however long it stayed open.
    if (ended?.next === 'give-up' || ended?.next === 'other-name' || lastByte <= claimedTo) return;
    const from = new Date(claimedTo).toISOString();
    const to = new Date(lastByte).toISOString();
    claimedTo = lastByte;
    sink.claim({
      collector: 'twenty',
      service,
      runtime: 'server',
      sees: ['function-run'],
      completeness: 'exact',
      from,
      to,
      ...(ref.name === undefined ? {} : { functions: [ref.name] }),
      functionIds: [functionId],
    });
    rememberInterval(session, functionId, from, to);
  };
  const ticker = setInterval(() => {
    if (ctx.now().getTime() - lastByte > deps.staleStreamMs) connection.abort();
    else claim();
  }, deps.claimIntervalMs);

  const parse = sseParser((event, data, truncated) => {
    if (event === 'complete') {
      ended ??= { next: 'reconnect', alive };
      return;
    }
    if (event !== 'next' || ended) return;
    if (!truncated) {
      let payload: Record<string, unknown> | undefined;
      try {
        payload = record(JSON.parse(data));
      } catch {
        return;
      }
      const errors = graphQLErrors(payload?.errors);
      if (errors.length > 0) {
        ended = refusal(errors);
        return;
      }
      if (record(record(payload?.data)?.[subscription.field]) === undefined) return;
    }
    // The message is the run's log text: count it and let it go.
    alive = true;
    sink.observe([
      {
        ts: ctx.now().toISOString(),
        source: { collector: 'twenty', service, runtime: 'server' },
        kind: 'function-run',
        ok: true,
        attrs: {
          ...(ref.name === undefined ? {} : { function: ref.name }),
          functionId,
          ...(app === undefined ? {} : { app }),
        },
        count: 1,
      },
    ]);
  });

  try {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      lastByte = ctx.now().getTime();
      parse(decoder.decode(value, { stream: true }));
      if (ended) break;
    }
  } catch {
    // Dropped, stale or stopped: only what was received is vouched for.
  } finally {
    clearInterval(ticker);
    claim();
    session.memory.connected.delete(functionId);
    connection.abort();
  }
  return ended ?? { next: 'reconnect', alive };
}

async function followLogs(session: Session, sink: LiveSink, functionId: string): Promise<void> {
  const ref = indexTwentySystem(await loadSystem(session)).functionById(functionId) ?? {};
  const label = ref.name ?? functionId;
  let variant = 0;
  let delay = session.deps.reconnectMs;
  while (!session.signal.aborted) {
    const began = Date.now();
    const end = await streamOnce(session, sink, SUBSCRIPTIONS[variant]!, functionId, ref);
    if (session.signal.aborted) return;
    if (end.next === 'give-up') {
      session.ctx.log(`twenty: not watching the logs of ${label}: ${end.reason}`);
      return;
    }
    if (end.next === 'other-name') {
      if (variant + 1 >= SUBSCRIPTIONS.length) {
        session.ctx.log(`twenty: not watching the logs of ${label}: this server has no function log subscription lay knows`);
        return;
      }
      variant += 1;
      continue;
    }
    // A connection that carried runs, or lasted, starts the backoff over.
    if (end.alive || Date.now() - began > 60_000) delay = session.deps.reconnectMs;
    await session.deps.sleep(delay, session.signal);
    delay = Math.min(delay * 2, 60_000);
  }
}

// ---------------------------------------------------------------------------------------------
// The source
// ---------------------------------------------------------------------------------------------

export function createTwentySource(overrides: TwentySourceDeps = {}): LiveSource {
  const deps: Required<TwentySourceDeps> = {
    fetch: (input, init) => fetch(input, init),
    sleep: defaultSleep,
    requestsPerMinute: 20,
    spacingMs: 100,
    claimIntervalMs: 15_000,
    staleStreamMs: 45_000,
    reconnectMs: 2_000,
    ...overrides,
  };
  const memories = new Map<string, Memory>();

  const open = (ctx: LiveSourceContext, signal: AbortSignal): Session => {
    const settings = readSettings(ctx);
    const read = (names: string[]): string | undefined => names.map((n) => ctx.env(n)?.trim()).find((v) => v !== undefined && v !== '');
    const url = read(settings.urlEnvs);
    const key = read(settings.keyEnvs);
    if (url === undefined || key === undefined) {
      const need = [url === undefined ? settings.urlEnvs.join(' or ') : '', key === undefined ? settings.keyEnvs.join(' or ') : ''];
      throw new TwentySourceError('missing-credentials', `Set ${need.filter(Boolean).join(', and ')} in the environment.`);
    }
    // A header value with other characters makes fetch throw an error that quotes it.
    if (/[^\x21-\x7e]/.test(key)) throw new TwentySourceError('missing-credentials', `${settings.keyEnvs.join(' / ')} is not a valid API key.`);
    const base = twentyBaseUrl(url);
    const origin = sha('origin', base).slice(0, 16);
    let memory = memories.get(origin);
    if (!memory) {
      memory = { requests: [], unavailable: new Map(), missing: new Map(), connected: new Map(), logged: new Set() };
      memories.set(origin, memory);
    }
    const session: Session = { ctx, base, origin, key, settings, memory, signal, deps };
    const { protocol, hostname } = new URL(base);
    if (protocol === 'http:' && hostname.includes('.') && hostname !== '127.0.0.1') {
      logOnce(session, 'the URL is plain http, so the API key crosses the network unencrypted');
    }
    return session;
  };

  return {
    name: 'twenty',
    description: 'Twenty CRM: run records, error ledgers and stored webhook events (read only), and live function logs',

    async pull(ctx: LiveSourceContext, window: ResolvedWindow): Promise<WireObservation[]> {
      const session = open(ctx, ctx.signal ?? new AbortController().signal);
      const from = Date.parse(window.from);
      const until = Math.min(Date.parse(window.to), ctx.now().getTime());
      if (!(from < until)) return [];
      const result = await collect(session, { since: () => from, until, polling: false });
      for (const claim of result.claims) ctx.claim(claim);
      return result.observations;
    },

    async start(ctx: LiveSourceContext, sink: LiveSink): Promise<() => Promise<void>> {
      const controller = new AbortController();
      const signal = ctx.signal ? AbortSignal.any([ctx.signal, controller.signal]) : controller.signal;
      const session = open(ctx, signal);
      const cursorKey = (name: string): string => `twenty:cursor:${session.origin}:${name}`;

      const poll = async (): Promise<void> => {
        while (!signal.aborted) {
          try {
            const until = ctx.now().getTime();
            const result = await collect(session, {
              since: (name) => {
                const saved = Date.parse(ctx.getState(cursorKey(name)) ?? '');
                return Number.isNaN(saved) ? until - FIRST_POLL_LOOKBACK_MS : saved;
              },
              until,
              polling: true,
            });
            if (signal.aborted) return;
            if (result.observations.length > 0) sink.observe(result.observations);
            for (const claim of result.claims) sink.claim(claim);
            for (const [name, at] of result.cursors) ctx.setState(cursorKey(name), at);
          } catch (error) {
            if (signal.aborted) return;
            const known = error instanceof TwentySourceError ? error : undefined;
            ctx.log(`twenty: poll failed. ${known ? known.message : errorName(error)}`);
            if (known?.code === 'unauthorized' || known?.code === 'bad-url') return;
          }
          await deps.sleep(session.settings.pollMs, signal);
        }
      };

      const functions = session.settings.subscribe.slice(0, MAX_SUBSCRIPTIONS);
      if (session.settings.subscribe.length > MAX_SUBSCRIPTIONS) {
        ctx.log(`twenty: watching the logs of the first ${MAX_SUBSCRIPTIONS} subscribeFunctions only`);
      }
      const guard = (task: Promise<void>): Promise<void> =>
        task.catch((error: unknown) => {
          if (!signal.aborted) ctx.log(`twenty: stopped. ${errorName(error)}`);
        });
      const tasks = [guard(poll()), ...functions.map((id) => guard(followLogs(session, sink, id)))];

      return async () => {
        controller.abort();
        await Promise.all(tasks);
      };
    },
  };
}

export const twentySource: LiveSource = createTwentySource();
