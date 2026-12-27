/**
 * Focus views: small projections of a large System model, so that a real repo is readable.
 *
 *   overview  apps, the platform they run in, other services, outside services
 *   unit      one app / service / site: what starts it, which apps it connects to, records, outside services
 *   pair      two apps and only what lies between them
 *   item      one function, route, record or outside service and its direct neighbours
 *
 * A "unit" is the box-sized thing a node belongs to (its app, the platform, a compose service, ...).
 * Everything here is derived from links the model already has: nothing is guessed. A scene becomes an
 * ordinary ViewGraph (so selection, live traffic and the detail panel work unchanged) with box
 * positions in columns. No DOM, no ELK, deterministic.
 */
import type { SystemLink, SystemModel, SystemNode } from '../../../src/system/types';
import {
  isIntended,
  linkStatus,
  maxSeverity,
  nodeStyleOf,
  truncateText,
  type NodeFlag,
  type Severity,
  type SysIndex,
  type ViewEdge,
  type ViewGraph,
  type ViewNode,
} from './graph';
import { textWidth } from '../measure';
import { many } from '../util';
import { LEAF_H, NAME_X, SMALL, TALL_H, type Point, type SysLayout, type SysPEdge, type SysPNode } from './layout';

/** Above this many nodes the System tab opens on the overview instead of the full map. */
export const FOCUS_THRESHOLD = 60;

// ------------------------------------------------------------------ places

export type Place =
  | { level: 'overview' }
  | { level: 'unit'; id: string }
  | { level: 'pair'; a: string; b: string }
  | { level: 'item'; id: string };

export const OVERVIEW: Place = { level: 'overview' };

/** The selection string a place is remembered as (the URL hash); undefined for the overview. */
export function placeString(p: Place): string | undefined {
  if (p.level === 'overview') return undefined;
  if (p.level === 'pair') return `pair|${p.a}|${p.b}`;
  return p.id;
}

/** A part that is picked where it is drawn (`at`), and not opened: a part by itself in the address opens its own place. */
export const pickString = (id: string, at?: Place): string => `pick|${id}${at ? `\n${placeString(at) ?? ''}` : ''}`;
export const pickedIn = (value: string | undefined): string | undefined => (value?.startsWith('pick|') ? value.slice(5).split('\n')[0] : undefined);
/** The place at which it was picked, when the address says so and it is still there. */
export function pickedAt(f: Facts, value: string | undefined): Place | undefined {
  const at = pickedIn(value) === undefined ? undefined : value!.split('\n')[1];
  return at === '' ? OVERVIEW : parsePlace(f, at);
}

export function samePlace(a: Place, b: Place): boolean {
  return a.level === b.level && placeString(a) === placeString(b);
}

// ------------------------------------------------------------------ facts

export type UnitType = 'app' | 'site' | 'platform' | 'service' | 'external';

export interface RecordAccess {
  reads: SystemLink[];
  writes: SystemLink[];
  /** defines / extends: the unit shapes the record without necessarily touching its data. */
  schema: SystemLink[];
}

export interface Facts {
  model: SystemModel;
  index: SysIndex;
  /** Node id -> the unit it belongs to. Config nodes belong to none. */
  unitOf: Map<string, string>;
  type: Map<string, UnitType>;
  /** Unit id -> its node ids (itself included), sorted. */
  members: Map<string, string[]>;
  /** Apps and sites, the user's own and biggest first. */
  apps: string[];
  platforms: string[];
  services: string[];
  /** Outside services, most used first. */
  externals: string[];
  /** unit -> record id -> the links that touch it. */
  access: Map<string, Map<string, RecordAccess>>;
  /** record id -> units that read or write it. */
  recordUsers: Map<string, Set<string>>;
  /** unit -> record id -> the trigger links a change to that record fires in the unit. */
  starts: Map<string, Map<string, SystemLink[]>>;
  /** from unit -> to unit -> links between them that need no record in between. */
  direct: Map<string, Map<string, SystemLink[]>>;
  /** Short box names: a first word shared by many apps is dropped. */
  short: Map<string, string>;
  /** Folder of units that share a name with another one (only the odd one out when there is one). */
  hints: Map<string, string>;
  /** Apps kept inside the platform's own source tree (examples, old copies): listed after the others. */
  secondary: Set<string>;
}

const STRUCTURAL: ReadonlySet<string> = new Set(['contains', 'defines', 'extends']);
const APP_LIKE: ReadonlySet<UnitType | undefined> = new Set<UnitType>(['app', 'site', 'service']);

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function nested<K, V>(map: Map<string, Map<K, V>>, a: string, b: K, make: () => V): V {
  let inner = map.get(a);
  if (!inner) map.set(a, (inner = new Map()));
  let v = inner.get(b);
  if (v === undefined) inner.set(b, (v = make()));
  return v;
}

function folderHint(n: SystemNode): string {
  const dirs = (n.file ?? '').split('/').slice(0, -1);
  if (dirs[dirs.length - 1] === 'src') dirs.pop();
  if (!dirs.length) return n.id;
  return dirs.length > 2 ? `${dirs[0]}/…/${dirs[dirs.length - 2]}` : dirs.join('/');
}

const known = new WeakMap<SystemModel, Facts>();
/** The same answer for the map and the tree beside it. */
export function factsOf(model: SystemModel, index: SysIndex): Facts {
  let facts = known.get(model);
  if (!facts) known.set(model, (facts = buildFacts(model, index)));
  return facts;
}

