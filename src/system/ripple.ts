/**
 * The ripple of a function: what it changes (field by field), who else feels that, what it sends out and
 * what it relies on. Pure: a SystemModel in, facts out, shared by the workbench and any other reader.
 *
 * Everything here comes from links the packs emitted (`reads` / `writes` with the `detail` attribute,
 * `triggers`, `webhook`, `http`). Nothing is guessed: a field nobody names is not listed, a value the
 * code does not state is `valueUnknown`, and "nothing in the scanned code" is all that can be said about
 * who sets a field (it may be set in the CRM itself).
 */
import type { Evidence } from '../model/types.js';
import { compareStrings } from '../model/types.js';
import { type AccessDetail, type AccessOp, DETAIL_ATTR, detailOf } from './access-detail.js';
import { describeCron } from './crons.js';
import type { AttrValue, SystemModel, SystemNode } from './types.js';

export type How = 'wakes' | 'selects' | 'reads' | 'writes';
const HOW_ORDER: readonly How[] = ['wakes', 'selects', 'reads', 'writes'];
const OP_ORDER: readonly AccessOp[] = ['find', 'create', 'update', 'upsert', 'delete'];

/** Where in the code; the part of an Evidence that every source of facts here has. */
export type Site = Pick<Evidence, 'file' | 'line'>;

export interface Use {
  /** A function node id. */
  fn: string;
  how: How[];
}

export interface ChangeRow {
  object: string;
  objectId: string;
  /** Absent when the code writes the object without naming fields (a delete, an old scan). */
  field?: string;
  ops: AccessOp[];
  /** Values the code states, sorted. */
  values: string[];
  /** Some write of this field has a value that depends on the run. */
  valueUnknown: boolean;
  /** Comments found next to the code that writes it; never composed. */
  why: string[];
  /** The helpers each non-direct site went through, outermost first. */
  via: string[][];
  sites: Site[];
  others: Use[];
}

export interface RelyRow {
  object: string;
  objectId: string;
  field?: string;
  /** Other functions that write this field. Empty means "nothing in the scanned code". */
  setBy: string[];
  sites: Site[];
}

export interface SendRow {
  to: string;
  name: string;
  method?: string;
  /** Helpers the call went through; empty when the function calls it itself. */
  via: string[];
  site?: Site;
}

export interface WakeRow {
  kind: 'event' | 'cron' | 'route' | 'install';
  text: string;
  words?: string;
  onlyFields?: string[];
}

/** A write whose field list is incomplete: spread data or computed keys. */
export interface MoreFields {
  object: string;
  objectId: string;
  sites: Site[];
}

export interface Ripple {
  fn: SystemNode;
  app?: SystemNode;
  /** Any reads or writes link in the scan carries field detail. False for a scan made before this feature. */
  hasDetail: boolean;
  wake: WakeRow[];
  changes: ChangeRow[];
  moreFields: MoreFields[];
  sends: SendRow[];
  relies: RelyRow[];
  /** Calls the scan could not follow (a function passed in, an import it could not find, the depth cap). */
  notFollowed: string[];
}

interface Touch {
  fn: string;
  object: string;
  objectId: string;
  mode: 'read' | 'write';
  d?: AccessDetail;
  site?: Site;
}

interface Trigger {
  fn: string;
  events: string[];
  onlyFields: string[];
}

interface Index {
  nodes: Map<string, SystemNode>;
  touches: Touch[];
  byFn: Map<string, Touch[]>;
  triggers: Map<string, Trigger[]>;
  hasDetail: boolean;
}

const list = (v: AttrValue | undefined): string[] => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []);
const sortedUnique = (xs: Iterable<string>): string[] => Array.from(new Set(xs)).sort(compareStrings);
const siteKey = (s: Site): string => `${s.file}:${s.line}`;
const byOp = (a: AccessOp, b: AccessOp): number => OP_ORDER.indexOf(a) - OP_ORDER.indexOf(b);

const indexes = new WeakMap<SystemModel, Index>();

