/**
 * Pure helpers shared by every pane: kind tables, glyphs, labels, formatting, editor links.
 * UI-local copies of the kind lists (src/model/types.ts is imported type-only).
 */
import type { AggregateNode, EXTERNALS_GROUP_ID } from '../../src/model/api';
import type { EntityKind, RelationKind, StructureKind, SymbolKind } from '../../src/model/types';

/** UI copy of api.ts EXTERNALS_GROUP_ID (typed against it, so the two cannot drift). */
export const EXTERNALS_GROUP: typeof EXTERNALS_GROUP_ID = 'group:externals';

/**
 * Synthetic aggregate nodes (the externals group) are not entities: never selectable or
 * expandable. Uses the server's `synthetic` flag; the exact contract id is a fallback for
 * servers that predate the flag.
 */
export function isSyntheticNode(n: Pick<AggregateNode, 'id' | 'synthetic'> | null | undefined): boolean {
  if (!n) return false;
  return n.synthetic === true || n.id === EXTERNALS_GROUP;
}

/** Total order used for every sort of strings (locale-independent, same as src/model compareStrings). */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export const RELATION_KINDS: readonly RelationKind[] = [
  'imports',
  'exports',
  'calls',
  'references',
  'renders',
  'extends',
  'implements',
];

/** Default kinds lifted by the Map (matches AggregateRequest default: everything but exports). */
/** The most parts the Map draws at once at first; "show more" raises it by MAP_LIMIT_STEP, "show all" removes it. */
export const DEFAULT_MAP_LIMIT = 250;
export const MAP_LIMIT_STEP = 250;

export const DEFAULT_MAP_KINDS: readonly RelationKind[] = [
  'imports',
  'calls',
  'references',
  'renders',
  'extends',
  'implements',
];

export const DEFAULT_FLOW_KINDS: readonly RelationKind[] = ['calls', 'renders'];

export const STRUCTURE_KINDS: readonly StructureKind[] = ['project', 'package', 'chunk', 'file'];
export const SYMBOL_KINDS: readonly SymbolKind[] = [
  'component',
  'hook',
  'function',
  'class',
  'method',
  'interface',
  'type',
  'enum',
  'variable',
];
export const ENTITY_KINDS: readonly EntityKind[] = [...STRUCTURE_KINDS, ...SYMBOL_KINDS, 'external'];

export const KIND_GLYPH: Record<EntityKind, string> = {
  project: 'prj',
  package: 'pkg',
  chunk: 'dir',
  file: 'file',
  component: 'cmp',
  hook: 'hk',
  function: 'fn',
  class: 'cls',
  method: 'mth',
  interface: 'if',
  type: 'ty',
  enum: 'en',
  variable: 'var',
  external: 'ext',
};

export function kindGlyph(kind: string): string {
  return (KIND_GLYPH as Record<string, string>)[kind] ?? kind.slice(0, 4);
}

export function isSymbolKind(kind: string): boolean {
  return (SYMBOL_KINDS as readonly string[]).includes(kind);
}

export function isStructureKind(kind: string): boolean {
  return (STRUCTURE_KINDS as readonly string[]).includes(kind);
}

/** 'structure' | 'symbol' | 'external' family, used for badge styling. */
export function kindFamily(kind: string): 'structure' | 'symbol' | 'external' {
  if (kind === 'external') return 'external';
  return isStructureKind(kind) ? 'structure' : 'symbol';
}

export const RELATION_LABEL_OUT: Record<RelationKind, string> = {
  imports: 'imports',
  exports: 'exports',
  calls: 'calls',
  references: 'references',
  renders: 'renders',
  extends: 'extends',
  implements: 'implements',
};

export const RELATION_LABEL_IN: Record<RelationKind, string> = {
  imports: 'imported by',
  exports: 'exported by',
  calls: 'called by',
  references: 'referenced by',
  renders: 'rendered by',
  extends: 'extended by',
  implements: 'implemented by',
};

export function relationLabel(kind: RelationKind, direction: 'out' | 'in'): string {
  const table = direction === 'out' ? RELATION_LABEL_OUT : RELATION_LABEL_IN;
  return table[kind] ?? kind;
}

export function isRelationKind(s: string): s is RelationKind {
  return (RELATION_KINDS as readonly string[]).includes(s);
}

/** Sum of symbol-kind counts in a counts record (meta.counts has no aggregate "symbols" key). */
export function countSymbols(counts: Partial<Record<string, number>> | undefined): number {
  if (!counts) return 0;
  let n = 0;
  for (const k of SYMBOL_KINDS) n += counts[k] ?? 0;
  return n;
}

/** 12345 -> "12,345" (locale-independent). */
export function fmtNum(n: number | undefined | null): string {
  if (n === undefined || n === null || !Number.isFinite(n)) return '–';
  const neg = n < 0;
  const s = String(Math.round(Math.abs(n)));
  const out = s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return neg ? `-${out}` : out;
}

