/** Pure pieces of the live feed and stream: merging recent observations, virtual list range, backoff. */
import type { Observation } from '../../../src/live/types';
import { observationKey } from './decorate';

export const RECENT_LIMIT = 500;

/**
 * Newest first. A multiset union: what a refetch and the stream both delivered appears once, while two
 * genuinely identical observations in one batch both stay. Returns `current` itself when nothing is new.
 */
export function mergeRecent(current: Observation[], incoming: readonly Observation[], limit: number = RECENT_LIMIT): Observation[] {
  const have = new Map<string, number>();
  for (const o of current) {
    const k = observationKey(o);
    have.set(k, (have.get(k) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  const added: Observation[] = [];
  for (const o of incoming) {
    const k = observationKey(o);
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    if (n > (have.get(k) ?? 0)) added.push(o);
  }
  if (!added.length) return current;
  return [...added, ...current].sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0)).slice(0, limit);
}

export interface VisibleRange {
  /** First rendered row. */
  start: number;
  /** One past the last rendered row. */
  end: number;
  /** Pixel offset of `start`. */
  offset: number;
  /** Full scroll height. */
  height: number;
}

/** Fixed-height virtualisation: which rows to render for a scroll position. */
export function visibleRange(scrollTop: number, viewportHeight: number, rowHeight: number, total: number, overscan = 6): VisibleRange {
  if (!(total > 0) || !(rowHeight > 0)) return { start: 0, end: 0, offset: 0, height: 0 };
  const height = total * rowHeight;
  const top = Math.min(Math.max(0, scrollTop), Math.max(0, height - viewportHeight));
  const start = Math.max(0, Math.floor(top / rowHeight) - overscan);
  const end = Math.min(total, Math.ceil((top + Math.max(0, viewportHeight)) / rowHeight) + overscan);
  return { start, end, offset: start * rowHeight, height };
}

/** 1s, 1.8s, 3.2s ... capped at 15s. */
export function nextBackoff(previousMs: number): number {
  return previousMs > 0 ? Math.min(15_000, Math.round(previousMs * 1.8)) : 1000;
}

/** The "what" column of a feed row. */
export function describeObservation(o: Observation): string {
  const a = o.attrs ?? {};
  const where = o.route ?? o.path ?? '';
  switch (o.kind) {
    case 'http-out':
      return `${o.method ?? ''} ${o.host ?? ''}${where}`.trim();
    case 'http-in':
      return `${o.method ?? ''} ${where}`.trim();
    case 'connect':
      return `${o.host ?? '?'}${o.port ? `:${o.port}` : ''}`;
    case 'function-run':
    case 'job':
      return [a.function ?? a.functionId ?? '?', a.trigger ? `(${a.trigger})` : ''].filter(Boolean).join(' ');
    case 'db-event':
      return [a.object, a.event, a.function ? `→ ${a.function}` : ''].filter(Boolean).join(' ');
    case 'navigation':
      return `${a.from ? `${a.from} → ` : ''}${where}`;
    case 'data-read':
    case 'data-write':
      return [a.object ?? '?', a.app ? `by ${a.app}` : ''].filter(Boolean).join(' ');
    case 'message':
      return [a.caller, a.object, a.event].filter(Boolean).join(' ');
    default:
      return `${o.method ?? ''} ${o.host ?? ''}${where}`.trim();
  }
}
