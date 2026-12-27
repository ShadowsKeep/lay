/**
 * The ripple of a function or route as a diagram, in the column layout of the focus views:
 *
 *   started by + it reads | the subject | it changes, sets off, sends, shows | saving wakes, who else uses it
 *
 * and a further column for what a woken function changes. Every box and line comes from `rippleFor`; nothing is added. A side with nothing on it says so in a
 * note box rather than disappearing. A line that rests on the record alone (the fields are not known) is
 * drawn weaker and says why. No DOM, deterministic.
 */
import { compareStrings } from '../../../src/model/types';
import type { How, Ripple, Site, Use } from '../../../src/system/ripple';
import type { SystemModel, SystemNode } from '../../../src/system/types';
import { many } from '../util';
import type { Box, Line, Scene } from './focus';
import { nodeStyleOf } from './graph';
import { wakeText } from './ripple-text';

export type Action =
  /** Another function or route: show its diagram. */
  | { type: 'open'; id: string }
  /** A record read, changed, or changed by something this sets off. */
  | { type: 'record'; objectId: string; side: 'read' | 'change' | 'after' }
  /** The uses of a record that cannot be matched by field, listed. */
  | { type: 'same'; objectId: string }
  /** A thing with only a name and code lines: a caller, a timer, an outside service, a screen. */
  | { type: 'info'; id: string; title?: string; sites?: Site[] }
  | { type: 'more'; key: string };

/** The page that a double click on a box opens. The function's own page is open already; a service or a timer has none. */
export function opensTo(action: Action | undefined, self: string): { page: 'function' | 'fields'; id: string } | undefined {
  if (action?.type === 'open') return action.id === self ? undefined : { page: 'function', id: action.id };
  if (action?.type === 'record' || action?.type === 'same') return { page: 'fields', id: action.objectId };
  return undefined;
}

export interface RippleDiagram {
  scene: Scene;
  actions: Map<string, Action>;
}

/** Boxes shown in one list before the rest fold into one. */
const CAP = 8;
/** Above this many, same-record uses become one summary box. */
const SAME_EACH = 5;
/** Longest box title the layout shows in full. */
const TITLE = 31;

const SAME_TIP = 'uses the same record; which fields is not known';
const MAY_TIP = 'saving it may start this; which fields is not known';
const RANK: readonly How[] = ['wakes', 'may wake', 'selects', 'reads', 'writes'];

/** A long route keeps its method and the end of its path, which is what tells routes apart. */
export function shortName(node: SystemNode, max = TITLE): string {
  const name = node.name;
  if (name.length <= max) return name;
  const gap = node.kind === 'endpoint' ? name.indexOf(' ') : -1;
  if (gap < 0) return `${name.slice(0, max - 1)}…`;
  const method = name.slice(0, gap);
  return `${method} …${name.slice(name.length - (max - method.length - 2))}`;
}

/** What a box calls the kind of thing it is. */
const kindName = (model: SystemModel, node: SystemNode) => (node.kind === 'endpoint' ? 'route' : nodeStyleOf(model.styles, node.kind).label);