export function buildFacts(model: SystemModel, index: SysIndex): Facts {
  const { byId, parent } = index;
  const rootOf = (id: string): string => {
    let c = id;
    for (let p = parent.get(c), g = 0; p && g < 256; p = parent.get(c), g++) c = p;
    return c;
  };
  const appOf = (id: string): string | undefined => {
    let c: string | undefined = id;
    for (let g = 0; c && g < 256; g++) {
      if (byId.get(c)?.kind === 'app') return c;
      c = parent.get(c);
    }
    return undefined;
  };
  /** The child of `top` that is `id` or holds it. */
  const under = (top: string, id: string): string => {
    let c = id;
    for (let p = parent.get(c), g = 0; p && p !== top && g < 256; p = parent.get(c), g++) c = p;
    return c;
  };

  const platforms = new Set<string>();
  for (const [id, n] of byId) {
    if (n.kind !== 'app') continue;
    const r = rootOf(id);
    if (r !== id && byId.get(r)?.kind === 'system') platforms.add(r);
  }
  // Services a platform says it contains are part of it (Twenty's server and worker).
  const held = new Map<string, string>();
  const links = [...(model.links ?? [])].sort((a, b) => byText(a.id, b.id));
  for (const l of links) {
    if (l.kind !== 'contains' || !byId.has(l.from) || !byId.has(l.to)) continue;
    const r = rootOf(l.from);
    if (platforms.has(r) && !platforms.has(rootOf(l.to))) held.set(l.to, r);
  }
  // A compose project is not a thing by itself: its services are.
  const deployments = new Set<string>();
  for (const id of index.roots) {
    if (byId.get(id)?.kind !== 'system' || platforms.has(id)) continue;
    if ((index.children.get(id) ?? []).some((c) => ['service', 'datastore'].includes(byId.get(c)!.kind))) deployments.add(id);
  }

  const unitOf = new Map<string, string>();
  for (const [id, n] of byId) {
    if (n.kind === 'config') continue;
    let u = id;
    if (n.kind !== 'external') {
      const r = rootOf(id);
      u = appOf(id) ?? held.get(id) ?? (platforms.has(r) ? r : deployments.has(r) && id !== r ? under(r, id) : r);
    }
    unitOf.set(id, u);
  }
  // A database only the platform talks to is part of the platform.
  for (const [id, n] of byId) {
    if (n.kind !== 'datastore' || unitOf.get(id) !== id) continue;
    const clients = links.filter((l) => l.to === id && l.kind !== 'contains').map((l) => unitOf.get(l.from));
    const first = clients[0];
    if (first && platforms.has(first) && clients.every((c) => c === first)) unitOf.set(id, first);
  }

  const type = new Map<string, UnitType>();
  const members = new Map<string, string[]>();
  for (const [id, u] of unitOf) {
    const list = members.get(u);
    if (list) list.push(id);
    else members.set(u, [id]);
  }
  for (const u of members.keys()) {
    const n = byId.get(u)!;
    if (deployments.has(u)) continue;
    type.set(u, n.kind === 'external' ? 'external' : platforms.has(u) ? 'platform' : n.kind === 'app' ? 'app' : n.kind === 'system' ? 'site' : 'service');
  }

  const access = new Map<string, Map<string, RecordAccess>>();
  const recordUsers = new Map<string, Set<string>>();
  const starts = new Map<string, Map<string, SystemLink[]>>();
  const direct = new Map<string, Map<string, SystemLink[]>>();
  for (const l of links) {
    const from = byId.get(l.from);
    const to = byId.get(l.to);
    const a = unitOf.get(l.from);
    const b = unitOf.get(l.to);
    if (!from || !to || !a || !b) continue;
    // a lay.ts declaration with no code behind it is drawn as your map, never counted as a connection
    if (l.pack === 'map' || linkStatus(l) === 'missing') continue;
    if (to.kind === 'object') {
      if (type.get(a) === 'platform') continue;
      const entry = nested(access, a, l.to, (): RecordAccess => ({ reads: [], writes: [], schema: [] }));
      if (l.kind === 'reads') entry.reads.push(l);
      else if (l.kind === 'writes') entry.writes.push(l);
      else entry.schema.push(l);
      if (l.kind === 'reads' || l.kind === 'writes') {
        const users = recordUsers.get(l.to);
        if (users) users.add(a);
        else recordUsers.set(l.to, new Set([a]));
      }
      continue;
    }
    if (from.kind === 'object') {
      if (l.kind === 'triggers') nested(starts, b, l.from, (): SystemLink[] => []).push(l);
      continue;
    }
    if (a === b || STRUCTURAL.has(l.kind)) continue;
    nested(direct, a, b, (): SystemLink[] => []).push(l);
  }

  const name = (id: string) => byId.get(id)?.name || id;
  const unitsOfType = (...types: UnitType[]) => [...type].filter(([, t]) => types.includes(t)).map(([u]) => u);

  // Apps kept inside the platform's own source tree (examples, old copies) come after the user's own.
  const repos: string[] = [];
  for (const p of platforms) {
    const file = byId.get(p)?.file ?? '';
    const at = file.indexOf('/packages/');
    if (at > 0) repos.push(file.slice(0, at + 1));
  }
  const inPlatformRepo = (id: string) => repos.some((r) => byId.get(id)?.file?.startsWith(r));
  const size = (u: string) => (members.get(u) ?? []).filter((id) => ['function', 'endpoint', 'screen', 'component'].includes(byId.get(id)!.kind)).length;
  const onPlatform = (u: string) => access.has(u) || starts.has(u) || [...(direct.get(u)?.keys() ?? [])].some((b) => platforms.has(b));
  const rank = new Map(unitsOfType('app', 'site').map((u) => [u, [inPlatformRepo(u) ? 1 : 0, onPlatform(u) ? 0 : 1, -size(u)]]));
  const apps = [...rank.keys()].sort((a, b) => {
    const x = rank.get(a)!;
    const y = rank.get(b)!;
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || byText(name(a).toLowerCase(), name(b).toLowerCase()) || byText(a, b);
  });

  const degree = new Map<string, Set<string>>();
  for (const [a, row] of direct) {
    for (const b of row.keys()) {
      if (type.get(a) === 'external') (degree.get(a) ?? degree.set(a, new Set()).get(a)!).add(b);
      if (type.get(b) === 'external') (degree.get(b) ?? degree.set(b, new Set()).get(b)!).add(a);
    }
  }
  const externals = unitsOfType('external').sort((a, b) => (degree.get(b)?.size ?? 0) - (degree.get(a)?.size ?? 0) || byText(name(a), name(b)));

  // "Acme Shippo" -> "Shippo" when most apps carry the same first word.
  const firstWords = new Map<string, number>();
  for (const a of apps) {
    const [first, ...rest] = name(a).split(' ');
    if (rest.length) firstWords.set(first.toLowerCase(), (firstWords.get(first.toLowerCase()) ?? 0) + 1);
  }
  const short = new Map<string, string>();
  for (const [u] of type) {
    const [first, ...rest] = name(u).split(' ');
    short.set(u, rest.length && (firstWords.get(first.toLowerCase()) ?? 0) >= 3 ? rest.join(' ') : name(u));
  }

  const named = new Map<string, string[]>();
  for (const u of unitsOfType('app', 'site', 'service')) {
    const key = name(u).toLowerCase();
    (named.get(key) ?? named.set(key, []).get(key)!).push(u);
  }
  // Two apps with one name: the one inside the platform's repo gets the tag, else both do.
  const hints = new Map<string, string>();
  for (const list of named.values()) {
    if (list.length < 2) continue;
    const odd = list.filter(inPlatformRepo);
    for (const u of odd.length && odd.length < list.length ? odd : list) {
      hints.set(u, folderHint(byId.get(u)!));
      const [dir, ...more] = (byId.get(u)!.file ?? '').split('/');
      if (!more.length) continue;
      const [prefix, ...tail] = dir.split('-');
      const tag = tail.length && firstWords.has(prefix.toLowerCase()) ? tail.join('-') : dir;
      short.set(u, `${short.get(u)} (${tag})`);
    }
  }

  return {
    model,
    index,
    unitOf,
    type,
    members,
    apps,
    platforms: [...platforms].sort(byText),
    services: unitsOfType('service').sort((a, b) => byText(name(a), name(b)) || byText(a, b)),
    externals,
    access,
    recordUsers,
    starts,
    direct,
    short,
    hints,
    secondary: new Set(apps.filter(inPlatformRepo)),
  };
}

// ------------------------------------------------------------------ relations between two units

export interface Flow {
  record: string;
  writes: SystemLink[];
  triggers: SystemLink[];
  /** How many functions a change to the record starts. */
  functions: number;
}

/** How unit `a` and unit `other` connect, seen from `a`. */
export interface Relation {
  other: string;
  /** Direct links a -> other and other -> a. */
  out: SystemLink[];
  in: SystemLink[];
  /** a writes a record and that starts functions in other, and the reverse. */
  startsOut: Flow[];
  startsIn: Flow[];
  /** Records both read or write. */
  shared: string[];
}

const nameOf = (f: Facts, id: string) => f.index.byId.get(id)?.name || id;
export const shortName = (f: Facts, id: string) => f.short.get(id) ?? nameOf(f, id);

function flows(f: Facts, writer: string, listener: string): Flow[] {
  const out: Flow[] = [];
  for (const [record, triggers] of f.starts.get(listener) ?? []) {
    const writes = f.access.get(writer)?.get(record)?.writes;
    if (writes?.length) out.push({ record, writes, triggers, functions: new Set(triggers.map((t) => t.to)).size });
  }
  return out.sort((x, y) => y.functions - x.functions || byText(nameOf(f, x.record), nameOf(f, y.record)));
}

const touches = (a: RecordAccess | undefined) => !!a && (a.reads.length > 0 || a.writes.length > 0);

export function relation(f: Facts, a: string, other: string): Relation {
  const mine = f.access.get(a);
  const theirs = f.access.get(other);
  const shared: string[] = [];
  for (const [record, x] of mine ?? []) if (touches(x) && touches(theirs?.get(record))) shared.push(record);
  shared.sort((x, y) => byText(nameOf(f, x), nameOf(f, y)));
  return {
    other,
    out: f.direct.get(a)?.get(other) ?? [],
    in: f.direct.get(other)?.get(a) ?? [],
    startsOut: flows(f, a, other),
    startsIn: flows(f, other, a),
    shared,
  };
}

const startCount = (flows: readonly Flow[]) => flows.reduce((n, x) => n + x.functions, 0);
/** A call or a triggered function: more than merely reading the same records. */
export const isStrong = (r: Relation) => r.out.length > 0 || r.in.length > 0 || r.startsOut.length > 0 || r.startsIn.length > 0;

/** Every app, site and service `a` has something to do with: calls first, then triggers, then shared records. */
export function relations(f: Facts, a: string): Relation[] {
  return [...f.apps, ...f.services]
    .filter((b) => b !== a)
    .map((b) => relation(f, a, b))
    .filter((r) => isStrong(r) || r.shared.length > 0)
    .sort(
      (x, y) =>
        Number(f.secondary.has(x.other)) - Number(f.secondary.has(y.other)) ||
        y.out.length + y.in.length - (x.out.length + x.in.length) ||
        startCount(y.startsOut) + startCount(y.startsIn) - (startCount(x.startsOut) + startCount(x.startsIn)) ||
        y.shared.length - x.shared.length ||
        byText(nameOf(f, x.other), nameOf(f, y.other)),
    );
}

/** The second line of a connected app's box, seen from the focused one. */
export function relationText(r: Relation): string {
  const parts: string[] = [];
  if (r.out.length) parts.push('called from here');
  if (r.in.length) parts.push('calls this');
  const there = startCount(r.startsOut);
  const here = startCount(r.startsIn);
  if (there && here) parts.push(`starts ${there} there, ${here} here`);
  else if (there) parts.push(`starts ${many(there, 'function')} there`);
  else if (here) parts.push(`starts ${many(here, 'function')} here`);
  if (parts.length < 2 && !there && !here && r.shared.length) parts.push(many(r.shared.length, 'shared record'));
  return parts.join(' · ');
}

// ------------------------------------------------------------------ scenes