function indexOf(system: SystemModel): Index {
  const cached = indexes.get(system);
  if (cached) return cached;
  const nodes = new Map(system.nodes.map((n) => [n.id, n]));
  const index: Index = { nodes, touches: [], byFn: new Map(), triggers: new Map(), hasDetail: false };
  for (const l of system.links) {
    if (l.kind === 'reads' || l.kind === 'writes') {
      const details = detailOf(l.attrs);
      if (details.length) index.hasDetail = true;
      const from = nodes.get(l.from);
      const to = nodes.get(l.to);
      if (from?.kind !== 'function' || to?.kind !== 'object') continue;
      const entries: Array<AccessDetail | undefined> = details.length ? details : [undefined];
      for (const d of entries) {
        const site = d ? { file: d.file, line: d.line } : l.evidence[0] && { file: l.evidence[0].file, line: l.evidence[0].line };
        const touch: Touch = { fn: from.id, object: to.name, objectId: to.id, mode: l.kind === 'writes' ? 'write' : 'read', d, site };
        index.touches.push(touch);
        const mine = index.byFn.get(from.id);
        if (mine) mine.push(touch);
        else index.byFn.set(from.id, [touch]);
      }
    } else if (l.kind === 'triggers') {
      const from = nodes.get(l.from);
      if (from?.kind !== 'object' || nodes.get(l.to)?.kind !== 'function') continue;
      const trigger: Trigger = { fn: l.to, events: list(l.attrs?.event), onlyFields: list(l.attrs?.updatedFields) };
      const mine = index.triggers.get(from.id);
      if (mine) mine.push(trigger);
      else index.triggers.set(from.id, [trigger]);
    }
  }
  indexes.set(system, index);
  return index;
}

const WAKES: Record<AccessOp, readonly string[]> = {
  find: [],
  create: ['created'],
  update: ['updated'],
  upsert: ['created', 'updated', 'upserted'],
  delete: ['deleted', 'destroyed'],
};

const eventSuffix = (event: string): string => event.slice(event.indexOf('.') + 1);

/**
 * Does a write wake this trigger? The event suffix must match the operation. An update only wakes a
 * trigger that lists `updatedFields` when the written field is one of them; when the field is not known
 * the filtered trigger is not claimed.
 */
function wakes(trigger: Trigger, ops: Iterable<AccessOp>, field: string | undefined): boolean {
  for (const op of ops) {
    for (const event of trigger.events) {
      const suffix = eventSuffix(event);
      if (suffix !== '*' && !WAKES[op].includes(suffix)) continue;
      if (suffix === 'updated' && trigger.onlyFields.length && (field === undefined || !trigger.onlyFields.includes(field))) continue;
      return true;
    }
  }
  return false;
}

interface Acc {
  object: string;
  objectId: string;
  field?: string;
  ops: Set<AccessOp>;
  values: Set<string>;
  valueUnknown: boolean;
  why: string[];
  via: Map<string, string[]>;
  sites: Map<string, Site>;
}

function usesOf(index: Index, fnId: string, acc: Acc): Use[] {
  const how = new Map<string, Set<How>>();
  const add = (fn: string, h: How) => {
    const set = how.get(fn);
    if (set) set.add(h);
    else how.set(fn, new Set([h]));
  };
  for (const t of index.triggers.get(acc.objectId) ?? []) if (wakes(t, acc.ops, acc.field)) add(t.fn, 'wakes');
  if (acc.field !== undefined) {
    for (const t of index.touches) {
      if (t.fn === fnId || t.objectId !== acc.objectId || !t.d) continue;
      if (t.mode === 'read') {
        if (t.d.where?.includes(acc.field)) add(t.fn, 'selects');
        if (t.d.fields?.includes(acc.field)) add(t.fn, 'reads');
      } else if (t.d.fields?.includes(acc.field)) add(t.fn, 'writes');
    }
  }
  return Array.from(how.keys())
    .sort(compareStrings)
    .map((fn) => ({ fn, how: HOW_ORDER.filter((h) => how.get(fn)!.has(h)) }));
}

