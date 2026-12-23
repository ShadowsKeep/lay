/**
 * The ripple of a function or route: what it changes (field by field), who else feels that, what it sends out and
 * what it relies on. Pure: a SystemModel in, facts out, shared by the workbench and any other reader.
 *
 * Everything here comes from links the packs emitted (`reads` / `writes` with the `detail` attribute,
 * `triggers`, `webhook`, `http`). Nothing is guessed: a field nobody names is not listed, a value the
 * code does not state is `valueUnknown`, and "nothing in the scanned code" is all that can be said about
 * who sets a field (it may be set in the CRM itself). A link the user's own map declares but the code
 * lacks (status "missing") is never a fact.
 */
import type { Evidence } from '../model/types.js';
import { compareStrings } from '../model/types.js';
import { type AccessDetail, type AccessOp, DETAIL_ATTR, detailOf } from './access-detail.js';
import { describeCron } from './crons.js';
import type { AttrValue, SystemLink, SystemModel, SystemNode } from './types.js';

export type How = 'wakes' | 'may wake' | 'selects' | 'reads' | 'writes';
const HOW_ORDER: readonly How[] = ['wakes', 'may wake', 'selects', 'reads', 'writes'];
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
  /** Other functions that write this field (the record, when no field is named). Empty means "nothing in the scanned code". */
  setBy: string[];
  /** Writers of the record whose fields are not known, so they may set this field too. */
  alsoWrittenBy?: string[];
  sites: Site[];
}

export interface SendRow {
  to: string;
  name: string;
  method?: string;
  /** Helpers the call went through; empty when the function calls it itself. */
  via: string[];
  /** Where the code makes this call. */
  sites: Site[];
}

export interface WakeRow {
  /** sent: a job or event sent by another subject; call: a caller of a route. */
  kind: 'event' | 'cron' | 'route' | 'install' | 'sent' | 'call';
  text: string;
  words?: string;
  onlyFields?: string[];
  /** The node that calls or sends, or the route that leads here (sent, call and route only). */
  from?: string;
  /** Where the code says so. */
  sites?: Site[];
}

/** Uses of a changed record that cannot be matched field by field. */
export interface SameRecord {
  object: string;
  objectId: string;
  uses: Use[];
}

export type SetOffHow = 'queues job' | 'sends mail' | 'sends notification' | 'runs command' | 'calls listener' | 'broadcasts' | 'sets off' | 'handled by' | 'saving wakes';

/** A function this one starts, one step deep. */
export interface SetOff {
  fn: string;
  how: SetOffHow;
  /** Records it writes. */
  changes: Array<{ object: string; objectId: string }>;
  /** Outside services it calls, by name. */
  sends: string[];
  /** It starts further functions itself. */
  more: boolean;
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
  sameRecord: SameRecord[];
  setsOff: SetOff[];
  /** Screens or components it renders (a route that returns a page). */
  shows: Array<{ to: string; name: string; sites: Site[] }>;
  /** Object ids it reads or changes through code whose fields and comments the scan does not read. */
  undetailed: string[];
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
  byObject: Map<string, Touch[]>;
  triggers: Map<string, Trigger[]>;
  /** Links by their start and end node, planned-only links left out. */
  out: Map<string, SystemLink[]>;
  into: Map<string, SystemLink[]>;
  hasDetail: boolean;
}

/** Functions and routes: the things with a page of their own. */
const isSubject = (n: SystemNode | undefined): n is SystemNode => n?.kind === 'function' || n?.kind === 'endpoint';

/** Declared in the user's map but not found in the code. */
const planned = (l: SystemLink): boolean => l.attrs?.status === 'missing';

const list = (v: AttrValue | undefined): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v : []);
const sortedUnique = (values: Iterable<string>): string[] => Array.from(new Set(values)).sort(compareStrings);
const siteKey = (s: Site): string => `${s.file}:${s.line}`;
const byOp = (a: AccessOp, b: AccessOp): number => OP_ORDER.indexOf(a) - OP_ORDER.indexOf(b);

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const mine = map.get(key);
  if (mine) mine.push(value);
  else map.set(key, [value]);
}