export type Tone = 'focus' | 'more' | 'group' | 'note';

export interface Box {
  id: string;
  node: SystemNode;
  title: string;
  sub: string;
  col: number;
  /** Boxes of one group stack under one caption. */
  group: string;
  tone?: Tone;
  /** Underlying nodes this box stands for (live traffic, selection). */
  members: string[];
  /** Click: open this place. */
  go?: Place;
  /** Click: show (or hide) the rest of a capped list. */
  more?: string;
  /** The parts of that rest, while they are not shown. */
  rest?: string[];
  /** Click: list these nodes in the side panel. */
  list?: string[];
  /** Click: pick it. What a double click opens is for the page to say. */
  picks?: true;
}

export interface Line {
  from: string;
  to: string;
  kind: string;
  links: SystemLink[];
  label?: string;
  /** Membership rather than traffic: no arrow head. */
  plain?: boolean;
  /** "Saving a record starts a function". */
  dashed?: boolean;
  /** Rests on less than the others (a ripple's same-record matches); `tip` says why. */
  weak?: boolean;
  tip?: string;
  intended?: boolean;
  go?: Place;
}

export interface Scene {
  boxes: Box[];
  lines: Line[];
  /** group -> caption. */
  captions: Record<string, string>;
  /** Columns centred vertically against the tallest one. */
  centred: number[];
  notes: string[];
}

class Builder {
  private boxes = new Map<string, Box>();
  private lines = new Map<string, Line>();
  captions: Record<string, string> = {};
  centred: number[] = [];
  notes: string[] = [];

  box(box: Box): string {
    if (!this.boxes.has(box.id)) this.boxes.set(box.id, box);
    return box.id;
  }

  has(id: string): boolean {
    return this.boxes.has(id);
  }

  line(from: string, to: string, kind: string, links: SystemLink[], extra: Partial<Line> = {}): void {
    if (from === to) return;
    const key = `${kind}|${from}|${to}${extra.intended ? '|map' : ''}`;
    const have = this.lines.get(key);
    if (!have) {
      this.lines.set(key, { from, to, kind, links: [...links], ...extra });
      return;
    }
    const seen = new Set(have.links.map((l) => l.id));
    for (const l of links) if (!seen.has(l.id)) have.links.push(l);
    if (have.go && extra.go && !samePlace(have.go, extra.go)) delete have.go;
  }

  scene(): Scene {
    return { boxes: [...this.boxes.values()], lines: [...this.lines.values()], captions: this.captions, centred: this.centred, notes: this.notes };
  }
}

const synthetic = (id: string, kind: string, name: string): SystemNode => ({ id, kind, name, pack: 'focus' });

/** What a capped list entry stands for: an id, a [record, group] pair or a relation. */
const entryId = (x: unknown) => (typeof x === 'string' ? x : Array.isArray(x) ? String(x[0]) : (x as Relation).other);

/**
 * The first `cap` items unless the list was opened; one item is never hidden behind a "+1" box, and a
 * pinned one (an end of the selected link) is never folded away.
 */
function capped<T>(list: readonly T[], cap: number, open: ReadonlySet<string>, key: string): { shown: T[]; rest: T[]; foldable: boolean } {
  const foldable = list.length > cap + 1;
  if (!foldable || open.has(key)) return { shown: [...list], rest: [], foldable };
  const shown = list.filter((x, i) => i < cap || open.has(`pin:${entryId(x)}`));
  const rest = list.filter((x, i) => i >= cap && !open.has(`pin:${entryId(x)}`));
  return { shown, rest, foldable: rest.length > 0 };
}

/** The open lists plus the ends of a selected link, so that the line for it is drawn. */
export function pinned(f: Facts, open: ReadonlySet<string>, link: SystemLink | undefined): ReadonlySet<string> {
  if (!link) return open;
  const ids = [link.from, link.to, f.unitOf.get(link.from), f.unitOf.get(link.to)];
  return new Set([...open, ...ids.flatMap((id) => (id ? [`pin:${id}`] : []))]);
}

function moreBox(b: Builder, open: ReadonlySet<string>, key: string, cut: { rest: unknown[]; foldable: boolean }, noun: string, col: number, group: string, members: string[] = []): string | undefined {
  if (!cut.foldable) return undefined;
  const id = `focus:more:${key}`;
  const opened = open.has(key);
  return b.box({
    id,
    node: synthetic(id, 'more', 'more'),
    title: opened ? 'Show fewer' : `+ ${cut.rest.length} more ${noun}`,
    sub: opened ? `hide the extra ${noun}` : 'click to show them',
    col,
    group,
    tone: 'more',
    members,
    more: key,
    rest: cut.rest.map(entryId),
  });
}

const membersOf = (f: Facts, unit: string) => f.members.get(unit) ?? [unit];

function unitBox(f: Facts, unit: string, col: number, group: string, sub: string, extra: Partial<Box> = {}): Box {
  const t = f.type.get(unit);
  return {
    id: unit,
    node: f.index.byId.get(unit)!,
    title: shortName(f, unit),
    sub,
    col,
    group,
    members: membersOf(f, unit),
    go: t === 'external' ? { level: 'item', id: unit } : { level: 'unit', id: unit },
    ...extra,
  };
}

