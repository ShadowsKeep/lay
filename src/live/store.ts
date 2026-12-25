/**
 * LiveStore: per-minute buckets, coverage claims, source state and a ring of recent observations.
 *
 * On disk (<outDir>/live/): one append-only NDJSON file of deltas per UTC day, recent.ndjson and
 * state.json. Several processes may append; every line carries its writer so refresh() can pick up the
 * others' lines without counting its own twice.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, promises as fsp } from 'node:fs';
import * as path from 'node:path';
import { compareStrings } from '../model/types.js';
import { FileBusy, MARKER_FILE, OutputRefused, assertOwnFile, assertPlainFile, assertUnmoved } from '../store/outdir.js';
import { isRecord, parseIsoTime, safeLabel } from './normalize.js';
import {
  DEFAULT_RETENTION_DAYS,
  DURATION_BOUNDS_MS,
  LIVE_LIMITS,
  WINDOW_PRESETS,
  type CoverageClaim,
  type LiveBucket,
  type LiveSnapshot,
  type LiveStore,
  type LiveStreamEvent,
  type Observation,
  type ObservationAttrs,
  type OpenLiveStore,
  type ResolveWindow,
  type ResolvedWindow,
  type SanitizedObservation,
  type StatusClass,
  type WindowPreset,
} from './types.js';

const DAY_MS = 86_400_000;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.ndjson$/;
const RECENT_FILE = 'recent.ndjson';
const STATE_FILE = 'state.json';
const MAX_DEDUPE = 200_000;
const MAX_BATCHES = 5000;
const BATCH_PREFIX = 'batch:';
/** Heartbeat timers drift by milliseconds; gaps this small do not split a claim. */
const CLAIM_GAP_MS = 1000;
/** How often the flush timer persists claim deltas (an explicit flush always does). */
const CLAIM_WRITE_MS = 10_000;

export const resolveWindow: ResolveWindow = (spec, now) => {
  const label = spec ?? '1h';
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error('invalid "now" time');
  if (Object.hasOwn(WINDOW_PRESETS, label)) {
    const span = WINDOW_PRESETS[label as WindowPreset];
    return { from: new Date(nowMs - span).toISOString(), to: new Date(nowMs).toISOString(), label };
  }
  const parts = label.split('..');
  if (parts.length === 2) {
    const from = parseIsoTime(parts[0]);
    const to = parseIsoTime(parts[1]);
    if (from !== undefined && to !== undefined && from < to) {
      return { from: new Date(from).toISOString(), to: new Date(to).toISOString(), label };
    }
  }
  throw new Error(`invalid window "${label.slice(0, 80)}" (use 15m, 1h, 24h, 7d or <iso>..<iso> with from before to)`);
};

/** Every dimension matching needs; equal keys are merged. */
export function bucketKey(bucket: LiveBucket): string {
  const attrs = bucket.attrs as Record<string, string> | undefined;
  return JSON.stringify([
    bucket.minute,
    bucket.collector,
    bucket.service,
    bucket.kind,
    bucket.method ?? '',
    bucket.scheme ?? '',
    bucket.host ?? '',
    bucket.port ?? 0,
    bucket.route !== undefined ? `r${bucket.route}` : `p${bucket.path ?? ''}`,
    bucket.statusClass,
    attrs ? Object.keys(attrs).sort(compareStrings).map((k) => [k, attrs[k]]) : [],
  ]);
}

function statusClassOf(o: Observation): StatusClass {
  return o.status !== undefined ? (`${Math.floor(o.status / 100)}xx` as StatusClass) : o.ok ? 'ok' : 'error';
}

function sortedAttrs(attrs: ObservationAttrs | undefined): ObservationAttrs | undefined {
  if (!attrs) return undefined;
  const entries = Object.entries(attrs).sort(([a], [b]) => compareStrings(a, b));
  return entries.length ? (Object.fromEntries(entries) as ObservationAttrs) : undefined;
}

export function durationSlot(ms: number): number {
  const slot = DURATION_BOUNDS_MS.findIndex((bound) => ms <= bound);
  return slot < 0 ? DURATION_BOUNDS_MS.length : slot;
}