const indexes = new WeakMap<SystemModel, Index>();

function indexOf(system: SystemModel): Index {
  const cached = indexes.get(system);
  if (cached) return cached;
  const nodes = new Map(system.nodes.map((n) => [n.id, n]));
  const index: Index = { nodes, touches: [], byFn: new Map(), byObject: new Map(), triggers: new Map(), out: new Map(), into: new Map(), hasDetail: false };
  for (const l of system.links) {
    const details = l.kind === 'reads' || l.kind === 'writes' ? detailOf(l.attrs) : [];
    if (details.length) index.hasDetail = true;
    if (planned(l)) continue;
    push(index.out, l.from, l);
    push(index.into, l.to, l);
    const from = nodes.get(l.from);
    const to = nodes.get(l.to);
    if (l.kind === 'reads' || l.kind === 'writes') {
      if (!isSubject(from) || to?.kind !== 'object') continue;
      // without detail every evidence line is a site of its own
      const entries: Array<{ d?: AccessDetail; site?: Site }> = details.length
        ? details.map((d) => ({ d, site: { file: d.file, line: d.line } }))
        : l.evidence.length
          ? l.evidence.map((e) => ({ site: { file: e.file, line: e.line } }))
          : [{}];
      for (const entry of entries) {
        const touch: Touch = { fn: from.id, object: to.name, objectId: to.id, mode: l.kind === 'writes' ? 'write' : 'read', ...entry };
        index.touches.push(touch);
        push(index.byFn, from.id, touch);
        push(index.byObject, to.id, touch);
      }
    } else if (l.kind === 'triggers' && from?.kind === 'object' && to?.kind === 'function') {
      push(index.triggers, from.id, { fn: l.to, events: list(l.attrs?.event), onlyFields: list(l.attrs?.updatedFields) });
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

/** Collects how each other subject uses something. */
function uses() {
  const how = new Map<string, Set<How>>();
  return {
    add(fn: string, h: How) {
      const set = how.get(fn);
      if (set) set.add(h);
      else how.set(fn, new Set([h]));
    },
    rows(): Use[] {
      return Array.from(how.keys())
        .sort(compareStrings)
        .map((fn) => ({ fn, how: HOW_ORDER.filter((h) => how.get(fn)!.has(h)) }));
    },
  };
}

/** A write or read whose fields cannot all be named. A filter alone does not say which fields a read takes. */
const unmatched = (t: Touch): boolean => !t.d || t.d.dynamic === true || !t.d.fields?.length;

function usesOf(index: Index, fnId: string, acc: Acc): Use[] {
  const { add, rows } = uses();
  for (const t of index.triggers.get(acc.objectId) ?? []) if (wakes(t, acc.ops, acc.field)) add(t.fn, 'wakes');
  if (acc.field !== undefined) {
    for (const t of index.byObject.get(acc.objectId) ?? []) {
      if (t.fn === fnId || !t.d) continue;
      if (t.mode === 'read') {
        if (t.d.where?.includes(acc.field)) add(t.fn, 'selects');
        if (t.d.fields?.includes(acc.field)) add(t.fn, 'reads');
      } else if (t.d.fields?.includes(acc.field)) add(t.fn, 'writes');
    }
  }
  return rows();
}

/**
 * For each changed record, the uses that field matching cannot reach: this write or the other's use names
 * no field, or spreads data. A filtered update trigger that cannot be decided "may wake".
 */
function sameRecordOf(index: Index, fnId: string, changes: ChangeRow[]): SameRecord[] {
  const records = new Map<string, { object: string; listed: Map<string, Set<How>>; ops: Set<AccessOp> }>();
  for (const c of changes) {
    let r = records.get(c.objectId);
    if (!r) records.set(c.objectId, (r = { object: c.object, listed: new Map(), ops: new Set() }));
    for (const u of c.others) r.listed.set(u.fn, new Set([...(r.listed.get(u.fn) ?? []), ...u.how]));
    for (const op of c.ops) r.ops.add(op);
  }
  const out: SameRecord[] = [];
  for (const [objectId, record] of records) {
    const { add, rows } = uses();
    const open = (index.byFn.get(fnId) ?? []).some((t) => t.objectId === objectId && t.mode === 'write' && unmatched(t));
    for (const t of index.byObject.get(objectId) ?? []) {
      if (t.fn === fnId || !(open || unmatched(t))) continue;
      // a function already listed is repeated only for what its field matches did not say
      const said = record.listed.get(t.fn);
      if (t.mode === 'write' ? said?.has('writes') : said?.has('reads') || said?.has('selects')) continue;
      add(t.fn, t.mode === 'write' ? 'writes' : 'reads');
    }
    if (open) {
      const updates = !record.ops.size || record.ops.has('update') || record.ops.has('upsert');
      for (const trigger of index.triggers.get(objectId) ?? []) {
        if (record.listed.get(trigger.fn)?.has('wakes')) continue;
        // no operation read at all: any trigger on the record may run
        if (!record.ops.size || (updates && trigger.onlyFields.length && trigger.events.some((e) => eventSuffix(e) === 'updated'))) add(trigger.fn, 'may wake');
      }
    }
    const found = rows();
    if (found.length) out.push({ object: record.object, objectId, uses: found });
  }
  return out.sort((a, b) => compareStrings(a.object, b.object) || compareStrings(a.objectId, b.objectId));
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
        const writers = (index.byObject.get(t.objectId) ?? []).filter((o) => o.mode === 'write' && o.fn !== fnId);
        const setBy = sortedUnique(writers.filter((o) => field === undefined || o.d?.fields?.includes(field)).map((o) => o.fn));
        const also = field === undefined ? [] : sortedUnique(writers.filter((o) => unmatched(o) && o.d?.op !== 'delete' && !setBy.includes(o.fn)).map((o) => o.fn));
        rows.set(key, (row = { object: t.object, objectId: t.objectId, field, setBy, ...(also.length ? { alsoWrittenBy: also } : {}), sites: [] }));
      }
      if (t.site && !row.sites.some((s) => siteKey(s) === siteKey(t.site!))) row.sites.push(t.site);
    }
  }
  return Array.from(rows.values()).sort((a, b) => compareStrings(a.object, b.object) || compareStrings(a.field ?? '', b.field ?? ''));
}