function dominantKind(links: readonly SystemLink[], fallback = 'uses'): string {
  const count = new Map<string, number>();
  for (const l of links) count.set(l.kind, (count.get(l.kind) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || byText(a[0], b[0]))[0]?.[0] ?? fallback;
}

const recordLinks = (a: RecordAccess) => [...a.writes, ...a.reads, ...a.schema];

function counts(f: Facts, unit: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of membersOf(f, unit)) {
    const k = f.index.byId.get(id)!.kind;
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

export function contentText(f: Facts, unit: string): string {
  const c = counts(f, unit);
  const parts = [
    c.function ? many(c.function, 'function') : '',
    c.endpoint ? many(c.endpoint, 'route') : '',
    c.screen ? many(c.screen, 'screen') : '',
    c.component ? many(c.component, 'component') : '',
  ].filter(Boolean);
  if (parts.length) return parts.join(' · ');
  const n = f.index.byId.get(unit)!;
  return String(n.attrs?.image ?? nodeStyleOf(f.model.styles, n.kind).label);
}

function appSub(f: Facts, unit: string): string {
  const hint = f.hints.get(unit);
  if (hint) return `in ${hint}`;
  let reads = 0;
  let writes = 0;
  for (const a of f.access.get(unit)?.values() ?? []) {
    if (a.reads.length) reads++;
    if (a.writes.length) writes++;
  }
  if (reads || writes) return `reads ${reads} · writes ${many(writes, 'record type')}`;
  return contentText(f, unit);
}

function externalSub(f: Facts, ext: string): string {
  let callers = 0;
  for (const [a, row] of f.direct) if (a !== ext && row.has(ext)) callers++;
  const sends = f.direct.get(ext)?.size ?? 0;
  const parts: string[] = [];
  if (callers) parts.push(`called by ${many(callers, 'app')}`);
  if (sends) parts.push(`sends to ${many(sends, 'app')}`);
  return parts.join(' · ') || 'no direct link';
}

const isSetting = (f: Facts, id: string) => nameOf(f, id).startsWith('$');

const recordsUnder = (f: Facts, platform: string) =>
  membersOf(f, platform).filter((id) => f.index.byId.get(id)!.kind === 'object');

/** Lines to outside services are drawn on the overview only while they are this few. */
const OVERVIEW_OUTSIDE_LINES = 12;

function overviewScene(f: Facts, open: ReadonlySet<string>): Scene {
  const b = new Builder();
  const boxOf = new Map<string, string>();

  for (const p of f.platforms) {
    const n = recordsUnder(f, p).length;
    b.captions.platform = 'platform';
    boxOf.set(p, b.box(unitBox(f, p, 0, 'platform', n ? many(n, 'record type') : contentText(f, p), { tone: 'focus' })));
  }

  const addUnits = (list: string[], cap: number, key: string, noun: string, caption: string, sub: (u: string) => string) => {
    if (!list.length) return;
    b.captions[key] = caption;
    const cut = capped(list, cap, open, key);
    for (const u of cut.shown) boxOf.set(u, b.box(unitBox(f, u, 1, key, sub(u))));
    const more = moreBox(b, open, key, cut, noun, 1, key, cut.rest.flatMap((u) => membersOf(f, u)));
    if (more) for (const u of cut.rest) boxOf.set(u, more);
  };
  addUnits(f.apps, 8, 'apps', 'apps', f.apps.length > 9 ? 'apps (your own, biggest first)' : 'apps', (u) => appSub(f, u));
  addUnits(f.services, 4, 'services', 'services', 'services', (u) => contentText(f, u));

  const hosts = f.externals.filter((e) => !isSetting(f, e));
  const settings = f.externals.filter((e) => isSetting(f, e));
  if (hosts.length) {
    b.captions.outside = 'outside services';
    const cut = capped(hosts, 5, open, 'outside');
    for (const e of cut.shown) boxOf.set(e, b.box(unitBox(f, e, 2, 'outside', externalSub(f, e))));
    moreBox(b, open, 'outside', cut, 'outside services', 2, 'outside', cut.rest);
  }
  if (settings.length) {
    b.captions.settings = 'addresses held in settings';
    if (settings.length <= 2 || open.has('settings')) {
      for (const e of settings) boxOf.set(e, b.box(unitBox(f, e, 2, 'settings', externalSub(f, e))));
      if (settings.length > 2) moreBox(b, open, 'settings', { rest: [], foldable: true }, 'addresses', 2, 'settings');
    } else {
      const id = 'focus:more:settings';
      b.box({
        id,
        node: synthetic(id, 'external', 'settings'),
        title: many(settings.length, 'address', 'addresses'),
        sub: 'real host unknown · click to list',
        col: 2,
        group: 'settings',
        tone: 'more',
        members: settings,
        more: 'settings',
        rest: settings,
      });
    }
  }

  const work = [...f.apps, ...f.services];
  const pairGo = (a: string, c: string): Place | undefined =>
    boxOf.get(a) === a && boxOf.get(c) === c ? { level: 'pair', a, b: c } : undefined;
  const plain = (links: SystemLink[]) => links.filter((l) => !isIntended(l));
  for (const u of work) {
    const from = boxOf.get(u)!;
    for (const p of f.platforms) {
      const records = [...(f.access.get(u) ?? [])].filter(([r]) => f.unitOf.get(r) === p);
      const triggered = [...(f.starts.get(u) ?? [])].filter(([r]) => f.unitOf.get(r) === p).flatMap(([, l]) => l);
      const calls = f.direct.get(u)?.get(p) ?? [];
      const links = plain([...records.flatMap(([, a]) => recordLinks(a)), ...triggered, ...calls, ...(f.direct.get(p)?.get(u) ?? []).filter((l) => l.kind !== 'triggers')]);
      if (!links.length) continue;
      const kind = records.some(([, a]) => a.writes.length) ? 'writes' : records.some(([, a]) => a.reads.length) ? 'reads' : dominantKind(links);
      b.line(from, p, kind, links, { go: from === u ? { level: 'unit', id: u } : undefined });
    }
    for (const v of work) {
      const links = plain(f.direct.get(u)?.get(v) ?? []);
      if (links.length) b.line(from, boxOf.get(v)!, dominantKind(links), links, { go: pairGo(u, v) });
    }
  }

  // Outside services: every line when there are only a few, otherwise they show inside an app.
  const outside: Array<[string, string, SystemLink[]]> = [];
  for (const u of [...work, ...f.platforms]) {
    for (const e of f.externals) {
      if (!boxOf.has(e) || !boxOf.has(u)) continue;
      const out = f.direct.get(u)?.get(e);
      const back = f.direct.get(e)?.get(u);
      if (out) outside.push([boxOf.get(u)!, boxOf.get(e)!, out]);
      if (back) outside.push([boxOf.get(e)!, boxOf.get(u)!, back]);
    }
  }
  if (outside.length <= OVERVIEW_OUTSIDE_LINES) for (const [x, y, l] of outside) b.line(x, y, dominantKind(l), l);
  else b.notes.push('open an app to see its lines to outside services');

  // The user's own map (lay.ts): always drawn, between whatever boxes its ends fall into.
  for (const l of f.model.links ?? []) {
    if (!isIntended(l)) continue;
    const a = f.unitOf.get(l.from);
    const c = f.unitOf.get(l.to);
    const x = a ? boxOf.get(a) : undefined;
    const y = c ? boxOf.get(c) : undefined;
    if (x && y) b.line(x, y, l.kind, [l], { intended: true, go: a && c ? placeForLink(f, l) : undefined });
  }
  return b.scene();
}

function platformScene(f: Facts, id: string, open: ReadonlySet<string>): Scene {
  const b = new Builder();
  b.box(unitBox(f, id, 0, 'platform', many(recordsUnder(f, id).length, 'record type'), { tone: 'focus', go: undefined, members: [id] }));
  const parts = membersOf(f, id).filter((m) => ['service', 'datastore'].includes(f.index.byId.get(m)!.kind));
  if (parts.length) {
    b.captions.parts = 'runs as';
    const cut = capped(parts, 6, open, 'parts');
    for (const m of cut.shown) {
      const n = f.index.byId.get(m)!;
      b.box({ id: m, node: n, title: n.name, sub: String(n.attrs?.image ?? n.kind), col: 0, group: 'parts', members: [m], go: { level: 'item', id: m } });
    }
    moreBox(b, open, 'parts', cut, 'parts', 0, 'parts', cut.rest);
  }
  const users = (r: string) => f.recordUsers.get(r)?.size ?? 0;
  const records = recordsUnder(f, id).sort((x, y) => users(y) - users(x) || byText(nameOf(f, x), nameOf(f, y)));
  b.captions.records = 'record types, most shared first';
  const cut = capped(records, 10, open, 'records');
  for (const r of cut.shown) {
    b.box({
      id: r,
      node: f.index.byId.get(r)!,
      title: nameOf(f, r),
      sub: users(r) ? `used by ${many(users(r), 'app')}` : 'no app touches it',
      col: 1,
      group: 'records',
      members: [r],
      go: { level: 'item', id: r },
    });
  }
  moreBox(b, open, 'records', cut, 'record types', 1, 'records', cut.rest);
  return b.scene();
}

function unitScene(f: Facts, id: string, open: ReadonlySet<string>): Scene {
  if (f.type.get(id) === 'platform') return platformScene(f, id, open);
  const b = new Builder();
  b.centred.push(1);
  b.box(unitBox(f, id, 1, 'focus', contentText(f, id), { tone: 'focus', go: undefined }));

  // ---- what starts it (left, top)
  const senders = f.externals.filter((e) => f.direct.get(e)?.has(id));
  const fromPlatform = f.platforms.flatMap((p) => f.direct.get(p)?.get(id) ?? []);
  const timers = fromPlatform.filter((l) => l.kind === 'triggers' && f.index.byId.get(l.from)?.kind === 'scheduler');
  const changes = [...(f.starts.get(id) ?? [])];
  if (senders.length || timers.length || changes.length) b.captions.in = 'what starts it';
  const cutSenders = capped(senders, 3, open, 'senders');
  for (const e of cutSenders.shown) {
    const links = f.direct.get(e)!.get(id)!;
    b.box(unitBox(f, e, 0, 'in', `sends to ${many(new Set(links.map((l) => l.to)).size, 'route')}`));
    b.line(e, id, dominantKind(links), links);
  }
  const moreSenders = moreBox(b, open, 'senders', cutSenders, 'senders', 0, 'in', cutSenders.rest);
  if (moreSenders) for (const e of cutSenders.rest) b.line(moreSenders, id, 'webhook', f.direct.get(e)!.get(id)!);
  const group = (key: string, kind: string, title: string, sub: string, list: string[], links: SystemLink[]) => {
    const boxId = `focus:${key}`;
    b.box({ id: boxId, node: synthetic(boxId, kind, title), title, sub, col: 0, group: 'in', tone: 'group', members: list, list });
    b.line(boxId, id, 'triggers', links);
  };
  if (timers.length) {
    const list = [...new Set(timers.map((l) => l.to))].sort(byText);
    group('timers', 'scheduler', 'Timers', `${many(list.length, 'function')} on a schedule`, list, timers);
  }
  if (changes.length) {
    const links = changes.flatMap(([, l]) => l);
    const list = [...new Set(links.map((l) => l.to))].sort(byText);
    const names = changes.map(([r]) => nameOf(f, r)).sort(byText);
    group('changes', 'object', 'Record changes', `${many(list.length, 'function')} · ${names.join(', ')}`, list, links);
  }

  // ---- connected apps (left, bottom)
  const all = relations(f, id);
  const strong = all.filter(isStrong);
  const weak = all.filter((r) => !isStrong(r));
  if (all.length) b.captions.apps = 'connected apps · double-click to compare';
  const addApp = (r: Relation) => {
    const go: Place = { level: 'pair', a: id, b: r.other };
    b.box(unitBox(f, r.other, 0, 'apps', relationText(r), { go }));
    if (r.out.length) b.line(id, r.other, dominantKind(r.out), r.out, { go });
    if (r.in.length) b.line(r.other, id, dominantKind(r.in), r.in, { go });
    if (r.startsOut.length) b.line(id, r.other, 'triggers', r.startsOut.flatMap((x) => [...x.writes, ...x.triggers]), { dashed: true, go });
    if (r.startsIn.length) b.line(r.other, id, 'triggers', r.startsIn.flatMap((x) => [...x.writes, ...x.triggers]), { dashed: true, go });
  };
  const cutApps = capped(strong, 4, open, 'connected');
  cutApps.shown.forEach(addApp);
  moreBox(b, open, 'connected', cutApps, 'connected apps', 0, 'apps', cutApps.rest.flatMap((r) => membersOf(f, r.other)));
  if (weak.length) {
    if (open.has('shared')) weak.forEach(addApp);
    const boxId = 'focus:more:shared';
    b.box({
      id: boxId,
      node: synthetic(boxId, 'app', 'shared'),
      title: open.has('shared') ? 'Show fewer' : `${many(weak.length, strong.length ? 'more app' : 'app')}`,
      sub: open.has('shared') ? 'hide apps that only share records' : 'only share records · click to list',
      col: 0,
      group: 'apps',
      tone: 'more',
      members: open.has('shared') ? [] : weak.flatMap((r) => membersOf(f, r.other)),
      more: 'shared',
      rest: open.has('shared') ? [] : weak.map((r) => r.other),
    });
  }

  // ---- the platform's API, records, outside services (right)
  for (const p of f.platforms) {
    const links = (f.direct.get(id)?.get(p) ?? []).filter((l) => !isIntended(l));
    if (!links.length) continue;
    b.captions.platform = 'platform';
    b.box(unitBox(f, p, 2, 'platform', 'calls its API', { title: `${nameOf(f, p)} server`, members: membersOf(f, p).filter((m) => f.index.byId.get(m)!.kind !== 'object') }));
    b.line(id, p, dominantKind(links), links);
  }
  const mine = f.access.get(id) ?? new Map<string, RecordAccess>();
  const users = (r: string) => f.recordUsers.get(r)?.size ?? 0;
  const records = [...mine.keys()].sort(
    (x, y) => Number(!mine.get(x)!.writes.length) - Number(!mine.get(y)!.writes.length) || users(y) - users(x) || byText(nameOf(f, x), nameOf(f, y)),
  );
  if (records.length) b.captions.records = 'records it uses';
  const cutRecords = capped(records, 5, open, 'records');
  for (const r of cutRecords.shown) {
    const a = mine.get(r)!;
    const verb = a.writes.length ? (a.reads.length ? 'reads + writes' : 'writes') : a.reads.length ? 'reads' : 'defines';
    const others = users(r) - (touches(a) ? 1 : 0);
    b.box({
      id: r,
      node: f.index.byId.get(r)!,
      title: nameOf(f, r),
      sub: others > 0 ? `${verb} · ${many(others, 'other app')} too` : verb,
      col: 2,
      group: 'records',
      members: [r],
      go: { level: 'item', id: r },
    });
    const links = recordLinks(a);
    if (a.writes.length) b.line(id, r, 'writes', links);
    else if (a.reads.length) b.line(r, id, 'reads', links);
    else b.line(id, r, dominantKind(links), links, { plain: true });
  }
  moreBox(b, open, 'records', cutRecords, 'records', 2, 'records', cutRecords.rest);

  const called = f.externals.filter((e) => f.direct.get(id)?.has(e));
  if (called.length) b.captions.outside = 'outside services it calls';
  const cutOut = capped(called, 4, open, 'outside');
  for (const e of cutOut.shown) {
    const links = f.direct.get(id)!.get(e)!;
    // The same service may also send to this app: the box on the left is that one, this is its twin.
    const boxId = b.has(e) ? `out:${e}` : e;
    b.box(unitBox(f, e, 2, 'outside', externalSub(f, e), { id: boxId }));
    b.line(id, boxId, dominantKind(links), links);
  }
  const moreOut = moreBox(b, open, 'outside', cutOut, 'outside services', 2, 'outside', cutOut.rest);
  if (moreOut) for (const e of cutOut.rest) b.line(id, moreOut, 'http', f.direct.get(id)!.get(e)!);
  return b.scene();
}

const verbOf = (a: RecordAccess | undefined) => (a?.writes.length ? 'writes' : 'reads');

function pairScene(f: Facts, x: string, y: string, open: ReadonlySet<string>): Scene {
  const b = new Builder();
  b.centred.push(0, 2);
  const r = relation(f, x, y);
  const nx = shortName(f, x);
  const ny = shortName(f, y);
  b.box(unitBox(f, x, 0, 'a', contentText(f, x), { tone: 'focus' }));
  b.box(unitBox(f, y, 2, 'b', contentText(f, y), { tone: 'focus' }));

  // ---- direct calls
  const calls = (from: string, to: string, links: SystemLink[]) => {
    const targets = new Map<string, SystemLink[]>();
    for (const l of links) (targets.get(l.to) ?? targets.set(l.to, []).get(l.to)!).push(l);
    for (const [target, list] of targets) {
      b.captions.calls = 'direct calls';
      const n = f.index.byId.get(target)!;
      const whole = target === to;
      const boxId = whole ? `focus:call:${from}` : target;
      b.box({
        id: boxId,
        node: whole ? synthetic(boxId, n.kind, 'call') : n,
        title: whole ? 'direct call' : n.name,
        sub: `${shortName(f, from)} calls ${shortName(f, to)}`,
        col: 1,
        group: 'calls',
        members: whole ? [] : [target],
        go: whole ? undefined : { level: 'item', id: target },
      });
      b.line(from, boxId, dominantKind(list), list);
      b.line(boxId, to, 'contains', [], { plain: true });
    }
  };
  calls(x, y, r.out.filter((l) => !isIntended(l)));
  calls(y, x, r.in.filter((l) => !isIntended(l)));

  // ---- the user's own map between the two
  for (const l of f.model.links ?? []) {
    if (!isIntended(l)) continue;
    const from = f.unitOf.get(l.from);
    const to = f.unitOf.get(l.to);
    if (!((from === x && to === y) || (from === y && to === x))) continue;
    b.captions.map = 'your map';
    const boxId = `focus:map:${l.id}`;
    const status = linkStatus(l);
    b.box({ id: boxId, node: synthetic(boxId, 'config', 'map'), title: l.kind, sub: status ? `your map: ${status}` : 'your map', col: 1, group: 'map', members: [] });
    b.line(from, boxId, l.kind, [l], { intended: true });
    b.line(boxId, to, l.kind, [l], { intended: true });
  }

  // ---- records: first those whose change starts the other app, then those one side writes
  const access = (u: string, record: string) => f.access.get(u)?.get(record);
  const flowRecords = new Map<string, { inY: number; inX: number; toY: SystemLink[]; toX: SystemLink[] }>();
  const flow = (record: string) => flowRecords.get(record) ?? flowRecords.set(record, { inY: 0, inX: 0, toY: [], toX: [] }).get(record)!;
  for (const s of r.startsOut) Object.assign(flow(s.record), { inY: s.functions, toY: s.triggers });
  for (const s of r.startsIn) Object.assign(flow(s.record), { inX: s.functions, toX: s.triggers });
  const triggering = [...flowRecords.keys()].sort(
    (p, q) => flowRecords.get(q)!.inX + flowRecords.get(q)!.inY - flowRecords.get(p)!.inX - flowRecords.get(p)!.inY || byText(nameOf(f, p), nameOf(f, q)),
  );
  const rest = r.shared.filter((record) => !flowRecords.has(record));
  const written = rest
    .filter((record) => access(x, record)!.writes.length || access(y, record)!.writes.length)
    .sort((p, q) => {
      const both = (record: string) => Number(!!access(x, record)!.writes.length && !!access(y, record)!.writes.length);
      return both(q) - both(p) || byText(nameOf(f, p), nameOf(f, q));
    });
  const readOnly = rest.filter((record) => !written.includes(record));

  const addRecord = (record: string, group: string) => {
    const started = flowRecords.get(record);
    const ax = access(x, record);
    const ay = access(y, record);
    let sub: string;
    if (started) {
      sub = `runs ${[started.inY ? `${started.inY} in ${ny}` : '', started.inX ? `${started.inX} in ${nx}` : ''].filter(Boolean).join(', ')}`;
    } else if (verbOf(ax) === verbOf(ay)) sub = `both ${verbOf(ax) === 'writes' ? 'write' : 'read'} it`;
    else sub = `${nx} ${verbOf(ax)}, ${ny} ${verbOf(ay)}`;
    b.box({ id: record, node: f.index.byId.get(record)!, title: nameOf(f, record), sub, col: 1, group, members: [record], go: { level: 'item', id: record } });
    const side = (u: string, a: RecordAccess | undefined, triggers: SystemLink[], count: number) => {
      if (a?.writes.length) b.line(u, record, 'writes', recordLinks(a));
      if (count) b.line(record, u, 'triggers', [...triggers, ...(a?.writes.length ? [] : (a?.reads ?? []))], { dashed: true });
      else if (!a?.writes.length && a?.reads.length) b.line(record, u, 'reads', recordLinks(a));
    };
    side(x, ax, started?.toX ?? [], started?.inX ?? 0);
    side(y, ay, started?.toY ?? [], started?.inY ?? 0);
  };

  const via = [...triggering.map((record) => [record, 'starts'] as const), ...written.map((record) => [record, 'shared'] as const)];
  const cut = capped(via, 8, open, 'via');
  for (const [record, group] of cut.shown) {
    b.captions[group] = group === 'starts' ? 'saving it starts the other app' : 'both use it';
    addRecord(record, group);
  }
  moreBox(b, open, 'via', cut, 'records', 1, 'shared', cut.rest.map(([record]) => record));
  if (readOnly.length) {
    b.captions.readonly = 'both only read';
    if (open.has('readonly')) for (const record of readOnly) addRecord(record, 'readonly');
    const boxId = 'focus:more:readonly';
    b.box({
      id: boxId,
      node: synthetic(boxId, 'object', 'read only'),
      title: open.has('readonly') ? 'Show fewer' : many(readOnly.length, 'record'),
      sub: open.has('readonly') ? 'hide read-only records' : 'both only read · click to list',
      col: 1,
      group: 'readonly',
      tone: 'more',
      members: open.has('readonly') ? [] : readOnly,
      more: 'readonly',
      rest: open.has('readonly') ? [] : readOnly,
    });
  }
  if (!isStrong(r) && !r.shared.length && !Object.keys(b.captions).length) {
    const boxId = 'focus:note';
    b.box({ id: boxId, node: synthetic(boxId, 'note', 'note'), title: 'no connection found', sub: 'no call, trigger or shared record', col: 1, group: 'note', tone: 'note', members: [] });
  }
  return b.scene();
}

const ITEM_CAP = 9;

function itemScene(f: Facts, id: string, open: ReadonlySet<string>): Scene {
  const node = f.index.byId.get(id)!;
  const b = new Builder();
  const home = f.unitOf.get(id);
  const unitList = (list: string[], col: number, key: string, caption: string, sub: (u: string) => string, prefix: string, draw: (boxId: string, u: string) => void) => {
    if (!list.length) return;
    b.captions[key] = caption;
    const cut = capped(list, ITEM_CAP - 1, open, key);
    for (const u of cut.shown) {
      const boxId = b.box(unitBox(f, u, col, key, sub(u), { id: `${prefix}${u}` }));
      draw(boxId, u);
    }
    const more = moreBox(b, open, key, cut, 'apps', col, key, cut.rest.flatMap((u) => membersOf(f, u)));
    if (more) for (const u of cut.rest) draw(more, u);
  };
  const byName = (p: string, q: string) => byText(shortName(f, p).toLowerCase(), shortName(f, q).toLowerCase());

  if (node.kind === 'object') {
    b.centred.push(1);
    b.box({ id, node, title: node.name, sub: `record type · used by ${many(f.recordUsers.get(id)?.size ?? 0, 'app')}`, col: 1, group: 'focus', tone: 'focus', members: [id] });
    const users = [...(f.recordUsers.get(id) ?? [])].filter((u) => f.type.get(u) !== 'platform').sort(byName);
    const writers = users.filter((u) => f.access.get(u)!.get(id)!.writes.length);
    const readers = users.filter((u) => !f.access.get(u)!.get(id)!.writes.length);
    unitList(writers, 0, 'writers', 'written by', (u) => (f.access.get(u)!.get(id)!.reads.length ? 'reads + writes' : 'writes'), '', (boxId, u) =>
      b.line(boxId, id, 'writes', recordLinks(f.access.get(u)!.get(id)!)),
    );
    unitList(readers, 2, 'readers', 'only read by', () => 'reads', '', (boxId, u) => b.line(id, boxId, 'reads', recordLinks(f.access.get(u)!.get(id)!)));
    const started = [...f.starts].filter(([, records]) => records.has(id)).map(([u]) => u).sort(byName);
    const functions = (u: string) => new Set(f.starts.get(u)!.get(id)!.map((l) => l.to)).size;
    unitList(started, 2, 'started', 'saving it starts functions in', (u) => many(functions(u), 'function'), 'starts:', (boxId, u) =>
      b.line(id, boxId, 'triggers', f.starts.get(u)!.get(id)!, { dashed: true }),
    );
    return b.scene();
  }

  if (node.kind === 'external') {
    b.centred.push(1);
    b.box({ id, node, title: node.name, sub: isSetting(f, id) ? 'address held in a setting' : 'outside service', col: 1, group: 'focus', tone: 'focus', members: [id] });
    const callers = [...f.direct].filter(([a, row]) => a !== id && row.has(id)).map(([a]) => a).sort(byName);
    unitList(callers, 0, 'callers', 'calls it', (u) => many(f.direct.get(u)!.get(id)!.length, 'call site'), '', (boxId, u) => {
      const links = f.direct.get(u)!.get(id)!;
      b.line(boxId, id, dominantKind(links), links);
    });
    const sent = [...(f.direct.get(id)?.values() ?? [])].flat();
    const targets = [...new Set(sent.map((l) => l.to))].sort(byText);
    if (targets.length) b.captions.targets = 'it sends to';
    const cut = capped(targets, ITEM_CAP, open, 'targets');
    for (const t of cut.shown) {
      const n = f.index.byId.get(t)!;
      const boxId = b.box({ id: t, node: n, title: n.name, sub: `in ${shortName(f, f.unitOf.get(t)!)}`, col: 2, group: 'targets', members: [t], go: placeFor(f, t) });
      b.line(id, boxId, 'webhook', sent.filter((l) => l.to === t));
    }
    const more = moreBox(b, open, 'targets', cut, 'routes', 2, 'targets', cut.rest);
    if (more) b.line(id, more, 'webhook', sent.filter((l) => cut.rest.includes(l.to)));
    return b.scene();
  }

  // a function, route, screen, component, service, ...
  const linked = (f.index.linksOf.get(id) ?? []).filter((l) => !STRUCTURAL.has(l.kind) && f.unitOf.has(l.from) && f.unitOf.has(l.to) && l.from !== l.to);
  const incoming = linked.filter((l) => l.to === id);
  const outgoing = linked.filter((l) => l.from === id);
  b.centred.push(2);
  const where = home && home !== id ? ` · ${shortName(f, home)}` : '';
  b.box({ id, node, title: node.name, sub: `${nodeStyleOf(f.model.styles, node.kind).label}${where}`, col: 2, group: 'focus', tone: 'focus', members: [id] });
  const nodeBox = (n: SystemNode, col: number, group: string, taken: string): string => {
    const u = f.unitOf.get(n.id)!;
    const foreign = u !== home && u !== n.id && f.type.get(u) !== 'platform';
    const extra = n.kind === 'scheduler' ? 'timer' : n.kind === 'object' ? 'record type' : n.kind === 'external' ? 'outside service' : nodeStyleOf(f.model.styles, n.kind).label;
    const boxId = b.has(n.id) ? `${taken}${n.id}` : n.id;
    const title = n.kind === 'scheduler' ? 'timer' : f.type.has(n.id) && n.kind === 'app' ? shortName(f, n.id) : n.name;
    return b.box({ id: boxId, node: n, title, sub: foreign ? `${extra} · ${shortName(f, u)}` : extra, col, group, members: [n.id], go: n.kind === 'scheduler' ? undefined : placeFor(f, n.id) });
  };
  const side = (links: SystemLink[], other: (l: SystemLink) => string, col: number, key: string, caption: string, taken: string, draw: (boxId: string, l: SystemLink) => void) => {
    const ids = [...new Set(links.map(other))].sort((p, q) => byText(f.index.byId.get(p)!.kind, f.index.byId.get(q)!.kind) || byText(nameOf(f, p), nameOf(f, q)));
    if (!ids.length) return;
    b.captions[key] = caption;
    const cut = capped(ids, ITEM_CAP, open, key);
    const boxes = new Map<string, string>();
    for (const t of cut.shown) boxes.set(t, nodeBox(f.index.byId.get(t)!, col, key, taken));
    const more = moreBox(b, open, key, cut, 'items', col, key, cut.rest);
    if (more) for (const t of cut.rest) boxes.set(t, more);
    for (const l of links) draw(boxes.get(other(l))!, l);
  };
  side(incoming, (l) => l.from, 1, 'incoming', 'started or used by', 'in:', (boxId, l) => b.line(boxId, id, l.kind, [l]));
  side(outgoing, (l) => l.to, 3, 'outgoing', 'it uses', 'out:', (boxId, l) => b.line(id, boxId, l.kind, [l]));
  // one step further back for routes: who calls the route that starts this
  const via = incoming.filter((l) => f.index.byId.get(l.from)!.kind === 'endpoint').map((l) => l.from);
  const behind = via.flatMap((route) => (f.index.linksOf.get(route) ?? []).filter((l) => l.to === route && !STRUCTURAL.has(l.kind) && f.unitOf.has(l.from) && l.from !== id));
  side(behind, (l) => l.from, 0, 'behind', 'which is called by', 'behind:', (boxId, l) => {
    const route = b.has(l.to) ? l.to : 'focus:more:incoming';
    b.line(boxId, route, l.kind, [l]);
  });
  return b.scene();
}

/** The user's own map (lay.ts) between the boxes of a drill-in view, drawn with its verdict. */
function withMap(f: Facts, scene: Scene, pair?: { a: string; b: string }): Scene {
  const boxOf = new Map<string, string>();
  const real = scene.boxes.filter((x) => !x.more);
  for (const x of real) boxOf.set(x.id, x.id);
  for (const x of real) for (const m of x.members) if (!boxOf.has(m)) boxOf.set(m, x.id);
  const focus = scene.boxes.find((x) => x.tone === 'focus');
  const added = new Map<string, Line>();
  for (const l of f.model.links ?? []) {
    if (!isIntended(l)) continue;
    // between the two apps of a pair view it already has a box of its own
    if (pair) {
      const ends = [f.unitOf.get(l.from), f.unitOf.get(l.to)];
      if (ends.includes(pair.a) && ends.includes(pair.b)) continue;
    }
    let from = boxOf.get(l.from);
    let to = boxOf.get(l.to);
    // a declared connection the code does not have must still be seen: add its far end
    if (!pair && focus && linkStatus(l) === 'missing' && (from === focus.id) !== (to === focus.id) && !(from && to)) {
      const far = from ? l.to : l.from;
      const node = f.index.byId.get(far);
      if (node) {
        scene.captions.map = 'only in your map';
        scene.boxes.push({ id: far, node, title: shortName(f, far), sub: 'not found in the code', col: from ? focus.col + 1 : focus.col - 1, group: 'map', members: [far], go: placeFor(f, far) });
        boxOf.set(far, far);
        if (from) to = far;
        else from = far;
      }
    }
    if (!from || !to || from === to) continue;
    const line: Line = { from, to, kind: l.kind, links: [l], intended: true };
    const have = added.get(lineKey(line));
    if (have) have.links.push(l);
    else added.set(lineKey(line), line);
  }
  const taken = new Set(scene.lines.map(lineKey));
  for (const [key, line] of added) if (!taken.has(key)) scene.lines.push(line);
  return scene;
}

export function sceneFor(f: Facts, place: Place, open: ReadonlySet<string>): Scene {
  if (place.level === 'unit' && f.index.byId.has(place.id) && f.type.has(place.id)) return withMap(f, unitScene(f, place.id, open));
  if (place.level === 'pair' && f.type.has(place.a) && f.type.has(place.b)) return withMap(f, pairScene(f, place.a, place.b, open), place);
  if (place.level === 'item' && f.index.byId.has(place.id) && f.unitOf.has(place.id)) return withMap(f, itemScene(f, place.id, open));
  return overviewScene(f, open);
}

/** False when a place names something the model no longer has. */
export function placeExists(f: Facts, p: Place): boolean {
  if (p.level === 'overview') return true;
  if (p.level === 'unit') return f.type.has(p.id);
  if (p.level === 'item') return f.unitOf.has(p.id);
  return f.type.has(p.a) && f.type.has(p.b);
}

// ------------------------------------------------------------------ navigation

/** Where to show a node. */
export function placeFor(f: Facts, id: string): Place {
  const n = f.index.byId.get(id);
  const u = f.unitOf.get(id);
  if (!n || !u) return OVERVIEW;
  if (n.kind === 'object' || n.kind === 'external') return { level: 'item', id };
  if (u === id && f.type.has(u)) return { level: 'unit', id };
  // the platform's own grouping boxes ("Twenty data") open the platform
  if (n.kind === 'system' && f.type.has(u)) return { level: 'unit', id: u };
  return f.type.has(id) || n.kind !== 'system' ? { level: 'item', id } : OVERVIEW;
}

/** Where to show one link: two apps side by side, else the thing at the busier end. */
export function placeForLink(f: Facts, l: SystemLink): Place {
  const from = f.index.byId.get(l.from);
  const to = f.index.byId.get(l.to);
  if (!from || !to) return OVERVIEW;
  const a = f.unitOf.get(l.from);
  const b = f.unitOf.get(l.to);
  if (a && b && a !== b && to.kind !== 'object' && APP_LIKE.has(f.type.get(a)) && APP_LIKE.has(f.type.get(b))) return { level: 'pair', a, b };
  if (to.kind === 'object') return placeFor(f, l.from);
  if (from.kind === 'object' || from.kind === 'external' || from.kind === 'scheduler' || !f.unitOf.has(l.from)) return placeFor(f, l.to);
  return placeFor(f, l.from);
}

/** The breadcrumb that leads to a place reached from outside (a link, a search hit, the URL). */
export function trailFor(f: Facts, place: Place): Place[] {
  if (place.level === 'overview') return [OVERVIEW];
  if (place.level === 'item') {
    const u = f.unitOf.get(place.id);
    if (u && u !== place.id && f.type.has(u) && f.type.get(u) !== 'external') return [OVERVIEW, { level: 'unit', id: u }, place];
  }
  if (place.level === 'pair') return [OVERVIEW, { level: 'unit', id: place.a }, place];
  return [OVERVIEW, place];
}

export function parsePlace(f: Facts, value: string | undefined): Place | undefined {
  if (!value) return undefined;
  if (value.startsWith('pair|')) {
    const [, a, b] = value.split('|');
    return a && b && f.type.has(a) && f.type.has(b) ? { level: 'pair', a, b } : undefined;
  }
  return f.index.byId.has(value) ? placeFor(f, value) : undefined;
}

export function placeTitle(f: Facts, p: Place): string {
  if (p.level === 'overview') return 'Overview';
  if (p.level === 'pair') return `${shortName(f, p.a)} ↔ ${shortName(f, p.b)}`;
  return f.type.has(p.id) ? shortName(f, p.id) : nameOf(f, p.id);
}

export interface Hit {
  id: string;
  title: string;
  sub: string;
  kind: string;
}

const HIT_ORDER = ['app', 'system', 'service', 'external', 'object', 'endpoint', 'screen', 'function', 'component', 'datastore'];

/** Name search for the "find" box: apps first, then outside services, records, routes, functions. */
export function search(f: Facts, query: string, limit = 8): Hit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/);
  const found: Array<Hit & { score: number; order: number }> = [];
  for (const [id, u] of f.unitOf) {
    const n = f.index.byId.get(id)!;
    const at = (n.name ?? '').toLowerCase();
    const score = at === q ? 0 : at.startsWith(q) || shortName(f, id).toLowerCase().startsWith(q) ? 1 : at.includes(q) ? 2 : id.toLowerCase().includes(q) ? 3 : words.length > 1 && words.every((w) => at.includes(w) || id.toLowerCase().includes(w)) ? 4 : -1;
    if (score < 0) continue;
    const order = HIT_ORDER.indexOf(n.kind);
    found.push({
      id,
      title: n.name || id,
      sub: u !== id ? `${nodeStyleOf(f.model.styles, n.kind).label} · ${shortName(f, u)}` : (f.hints.get(id) ?? nodeStyleOf(f.model.styles, n.kind).label),
      kind: n.kind,
      score,
      order: order < 0 ? HIT_ORDER.length : order,
    });
  }
  const appRank = (id: string) => {
    const i = f.apps.indexOf(id);
    return i < 0 ? f.apps.length : i;
  };
  return found
    .sort((a, b) => a.score - b.score || a.order - b.order || appRank(a.id) - appRank(b.id) || byText(a.title, b.title) || byText(a.id, b.id))
    .slice(0, limit)
    .map(({ id, title, sub, kind }) => ({ id, title, sub, kind }));
}

