/**
 * Cron list: every function a scheduler wakes, with its schedule in plain words and the objects it
 * touches. Pure: a SystemModel in, rows out (shared by the server side and the workbench).
 */
import type { Evidence } from '../model/types.js';
import { compareStrings } from '../model/types.js';
import type { SystemModel, SystemNode } from './types.js';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const int = (s: string, min: number, max: number): number | undefined => {
  if (!/^\d{1,2}$/.test(s)) return undefined;
  const n = Number(s);
  return n >= min && n <= max ? n : undefined;
};
const pad = (n: number): string => String(n).padStart(2, '0');

/** "Monday to Friday", "Sunday", "Monday and Wednesday"; undefined for anything else (steps, names). */
function days(field: string): string | undefined {
  const parts: string[] = [];
  for (const token of field.split(',')) {
    const range = /^(\d)-(\d)$/.exec(token);
    if (range) {
      const a = int(range[1], 0, 7);
      const b = int(range[2], 0, 7);
      if (a === undefined || b === undefined) return undefined;
      parts.push(`${DAYS[a % 7]} to ${DAYS[b % 7]}`);
      continue;
    }
    const one = int(token, 0, 7);
    if (one === undefined) return undefined;
    parts.push(DAYS[one % 7]);
  }
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
}

/** A five-field cron pattern in plain words; the pattern itself when it is not one of the shapes understood. */
export function describeCron(expr: string): string {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return expr;
  const [min, hour, dom, month, dow] = fields;
  if (month !== '*') return expr;

  if (hour === '*' && dom === '*' && dow === '*') {
    if (min === '*') return 'every minute';
    const every = /^\*\/(\d{1,2})$/.exec(min);
    if (every) {
      const n = int(every[1], 1, 59);
      if (n !== undefined) return n === 1 ? 'every minute' : `every ${n} minutes`;
    }
    const from = /^(\d{1,2})-59\/(\d{1,2})$/.exec(min);
    if (from) {
      const start = int(from[1], 0, 59);
      const n = int(from[2], 1, 59);
      if (start !== undefined && n !== undefined) return `every ${n} minutes, starting at minute ${start}`;
    }
    const at = int(min, 0, 59);
    return at !== undefined ? `every hour at minute ${at}` : expr;
  }

  const m = int(min, 0, 59);
  const h = int(hour, 0, 23);
  if (m === undefined || h === undefined) return expr;
  const time = `${pad(h)}:${pad(m)}`;
  if (dom === '*' && dow === '*') return `every day at ${time}`;
  if (dom === '*') {
    const named = days(dow);
    return named ? `every ${named} at ${time}` : expr;
  }
  const day = int(dom, 1, 31);
  return day !== undefined && dow === '*' ? `at ${time} on day ${day} of every month` : expr;
}

/** A part, to name and to go to. */
export interface CronPart {
  id: string;
  name: string;
}

export interface CronRow {
  functionId: string;
  name: string;
  app: string | undefined;
  appId?: string;
  /** The pattern as written in the code. */
  schedule: string;
  words: string;
  /** Objects, sorted by name. */
  reads: CronPart[];
  writes: CronPart[];
  /** The line that sets the schedule. */
  site?: Evidence;
}

const schedulesOf = (value: unknown): string[] => (typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

/** One row per function and schedule, sorted by app, name and schedule. */
export function cronRows(system: SystemModel): CronRow[] {
  const byId = new Map<string, SystemNode>(system.nodes.map((n) => [n.id, n]));
  const touched = (kind: 'reads' | 'writes', fn: string): CronPart[] => {
    const found = new Map<string, CronPart>();
    for (const l of system.links) {
      if (l.kind !== kind || l.from !== fn) continue;
      const target = byId.get(l.to);
      if (target?.kind === 'object') found.set(target.id, { id: target.id, name: target.name });
    }
    return [...found.values()].sort((a, b) => compareStrings(a.name, b.name) || compareStrings(a.id, b.id));
  };

  const rows: CronRow[] = [];
  for (const l of system.links) {
    if (l.kind !== 'triggers' || byId.get(l.from)?.kind !== 'scheduler') continue;
    const fn = byId.get(l.to);
    if (!fn) continue;
    const parent = fn.parent === undefined ? undefined : byId.get(fn.parent);
    const app = parent?.kind === 'app' ? parent : undefined;
    const reads = touched('reads', fn.id);
    const writes = touched('writes', fn.id);
    for (const schedule of schedulesOf(l.attrs?.schedule)) {
      rows.push({
        functionId: fn.id,
        name: fn.name,
        app: app?.name,
        ...(app ? { appId: app.id } : {}),
        schedule,
        words: describeCron(schedule),
        reads,
        writes,
        ...(l.evidence[0] ? { site: l.evidence[0] } : {}),
      });
    }
  }
  const key = (r: CronRow): string => `${r.app ?? ''}/${r.name}/${r.schedule}`;
  // "job-2" before "job-10"
  return rows.sort((a, b) => key(a).localeCompare(key(b), 'en', { numeric: true }) || compareStrings(key(a), key(b)));
}