/** The evidence lines of these links, each once. */
const sitesOf = (links: readonly SystemLink[]): Site[] => [...new Map(links.flatMap((l) => l.evidence.map((e) => [siteKey(e), { file: e.file, line: e.line }] as const))).values()];

const WAKE_ORDER: readonly WakeRow['kind'][] = ['event', 'cron', 'route', 'install', 'sent', 'call'];

function wakeOf(index: Index, fn: SystemNode): WakeRow[] {
  const rows: WakeRow[] = [];
  const at = (l: SystemLink): { sites?: Site[] } => (l.evidence.length ? { sites: sitesOf([l]) } : {});
  const callers: Array<{ node: SystemNode; link: SystemLink }> = [];
  const senders = new Set<string>();
  for (const l of index.into.get(fn.id) ?? []) {
    const from = index.nodes.get(l.from);
    if (!from || from.id === fn.id) continue;
    if (l.kind === 'webhook') {
      if (from.kind === 'endpoint') rows.push({ kind: 'route', text: from.name, from: from.id, ...at(l) });
      else if (fn.kind === 'endpoint') callers.push({ node: from, link: l });
    } else if (l.kind === 'triggers') {
      if (from.kind === 'object') {
        const onlyFields = list(l.attrs?.updatedFields);
        for (const event of list(l.attrs?.event)) rows.push({ kind: 'event', text: event, ...(onlyFields.length && eventSuffix(event) === 'updated' ? { onlyFields } : {}), ...at(l) });
      } else if (l.attrs?.schedule !== undefined) {
        for (const text of list(l.attrs.schedule)) {
          const words = describeCron(text);
          rows.push({ kind: 'cron', text, ...(words !== text ? { words } : {}), ...at(l) });
        }
      } else if (l.attrs?.on !== undefined) {
        rows.push({ kind: 'install', text: String(l.attrs.on), ...at(l) });
      } else if (from.kind === 'scheduler') {
        rows.push({ kind: 'cron', text: 'a schedule decided at run time', ...at(l) });
      }
    } else if ((l.kind === 'http' || l.kind === 'navigates') && fn.kind === 'endpoint') {
      callers.push({ node: from, link: l });
    } else if (l.kind === 'emits' && !senders.has(from.id)) {
      senders.add(from.id);
      rows.push({ kind: 'sent', text: from.name, from: from.id, ...at(l) });
    }
  }
  // a call site is credited to the app and to the code that makes it: the app is not a second caller
  const lines = (l: SystemLink) => l.evidence.map((e) => `${e.file}:${e.line}`);
  const named = new Set(callers.filter((c) => c.node.kind !== 'app').flatMap((c) => lines(c.link)));
  const seen = new Set<string>();
  for (const c of callers) {
    if (seen.has(c.node.id) || (c.node.kind === 'app' && lines(c.link).every((s) => named.has(s)))) continue;
    seen.add(c.node.id);
    rows.push({ kind: 'call', text: c.node.name, from: c.node.id, ...at(c.link) });
  }
  return rows.sort((a, b) => WAKE_ORDER.indexOf(a.kind) - WAKE_ORDER.indexOf(b.kind) || compareStrings(a.text, b.text));
}