export function rippleScene(model: SystemModel, ripple: Ripple, open: ReadonlySet<string>): RippleDiagram {
  const byId = new Map(model.nodes.map((n) => [n.id, n]));
  const boxes = new Map<string, Box>();
  const lines = new Map<string, Line>();
  const actions = new Map<string, Action>();
  const captions: Record<string, string> = {};
  const subject = ripple.fn;
  const self = subject.id;

  const synthetic = (id: string, kind: string, name: string): SystemNode => ({ id, kind, name, pack: 'ripple' });
  const nodeOf = (id: string, kind = 'function'): SystemNode => byId.get(id) ?? synthetic(id, kind, id);

  const add = (box: Box, action?: Action): string => {
    if (boxes.has(box.id)) return box.id;
    // one that can be picked looks like it
    if (action && action.type !== 'more') box = { ...box, picks: true };
    boxes.set(box.id, box);
    if (action) actions.set(box.id, action);
    return box.id;
  };
  const note = (id: string, col: number, group: string, title: string, sub: string) => add({ id: `note:${id}`, node: synthetic(`note:${id}`, 'more', title), title, sub, col, group, tone: 'note', members: [] });

  const line = (from: string, to: string, kind: string, extra: Partial<Line> = {}) => {
    const key = `${kind}|${from}|${to}`;
    const have = lines.get(key);
    // the same words in the same order, whichever was found first: lines that say the same go into a box as one
    const said = (...labels: Array<string | undefined>) => {
      const place = (word: string) => RANK.indexOf(word as How) + 1 || RANK.length + 1;
      return [...new Set(labels.flatMap((l) => l?.split(', ') ?? []))].sort((a, b) => place(a) - place(b)).join(', ');
    };
    // a line that is certain for one reason stays certain, and says only what is certain
    if (!have || (have.weak && !extra.weak)) lines.set(key, { from, to, kind, links: [], ...extra });
    else if (extra.label && !(extra.weak && !have.weak)) have.label = said(have.label, extra.label);
  };

  /** The first CAP of a list, plus one box that stands for the rest; `draw` gets each item's box id. */
  function list<T>(items: readonly T[], key: string, col: number, noun: string, draw: (item: T) => string, rest: (boxId: string, item: T) => void): void {
    const folded = items.length > CAP + 1;
    const shown = folded && !open.has(key) ? items.slice(0, CAP) : items;
    for (const item of shown) draw(item);
    if (!folded) return;
    const hidden = items.slice(shown.length);
    const opened = open.has(key);
    const id = `more:${key}`;
    const title = opened ? 'Show fewer' : `+ ${hidden.length} more`;
    add(
      {
        id,
        node: synthetic(id, 'more', title),
        title,
        sub: opened ? `hide the extra ${noun}` : `click to show the ${noun}`,
        col,
        group: key,
        tone: 'more',
        members: [],
        more: key,
      },
      { type: 'more', key },
    );
    for (const item of hidden) rest(id, item);
  }

  // ------------------------------------------------------------------ the subject
  add(
    {
      id: self,
      node: subject,
      title: shortName(subject),
      sub: `${kindName(model, subject)}${ripple.app ? ` · ${ripple.app.name}` : ''}`,
      col: 1,
      group: 'subject',
      tone: 'focus',
      members: [self],
    },
    { type: 'info', id: self },
  );

  // ------------------------------------------------------------------ what starts it
  captions.started = 'started by';
  const route = subject.kind === 'endpoint';
  if (route) {
    const id = add({ id: 'start:request', node: synthetic('start:request', 'endpoint', 'request'), title: 'a web request', sub: 'to this route', col: 0, group: 'started', members: [] }, { type: 'info', id: 'start:request', title: 'a web request', ...(subject.file ? { sites: [{ file: subject.file, line: subject.line ?? 1 }] } : {}) });
    line(id, self, 'http');
  }
  const starters = ripple.wake.map((w, i) => {
    const target = w.from;
    const node = target ? nodeOf(target) : undefined;
    const id = `start:${target ?? i}`;
    const kind = w.kind === 'cron' ? 'scheduler' : w.kind === 'event' ? 'object' : 'system';
    const title = node ? shortName(node) : w.kind === 'cron' ? (w.words ?? w.text) : w.kind === 'event' ? w.text : wakeText(w);
    const sub =
      w.kind === 'cron'
        ? 'timer'
        : w.kind === 'event'
          ? w.onlyFields?.length
            ? `only when ${w.onlyFields.join(', ')}`
            : 'record saved'
          : w.kind === 'sent'
            ? 'sends it'
            : w.kind === 'install'
              ? 'install step'
              : node?.kind === 'app'
                ? 'calls it from its code'
                : 'calls it';
    const opens = node && (node.kind === 'function' || node.kind === 'endpoint');
    return { id, target, box: { id, node: node ?? synthetic(id, kind, title), title, sub, col: 0, group: 'started', members: target ? [target] : [] } satisfies Box, action: (opens ? { type: 'open', id: target! } : { type: 'info', id: target ?? id, title, ...(w.sites ? { sites: w.sites } : {}) }) satisfies Action, kind: w.kind };
  });
  const startKind = (k: string) => (k === 'sent' ? 'emits' : k === 'call' || k === 'route' ? 'http' : 'triggers');
  const kindOfStart = new Map(starters.map((s) => [s.id, startKind(s.kind)]));
  list(
    starters,
    'started',
    0,
    'starters',
    (s) => {
      add(s.box, s.action);
      line(s.id, self, kindOfStart.get(s.id)!);
      return s.id;
    },
    (more, s) => line(more, self, kindOfStart.get(s.id)!),
  );
  if (!route && !starters.length) note('started', 0, 'started', 'nothing in the code', 'no starter was found');

  // ------------------------------------------------------------------ what it reads
  captions.reads = 'it reads';
  const undetailed = new Set(ripple.undetailed);
  const records = <T extends { objectId: string; object: string; field?: string }>(rows: readonly T[]) => {
    const out = new Map<string, { object: string; fields: string[]; rows: T[] }>();
    for (const r of rows) {
      let have = out.get(r.objectId);
      if (!have) out.set(r.objectId, (have = { object: r.object, fields: [], rows: [] }));
      if (r.field) have.fields.push(r.field);
      have.rows.push(r);
    }
    return [...out];
  };
  const fieldsText = (id: string, fields: string[], none = 'whole record') => (fields.length ? fields.join(', ') : undetailed.has(id) ? 'fields not read' : none);

  const reads = records(ripple.relies);
  list(
    reads,
    'reads',
    0,
    'records read',
    ([objectId, r]) => {
      const id = add({ id: `read:${objectId}`, node: nodeOf(objectId, 'object'), title: r.object, sub: fieldsText(objectId, r.fields), col: 0, group: 'reads', members: [objectId] }, { type: 'record', objectId, side: 'read' });
      line(id, self, 'reads');
      return id;
    },
    (more) => line(more, self, 'reads'),
  );
  if (!reads.length) note('reads', 0, 'reads', 'no record reads', 'none in the scanned code');

  // ------------------------------------------------------------------ what it changes
  captions.changes = 'it changes';
  const changes = records(ripple.changes);
  const dynamic = new Set(ripple.moreFields.map((m) => m.objectId));
  /** The box that stands for a changed record (its own, or the folded list). */
  const changeBox = new Map<string, string>();
  // a line is labelled only when the code says what kind of write it is; the colour already says "writes"
  const opsOf = (rows: Ripple['changes']) => [...new Set(rows.flatMap((c) => c.ops))].join(', ') || undefined;
  list(
    changes,
    'changes',
    2,
    'records changed',
    ([objectId, r]) => {
      const runTime = dynamic.has(objectId);
      const sub = `${runTime && r.fields.length ? 'more at run time; ' : ''}${fieldsText(objectId, r.fields, runTime ? 'fields decided at run time' : 'whole record')}`;
      const id = add({ id: `change:${objectId}`, node: nodeOf(objectId, 'object'), title: r.object, sub, col: 2, group: 'changes', members: [objectId] }, { type: 'record', objectId, side: 'change' });
      changeBox.set(objectId, id);
      line(self, id, 'writes', { label: opsOf(r.rows) });
      return id;
    },
    (more, [objectId]) => {
      changeBox.set(objectId, more);
      line(self, more, 'writes');
    },
  );
  if (!changes.length) note('changes', 2, 'changes', 'no record writes', 'none in the scanned code');

  // ------------------------------------------------------------------ what it sets off
  captions.setsoff = 'it sets off';
  /** Records whose saved change wakes a function. */
  const wakers = new Map<string, string[]>();
  for (const c of ripple.changes) {
    for (const u of c.others) {
      if (u.how.includes('wakes')) wakers.set(u.fn, [...new Set([...(wakers.get(u.fn) ?? []), c.objectId])]);
    }
  }
  const offBox = new Map<string, string>();
  const drawOff = (boxId: string, s: Ripple['setsOff'][number]) => {
    offBox.set(s.fn, boxId);
    if (s.how === 'saving wakes') for (const objectId of wakers.get(s.fn) ?? []) line(changeBox.get(objectId)!, boxId, 'triggers', { dashed: true });
    else line(self, boxId, s.how === 'handled by' ? 'webhook' : 'emits');
  };
  // what this starts itself sits beside its changes; what a saved record wakes sits right of the record
  const offList = (items: Ripple['setsOff'], key: string, col: number, noun: string) =>
    list(
      items,
      key,
      col,
      noun,
      (s) => {
        const node = nodeOf(s.fn);
        const sends = s.sends.length ? ` · calls ${s.sends.length === 1 ? s.sends[0] : `${s.sends.length} services`}` : '';
        const id = add({ id: `off:${s.fn}`, node, title: shortName(node), sub: `${s.how}${s.more ? ', goes further' : ''}${sends}`, col, group: key, members: [s.fn] }, { type: 'open', id: s.fn });
        drawOff(id, s);
        return id;
      },
      drawOff,
    );
  captions.woken = 'saving it wakes';
  offList(
    ripple.setsOff.filter((s) => s.how !== 'saving wakes'),
    'setsoff',
    2,
    'functions set off',
  );
  offList(
    ripple.setsOff.filter((s) => s.how === 'saving wakes'),
    'woken',
    3,
    'functions woken',
  );
  const woken = new Set(ripple.setsOff.filter((s) => s.how === 'saving wakes').map((s) => s.fn));

  // ------------------------------------------------------------------ what it sends and shows
  captions.sends = 'it sends to';
  const sends = [...new Map(ripple.sends.map((s) => [s.to, s])).values()];
  list(
    sends,
    'sends',
    2,
    'services',
    (s) => {
      const node = nodeOf(s.to, 'external');
      const methods = [...new Set(ripple.sends.filter((o) => o.to === s.to).flatMap((o) => (o.method ? [o.method] : [])))];
      const sub = `${node.kind === 'endpoint' ? 'route' : 'outside service'}${methods.length ? ` · ${methods.join(', ')}` : ''}`;
      const calls = ripple.sends.filter((o) => o.to === s.to).flatMap((o) => o.sites);
      const sites = [...new Map(calls.map((c) => [`${c.file}:${c.line}`, c])).values()];
      const id = add({ id: `send:${s.to}`, node, title: shortName(node), sub, col: 2, group: 'sends', members: [s.to] }, node.kind === 'endpoint' ? { type: 'open', id: s.to } : { type: 'info', id: s.to, sites });
      line(self, id, 'http');
      return id;
    },
    (more) => line(self, more, 'http'),
  );
  captions.shows = 'it shows';
  list(
    ripple.shows,
    'shows',
    2,
    'screens',
    (s) => {
      const id = add({ id: `show:${s.to}`, node: nodeOf(s.to, 'screen'), title: s.name, sub: 'screen', col: 2, group: 'shows', members: [s.to] }, { type: 'info', id: s.to, sites: s.sites });
      line(self, id, 'renders');
      return id;
    },
    (more) => line(self, more, 'renders'),
  );

  // ------------------------------------------------------------------ who else uses what it changes
  captions.users = 'who else uses it';
  /** fn -> record -> how, from field matches. */
  const exact = new Map<string, Map<string, Set<How>>>();
  for (const c of ripple.changes) {
    for (const u of c.others) {
      // a function that only wakes is already drawn as set off
      const how = u.fn !== self && offBox.has(u.fn) ? u.how.filter((h) => h !== 'wakes') : u.how;
      if (!how.length) continue;
      // a woken function is one box: its other uses of the record are further lines into it
      if (woken.has(u.fn)) {
        const kind = how.every((h) => h === 'writes') ? 'writes' : 'reads';
        line(changeBox.get(c.objectId)!, offBox.get(u.fn)!, kind, { label: how.join(', ') });
        continue;
      }
      let records_ = exact.get(u.fn);
      if (!records_) exact.set(u.fn, (records_ = new Map()));
      const set = records_.get(c.objectId) ?? new Set<How>();
      for (const h of how) set.add(h);
      records_.set(c.objectId, set);
    }
  }
  const rank = (m: Map<string, Set<How>>) => Math.min(...[...m.values()].flatMap((s) => [...s].map((h) => RANK.indexOf(h))));
  const order = (a: string, b: string) => (nodeOf(a).kind === nodeOf(b).kind ? compareStrings(nodeOf(a).name, nodeOf(b).name) || compareStrings(a, b) : nodeOf(a).kind === 'function' ? -1 : 1);

  interface User {
    fn: string;
    edges: Array<{ objectId: string; how: How[]; weak: boolean }>;
  }
  const users = new Map<string, User>();
  const userOf = (fn: string): User => {
    let u = users.get(fn);
    if (!u) users.set(fn, (u = { fn, edges: [] }));
    return u;
  };
  for (const fn of [...exact.keys()].sort((a, b) => rank(exact.get(a)!) - rank(exact.get(b)!) || order(a, b))) {
    for (const [objectId, how] of exact.get(fn)!) userOf(fn).edges.push({ objectId, how: RANK.filter((h) => how.has(h)), weak: false });
  }
  const summaries: Array<{ objectId: string; object: string; uses: Use[] }> = [];
  const weakKind = (uses: Array<{ how: How[] }>) => (uses.every((u) => u.how.every((h) => h === 'may wake')) ? 'triggers' : uses.every((u) => u.how.includes('writes')) ? 'writes' : 'reads');
  for (const same of ripple.sameRecord) {
    if (same.uses.length > SAME_EACH) {
      summaries.push(same);
      continue;
    }
    for (const u of same.uses) if (woken.has(u.fn)) userLine(offBox.get(u.fn)!, { objectId: same.objectId, how: u.how, weak: true });
    const writes = (u: Use) => (u.how.includes('writes') ? 0 : 1);
    for (const u of same.uses.filter((o) => !woken.has(o.fn)).sort((a, b) => writes(a) - writes(b) || order(a.fn, b.fn))) userOf(u.fn).edges.push({ objectId: same.objectId, how: u.how, weak: true });
  }

  function userLine(boxId: string, e: User['edges'][number]) {
    const from = changeBox.get(e.objectId)!;
    if (e.weak) {
      // "may wake" is not a use of the record: it is drawn as what it is, beside any read or write
      if (e.how.includes('may wake')) line(from, boxId, 'triggers', { weak: true, label: 'may wake', tip: MAY_TIP });
      const used = e.how.filter((h) => h !== 'may wake');
      if (used.length) line(from, boxId, weakKind([{ how: used }]), { weak: true, label: 'same record', tip: SAME_TIP });
      return;
    }
    const kind = e.how.includes('wakes') ? 'triggers' : e.how.every((h) => h === 'writes') ? 'writes' : 'reads';
    line(from, boxId, kind, { label: e.how.join(', '), ...(kind === 'triggers' ? { dashed: true } : {}) });
  }
  list(
    [...users.values()],
    'users',
    3,
    'functions and routes',
    (u) => {
      const node = nodeOf(u.fn);
      const sub = u.fn === self ? 'itself' : kindName(model, node);
      const id = add({ id: `user:${u.fn}`, node, title: shortName(node), sub, col: 3, group: 'users', members: [u.fn] }, { type: 'open', id: u.fn });
      for (const e of u.edges) userLine(id, e);
      return id;
    },
    (more, u) => u.edges.forEach((e) => userLine(more, e)),
  );
  let summed = 0;
  for (const s of summaries) {
    // a folded record keeps its summary folded with it
    if (changeBox.get(s.objectId) !== `change:${s.objectId}`) continue;
    const writers = s.uses.filter((u) => u.how.includes('writes')).length;
    const readers = s.uses.filter((u) => u.how.includes('reads')).length;
    const may = s.uses.filter((u) => u.how.includes('may wake')).length;
    const sub = [writers ? `${writers} write` : '', readers ? `${readers} read` : '', may ? `${may} may wake` : ''].filter(Boolean).join(' · ');
    const id = add(
      { id: `same:${s.objectId}`, node: nodeOf(s.objectId, 'object'), title: `${many(s.uses.length, 'other')} use${s.uses.length === 1 ? 's' : ''} it`, sub, col: 3, group: 'users', members: s.uses.map((u) => u.fn) },
      { type: 'same', objectId: s.objectId },
    );
    const kind = weakKind(s.uses);
    line(changeBox.get(s.objectId)!, id, kind, { weak: true, ...(kind === 'triggers' ? { label: 'may wake', tip: MAY_TIP } : { label: 'same record', tip: SAME_TIP }) });
    summed++;
  }
  if (changes.length && !users.size && !summed) {
    if (summaries.length) note('users', 3, 'users', 'others use them', 'open + more to see who');
    else note('users', 3, 'users', 'no one else', 'no other function or route');
  }

  // ------------------------------------------------------------------ what the set-off functions change
  captions.after = 'what those change';
  const after = new Map<string, { object: string; by: string[] }>();
  const afterCol = (by: string[]) => (by.some((fn) => woken.has(fn)) ? 4 : 3);
  for (const s of ripple.setsOff) {
    for (const c of s.changes) {
      let have = after.get(c.objectId);
      if (!have) after.set(c.objectId, (have = { object: c.object, by: [] }));
      have.by.push(s.fn);
    }
  }
  list(
    [...after],
    'after',
    // the box for the rest stands right of everything that changes one of them
    Math.max(3, ...[...after.values()].map((a) => afterCol(a.by))),
    'records',
    ([objectId, a]) => {
      const id = add({ id: `after:${objectId}`, node: nodeOf(objectId, 'object'), title: a.object, sub: `changed by ${a.by.length === 1 ? nodeOf(a.by[0]).name : many(a.by.length, 'function')}`, col: afterCol(a.by), group: 'after', members: [objectId] }, { type: 'record', objectId, side: 'after' });
      for (const fn of a.by) line(offBox.get(fn)!, id, 'writes');
      return id;
    },
    (more, [, a]) => a.by.forEach((fn) => line(offBox.get(fn)!, more, 'writes')),
  );

  const used = new Set([...boxes.values()].map((b) => b.group));
  for (const group of Object.keys(captions)) if (!used.has(group)) delete captions[group];
  return { scene: { boxes: [...boxes.values()], lines: [...lines.values()], captions, centred: [], notes: [] }, actions };
}