function bucketOf(o: SanitizedObservation): LiveBucket {
  const bucket = { minute: `${o.ts.slice(0, 16)}Z`, collector: o.source.collector, service: o.source.service } as LiveBucket;
  if (o.source.runtime) bucket.runtime = o.source.runtime;
  bucket.kind = o.kind;
  if (o.method) bucket.method = o.method;
  if (o.scheme) bucket.scheme = o.scheme;
  if (o.host) bucket.host = o.host;
  if (o.port !== undefined) bucket.port = o.port;
  if (o.route !== undefined) bucket.route = o.route;
  else if (o.path !== undefined) bucket.path = o.path;
  bucket.statusClass = statusClassOf(o);
  const attrs = sortedAttrs(o.attrs);
  if (attrs) bucket.attrs = attrs;
  bucket.count = o.count;
  bucket.errors = o.ok ? 0 : o.count;
  const hist = new Array<number>(DURATION_BOUNDS_MS.length + 1).fill(0);
  const duration = o.durationMs;
  if (duration !== undefined) hist[durationSlot(duration)] = o.count;
  bucket.timed = duration === undefined ? 0 : o.count;
  bucket.sumMs = duration === undefined ? 0 : duration * o.count;
  bucket.maxMs = duration ?? 0;
  bucket.hist = hist;
  const status = o.status !== undefined ? String(o.status) : o.error;
  bucket.statuses = status ? { [status]: o.count } : {};
  bucket.firstTs = o.ts;
  bucket.lastTs = o.ts;
  return bucket;
}

function copyBucket(b: LiveBucket): LiveBucket {
  return { ...b, hist: [...b.hist], statuses: { ...b.statuses }, ...(b.attrs ? { attrs: { ...b.attrs } } : {}) };
}

function mergeBucket(into: LiveBucket, delta: LiveBucket): void {
  into.count += delta.count;
  into.errors += delta.errors;
  into.timed += delta.timed;
  into.sumMs += delta.sumMs;
  into.maxMs = Math.max(into.maxMs, delta.maxMs);
  delta.hist.forEach((v, i) => (into.hist[i] = (into.hist[i] ?? 0) + v));
  for (const [key, v] of Object.entries(delta.statuses)) into.statuses[key] = (into.statuses[key] ?? 0) + v;
  if (delta.firstTs < into.firstTs) into.firstTs = delta.firstTs;
  if (delta.lastTs > into.lastTs) into.lastTs = delta.lastTs;
}

type Interval = [number, number];
interface ClaimGroup {
  base: Omit<CoverageClaim, 'from' | 'to'>;
  intervals: Interval[];
}

/** Insert and merge; returns false when the interval was already covered. */
function addInterval(intervals: Interval[], from: number, to: number): boolean {
  if (intervals.some(([a, b]) => a <= from && b >= to)) return false;
  intervals.push([from, to]);
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Interval[] = [];
  for (const [a, b] of intervals) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1] + CLAIM_GAP_MS) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  intervals.splice(0, intervals.length, ...merged);
  return true;
}

function claimBase(claim: CoverageClaim): Omit<CoverageClaim, 'from' | 'to'> | undefined {
  const service = safeLabel(claim.service);
  if (!service || typeof claim.collector !== 'string' || !Array.isArray(claim.sees) || typeof claim.completeness !== 'string') return undefined;
  const list = (values: unknown): string[] =>
    Array.isArray(values) ? [...new Set(values.map((v) => safeLabel(v)).filter((v): v is string => v !== undefined))].sort(compareStrings) : [];
  const base: Omit<CoverageClaim, 'from' | 'to'> = { collector: claim.collector, service, sees: list(claim.sees), completeness: claim.completeness };
  if (claim.runtime) base.runtime = claim.runtime;
  if (claim.externalOnly) base.externalOnly = true;
  if (claim.functions) base.functions = list(claim.functions);
  if (claim.functionIds) base.functionIds = list(claim.functionIds);
  return base;
}

function claimIdentity(base: Omit<CoverageClaim, 'from' | 'to'>): string {
  return JSON.stringify([
    base.collector,
    base.service,
    base.runtime ?? '',
    base.sees,
    base.completeness,
    base.externalOnly ?? false,
    base.functions ?? null,
    base.functionIds ?? null,
  ]);
}

function mergeClaim(groups: Map<string, ClaimGroup>, claim: CoverageClaim): boolean {
  const base = claimBase(claim);
  const from = Date.parse(claim.from);
  const to = Date.parse(claim.to);
  if (!base || !Number.isFinite(from) || !Number.isFinite(to) || from > to) return false;
  const id = claimIdentity(base);
  let group = groups.get(id);
  if (!group) groups.set(id, (group = { base, intervals: [] }));
  return addInterval(group.intervals, from, to);
}