function sendsOf(index: Index, fnId: string): SendRow[] {
  const rows: SendRow[] = [];
  for (const l of index.out.get(fnId) ?? []) {
    if (l.kind !== 'http') continue;
    const to = index.nodes.get(l.to);
    if (to?.kind !== 'external' && to?.kind !== 'endpoint') continue;
    const method = l.attrs?.method;
    rows.push({ to: to.id, name: to.name, ...(typeof method === 'string' ? { method } : {}), via: list(l.attrs?.through), sites: sitesOf([l]) });
  }
  return rows.sort((a, b) => compareStrings(a.name, b.name) || compareStrings(a.method ?? '', b.method ?? ''));
}

const HOW_BY_ROLE: Record<string, SetOffHow> = { job: 'queues job', mail: 'sends mail', notification: 'sends notification', command: 'runs command', listener: 'calls listener', event: 'broadcasts' };

/** The functions this subject starts itself: what it sends (`emits`) and, for a route, its handler. */
function startsOf(index: Index, fnId: string): Array<{ fn: SystemNode; how: SetOffHow }> {
  const out: Array<{ fn: SystemNode; how: SetOffHow }> = [];
  for (const l of index.out.get(fnId) ?? []) {
    if (l.kind !== 'emits' && l.kind !== 'webhook') continue;
    const to = index.nodes.get(l.to);
    if (to?.kind !== 'function') continue;
    const role = typeof to.attrs?.role === 'string' ? to.attrs.role : '';
    out.push({ fn: to, how: l.kind === 'webhook' ? 'handled by' : (HOW_BY_ROLE[role] ?? 'sets off') });
  }
  return out;
}

function setsOffOf(index: Index, fnId: string, changes: ChangeRow[]): SetOff[] {
  const found = new Map<string, { fn: SystemNode; how: SetOffHow }>();
  for (const s of startsOf(index, fnId)) if (!found.has(s.fn.id)) found.set(s.fn.id, s);
  for (const c of changes) {
    for (const u of c.others) {
      const fn = index.nodes.get(u.fn);
      if (fn && u.how.includes('wakes') && u.fn !== fnId && !found.has(u.fn)) found.set(u.fn, { fn, how: 'saving wakes' });
    }
  }
  return Array.from(found.values())
    .sort((a, b) => compareStrings(a.fn.id, b.fn.id))
    .map(({ fn, how }): SetOff => {
      // a broadcast event's effects are not read, so nothing is claimed about them
      if (how === 'broadcasts') return { fn: fn.id, how, changes: [], sends: [], more: false };
      const written = new Map<string, string>();
      let wakesMore = false;
      for (const t of index.byFn.get(fn.id) ?? []) {
        if (t.mode !== 'write') continue;
        written.set(t.objectId, t.object);
        const ops = t.d?.op ? [t.d.op] : [];
        const fields: Array<string | undefined> = t.d?.fields?.length ? t.d.fields : [undefined];
        wakesMore ||= (index.triggers.get(t.objectId) ?? []).some((g) => g.fn !== fn.id && fields.some((f) => wakes(g, ops, f)));
      }
      return {
        fn: fn.id,
        how,
        changes: Array.from(written, ([objectId, object]) => ({ object, objectId })).sort((a, b) => compareStrings(a.object, b.object)),
        sends: sortedUnique(sendsOf(index, fn.id).map((r) => r.name)),
        more: wakesMore || startsOf(index, fn.id).some((s) => s.fn.id !== fn.id),
      };
    });
}

