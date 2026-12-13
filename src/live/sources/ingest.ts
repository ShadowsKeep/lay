/**
 * The one way observations reach the store: sanitize (again), apply ignores, correct client clock skew,
 * turn the reporter into a coverage claim, deduplicate, add.
 */
import { isRecord, parseIsoTime, sanitizeObservation } from '../normalize.js';
import {
  DEFAULT_IGNORED_PATHS,
  DEFAULT_RETENTION_DAYS,
  type IngestEnvelope,
  type IngestEnvelopeFn,
  type IngestResponse,
  type LiveConfig,
  type LiveSource,
  type LiveStore,
  type RejectReason,
  type SanitizeOptions,
  type SanitizedObservation,
} from '../types.js';

/** Client clocks off by more than this are corrected. */
const SKEW_TOLERANCE_MS = 5000;
const RUNTIME_COLLECTORS: ReadonlySet<string> = new Set(['node', 'web']);

export function pathHasPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`);
}

/** "host" or "*.suffix". */
export function hostMatches(pattern: string, host: string): boolean {
  const p = pattern.toLowerCase();
  return p.startsWith('*.') ? host.endsWith(p.slice(1)) : host === p;
}

export interface Ignorable {
  service: string;
  host?: string;
  path?: string;
}

/** config.ignore (service names, hosts, path prefixes). */
export function isIgnoredByConfig(target: Ignorable, ignore: LiveConfig['ignore']): boolean {
  if (!ignore) return false;
  if (ignore.services?.includes(target.service)) return true;
  const { host, path } = target;
  if (host !== undefined && ignore.hosts?.some((pattern) => hostMatches(pattern, host))) return true;
  return path !== undefined && !!ignore.paths?.some((prefix) => pathHasPrefix(path, prefix));
}

/** Path as received, before normalization rewrote segments such as "@vite". */
function rawPathname(raw: unknown): string | undefined {
  if (!isRecord(raw) || typeof raw.path !== 'string') return undefined;
  let path = raw.path.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '');
  path = path.split(/[?#]/)[0]!;
  return path || '/';
}

function isIgnored(value: SanitizedObservation, raw: unknown, config: LiveConfig | undefined): boolean {
  const paths = [value.path, rawPathname(raw)].filter((p): p is string => p !== undefined);
  if (paths.some((p) => DEFAULT_IGNORED_PATHS.some((prefix) => pathHasPrefix(p, prefix)))) return true;
  const base: Ignorable = { service: value.source.service };
  if (value.host !== undefined) base.host = value.host;
  if (isIgnoredByConfig(base, config?.ignore)) return true;
  return paths.some((path) => isIgnoredByConfig({ ...base, path }, config?.ignore));
}

function isRuntimeEnvelope(envelope: IngestEnvelope): boolean {
  if (envelope.reporter) return RUNTIME_COLLECTORS.has(envelope.reporter.collector);
  return envelope.events.every((e) => isRecord(e) && isRecord(e.source) && RUNTIME_COLLECTORS.has(e.source.collector as string));
}

/** A reporter vouches for the period since it started, at most one heartbeat back. */
function claimReporter(store: LiveStore, envelope: IngestEnvelope, nowMs: number, skewMs: number, complete: boolean, retentionDays: number): void {
  const reporter = envelope.reporter;
  if (!reporter) return;
  const sentAt = parseIsoTime(envelope.sentAt);
  const to = Math.min(sentAt === undefined ? nowMs : sentAt + skewMs, nowMs);
  let from: number | undefined;
  const startedAt = parseIsoTime(reporter.startedAt);
  if (startedAt !== undefined) from = Math.max(startedAt + skewMs, to - reporter.intervalMs);
  else {
    const key = `seen:${reporter.collector}:${reporter.service}:${reporter.instance ?? ''}`;
    const previous = Number(store.getState(key) ?? NaN);
    if (Number.isFinite(previous)) from = previous;
    store.setState(key, String(to));
  }
  if (from === undefined || from > to || nowMs - to > retentionDays * 86_400_000) return;
  store.claim({
    collector: reporter.collector,
    service: reporter.service,
    ...(reporter.runtime ? { runtime: reporter.runtime } : {}),
    sees: reporter.sees,
    // Lost events mean this period was not fully seen.
    completeness: !complete && reporter.completeness === 'exact' ? 'lower-bound' : reporter.completeness,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
  });
}

export const ingestEnvelope: IngestEnvelopeFn = (store, envelope, options) => {
  const { now, live, config } = options;
  const nowMs = Date.parse(now);
  const batchKey = envelope.batchId ? `batch:${envelope.batchId}` : undefined;
  if (batchKey && store.getState(batchKey)) return { ok: true, accepted: 0, duplicates: envelope.events.length, rejected: 0 };

  const sentAt = parseIsoTime(envelope.sentAt);
  const skewMs = live && sentAt !== undefined && Math.abs(nowMs - sentAt) > SKEW_TOLERANCE_MS && isRuntimeEnvelope(envelope) ? nowMs - sentAt : 0;
  const retentionDays = config?.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const sanitize: SanitizeOptions = { now, maxAgeMs: retentionDays * 86_400_000, skewMs };
  if (config?.keepSegments) sanitize.keepSegments = config.keepSegments;
  if (config?.capabilityHosts) sanitize.capabilityHosts = config.capabilityHosts;

  const accepted: SanitizedObservation[] = [];
  const reasons: Partial<Record<RejectReason, number>> = {};
  let rejected = 0;
  for (const raw of envelope.events) {
    const result = sanitizeObservation(raw, sanitize);
    if (!result.ok) {
      rejected++;
      reasons[result.reason] = (reasons[result.reason] ?? 0) + 1;
    } else if (!isIgnored(result.value, raw, config)) accepted.push(result.value);
  }

  const added = store.add(accepted);
  if (envelope.reporter && !config?.ignore?.services?.includes(envelope.reporter.service)) {
    claimReporter(store, envelope, nowMs, skewMs, !envelope.dropped && rejected === 0, retentionDays);
  }
  if (batchKey) store.setState(batchKey, '1');

  const response: IngestResponse = { ok: true, accepted: added.accepted, duplicates: added.duplicates, rejected };
  if (rejected) response.reasons = reasons;
  return response;
};

export const ingestSource: LiveSource = {
  name: 'ingest',
  description: 'Runtime clients and imported envelope files (POST /api/live/ingest)',
};
