/** Pure text formatting for live numbers. No clock: callers pass `now`. */
import type { LiveStats } from '../../../src/live/types';

const HOUR = 3_600_000;

/** 0..999 as is, then 1.2k / 15k / 1.2M. */
export function formatCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n < 1000) return String(Math.round(n));
  if (n < 999_500) return `${trim(n / 1000, n < 10_000 ? 1 : 0)}k`;
  return `${trim(n / 1_000_000, n < 10_000_000 ? 1 : 0)}M`;
}

function trim(v: number, decimals: number): string {
  return v.toFixed(decimals).replace(/\.0$/, '');
}

/**
 * "128/h", "3/d" or "4×". An average over the window. A handful of calls in a window shorter than an hour
 * is shown as a count: extrapolating 2 calls in 15 minutes to "8/h" would overstate what was seen.
 */
export function formatRate(count: number, windowMs: number): string {
  if (!(count > 0)) return '0×';
  if (!(windowMs > 0) || (windowMs < HOUR && count < 10)) return `${formatCount(count)}×`;
  const perHour = count / (windowMs / HOUR);
  if (perHour >= 1) return `${compactRate(perHour)}/h`;
  const perDay = perHour * 24;
  if (perDay >= 1) return `${compactRate(perDay)}/d`;
  return `${formatCount(count)}×`;
}

function compactRate(v: number): string {
  if (v >= 1000) return formatCount(v);
  return v < 10 ? trim(v, 1) : String(Math.round(v));
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '?';
  if (ms < 1) return '<1ms';
  if (ms < 999.5) return `${Math.round(ms)}ms`;
  if (ms < 59_950) return `${trim(ms / 1000, ms < 9950 ? 1 : 0)}s`;
  return `${trim(ms / 60_000, ms < 600_000 ? 1 : 0)}m`;
}

/** "12s ago", "3m ago", "2h ago", "5d ago". Clock skew (future) reads as "just now". */
export function formatAgo(ts: string | undefined, now: number): string {
  if (!ts) return '';
  const t = Date.parse(ts);
  if (!Number.isFinite(t) || !Number.isFinite(now)) return '';
  const s = Math.floor((now - t) / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
}

export function windowMs(window: { from: string; to: string } | undefined): number {
  if (!window) return 0;
  const ms = Date.parse(window.to) - Date.parse(window.from);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/** "1h" for an hour, "15m", "24h", "7d"; used in sentences about a window. */
export function formatSpan(ms: number): string {
  if (!(ms > 0)) return 'the window';
  if (ms % 86_400_000 === 0 && ms > 86_400_000) return `${ms / 86_400_000}d`;
  if (ms % HOUR === 0) return `${ms / HOUR}h`;
  if (ms < HOUR) return `${Math.max(1, Math.round(ms / 60_000))}m`;
  return `${trim(ms / HOUR, 1)}h`;
}

const two = (n: number) => String(n).padStart(2, '0');

/** "14:03:22" (local time) for feed rows. */
export function formatClock(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/** Sentences of lay have times as "2026-12-25T09:16:43.820Z": here they are those of this computer. */
export function localTimes(text: string): string {
  return text.replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, (ts) => {
    const d = new Date(ts);
    return Number.isNaN(d.getTime()) ? ts : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${formatClock(ts)}`;
  });
}

/** "128/h · 2 err · p95 340ms · 3m ago" (connections that are not calls read "3 conn"). */
export function statsLabel(
  stats: Pick<LiveStats, 'count' | 'errors' | 'connects' | 'p95Ms' | 'lastSeen'>,
  window: number,
  now: number,
): string {
  const parts: string[] = [];
  if (stats.count > 0) parts.push(formatRate(stats.count, window));
  else if ((stats.connects ?? 0) > 0) parts.push(`${formatCount(stats.connects!)} conn`);
  if (stats.errors > 0) parts.push(`${formatCount(stats.errors)} err`);
  if (stats.p95Ms !== undefined && stats.count > 0) parts.push(`p95 ${formatDuration(stats.p95Ms)}`);
  const ago = formatAgo(stats.lastSeen, now);
  if (ago) parts.push(ago);
  return parts.join(' · ');
}