function showsOf(index: Index, fnId: string): Ripple['shows'] {
  const rows = new Map<string, { name: string; links: SystemLink[] }>();
  for (const l of index.out.get(fnId) ?? []) {
    const to = l.kind === 'renders' ? index.nodes.get(l.to) : undefined;
    if (!to) continue;
    const row = rows.get(to.id);
    if (row) row.links.push(l);
    else rows.set(to.id, { name: to.name, links: [l] });
  }
  return Array.from(rows, ([to, r]) => ({ to, name: r.name, sites: sitesOf(r.links) })).sort((a, b) => compareStrings(a.name, b.name));
}

export function rippleFor(system: SystemModel, functionId: string): Ripple | undefined {
  const index = indexOf(system);
  const fn = index.nodes.get(functionId);
  if (!isSubject(fn)) return undefined;
  const parent = fn.parent ? index.nodes.get(fn.parent) : undefined;
  const { changes, moreFields } = changesOf(index, fn.id);
  return {
    fn,
    ...(parent?.kind === 'app' ? { app: parent } : {}),
    hasDetail: index.hasDetail,
    wake: wakeOf(index, fn),
    changes,
    moreFields,
    sameRecord: sameRecordOf(index, fn.id, changes),
    setsOff: setsOffOf(index, fn.id, changes),
    shows: showsOf(index, fn.id),
    undetailed: sortedUnique((index.byFn.get(fn.id) ?? []).filter((t) => !t.d).map((t) => t.objectId)),
    sends: sendsOf(index, fn.id),
    relies: reliesOf(index, fn.id),
    notFollowed: sortedUnique(list(fn.attrs?.notFollowed)),
  };
}

/** A route with nothing to show (no data, nothing started, sent or rendered) gets no page. */
function shows(index: Index, n: SystemNode): boolean {
  if (n.kind === 'function') return true;
  if (n.kind !== 'endpoint') return false;
  if (index.byFn.has(n.id)) return true;
  return (index.out.get(n.id) ?? []).some((l) => {
    const to = index.nodes.get(l.to);
    return l.kind === 'http' || l.kind === 'renders' || ((l.kind === 'emits' || l.kind === 'webhook') && to?.kind === 'function');
  });
}

/** Every function, and every route with something to show. */
export function subjects(system: SystemModel): SystemNode[] {
  const index = indexOf(system);
  return system.nodes.filter((n) => shows(index, n));
}

/** A route is named "METHOD /path"; its path alone should match from the start too. */
const startsWithQuery = (node: SystemNode, q: string): boolean => {
  const name = node.name.toLowerCase();
  return name.startsWith(q) || (node.kind === 'endpoint' && name.slice(name.indexOf(' ') + 1).startsWith(q));
};

/**
 * Functions and routes matching a query, best first: the name (or route path) starts with it, the name
 * contains it, then the app, or an object or field it reads or writes, contains it. Each group by name.
 */
export function findFunctions(system: SystemModel, query: string, limit = 20): SystemNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const index = indexOf(system);
  const ranked: Array<{ rank: number; node: SystemNode }> = [];
  for (const node of subjects(system)) {
    let rank = startsWithQuery(node, q) ? 0 : node.name.toLowerCase().includes(q) ? 1 : -1;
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
