/** Recent normalized observations (virtualised, newest first) and the traffic lay could not attribute. */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Observation, UnmatchedGroup, UnmatchedReason } from '../../../src/live/types';
import { observationKey, statusTone } from './decorate';
import { formatAgo, formatClock, formatCount, formatDuration } from './format';
import { describeObservation, visibleRange } from './stream';
import './live.css';

/** Keep in step with .live-row in live.css. */
export const ROW_HEIGHT = 34;
const UNMATCHED_CAP = 200;

/** Short enough for a narrow side panel; the row title has the full kind. */
const KIND_SHORT: Record<string, string> = {
  'http-in': 'in',
  'http-out': 'out',
  'function-run': 'run',
  'db-event': 'db',
  navigation: 'nav',
  message: 'msg',
  'data-read': 'read',
  'data-write': 'write',
  connect: 'conn',
};

export const UNMATCHED_TEXT: Record<UnmatchedReason, string> = {
  'unknown-endpoint': 'no endpoint declares this route',
  'ambiguous-endpoint': 'several endpoints match',
  'ambiguous-external': 'several external services claim this host',
  'ambiguous-node': 'several nodes match this reporter or host',
  'unknown-function': 'no function with this name or id',
  'ambiguous-function': 'several functions have this name',
  'unknown-screen': 'no screen matches this route',
  'unknown-object': 'no data object with this name',
  'missing-field': 'the event lacks a field needed to place it',
};

export function ObservationRow({ o }: { o: Observation }) {
  const what = describeObservation(o);
  const result = o.status ?? o.error ?? (o.ok ? '' : 'error');
  const tone = o.ok ? (o.status !== undefined ? statusTone(o.status) : 'ok') : 'err';
  const title = [o.ts, `${o.source.service} via ${o.source.collector}`, `${o.kind} ${what}`, o.error ?? '', o.traceId ? `trace ${o.traceId}` : ''];
  return (
    <div class={`live-row${o.ok ? '' : ' live-row-bad'}`} role="listitem" title={title.filter(Boolean).join('\n')}>
      <span class="live-c-time">{formatClock(o.ts)}</span>
      <span class="live-c-svc">{o.source.service}</span>
      <span class="live-c-kind">{Object.hasOwn(KIND_SHORT, o.kind) ? KIND_SHORT[o.kind] : o.kind}</span>
      <span class="live-c-what">
        {what}
        {o.count > 1 ? <b class="live-times"> ×{formatCount(o.count)}</b> : null}
      </span>
      <span class={`live-c-status live-tone-${tone}`}>{result}</span>
      <span class="live-c-ms">{o.durationMs !== undefined ? formatDuration(o.durationMs) : ''}</span>
    </div>
  );
}

export interface LiveFeedProps {
  recent: readonly Observation[];
  unmatched?: readonly UnmatchedGroup[];
  now: number;
  paused?: boolean;
}

export function LiveFeed({ recent, unmatched = [], now, paused }: LiveFeedProps) {
  const [tab, setTab] = useState<'recent' | 'unmatched'>('recent');
  const [query, setQuery] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(300);
  const box = useRef<HTMLDivElement>(null);
  const q = query.trim().toLowerCase();
  const rows = q
    ? recent.filter((o) => `${o.source.service} ${o.kind} ${describeObservation(o)} ${o.status ?? ''} ${o.error ?? ''}`.toLowerCase().includes(q))
    : recent;

  // New rows arrive at the top: while the user is scrolled down, keep the same rows in view.
  const firstKey = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const el = box.current;
    const previous = firstKey.current;
    firstKey.current = rows.length ? observationKey(rows[0]) : undefined;
    if (!el || tab !== 'recent' || !previous || el.scrollTop <= ROW_HEIGHT / 2) return;
    const at = rows.findIndex((o) => observationKey(o) === previous);
    if (at > 0) el.scrollTop += at * ROW_HEIGHT;
  }, [rows[0], q]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setHeight(el.clientHeight || 300);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [tab]);

  const range = visibleRange(scrollTop, height, ROW_HEIGHT, rows.length);
  const show = (next: 'recent' | 'unmatched') => {
    setTab(next);
    setScrollTop(0);
  };
  return (
    <div class="live-feed">
      <div class="live-head">
        <span class="live-seg">
          <button class={`live-seg-b${tab === 'recent' ? ' live-on' : ''}`} onClick={() => show('recent')}>
            recent {formatCount(recent.length)}
          </button>
          <button class={`live-seg-b${tab === 'unmatched' ? ' live-on' : ''}`} onClick={() => show('unmatched')}>
            unmatched {formatCount(unmatched.length)}
          </button>
        </span>
        {tab === 'recent' ? (
          <input class="live-filter" type="text" placeholder="filter…" aria-label="filter the feed" value={query} onInput={(e) => setQuery((e.target as HTMLInputElement).value)} />
        ) : null}
        {paused ? <span class="live-dim">paused</span> : null}
      </div>
      {tab === 'recent' ? (
        <div key="recent" class="live-scroll" ref={box} role="list" onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}>
          {rows.length ? (
            <div class="live-spacer" style={{ height: `${range.height}px` }}>
              <div class="live-window" style={{ transform: `translateY(${range.offset}px)` }}>
                {rows.slice(range.start, range.end).map((o, i) => (
                  <ObservationRow key={`${observationKey(o)}#${range.start + i}`} o={o} />
                ))}
              </div>
            </div>
          ) : (
            <div class="live-empty">{recent.length ? 'nothing matches the filter' : 'no traffic received yet. Start your app with "lay live run -- <command>".'}</div>
          )}
        </div>
      ) : (
        <div key="unmatched" class="live-scroll" ref={box}>
          {unmatched.slice(0, UNMATCHED_CAP).map((u, i) => (
            <div key={i} class="live-unmatched">
              <div>
                <b>{formatCount(u.count)}×</b> {u.kind} {u.method ?? ''} {u.host ?? ''}
                {u.path ?? ''}
              </div>
              <div class="live-dim">
                {u.service}: {UNMATCHED_TEXT[u.reason] ?? u.reason} · {formatAgo(u.lastSeen, now)}
              </div>
              {u.candidates?.length ? <div class="live-dim">candidates: {u.candidates.join(', ')}</div> : null}
            </div>
          ))}
          {!unmatched.length ? <div class="live-empty">everything in this window was attributed.</div> : null}
          {unmatched.length > UNMATCHED_CAP ? <div class="live-empty">{unmatched.length - UNMATCHED_CAP} more groups not shown</div> : null}
        </div>
      )}
    </div>
  );
}