// ------------------------------------------------------------------ ViewGraph + column layout

export const lineKey = (l: Line) => `${l.kind}|${l.from}|${l.to}${l.intended ? '|map' : ''}`;

/** What Canvas needs beyond a ViewGraph to draw a scene. */
/** Marks what is found among the boxes. What a "+ 4 more" box stands for is found too, and marks that box. */
export function findIn(f: Facts, view: ViewGraph, scene: Scene, text: string): ViewGraph {
  const q = text.trim().toLowerCase();
  if (!q) return view;
  const has = (...words: Array<string | undefined>) => words.some((t) => t?.toLowerCase().includes(q));
  const matches: string[] = [];
  const nodes = view.nodes.map((n, i) => {
    const box = scene.boxes[i];
    const found = box.more ? (box.rest ?? []).filter((id) => has(nameOf(f, id))) : has(n.title, n.sub, n.node.name) ? [n.id] : [];
    matches.push(...found);
    return { ...n, match: found.length > 0 };
  });
  return { ...view, nodes, matches };
}

export function sceneView(scene: Scene, flags?: ReadonlyMap<string, readonly NodeFlag[]>): ViewGraph {
  const nodes: ViewNode[] = scene.boxes.map((x) => {
    // only the user's own map failures mark a box here; every other finding stays in the panel
    const own = x.members.flatMap((m) => flags?.get(m) ?? []).filter((fl) => fl.rule.startsWith('map/'));
    let level: Severity | undefined;
    for (const fl of own) level = maxSeverity(level, fl.severity);
    return {
      id: x.id,
      node: x.node,
      depth: 0,
      container: false,
      collapsed: false,
      hiddenCount: 0,
      expandable: false,
      issueCount: 0,
      flags: own,
      flagLevel: level,
      match: false,
      title: x.title,
      sub: x.sub,
      tone: x.tone,
      action: x.more ? 'more' : x.go || x.picks ? 'open' : x.list ? 'list' : undefined,
    };
  });
  const edges: ViewEdge[] = scene.lines.map((l) => {
    const status = l.links.map(linkStatus);
    return {
      key: lineKey(l),
      kind: l.kind,
      from: l.from,
      to: l.to,
      links: l.links,
      inferred: l.links.length > 0 && l.links.every((x) => x.confidence === 'inferred'),
      intended: !!l.intended,
      status: status.includes('missing') ? 'missing' : l.intended && status.length && status.every((s) => s === 'confirmed') ? 'confirmed' : undefined,
      lifted: false,
      label: l.label,
      plain: l.plain,
      dashed: l.dashed,
      weak: l.weak,
      tip: l.tip,
    };
  });
  edges.sort((a, b) => byText(a.key, b.key));
  const rep = new Map<string, string>();
  for (const x of scene.boxes) rep.set(x.id, x.id);
  for (const x of scene.boxes) for (const m of x.members) if (!rep.has(m)) rep.set(m, x.id);
  return { nodes, edges, nested: [], hiddenLinks: 0, shownLinks: edges.reduce((n, e) => n + e.links.length, 0), filteredNodes: rep.size, matches: [], rep };
}