function changesOf(index: Index, fnId: string): { changes: ChangeRow[]; moreFields: MoreFields[] } {
  const accs = new Map<string, Acc>();
  const more = new Map<string, MoreFields>();
  for (const t of index.byFn.get(fnId) ?? []) {
    if (t.mode !== 'write') continue;
    const named = t.d?.fields ?? [];
    for (const field of named.length ? named : [undefined]) {
      const key = `${t.objectId}\u0000${field ?? ''}`;
      let acc = accs.get(key);
      if (!acc) accs.set(key, (acc = { object: t.object, objectId: t.objectId, field, ops: new Set(), values: new Set(), valueUnknown: false, why: [], via: new Map(), sites: new Map() }));
      if (t.d?.op) acc.ops.add(t.d.op);
      if (field !== undefined) {
        const stated = t.d?.set?.[field];
        if (stated !== undefined) acc.values.add(stated);
        else acc.valueUnknown = true;
      }
      if (t.d?.why && !acc.why.includes(t.d.why)) acc.why.push(t.d.why);
      if (t.d?.via?.length) acc.via.set(t.d.via.join('\u0000'), t.d.via);
      if (t.site) acc.sites.set(siteKey(t.site), t.site);
    }
    if (t.d?.dynamic) {
      let m = more.get(t.objectId);
      if (!m) more.set(t.objectId, (m = { object: t.object, objectId: t.objectId, sites: [] }));
      if (t.site && !m.sites.some((s) => siteKey(s) === siteKey(t.site!))) m.sites.push(t.site);
    }
  }
  const changes = Array.from(accs.values())
    .sort((a, b) => compareStrings(a.object, b.object) || compareStrings(a.field ?? '', b.field ?? ''))
    .map((acc): ChangeRow => ({
      object: acc.object,
      objectId: acc.objectId,
      field: acc.field,
      ops: Array.from(acc.ops).sort(byOp),
      values: sortedUnique(acc.values),
      valueUnknown: acc.valueUnknown,
      why: acc.why,
      via: Array.from(acc.via.values()),
      sites: Array.from(acc.sites.values()),
      others: usesOf(index, fnId, acc),
    }));
  return { changes, moreFields: Array.from(more.values()).sort((a, b) => compareStrings(a.object, b.object)) };
}

function reliesOf(index: Index, fnId: string): RelyRow[] {
  const rows = new Map<string, RelyRow>();
  for (const t of index.byFn.get(fnId) ?? []) {
    if (t.mode !== 'read') continue;
    const named = sortedUnique([...(t.d?.fields ?? []), ...(t.d?.where ?? [])]);
    for (const field of named.length ? named : [undefined]) {
      const key = `${t.objectId}\u0000${field ?? ''}`;
      let row = rows.get(key);
      if (!row) {
        const setBy = field === undefined ? [] : sortedUnique(index.touches.filter((o) => o.mode === 'write' && o.fn !== fnId && o.objectId === t.objectId && o.d?.fields?.includes(field)).map((o) => o.fn));
        rows.set(key, (row = { object: t.object, objectId: t.objectId, field, setBy, sites: [] }));
      }
      if (t.site && !row.sites.some((s) => siteKey(s) === siteKey(t.site!))) row.sites.push(t.site);
    }
  }
  return Array.from(rows.values()).sort((a, b) => compareStrings(a.object, b.object) || compareStrings(a.field ?? '', b.field ?? ''));
}

const WAKE_ORDER: readonly WakeRow['kind'][] = ['event', 'cron', 'route', 'install'];

function wakeOf(system: SystemModel, index: Index, fnId: string): WakeRow[] {
  const rows: WakeRow[] = [];
  for (const l of system.links) {
    if (l.to !== fnId) continue;
    const from = index.nodes.get(l.from);
    if (!from) continue;
    if (l.kind === 'webhook' && from.kind === 'endpoint') {
      rows.push({ kind: 'route', text: from.name });
    } else if (l.kind === 'triggers') {
      if (from.kind === 'object') {
        const onlyFields = list(l.attrs?.updatedFields);
        for (const event of list(l.attrs?.event)) rows.push({ kind: 'event', text: event, ...(onlyFields.length && eventSuffix(event) === 'updated' ? { onlyFields } : {}) });
      } else if (l.attrs?.schedule !== undefined) {
        for (const text of list(l.attrs.schedule)) {
          const words = describeCron(text);
          rows.push({ kind: 'cron', text, ...(words !== text ? { words } : {}) });
        }
      } else if (l.attrs?.on !== undefined) {
        rows.push({ kind: 'install', text: String(l.attrs.on) });
      }
    }
  }
  return rows.sort((a, b) => WAKE_ORDER.indexOf(a.kind) - WAKE_ORDER.indexOf(b.kind) || compareStrings(a.text, b.text));
}

function sendsOf(system: SystemModel, index: Index, fnId: string): SendRow[] {
  const rows: SendRow[] = [];
  for (const l of system.links) {
    if (l.kind !== 'http' || l.from !== fnId) continue;
    const to = index.nodes.get(l.to);
    if (to?.kind !== 'external' && to?.kind !== 'endpoint') continue;
    const method = l.attrs?.method;
    const first = l.evidence[0];
    rows.push({ to: to.id, name: to.name, ...(typeof method === 'string' ? { method } : {}), via: list(l.attrs?.through), ...(first ? { site: { file: first.file, line: first.line } } : {}) });
  }
  return rows.sort((a, b) => compareStrings(a.name, b.name) || compareStrings(a.method ?? '', b.method ?? ''));
}

