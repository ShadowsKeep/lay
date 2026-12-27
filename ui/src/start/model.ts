/** What the page without a folder shows: the folders opened before, the scan of one, and the kits. Pure (unit tested). */
import { agoText } from '../frame/status';
import type { Opening } from '../state';
import { fmtNum } from '../util';

/** As the app says it: `Status` in desktop/src-tauri/src/main.rs. */
export interface Status {
  state: 'idle' | 'scanning' | 'opening';
  project: Project | null;
  seconds: number;
  log: readonly string[];
  error: string | null;
}

export interface Project {
  folder: string;
  /** A settings file that is not in the folder itself. */
  config: string | null;
}

/** A folder opened before, with what its last scan said: `ProjectSummary` in src/projects.ts. */
export interface Known extends Project {
  missing?: boolean;
  scannedAt?: string;
  counts?: { nodes: number; links: number; errors: number; warnings: number };
  thumb?: { nodes: Array<{ x: number; y: number; app: boolean; bad: boolean }>; links: Array<[number, number]> };
}

export interface KitPack {
  name: string;
  /** 'code' can run anything; every other type is only rules. */
  type: string;
  sha256?: string;
  trusted?: boolean;
  active?: boolean;
  source?: string;
  definition?: unknown;
}

export interface Kit {
  name: string;
  version?: string;
  description?: string;
  packs: KitPack[];
  settings?: Record<string, unknown>;
}

/** A kit that comes with lay. `differs`: another version of it is installed. */
export interface LibraryKit extends Kit {
  state: 'not-added' | 'added' | 'differs';
}

const many = (n: number, one: string) => `${fmtNum(n)} ${one}${n === 1 ? '' : 's'}`;

// ------------------------------------------------------------------ opening a folder

export const STAGES = ['Finding files', 'Reading code', 'Finding connections', 'Building the map', 'Opening the map'] as const;
/** What lay prints when it is at each of them. The last one starts when lay is ready. */
const STAGE_LINES = [/discovering programs/, /building \d+ program|(built|read) \d+ of|programs built|typecheck/, /extracted facts|analysis done/, /scanned in|serving |system: /];

export function stageOf(log: readonly string[], phase: Opening['phase']): number {
  if (phase === 'opening') return STAGES.length - 1;
  return Math.max(0, ...STAGE_LINES.map((line, i) => (log.some((l) => line.test(l)) ? i : 0)));
}

export const HINTS: Record<Opening['phase'], string> = {
  scanning: 'A large folder can take many minutes. A settings file that limits what is scanned is much faster.',
  opening: 'lay is ready and is getting its page ready. A large project can take a minute or more.',
  failed: '',
};

export function openingOf(s: Status): Opening | null {
  const phase = s.state === 'idle' ? (s.error ? 'failed' : null) : s.state;
  return phase && { folder: s.project?.folder ?? '', phase, seconds: s.seconds, log: s.log, ...(s.error ? { error: s.error } : {}) };
}

// ------------------------------------------------------------------ folders opened before

export function scanCounts(p: Known): { tone: 'error' | 'warn' | 'ok'; state: string; size?: string } | undefined {
  if (p.missing) return { tone: 'warn', state: 'The folder is not there' };
  const c = p.counts;
  if (!c) return undefined;
  const size = `${many(c.nodes, 'part')}, ${many(c.links, 'link')}`;
  if (c.errors) return { tone: 'error', state: many(c.errors, 'error'), size };
  return c.warnings ? { tone: 'warn', state: many(c.warnings, 'warning'), size } : { tone: 'ok', state: 'No problems', size };
}

/** The text on hover. */
export function aboutScan(p: Known, now: number): string {
  const counts = scanCounts(p);
  const ago = p.scannedAt && agoText(Date.parse(p.scannedAt), now);
  return [p.folder, counts && [counts.size, counts.state].filter(Boolean).join('. '), ago && `Scanned ${ago}`, p.config && `Settings file: ${p.config}`].filter(Boolean).join('\n');
}

// ------------------------------------------------------------------ kits and packs

export function packState(p: KitPack): { text: string; on: boolean } {
  if (p.type !== 'code') return p.active === false ? { text: 'Rules only. Not loaded', on: false } : { text: 'Rules only. On', on: true };
  if (!p.trusted) return { text: 'Has code. It is off until you allow it', on: false };
  return p.active === false ? { text: 'Has code. Allowed, but not loaded', on: false } : { text: 'Has code. Allowed', on: true };
}

export interface SideRow {
  /** Of its page: `kit/…`, `library/…`, `built-in/…`. */
  id: string;
  name: string;
  version?: string;
  about?: string;
  action?: 'Add' | 'Update';
  /** Something in it has code that is not allowed. */
  off?: boolean;
}

export function sideGroups(kits: readonly Kit[], library: readonly LibraryKit[], builtin: readonly string[], query: string): Array<{ title: string; rows: SideRow[] }> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const newer = new Set(library.filter((k) => k.state === 'differs').map((k) => k.name));
  const row = (place: string, k: Kit, more: Partial<SideRow>): SideRow => ({ id: `${place}/${k.name}`, name: k.name, version: k.version, about: k.description, ...more });
  const groups: Array<{ title: string; rows: SideRow[] }> = [
    { title: 'Installed', rows: kits.map((k) => row('kit', k, { ...(newer.has(k.name) ? { action: 'Update' } : {}), ...(k.packs.some((p) => p.type === 'code' && !p.trusted) ? { off: true } : {}) })) },
    { title: 'Library', rows: library.filter((k) => k.state === 'not-added').map((k) => row('library', k, { action: 'Add' })) },
    { title: 'Built In', rows: builtin.map((name) => ({ id: `built-in/${name}`, name })) },
  ];
  return groups
    .map(({ title, rows }) => ({ title, rows: rows.filter((r) => words.every((w) => `${r.name} ${r.about ?? ''}`.toLowerCase().includes(w))).sort((a, b) => (a.name < b.name ? -1 : 1)) }))
    .filter((g) => g.rows.length);
}

/** What is in a kit that somebody is about to import: to be read before it. */
export function kitRows(kit: Kit): Array<{ title: string; text: string; open: boolean }> {
  const rows = kit.packs.map((p) => {
    const code = p.type === 'code';
    return { title: code ? `${p.name}: JavaScript code. It stays off until you allow it.` : `${p.name}: rules only`, text: p.source ?? JSON.stringify(p.definition, null, 2) ?? '', open: code };
  });
  const settings = kit.settings && Object.keys(kit.settings).length ? [{ title: 'Settings it changes', text: JSON.stringify(kit.settings, null, 2), open: true }] : [];
  return [...rows, ...settings];
}

// What shows as nothing, as a plain space or in another order is spelled out, as "lay kit show" does it: otherwise code
// could read differently from what runs, on the page where somebody decides to allow it.
const UNSEEN = /(?![\t\n ])[\p{Cc}\p{Cf}\p{Cs}\p{Zs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;
function spelled(c: string): string {
  const code = c.codePointAt(0)!;
  const hex = code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, '0')}`;
  return c === '\r' || c === '\u2028' || c === '\u2029' ? `${hex}\n` : hex;
}
export const printable = (text: string): string => text.replace(/\r\n/g, '\n').replace(UNSEEN, spelled);