const COL_GAP = 110;
const ROW_GAP = 10;
const GROUP_GAP = 24;
export const CAPTION_H = 17;
export const PAD = 14;
const MIN_W = 172;
const MAX_W = 268;

export function boxWidth(title: string, sub: string): number {
  const w = NAME_X + Math.max(textWidth(title), textWidth(sub, SMALL)) + 14;
  return Math.max(MIN_W, Math.min(MAX_W, Math.ceil(w)));
}

/** The boxes of a scene in their columns, groups under captions: how high and wide everything is, before anything has a place from left to right. */
export function stackBoxes(scene: Scene, heightOf: (box: Box) => number) {
  const cols = [...new Set(scene.boxes.map((x) => x.col))].sort((a, b) => a - b);
  const widths = cols.map((c) =>
    Math.max(
      ...scene.boxes.filter((x) => x.col === c).map((x) => boxWidth(x.title, x.sub)),
      ...scene.boxes.filter((x) => x.col === c && scene.captions[x.group]).map((x) => Math.min(MAX_W, Math.ceil(textWidth(scene.captions[x.group], SMALL)))),
    ),
  );
  /** `at`: which column it stands in, counted from the left. */
  const boxes: Array<{ box: Box; at: number; y: number; h: number }> = [];
  const captions: Array<{ text: string; at: number; y: number }> = [];
  const heights = cols.map((c, at) => {
    const column = scene.boxes.filter((box) => box.col === c);
    let y = PAD;
    for (const group of [...new Set(column.map((box) => box.group))]) {
      if (y > PAD) y += GROUP_GAP - ROW_GAP;
      if (scene.captions[group]) {
        captions.push({ text: scene.captions[group], at, y: y + 11 });
        y += CAPTION_H;
      }
      for (const box of column.filter((it) => it.group === group)) {
        const h = heightOf(box);
        boxes.push({ box, at, y, h });
        y += h + ROW_GAP;
      }
    }
    return y - ROW_GAP + PAD;
  });
  return { cols, widths, boxes, captions, heights };
}