export function rippleFor(system: SystemModel, functionId: string): Ripple | undefined {
  const index = indexOf(system);
  const fn = index.nodes.get(functionId);
  if (fn?.kind !== 'function') return undefined;
  const parent = fn.parent ? index.nodes.get(fn.parent) : undefined;
  const { changes, moreFields } = changesOf(index, fn.id);
  return {
    fn,
    ...(parent?.kind === 'app' ? { app: parent } : {}),
    hasDetail: index.hasDetail,
    wake: wakeOf(system, index, fn.id),
    changes,
    moreFields,
    sends: sendsOf(system, index, fn.id),
    relies: reliesOf(index, fn.id),
    notFollowed: sortedUnique(list(fn.attrs?.notFollowed)),
  };
}

/**
 * Functions matching a query, best first: the name starts with it, the name contains it, then the
 * function's app, or an object or field it reads or writes, contains it. Each group by name.
 */
export function findFunctions(system: SystemModel, query: string, limit = 20): SystemNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const index = indexOf(system);
  const ranked: Array<{ rank: number; node: SystemNode }> = [];
  for (const node of system.nodes) {
    if (node.kind !== 'function') continue;
    const name = node.name.toLowerCase();
    let rank = name.startsWith(q) ? 0 : name.includes(q) ? 1 : -1;
    if (rank < 0) {
      const app = node.parent ? index.nodes.get(node.parent) : undefined;
      const words = [app?.kind === 'app' ? app.name : ''];
      for (const t of index.byFn.get(node.id) ?? []) words.push(t.object, ...(t.d?.fields ?? []), ...(t.d?.where ?? []));
      if (words.some((w) => w.toLowerCase().includes(q))) rank = 2;
    }
    if (rank >= 0) ranked.push({ rank, node });
  }
  ranked.sort((a, b) => a.rank - b.rank || compareStrings(a.node.name, b.node.name) || compareStrings(a.node.id, b.node.id));
  return ranked.slice(0, Math.max(0, limit)).map((r) => r.node);
}

export interface FieldRow {
  field: string;
  /** Function node ids, sorted. */
  writes: string[];
  reads: string[];
  /** Functions that filter on the field. */
  selects: string[];
  /** Functions woken when the field is updated: update triggers that list it, and update triggers with no field filter. */
  wakes: string[];
}

export interface ObjectTable {
  object: SystemNode;
  /** Every field the scanned code names, sorted by name. Nothing here means nothing in the scanned code, not "unused". */
  fields: FieldRow[];
  /** Functions that touch the object without naming a field (a delete, a helper call, a scan without detail). */
  unnamed: { reads: string[]; writes: string[] };
}

/** One object seen from its fields: who writes, reads, filters on and is woken by each. */
export function objectTable(system: SystemModel, objectId: string): ObjectTable | undefined {
  const index = indexOf(system);
  const object = index.nodes.get(objectId);
  if (object?.kind !== 'object') return undefined;
  const rows = new Map<string, { writes: Set<string>; reads: Set<string>; selects: Set<string> }>();
  const row = (field: string) => {
    let r = rows.get(field);
    if (!r) rows.set(field, (r = { writes: new Set(), reads: new Set(), selects: new Set() }));
    return r;
  };
  const unnamed = { reads: new Set<string>(), writes: new Set<string>() };
  for (const t of index.touches) {
    if (t.objectId !== objectId) continue;
    const fields = t.d?.fields ?? [];
    const where = t.mode === 'read' ? (t.d?.where ?? []) : [];
    if (!fields.length && !where.length) {
      (t.mode === 'read' ? unnamed.reads : unnamed.writes).add(t.fn);
      continue;
    }
    for (const f of fields) row(f)[t.mode === 'read' ? 'reads' : 'writes'].add(t.fn);
    for (const f of where) row(f).selects.add(t.fn);
  }
  const triggers = index.triggers.get(objectId) ?? [];
  const fields = Array.from(rows.keys())
    .sort(compareStrings)
    .map((field): FieldRow => {
      const r = rows.get(field)!;
      return {
        field,
        writes: sortedUnique(r.writes),
        reads: sortedUnique(r.reads),
        selects: sortedUnique(r.selects),
        wakes: sortedUnique(triggers.filter((t) => wakes(t, ['update'], field)).map((t) => t.fn)),
      };
    });
  return { object, fields, unnamed: { reads: sortedUnique(unnamed.reads), writes: sortedUnique(unnamed.writes) } };
}
