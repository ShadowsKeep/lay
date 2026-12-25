/** The calls that came in (newest first, only those in sight are drawn), and the traffic lay could not place on the map. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Observation, UnmatchedGroup, UnmatchedReason } from '../../../src/live/types';
import { CopyButton } from '../components/CopyButton';
import { FilterField } from '../frame/FilterField';
import { observationKey, statusTone } from './decorate';
import { formatAgo, formatClock, formatCount, formatDuration } from './format';
import { describeObservation, visibleRange } from './stream';
import './live.css';

/** Keep in step with .live-row in live.css. */
export const ROW_HEIGHT = 34;
const UNMATCHED_CAP = 200;
/** The quotes are for PowerShell, which takes a bare -- away. */
const BEGIN = 'lay live run "--" npm run dev';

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

/** `at`: its place in a list where it can be picked. */
export function ObservationRow({ o, at, on, pick }: { o: Observation; at?: string; on?: boolean; pick?: () => void }) {
  const what = describeObservation(o);
  const result = o.status ?? o.error ?? (o.ok ? '' : 'error');
  const tone = o.ok ? (o.status !== undefined ? statusTone(o.status) : 'ok') : 'err';
  const title = [o.ts, `${o.source.service} via ${o.source.collector}`, `${o.kind} ${what}`, o.error ?? '', o.traceId ? `trace ${o.traceId}` : ''];
  return (
    <div
      class={`live-row${o.ok ? '' : ' live-row-bad'}${pick ? ' live-clickable' : ''}${on ? ' on' : ''}`}
      id={at}
      role={pick ? 'option' : 'listitem'}
      aria-selected={pick ? !!on : undefined}
      title={title.filter(Boolean).join('\n')}
      onClick={pick}
    >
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
  /** The calls before it are out of the time window. */
  since?: string;
  /** Shows a call on the map. Answers why that cannot be done, or nothing. */
  onPick?: (o: Observation) => Promise<string>;
}

export function LiveFeed({ recent, unmatched = [], now, paused, since, onPick }: LiveFeedProps) {
  const [tab, setTab] = useState<'recent' | 'unmatched'>('recent');
  const [query, setQuery] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(300);
  const box = useRef<HTMLDivElement>(null);
  /** The call that was picked, by its key: others come in above it. */
  const [picked, setPicked] = useState('');
  const [why, setWhy] = useState('');
  const asked = useRef('');
  const from = Date.parse(since ?? '') || 0;
  const inTime = useMemo(() => recent.filter((o) => Date.parse(o.ts) >= from), [recent, from]);
  const q = query.trim().toLowerCase();
  const rows = q
    ? inTime.filter((o) => `${o.source.service} ${o.kind} ${describeObservation(o)} ${o.status ?? ''} ${o.error ?? ''}`.toLowerCase().includes(q))
    : inTime;

  const at = picked ? rows.findIndex((o) => observationKey(o) === picked) : -1;
  const go = (i: number) => {
    const o = rows[i];
    const el = box.current;
    if (!o || !onPick || !el) return;
    const key = observationKey(o);
    setPicked(key);
    setWhy('');
    asked.current = key;
    void onPick(o).then((text) => asked.current === key && setWhy(text));
    if (i * ROW_HEIGHT < el.scrollTop) el.scrollTop = i * ROW_HEIGHT;
    else if ((i + 1) * ROW_HEIGHT > el.scrollTop + el.clientHeight) el.scrollTop = (i + 1) * ROW_HEIGHT - el.clientHeight;
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.altKey || e.metaKey || !rows.length) return;
    const page = Math.max(1, Math.floor(height / ROW_HEIGHT) - 1);
    const steps: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1, PageDown: at + page, PageUp: at - page, Enter: at };
    if (!Object.hasOwn(steps, e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    go(Math.min(rows.length - 1, Math.max(0, steps[e.key])));
  };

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
  const choice = (id: 'recent' | 'unmatched', text: string) => (
    <button class={`live-seg-b${tab === id ? ' live-on' : ''}`} aria-pressed={tab === id} onClick={() => show(id)}>
      {text}
    </button>
  );
  return (
    <div class="live-feed">
      <div class="live-head">
        <span class="live-seg">
          {choice('recent', `Recent ${formatCount(inTime.length)}`)}
          {choice('unmatched', `Unmatched ${formatCount(unmatched.length)}`)}
        </span>
        {tab === 'recent' ? (
          <span class="live-filter page-filter">
            <FilterField label="Filter the calls" value={query} on={setQuery} />
          </span>
        ) : null}
        {paused ? <span class="live-dim">Paused</span> : null}
        <span class="live-why" role="status">
          {tab === 'recent' ? why : ''}
        </span>
      </div>
      {tab === 'recent' ? (
        <div
          key="recent"
          class="live-scroll"
          ref={box}
          role={rows.length ? 'listbox' : undefined}
          aria-label="Calls"
          aria-activedescendant={at >= range.start && at < range.end ? `live-call-${at}` : undefined}
          tabIndex={0}
          onKeyDown={onKeyDown}
          onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}
        >
          {rows.length ? (
            <div class="live-spacer" style={{ height: `${range.height}px` }}>
              <div class="live-window" style={{ transform: `translateY(${range.offset}px)` }}>
                {rows.slice(range.start, range.end).map((o, i) => (
                  <ObservationRow
                    key={`${observationKey(o)}#${range.start + i}`}
                    o={o}
                    at={`live-call-${range.start + i}`}
                    on={range.start + i === at}
                    pick={onPick && (() => go(range.start + i))}
                  />
                ))}
              </div>
            </div>
          ) : (
            <div class="live-empty">
              {inTime.length ? (
                'Nothing matches the filter.'
              ) : recent.length ? (
                'No calls in this time.'
              ) : (
                <>
                  <p>
                    No traffic received yet. Start your app with lay, such as: <code>{BEGIN}</code> <CopyButton text={BEGIN} />
                  </p>
                  <a class="text-link" href="https://github.com/ShadowsKeep/lay/blob/main/docs/LIVE.md" target="_blank" rel="noreferrer">
                    More ways to send traffic to lay
                  </a>
                </>
              )}
            </div>
          )}
        </div>
      ) : (
        <div key="unmatched" class="live-scroll" ref={box}>
          {unmatched.slice(0, UNMATCHED_CAP).map((u, i) => (
            <div key={i} class="live-unmatched">
              <div>
                <b>{formatCount(u.count)}×</b> {u.kind} {describeObservation(u.sample)}
              </div>
              <div class="live-dim">
                {u.service}: {UNMATCHED_TEXT[u.reason] ?? u.reason} · {formatAgo(u.lastSeen, now)}
              </div>
              {u.candidates?.length ? <div class="live-dim">It could be: {u.candidates.join(', ')}</div> : null}
            </div>
          ))}
          {!unmatched.length ? <div class="live-empty">Every call in this time has its place on the map.</div> : null}
          {unmatched.length > UNMATCHED_CAP ? <div class="live-empty">{unmatched.length - UNMATCHED_CAP} more groups are not shown</div> : null}
        </div>
      )}
    </div>
  );
}
