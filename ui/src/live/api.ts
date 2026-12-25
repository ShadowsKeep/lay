/**
 * Client for the live HTTP API (src/live/types.ts section 9): overlay, recent, sources, test and the SSE URL.
 * The contract is imported TYPE-ONLY (its values must not enter the bundle). The few constants the UI needs
 * are mirrored here and typed as `typeof <contract constant>`, so drift is a compile error.
 */
import type {
  DEFAULT_ERROR_MIN_COUNT,
  DEFAULT_ERROR_RATE,
  LiveOverlay,
  LiveRecentResponse,
  LiveSourcesResponse,
  LiveTestReport,
  LiveWhereResponse,
  Observation,
  WINDOW_PRESETS,
  WindowPreset,
} from '../../../src/live/types';
import { NO_ANSWER } from '../util';

export const LIVE_WINDOWS: typeof WINDOW_PRESETS = { '15m': 900_000, '1h': 3_600_000, '24h': 86_400_000, '7d': 604_800_000 };
export const WINDOW_KEYS: readonly WindowPreset[] = ['15m', '1h', '24h', '7d'];
export const DEFAULT_WINDOW: WindowPreset = '1h';

export const ERROR_RATE: typeof DEFAULT_ERROR_RATE = 0.05;
export const ERROR_MIN_COUNT: typeof DEFAULT_ERROR_MIN_COUNT = 20;

export const LIVE_API_BASE = '/api/live';
export const LIVE_STREAM_URL = `${LIVE_API_BASE}/stream`;

export class LiveApiError extends Error {
  /** HTTP status; 0 for a network error. */
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'LiveApiError';
    this.status = status;
  }
}

export interface LiveApi {
  overlay(window: WindowPreset, signal?: AbortSignal): Promise<LiveOverlay>;
  recent(limit?: number, signal?: AbortSignal): Promise<LiveRecentResponse>;
  sources(signal?: AbortSignal): Promise<LiveSourcesResponse>;
  /** Where on the map this call belongs. */
  where(call: Observation, signal?: AbortSignal): Promise<LiveWhereResponse>;
  test(window: WindowPreset, signal?: AbortSignal): Promise<LiveTestReport>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

// ------------------------------------------------------------------ defensive normalisation

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v.filter(isObj) as T[]) : []);
const dict = <T>(v: unknown): Record<string, T> => (isObj(v) ? (v as Record<string, T>) : {});

export function isObservation(v: unknown): v is Observation {
  return isObj(v) && typeof v.ts === 'string' && typeof v.kind === 'string' && isObj(v.source);
}

export function observations(v: unknown): Observation[] {
  return Array.isArray(v) ? v.filter(isObservation) : [];
}

/** A partial or older payload must not crash the view: every collection exists afterwards. */
export function normalizeOverlay(raw: unknown): LiveOverlay {
  if (!isObj(raw) || !isObj(raw.window)) throw new LiveApiError(200, 'the server did not answer with a live overlay');
  const coverage = isObj(raw.coverage) ? raw.coverage : {};
  const totals = isObj(raw.totals) ? raw.totals : {};
  return {
    version: 1,
    generatedAt: str(raw.generatedAt),
    revision: num(raw.revision),
    window: { from: str(raw.window.from), to: str(raw.window.to), label: str(raw.window.label) },
    links: dict(raw.links),
    nodes: dict(raw.nodes),
    liveNodes: list(raw.liveNodes),
    liveOnly: list(raw.liveOnly),
    coverage: { nodes: dict(coverage.nodes), links: dict(coverage.links) },
    unmatched: list(raw.unmatched),
    issues: list(raw.issues),
    totals: {
      observations: num(totals.observations),
      attributed: num(totals.attributed),
      unmatched: num(totals.unmatched),
      ignored: num(totals.ignored),
    },
  };
}

export function normalizeSources(raw: unknown): LiveSourcesResponse {
  const r = isObj(raw) ? raw : {};
  const listener = isObj(r.listener) ? r.listener : {};
  return {
    listener: { url: str(listener.url), ingestOnly: listener.ingestOnly === true },
    tokenRequired: r.tokenRequired === true,
    sources: list(r.sources),
    reporters: list(r.reporters),
  };
}

export function normalizeReport(raw: unknown): LiveTestReport {
  if (!isObj(raw) || !Array.isArray(raw.files)) throw new LiveApiError(200, 'the server did not answer with a live test report');
  const files = list<LiveTestReport['files'][number]>(raw.files).map((f) => ({ ...f, assertions: list<(typeof f.assertions)[number]>(f.assertions) }));
  const window = isObj(raw.window) ? raw.window : {};
  return {
    version: 1,
    generatedAt: str(raw.generatedAt),
    window: { from: str(window.from), to: str(window.to), label: str(window.label) },
    files,
    passed: num(raw.passed),
    failed: num(raw.failed),
    unobservable: num(raw.unobservable),
    skipped: num(raw.skipped),
    ok: raw.ok === true,
    problems: list(raw.problems),
    warnings: list(raw.warnings),
  };
}

// ------------------------------------------------------------------ requests

async function getJson(fetchFn: FetchLike, url: string, signal?: AbortSignal): Promise<unknown> {
  let res: Response;
  let text: string;
  try {
    res = await fetchFn(url, { headers: { Accept: 'application/json' }, signal });
    text = await res.text();
  } catch {
    throw new LiveApiError(0, NO_ANSWER);
  }
  let body: unknown;
  let parsed = false;
  if (text) {
    try {
      body = JSON.parse(text);
      parsed = true;
    } catch {
      parsed = false;
    }
  }
  if (!res.ok) {
    const msg = parsed && isObj(body) && typeof body.error === 'string' ? body.error : `${res.status} ${res.statusText || 'error'}`;
    throw new LiveApiError(res.status, msg);
  }
  if (!parsed) {
    // A static server answering every path with its HTML page means the live routes are not mounted.
    if (text.trimStart().startsWith('<')) throw new LiveApiError(404, 'the live API is not served here');
    throw new LiveApiError(res.status, `invalid JSON from ${url.split('?')[0]}`);
  }
  return body;
}

export function createLiveApi(fetchFn: FetchLike = (u, i) => fetch(u, i), base: string = LIVE_API_BASE): LiveApi {
  const windowQuery = (w: WindowPreset) => `window=${encodeURIComponent(w)}`;
  return {
    async overlay(window, signal) {
      return normalizeOverlay(await getJson(fetchFn, `${base}/overlay?${windowQuery(window)}`, signal));
    },
    async recent(limit = 100, signal) {
      const r = await getJson(fetchFn, `${base}/recent?limit=${encodeURIComponent(String(limit))}`, signal);
      const o = isObj(r) ? r : {};
      const events = observations(o.events);
      return { events, total: num(o.total, events.length) };
    },
    async sources(signal) {
      return normalizeSources(await getJson(fetchFn, `${base}/sources`, signal));
    },
    async where(call, signal) {
      const r = await getJson(fetchFn, `${base}/where?call=${encodeURIComponent(JSON.stringify(call))}`, signal);
      return isObj(r) ? (r as LiveWhereResponse) : {};
    },
    async test(window, signal) {
      return normalizeReport(await getJson(fetchFn, `${base}/test?${windowQuery(window)}`, signal));
    },
  };
}