/** Boxes stacked in columns, groups under captions, right-angled lines between columns. Instant. */
export function columnLayout(scene: Scene, view: ViewGraph): SysLayout {
  const vn = new Map(view.nodes.map((n) => [n.id, n]));
  const { cols, widths, boxes, captions: heads, heights } = stackBoxes(scene, (box) => (box.sub ? TALL_H : LEAF_H));
  const left = (i: number) => PAD + widths.slice(0, i).reduce((sum, w) => sum + w + COL_GAP, 0);
  const placed = new Map<string, SysPNode & { col: number }>(
    boxes.map(({ box, at, y, h }) => [box.id, { id: box.id, x: left(at), y, w: widths[at], h, depth: 0, container: false, vn: vn.get(box.id)!, col: cols[at] }]),
  );
  const captions: NonNullable<SysLayout['captions']> = heads.map((c) => ({ x: left(c.at), y: c.y, text: c.text, col: cols[c.at] }));
  const height = Math.max(0, ...heights);
  cols.forEach((c, i) => {
    if (!scene.centred.includes(c)) return;
    const shift = (height - heights[i]) / 2;
    for (const p of placed.values()) if (p.col === c) p.y += shift;
    for (const cap of captions) if (cap.col === c) cap.y += shift;
  });

  // Lines between the same two boxes are spread so that each can be followed.
  const pairKey = (e: ViewEdge) => [e.from, e.to].sort().join('>');
  const perPair = new Map<string, number>();
  for (const e of view.edges) perPair.set(pairKey(e), (perPair.get(pairKey(e)) ?? 0) + 1);
  const used = new Map<string, number>();
  const degree = new Map<string, number>();
  for (const e of view.edges) {
    degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
    degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
  }
  // Every box has its own way down each gap between two columns, so that its lines run together and those of others apart.
  const drawn = view.edges.flatMap((e) => {
    const a = placed.get(e.from);
    const z = placed.get(e.to);
    if (!a || !z) return [];
    const n = perPair.get(pairKey(e))!;
    const k = used.get(pairKey(e)) ?? 0;
    used.set(pairKey(e), k + 1);
    const off = (k - (n - 1) / 2) * 7;
    const [ay, zy] = [a.y + a.h / 2 + off, z.y + z.h / 2 + off];
    const [i, j] = [cols.indexOf(a.col), cols.indexOf(z.col)];
    // the gap at the right of column `gap`: beside the box where the line starts
    const gap = j < i ? i - 1 : i;
    return [{ e, a, z, ay, zy, same: i === j, back: j < i, gap, way: `${a.id} ${off}` }];
  });
  const ways = new Map<number, string[]>();
  for (const d of [...drawn].sort((p, q) => Number(p.zy > p.ay) - Number(q.zy > q.ay) || (p.zy > p.ay ? q.ay - p.ay : p.ay - q.ay))) {
    if (Math.abs(d.zy - d.ay) < 0.5 && !d.same) continue;
    const list = ways.get(d.gap) ?? [];
    if (!list.includes(d.way)) list.push(d.way);
    ways.set(d.gap, list);
  }
  const wayX = (gap: number, way: string): number => {
    const list = ways.get(gap)!;
    const from = left(gap) + widths[gap];
    return from + 16 + ((list.indexOf(way) + 0.5) * (COL_GAP - 32)) / list.length;
  };
  /** The room between two columns, beside a box. */
  const gapAt = (b: SysPNode, right: boolean): [number, number] => (right ? [b.x + b.w, b.x + b.w + COL_GAP] : [b.x - COL_GAP, b.x]);
  const edges: SysPEdge[] = drawn.map(({ e, a, z, ay, zy, same, back, gap, way }) => {
    const start = { x: back ? a.x : a.x + a.w, y: ay };
    const end = { x: same ? z.x + z.w : back ? z.x + z.w : z.x, y: zy };
    const turn = same || Math.abs(zy - ay) >= 0.5 ? wayX(gap, way) : undefined;
    const points = turn === undefined ? [start, { x: end.x, y: ay }] : [start, { x: turn, y: ay }, { x: turn, y: zy }, end];
    // A label sits nearer the end with fewer lines, where the lines are still apart.
    const first = (degree.get(e.from) ?? 0) <= (degree.get(e.to) ?? 0);
    const atStart = first && points.length > 2;
    const [p, q] = first || points.length === 2 ? points : points.slice(2);
    const labelRoom = atStart ? gapAt(a, !back) : gapAt(z, same || back);
    return { key: e.key, from: e.from, to: e.to, points, ve: e, labelAt: { x: (p.x + q.x) / 2, y: q.y }, labelRoom };
  });
  return {
    width: cols.length ? left(cols.length) - COL_GAP + PAD : 0,
    height,
    nodes: [...placed.values()],
    edges,
    captions,
  };
}