/** Compact count: 980, 1.2k, 34k, 1.1M. */
export function fmtCompact(n: number | undefined | null): string {
  if (n === undefined || n === null || !Number.isFinite(n)) return '–';
  const a = Math.abs(n);
  if (a < 1000) return String(Math.round(n));
  if (a < 10000) return `${(n / 1000).toFixed(1)}k`;
  if (a < 1e6) return `${Math.round(n / 1000)}k`;
  return `${(n / 1e6).toFixed(1)}M`;
}

/** Join the model root and a relative POSIX file path into an absolute forward-slash path. */
export function joinRoot(root: string, file: string): string {
  const r = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const f = file.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!r) return f;
  return `${r}/${f}`;
}

/**
 * vscode://file/<absPath>:<line>:<col>
 * - backslashes -> forward slashes
 * - leading slashes stripped (POSIX "/home/x" -> "vscode://file/home/x", not "file//home")
 * - encodeURI (spaces -> %20), plus '#' and '?' which encodeURI leaves alone
 */
export function vscodeLink(absPath: string, line?: number, col?: number): string {
  const p = absPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const enc = encodeURI(p).replace(/#/g, '%23').replace(/\?/g, '%3F');
  let suffix = '';
  if (line && line > 0) {
    suffix = `:${line}`;
    if (col && col > 0) suffix += `:${col}`;
  }
  return `vscode://file/${enc}${suffix}`;
}

/** Directory prefix covered by a structure entity id, or the file path for file/sym ids. */
export function pathScopeOfId(id: string): { file?: string; dir?: string } | null {
  if (id.startsWith('file:')) return { file: id.slice(5) };
  if (id.startsWith('sym:')) {
    const rest = id.slice(4);
    const hash = rest.indexOf('#');
    return { file: hash >= 0 ? rest.slice(0, hash) : rest };
  }
  if (id.startsWith('chunk:')) return { dir: id.slice(6) };
  if (id.startsWith('package:')) return { dir: id.slice(8) };
  if (id.startsWith('project:')) return { dir: '' };
  return null;
}

/**
 * True if an entity (by id) covers any of the changed files:
 * files/symbols by exact path, chunks/packages by directory prefix, the project always.
 */
export function idTouchesFiles(id: string, changedFiles: readonly string[]): boolean {
  if (!changedFiles.length) return false;
  const scope = pathScopeOfId(id);
  if (!scope) return false;
  if (scope.file !== undefined) return changedFiles.includes(scope.file);
  const dir = scope.dir ?? '';
  if (dir === '' || dir === '.') return true;
  const prefix = dir.endsWith('/') ? dir : `${dir}/`;
  return changedFiles.some((f) => f.startsWith(prefix));
}

/** Basename of a POSIX path. */
export function baseName(p: string): string {
  const i = p.lastIndexOf('/');
  return i >= 0 ? p.slice(i + 1) : p;
}

/** Dominant relation kind of a per-kind count record (ties broken by RELATION_KINDS order). */
export function dominantKind(kinds: Partial<Record<RelationKind, number>>): RelationKind | undefined {
  let best: RelationKind | undefined;
  let bestN = 0;
  for (const k of RELATION_KINDS) {
    const n = kinds[k] ?? 0;
    if (n > bestN) {
      best = k;
      bestN = n;
    }
  }
  return best;
}

/** "imports 3 · calls 5" in RELATION_KINDS order. */
export function kindsSummary(kinds: Partial<Record<RelationKind, number>>): string {
  const parts: string[] = [];
  for (const k of RELATION_KINDS) {
    const n = kinds[k];
    if (n) parts.push(`${k} ${n}`);
  }
  return parts.join(' · ');
}

/**
 * Parse a relation id `${kind}|${from}|${to}`. Entity ids may in theory contain '|';
 * when `known` ids are given, prefer the split whose both ends are known.
 */
export function parseRelationId(
  id: string,
  known?: ReadonlySet<string>,
): { kind: string; from: string; to: string } | null {
  const first = id.indexOf('|');
  if (first < 0) return null;
  const kind = id.slice(0, first);
  const rest = id.slice(first + 1);
  const splits: number[] = [];
  for (let i = rest.indexOf('|'); i >= 0; i = rest.indexOf('|', i + 1)) splits.push(i);
  if (!splits.length) return null;
  if (known && splits.length > 1) {
    for (const i of splits) {
      const from = rest.slice(0, i);
      const to = rest.slice(i + 1);
      if (known.has(from) && known.has(to)) return { kind, from, to };
    }
  }
  const i = splits[0];
  return { kind, from: rest.slice(0, i), to: rest.slice(i + 1) };
}

/** Edge stroke width ~ log(weight): weight 1 -> 1px, grows with log2, capped. */
export function edgeStrokeWidth(weight: number): number {
  const w = Math.max(1, weight || 1);
  return Math.min(5.5, 1 + Math.log2(w) * 0.75);
}

/** Truncate a label to max chars with an ellipsis. */
export function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  if (max <= 1) return '…';
  return `${s.slice(0, max - 1)}…`;
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}