const iso = (ms: number): string => new Date(ms).toISOString();
const dayOf = (ms: number): string => iso(ms).slice(0, 10);
const hashKey = (key: string): string => createHash('sha256').update(key).digest('hex').slice(0, 24);

function isBucket(value: unknown): value is LiveBucket {
  if (!isRecord(value)) return false;
  return (
    typeof value.minute === 'string' &&
    typeof value.collector === 'string' &&
    typeof value.service === 'string' &&
    typeof value.kind === 'string' &&
    typeof value.statusClass === 'string' &&
    typeof value.count === 'number' &&
    typeof value.errors === 'number' &&
    Array.isArray(value.hist) &&
    isRecord(value.statuses) &&
    typeof value.firstTs === 'string' &&
    typeof value.lastTs === 'string'
  );
}

function isObservation(value: unknown): value is Observation {
  return isRecord(value) && typeof value.ts === 'string' && typeof value.kind === 'string' && isRecord(value.source) && typeof value.count === 'number';
}

/** Complete lines (up to the last newline) from `offset`; a torn tail is left for later. */
async function readLines(file: string, offset: number): Promise<{ lines: string[]; offset: number; size: number }> {
  let handle: fsp.FileHandle | undefined;
  try {
    handle = await fsp.open(file, 'r');
    const { size } = await handle.stat();
    if (size <= offset) return { lines: [], offset, size };
    const buffer = Buffer.alloc(size - offset);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    const end = buffer.subarray(0, bytesRead).lastIndexOf(10);
    if (end < 0) return { lines: [], offset, size };
    return { lines: buffer.toString('utf8', 0, end).split('\n'), offset: offset + end + 1, size };
  } catch {
    return { lines: [], offset, size: 0 };
  } finally {
    await handle?.close();
  }
}

/** Append whole lines, starting on a fresh line even after a torn write by someone else. */
async function appendLines(file: string, lines: string[]): Promise<void> {
  assertPlainFile(file);
  assertOwnFile(file);
  const handle = await fsp.open(file, 'a+');
  try {
    const { size, nlink } = await handle.stat();
    if (nlink > 1) throw new OutputRefused(`refused: ${file} has more than one hard link, so writing it would change another file`);
    let prefix = '';
    if (size > 0) {
      const last = Buffer.alloc(1);
      await handle.read(last, 0, 1, size - 1);
      if (last[0] !== 10) prefix = '\n';
    }
    await handle.appendFile(prefix + lines.join('\n') + '\n', 'utf8');
  } finally {
    await handle.close();
  }
}

async function writeAtomic(file: string, text: string): Promise<void> {
  assertPlainFile(file);
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await fsp.writeFile(temp, text, { encoding: 'utf8', flag: 'wx' });
  try {
    await fsp.rename(temp, file);
  } catch {
    // Windows refuses to replace a file another process has open.
    assertPlainFile(file);
    await fsp.writeFile(file, text, 'utf8');
    await fsp.rm(temp, { force: true });
  }
}

/** A day file retention may delete: a plain file in which every finished line is a record lay wrote. */
async function isLayDayFile(file: string): Promise<boolean> {
  try {
    const stat = await fsp.lstat(file);
    if (!stat.isFile() || stat.nlink > 1) return false;
    const lines = (await fsp.readFile(file, 'utf8')).split('\n');
    lines.pop(); // empty, or torn by a crash in mid-write
    return (
      lines.length > 0 &&
      lines.every((line) => {
        const value = parseJson(line);
        return isRecord(value) && typeof value.w === 'string' && (value.t === 'bucket' || value.t === 'claim');
      })
    );
  } catch {
    return false;
  }
}

function parseJson(line: string): unknown {
  if (!line.trim()) return undefined;
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

export const openLiveStore: OpenLiveStore = async (options = {}) => {
  const dir = options.dir;
  const retentionDays = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const ringSize = options.ringSize ?? LIVE_LIMITS.ringSize;
  const now = options.now ?? (() => new Date());
  const writer = randomBytes(6).toString('hex');

  const buckets = new Map<string, LiveBucket>();
  const minuteKeys = new Map<string, number>();
  const claims = new Map<string, ClaimGroup>();
  let ring: Observation[] = [];
  const dedupe = new Map<string, string>();
  const batches = new Set<string>();
  const state = new Map<string, string>();

  let pendingBuckets = new Map<string, LiveBucket>();
  let pendingClaims = new Map<string, ClaimGroup>();
  let pendingRecent: Observation[] = [];
  const dirtyState = new Set<string>();
  let stateDirty = false;

  const offsets = new Map<string, number>();
  let recentLines = 0;
  let revision = 0;
  let closed = false;
  let lastClaimWrite = 0;
  let lastPrune = 0;
  let chain: Promise<unknown> = Promise.resolve();
  const listeners = new Set<(event: LiveStreamEvent, observations: Observation[]) => void>();

  const cutoffMs = (): number => now().getTime() - retentionDays * DAY_MS;

  const storeBucket = (key: string, delta: LiveBucket): void => {
    const existing = buckets.get(key);
    if (existing) mergeBucket(existing, delta);
    else {
      buckets.set(key, copyBucket(delta));
      minuteKeys.set(delta.minute, (minuteKeys.get(delta.minute) ?? 0) + 1);
    }
  };

  /** Past the per-minute key budget, detail collapses: first the path, then the destination. */
  const boundedBucket = (bucket: LiveBucket): [string, LiveBucket] => {
    let key = bucketKey(bucket);
    if (buckets.has(key)) return [key, bucket];
    const used = minuteKeys.get(bucket.minute) ?? 0;
    if (used < LIVE_LIMITS.maxKeysPerMinute) return [key, bucket];
    delete bucket.route;
    bucket.path = ':overflow';
    if (used >= 2 * LIVE_LIMITS.maxKeysPerMinute) {
      delete bucket.method;
      delete bucket.scheme;
      delete bucket.host;
      delete bucket.port;
      delete bucket.attrs;
    }
    // What is left still varies with whatever the sender calls itself: past that, one bucket per status
    // class takes the counts.
    if (used >= 3 * LIVE_LIMITS.maxKeysPerMinute) {
      bucket.collector = 'overflow';
      bucket.service = ':overflow';
      bucket.kind = 'overflow';
      delete bucket.runtime;
    }
    key = bucketKey(bucket);
    return [key, bucket];
  };

  const applyLine = (value: unknown): boolean => {
    if (!isRecord(value) || value.w === writer) return false;
    if (value.t === 'bucket' && isBucket(value.bucket)) {
      if (Date.parse(value.bucket.minute) < cutoffMs() - DAY_MS) return false;
      storeBucket(bucketKey(value.bucket), value.bucket);
      return true;
    }
    if (value.t === 'claim' && isRecord(value.claim)) return mergeClaim(claims, value.claim as unknown as CoverageClaim);
    return false;
  };

  const expired = (name: string): boolean => DAY_FILE.exec(name)![1]! < dayOf(cutoffMs());

  const allDayFiles = async (): Promise<string[]> => {
    if (!dir) return [];
    try {
      return (await fsp.readdir(dir)).filter((name) => DAY_FILE.test(name)).sort(compareStrings);
    } catch {
      return [];
    }
  };

  /** The day files that are read: retention applies whether or not an old file has been deleted yet. */
  const listDayFiles = async (): Promise<string[]> => (await allDayFiles()).filter((name) => !expired(name));

  /**
   * Retention on disk. Only after this store has written something, only in a folder marked as lay's
   * output, and only day files that hold nothing but lay's records.
   */
  const removeOldDayFiles = async (): Promise<void> => {
    if (!dir || !existsSync(path.join(path.dirname(dir), MARKER_FILE))) return;
    assertUnmoved(dir);
    for (const name of await allDayFiles()) {
      const file = path.join(dir, name);
      if (expired(name) && (await isLayDayFile(file))) {
        await fsp.rm(file, { force: true }).catch(() => undefined);
        offsets.delete(name);
      }
    }
  };

  /** Retention in memory. */
  const forget = (): void => {
    const cutoff = cutoffMs();
    const cutoffDay = dayOf(cutoff);
    for (const [key, bucket] of buckets) {
      if (Date.parse(bucket.minute) < cutoff - DAY_MS) {
        buckets.delete(key);
        minuteKeys.delete(bucket.minute);
      }
    }
    for (const [id, group] of claims) {
      group.intervals = group.intervals.filter(([, to]) => to >= cutoff);
      if (!group.intervals.length) claims.delete(id);
    }
    for (const [key, day] of dedupe) if (day < cutoffDay) dedupe.delete(key);
  };

  const readState = async (): Promise<{ state: Record<string, unknown>; dedupe: unknown[]; batches: unknown[] }> => {
    const empty = { state: {}, dedupe: [], batches: [] };
    if (!dir) return empty;
    try {
      const raw = JSON.parse(await fsp.readFile(path.join(dir, STATE_FILE), 'utf8')) as unknown;
      if (!isRecord(raw)) return empty;
      return {
        state: isRecord(raw.state) ? raw.state : {},
        dedupe: Array.isArray(raw.dedupe) ? raw.dedupe : [],
        batches: Array.isArray(raw.batches) ? raw.batches : [],
      };
    } catch {
      return empty;
    }
  };

  const absorbState = async (): Promise<void> => {
    const saved = await readState();
    for (const [key, value] of Object.entries(saved.state)) if (typeof value === 'string' && !dirtyState.has(key)) state.set(key, value);
    for (const entry of saved.dedupe) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string') dedupe.set(entry[0], entry[1]);
    }
    for (const id of saved.batches) if (typeof id === 'string') batches.add(id);
  };

  /** `all`: the initial load also takes this process's own lines. */
  const readRecent = async (from: number, all: boolean): Promise<{ added: Observation[]; offset: number; size: number }> => {
    const file = path.join(dir!, RECENT_FILE);
    const read = await readLines(file, from);
    const added: Observation[] = [];
    for (const line of read.lines) {
      const value = parseJson(line);
      if (!isRecord(value) || !isObservation(value.o) || (!all && value.w === writer)) continue;
      recentLines++;
      added.push(value.o);
    }
    return { added, offset: read.offset, size: read.size };
  };

  const trimRing = (): void => {
    if (ring.length > ringSize) ring = ring.slice(ring.length - ringSize);
  };

  /** Load everything from disk; unflushed deltas are applied again on top. */
  const load = async (): Promise<void> => {
    buckets.clear();
    minuteKeys.clear();
    claims.clear();
    offsets.clear();
    ring = [];
    recentLines = 0;
    if (dir) {
      for (const name of await listDayFiles()) {
        const read = await readLines(path.join(dir, name), 0);
        offsets.set(name, read.offset);
        for (const line of read.lines) {
          const value = parseJson(line);
          if (isRecord(value)) applyLine({ ...value, w: undefined });
        }
      }
      const recent = await readRecent(0, true);
      offsets.set(RECENT_FILE, recent.offset);
      ring = recent.added;
      await absorbState();
    }
    for (const [key, delta] of pendingBuckets) storeBucket(key, delta);
    for (const group of pendingClaims.values()) {
      for (const [from, to] of group.intervals) mergeClaim(claims, { ...group.base, from: iso(from), to: iso(to) });
    }
    ring.push(...pendingRecent);
    trimRing();
  };

  const notify = (observations: Observation[], accepted: number): void => {
    if (!listeners.size) return;
    const event: LiveStreamEvent = {
      revision,
      at: now().toISOString(),
      accepted,
      services: [...new Set(observations.map((o) => o.source.service))].sort(compareStrings),
    };
    for (const listener of listeners) {
      try {
        listener(event, observations);
      } catch {
        // A faulty listener must not break ingestion.
      }
    }
  };

  const writePending = async (force: boolean): Promise<void> => {
    // the folder may have been swapped for a link since it was judged; what is pending then stays pending
    if (dir) assertUnmoved(dir);
    const writeClaims = force || Date.now() - lastClaimWrite >= CLAIM_WRITE_MS;
    const takeBuckets = pendingBuckets;
    const takeRecent = pendingRecent;
    const takeClaims = writeClaims ? pendingClaims : new Map<string, ClaimGroup>();
    pendingBuckets = new Map();
    pendingRecent = [];
    if (writeClaims) pendingClaims = new Map();
    if (!dir) return;
    if (!takeBuckets.size && !takeClaims.size && !takeRecent.length && !stateDirty) return;

    assertPlainFile(dir);
    await fsp.mkdir(dir, { recursive: true });
    const byDay = new Map<string, { lines: string[]; restore: Array<() => void> }>();
    const day = (name: string): { lines: string[]; restore: Array<() => void> } => {
      let entry = byDay.get(name);
      if (!entry) byDay.set(name, (entry = { lines: [], restore: [] }));
      return entry;
    };
    for (const [key, bucket] of takeBuckets) {
      const entry = day(`${bucket.minute.slice(0, 10)}.ndjson`);
      entry.lines.push(JSON.stringify({ t: 'bucket', w: writer, bucket }));
      entry.restore.push(() => {
        const newer = pendingBuckets.get(key);
        if (newer) mergeBucket(newer, bucket);
        else pendingBuckets.set(key, bucket);
      });
    }
    for (const group of takeClaims.values()) {
      for (const [from, to] of group.intervals) {
        const claim: CoverageClaim = { ...group.base, from: iso(from), to: iso(to) };
        const entry = day(`${dayOf(to)}.ndjson`);
        entry.lines.push(JSON.stringify({ t: 'claim', w: writer, claim }));
        entry.restore.push(() => void mergeClaim(pendingClaims, claim));
      }
    }
    if (writeClaims && takeClaims.size) lastClaimWrite = Date.now();

    let failure: unknown;
    for (const [name, entry] of [...byDay].sort(([a], [b]) => compareStrings(a, b))) {
      try {
        await appendLines(path.join(dir, name), entry.lines);
        // Known from now on, so refresh() notices if it disappears. Own lines are skipped by writer id.
        if (!offsets.has(name) && !expired(name)) offsets.set(name, 0);
      } catch (err) {
        failure = err;
        for (const restore of entry.restore) restore();
      }
    }

    if (takeRecent.length) {
      const file = path.join(dir, RECENT_FILE);
      await appendLines(
        file,
        takeRecent.slice(-ringSize).map((o) => JSON.stringify({ w: writer, o })),
      );
      recentLines += Math.min(takeRecent.length, ringSize);
      if (!offsets.has(RECENT_FILE)) offsets.set(RECENT_FILE, 0);
      if (recentLines > 2 * ringSize) {
        const read = await readLines(file, 0);
        const kept = read.lines.filter((l) => l.trim()).slice(-ringSize);
        await writeAtomic(file, kept.join('\n') + '\n');
        recentLines = kept.length;
        offsets.set(RECENT_FILE, Buffer.byteLength(kept.join('\n')) + 1);
      }
    }

    if (stateDirty) {
      stateDirty = false;
      await absorbState();
      while (dedupe.size > MAX_DEDUPE) dedupe.delete(dedupe.keys().next().value!);
      while (batches.size > MAX_BATCHES) batches.delete(batches.values().next().value!);
      const saved = {
        v: 1,
        state: Object.fromEntries([...state].sort(([a], [b]) => compareStrings(a, b))),
        dedupe: [...dedupe],
        batches: [...batches],
      };
      await writeAtomic(path.join(dir, STATE_FILE), JSON.stringify(saved));
      dirtyState.clear();
    }
    if (failure) throw failure;
    if (Date.now() - lastPrune > 3_600_000) {
      lastPrune = Date.now();
      await removeOldDayFiles();
      forget();
    }
  };

  /** Disk operations run one at a time. */
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const next = chain.then(task, task);
    chain = next.catch(() => undefined);
    return next;
  };

  await load();

  let reported = false;
  /** How often in a row another program held a file. The lines wait here meanwhile. */
  let busy = 0;
  const timer = dir
    ? setInterval(() => {
        void serial(() => writePending(false)).then(
          () => void (busy = 0),
          (err: unknown) => {
            busy = err instanceof FileBusy ? busy + 1 : 0;
            // other failures are retried; a refusal stays one, and so does a file that is held for long, so say it (once)
            if (!(err instanceof OutputRefused || busy > 10) || reported) return;
            reported = true;
            process.stderr.write(`lay: ${(err as Error).message}\n`);
          },
        );
      }, options.flushMs ?? 1000)
    : undefined;
  timer?.unref();

  const store: LiveStore = {
    get revision() {
      return revision;
    },

    add(observations) {
      const accepted: Observation[] = [];
      let duplicates = 0;
      let count = 0;
      for (const input of observations) {
        const { dedupeKey, ...rest } = input;
        if (dedupeKey !== undefined) {
          const hash = hashKey(dedupeKey);
          if (dedupe.has(hash)) {
            duplicates++;
            continue;
          }
          dedupe.set(hash, input.ts.slice(0, 10));
          while (dedupe.size > MAX_DEDUPE) dedupe.delete(dedupe.keys().next().value!);
          stateDirty = true;
        }
        const observation = rest as SanitizedObservation;
        const [key, delta] = boundedBucket(bucketOf(observation));
        storeBucket(key, delta);
        const pending = pendingBuckets.get(key);
        if (pending) mergeBucket(pending, delta);
        else pendingBuckets.set(key, delta);
        accepted.push(observation);
        count += observation.count;
      }
      if (accepted.length) {
        for (const o of accepted) ring.push(o);
        trimRing();
        if (dir) for (const o of accepted) pendingRecent.push(o);
        if (pendingRecent.length > 2 * ringSize) pendingRecent = pendingRecent.slice(-ringSize);
        revision++;
        notify(accepted, count);
      }
      return { accepted: accepted.length, duplicates };
    },

    claim(claim) {
      if (!mergeClaim(claims, claim)) return;
      mergeClaim(pendingClaims, claim);
      revision++;
    },

    snapshot(window: ResolvedWindow): LiveSnapshot {
      const from = Math.floor(Date.parse(window.from) / 60_000) * 60_000;
      const to = Date.parse(window.to);
      const picked: Array<[string, LiveBucket]> = [];
      for (const [key, bucket] of buckets) {
        const minute = Date.parse(bucket.minute);
        if (minute >= from && minute < to) picked.push([key, bucket]);
      }
      picked.sort(([a], [b]) => compareStrings(a, b));

      const clipStart = Date.parse(window.from);
      const clipped: CoverageClaim[] = [];
      for (const [, group] of [...claims].sort(([a], [b]) => compareStrings(a, b))) {
        for (const [a, b] of group.intervals) {
          const start = Math.max(a, clipStart);
          const end = Math.min(b, to);
          if (start <= end) clipped.push({ ...group.base, sees: [...group.base.sees], from: iso(start), to: iso(end) });
        }
      }

      const recent = ring
        .filter((o) => {
          const time = Date.parse(o.ts);
          return time >= from && time < to;
        })
        .sort((a, b) => compareStrings(a.ts, b.ts));
      return { window: { ...window }, revision, buckets: picked.map(([, b]) => copyBucket(b)), claims: clipped, recent };
    },

    recent(limit) {
      return [...ring].sort((a, b) => compareStrings(b.ts, a.ts)).slice(0, Math.max(0, limit));
    },

    getState(key) {
      // Batch ids are the sender's text: only their hash is kept.
      if (key.startsWith(BATCH_PREFIX)) return batches.has(hashKey(key.slice(BATCH_PREFIX.length))) ? '1' : undefined;
      return state.get(key);
    },

    setState(key, value) {
      if (key.startsWith(BATCH_PREFIX)) {
        batches.add(hashKey(key.slice(BATCH_PREFIX.length)));
        while (batches.size > MAX_BATCHES) batches.delete(batches.values().next().value!);
      } else {
        if (state.get(key) === value) return;
        state.set(key, value);
        dirtyState.add(key);
      }
      stateDirty = true;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    refresh() {
      if (!dir || closed) return Promise.resolve();
      return serial(async () => {
        const names = await listDayFiles();
        let rewritten = [...offsets.keys()].some((name) => name !== RECENT_FILE && !names.includes(name));
        const lines: string[] = [];
        for (const name of names) {
          const read = await readLines(path.join(dir, name), offsets.get(name) ?? 0);
          if (read.size < (offsets.get(name) ?? 0)) rewritten = true;
          else {
            offsets.set(name, read.offset);
            lines.push(...read.lines);
          }
        }
        let added: Observation[] = [];
        const recentFrom = offsets.get(RECENT_FILE) ?? 0;
        const recent = await readRecent(recentFrom, false);
        if (recent.size < recentFrom) rewritten = true;
        else {
          offsets.set(RECENT_FILE, recent.offset);
          added = recent.added;
        }
        if (rewritten) {
          await load();
          revision++;
          return;
        }
        let changed = false;
        for (const line of lines) changed = applyLine(parseJson(line)) || changed;
        await absorbState();
        if (added.length) {
          ring.push(...added);
          trimRing();
          changed = true;
        }
        if (changed) {
          revision++;
          notify(
            added,
            added.reduce((n, o) => n + o.count, 0),
          );
        }
      });
    },

    flush() {
      return serial(() => writePending(true));
    },

    async close() {
      if (closed) return;
      if (timer) clearInterval(timer);
      await serial(() => writePending(true));
      closed = true;
      listeners.clear();
    },
  };
  return store;
};
