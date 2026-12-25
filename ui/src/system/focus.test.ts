import { describe, expect, it } from 'vitest';
import type { SystemLink, SystemModel, SystemNode } from '../../../src/system/types';
import { decorateView } from '../live/decorate';
import { NOW, linkStats, nodeStats, overlay } from '../live/fixtures';
import {
  buildFacts,
  columnLayout,
  findIn,
  lineKey,
  parsePlace,
  pickString,
  pickedAt,
  pickedIn,
  pinned,
  placeFor,
  placeForLink,
  placeString,
  relation,
  relations,
  sceneFor,
  sceneView,
  search,
  trailFor,
  type Scene,
} from './focus';
import { buildIndex } from './graph';

const node = (id: string, kind: string, name: string, extra: Partial<SystemNode> = {}): SystemNode => ({ id, kind, name, pack: 'twenty', ...extra });
const link = (kind: string, from: string, to: string, extra: Partial<SystemLink> = {}): SystemLink => ({
  id: `${kind}|${from}|${to}`,
  kind,
  from,
  to,
  pack: 'twenty',
  confidence: 'declared',
  evidence: [{ file: `${from}.ts`, line: 1, col: 1, text: 'x' }],
  ...extra,
});

/** A platform with two records, two apps (and an old copy of one inside the platform's repo), one outside service. */
function model(extraNodes: SystemNode[] = [], extraLinks: SystemLink[] = []): SystemModel {
  const app = (id: string, name: string, dir: string) => node(id, 'app', name, { parent: 'sys', file: `${dir}/src/app.ts` });
  const fn = (id: string, parent: string) => node(id, 'function', id, { parent });
  const nodes = [
    node('sys', 'system', 'Twenty', { file: 'fork/packages/server/package.json' }),
    node('person', 'object', 'person', { parent: 'sys' }),
    node('note', 'object', 'note', { parent: 'sys' }),
    app('ship', 'Acme Shipping', 'shipping'),
    app('proc', 'Acme Processes', 'processes'),
    app('copy', 'Acme Processes', 'fork/packages/apps/processes'),
    app('idle', 'Acme Idle', 'idle'),
    fn('ship.send', 'ship'),
    fn('proc.onPerson', 'proc'),
    fn('copy.onPerson', 'copy'),
    node('proc.route', 'endpoint', 'POST /s/in', { parent: 'proc' }),
    node('proc.hook', 'function', 'hook', { parent: 'proc' }),
    node('resend', 'external', 'Resend', { pack: 'http' }),
    node('env', 'config', 'env/.env.example', { pack: 'env' }),
    ...extraNodes,
  ];
  const links = [
    link('writes', 'ship.send', 'person'),
    link('reads', 'ship.send', 'note'),
    link('reads', 'proc', 'note'),
    link('triggers', 'person', 'proc.onPerson'),
    link('triggers', 'person', 'copy.onPerson'),
    link('http', 'ship.send', 'proc.route'),
    link('http', 'ship.send', 'resend'),
    link('webhook', 'resend', 'proc.route'),
    link('http', 'proc.route', 'proc.hook'),
    ...extraLinks,
  ];
  return { version: 1, root: '/r', rootName: 'r', generatedAt: '', nodes, links, issues: [], packs: [], styles: { nodes: {}, links: {} } };
}

const facts = (m = model()) => buildFacts(m, buildIndex(m));
const titles = (s: Scene) => s.boxes.map((b) => b.title).sort();
const lines = (s: Scene) => s.lines.map((l) => `${l.kind} ${l.from} ${l.to}`).sort();
const none = new Set<string>();

describe('units', () => {
  it('puts every node in its app, the platform, or itself, and leaves config out', () => {
    const f = facts();
    expect(f.unitOf.get('ship.send')).toBe('ship');
    expect(f.unitOf.get('person')).toBe('sys');
    expect(f.unitOf.get('resend')).toBe('resend');
    expect(f.unitOf.has('env')).toBe(false);
    expect(f.platforms).toEqual(['sys']);
    expect(f.type.get('ship')).toBe('app');
  });

  it('drops a shared first word, tags only the copy inside the platform repo, and ranks it last', () => {
    const f = facts();
    expect(f.short.get('ship')).toBe('Shipping');
    expect(f.short.get('proc')).toBe('Processes');
    expect(f.short.get('copy')).toBe('Processes (fork)');
    expect(f.apps[f.apps.length - 1]).toBe('copy');
    expect(f.apps[0]).toBe('proc');
  });

  it('treats a compose project as its services, and keeps the platform’s own services inside it', () => {
    const m = model(
      [
        node('dep', 'system', '.'),
        node('server', 'service', 'server', { parent: 'dep' }),
        node('web', 'service', 'web', { parent: 'dep' }),
        node('db', 'datastore', 'db', { parent: 'dep' }),
      ],
      [link('contains', 'sys', 'server'), link('depends-on', 'server', 'db')],
    );
    const f = facts(m);
    expect(f.unitOf.get('server')).toBe('sys');
    expect(f.unitOf.get('db')).toBe('sys');
    expect(f.services).toEqual(['web']);
  });
});

describe('relations', () => {
  it('finds direct calls, records that start functions and shared records', () => {
    const r = relation(facts(), 'ship', 'proc');
    expect(r.out.map((l) => l.to)).toEqual(['proc.route']);
    expect(r.startsOut.map((x) => [x.record, x.functions])).toEqual([['person', 1]]);
    expect(r.startsIn).toEqual([]);
    expect(r.shared).toEqual(['note']);
  });

  it('lists connected apps, the copy last, and nothing for an app that touches nothing', () => {
    const f = facts();
    expect(relations(f, 'ship').map((r) => r.other)).toEqual(['proc', 'copy']);
    expect(relations(f, 'idle')).toEqual([]);
  });
});

describe('scenes', () => {
  it('overview: platform, apps and outside services, one line per app to the platform', () => {
    const s = sceneFor(facts(), { level: 'overview' }, none);
    expect(titles(s)).toEqual(['Idle', 'Processes', 'Processes (fork)', 'Resend', 'Shipping', 'Twenty']);
    expect(s.boxes.some((b) => b.node.kind === 'function' || b.node.kind === 'config')).toBe(false);
    expect(lines(s)).toContain('writes ship sys');
    expect(lines(s)).toContain('http ship proc');
    expect(lines(s).filter((l) => l.startsWith('writes ship') || l.startsWith('reads ship'))).toHaveLength(1);
    expect(s.lines.find((l) => l.from === 'ship' && l.to === 'proc')!.go).toEqual({ level: 'pair', a: 'ship', b: 'proc' });
  });

  it('overview: caps a long app list behind one box that opens it', () => {
    const more = Array.from({ length: 12 }, (_, i) => node(`x${i}`, 'app', `Extra ${i}`, { parent: 'sys' }));
    const f = facts(model(more));
    const closed = sceneFor(f, { level: 'overview' }, none);
    const box = closed.boxes.find((b) => b.more === 'apps')!;
    expect(box.title).toBe('+ 8 more apps');
    expect(closed.boxes.filter((b) => b.node.kind === 'app')).toHaveLength(8);
    const open = sceneFor(f, { level: 'overview' }, new Set(['apps']));
    expect(open.boxes.filter((b) => b.node.kind === 'app')).toHaveLength(16);
    expect(open.boxes.find((b) => b.more === 'apps')!.title).toBe('Show fewer');
  });

  it('unit: what starts it, connected apps, records and outside services, nothing else', () => {
    const s = sceneFor(facts(), { level: 'unit', id: 'ship' }, none);
    expect(titles(s)).toEqual(['Processes', 'Processes (fork)', 'Resend', 'Shipping', 'note', 'person']);
    expect(s.boxes.find((b) => b.id === 'proc')!.go).toEqual({ level: 'pair', a: 'ship', b: 'proc' });
    expect(lines(s)).toContain('writes ship person');
    expect(lines(s)).toContain('reads note ship');
    expect(lines(s)).toContain('http ship resend');
  });

  it('pair: only the two apps and what lies between them', () => {
    const s = sceneFor(facts(), { level: 'pair', a: 'ship', b: 'proc' }, none);
    const ids = s.boxes.map((b) => b.id);
    expect(ids).toContain('ship');
    expect(ids).toContain('proc');
    expect(ids).toContain('proc.route');
    expect(ids).toContain('person');
    expect(ids).not.toContain('copy');
    expect(ids).not.toContain('resend');
    expect(lines(s)).toContain('writes ship person');
    expect(s.lines.find((l) => l.from === 'person' && l.to === 'proc')!.dashed).toBe(true);
    // both only read `note`: folded into one box until asked for
    expect(ids).not.toContain('note');
    expect(s.boxes.find((b) => b.more === 'readonly')!.title).toBe('1 record');
    expect(sceneFor(facts(), { level: 'pair', a: 'ship', b: 'proc' }, new Set(['readonly'])).boxes.map((b) => b.id)).toContain('note');
  });

  it('pair: says so when there is no connection', () => {
    const s = sceneFor(facts(), { level: 'pair', a: 'ship', b: 'idle' }, none);
    expect(s.boxes.map((b) => b.title)).toContain('no connection found');
    expect(s.lines).toEqual([]);
  });

  it('item: a record shows who writes it and what saving it starts', () => {
    const s = sceneFor(facts(), { level: 'item', id: 'person' }, none);
    expect(lines(s)).toContain('writes ship person');
    expect(lines(s)).toContain('triggers person starts:proc');
  });

  it('item: a function has its callers and callees', () => {
    const s = sceneFor(facts(), { level: 'item', id: 'proc.route' }, none);
    expect(s.boxes.map((b) => b.id).sort()).toEqual(['proc.hook', 'proc.route', 'resend', 'ship.send']);
  });

  it('keeps the user map visible: intended links appear with their status', () => {
    const intended = link('writes', 'idle', 'person', { pack: 'map', attrs: { intended: true, status: 'missing' } });
    const f = facts(model([], [intended]));
    const s = sceneFor(f, { level: 'overview' }, none);
    const drawn = sceneView(s).edges.filter((e) => e.intended);
    expect(drawn.map((e) => [e.from, e.to, e.status])).toEqual([['idle', 'sys', 'missing']]);
    const flagged = sceneView(s, new Map([['idle', [{ rule: 'map/missing', severity: 'error', message: 'm' }]]]));
    expect(flagged.nodes.find((n) => n.id === 'idle')!.flags).toHaveLength(1);
  });

  it('draws a confirmed map link in the drill-in views, and never counts a missing one as a connection', () => {
    const confirmed = model();
    confirmed.links[0].attrs = { intended: true, status: 'confirmed' };
    const f = facts(confirmed);
    const marked = sceneView(sceneFor(f, { level: 'unit', id: 'ship' }, none)).edges.filter((e) => e.intended);
    expect(marked.map((e) => [e.from, e.to, e.status])).toEqual([['ship', 'person', 'confirmed']]);

    const missing = link('writes', 'idle', 'person', { pack: 'map', attrs: { intended: true, status: 'missing' } });
    const g = facts(model([], [missing]));
    expect(relations(g, 'idle')).toEqual([]);
    const s = sceneFor(g, { level: 'unit', id: 'idle' }, none);
    expect(s.boxes.map((b) => b.id).sort()).toEqual(['idle', 'person']);
    expect(sceneView(s).edges.map((e) => [e.from, e.to, e.status])).toEqual([['idle', 'person', 'missing']]);
  });

  it('never folds away an end of the selected link', () => {
    const records = Array.from({ length: 9 }, (_, i) => node(`rec${i}`, 'object', `rec${i}`, { parent: 'sys' }));
    const m = model(records, records.map((r) => link('writes', 'idle', r.id)));
    const f = facts(m);
    const last = m.links.find((l) => l.to === 'rec8')!;
    const shown = (open: ReadonlySet<string>) => sceneFor(f, { level: 'unit', id: 'idle' }, open).boxes.map((b) => b.id);
    expect(shown(none)).not.toContain('rec8');
    expect(shown(pinned(f, none, last))).toContain('rec8');
    expect(sceneFor(f, { level: 'unit', id: 'idle' }, pinned(f, none, last)).boxes.find((b) => b.more === 'records')!.title).toBe('+ 3 more records');
  });

  it('every line joins two boxes of its scene and has its own key', () => {
    const f = facts();
    for (const place of ['overview', 'ship', 'proc', 'person', 'proc.route', 'resend'].map((id) => (id === 'overview' ? { level: 'overview' as const } : placeFor(f, id)))) {
      const s = sceneFor(f, place, none);
      const ids = new Set(s.boxes.map((b) => b.id));
      expect(s.lines.filter((l) => !ids.has(l.from) || !ids.has(l.to))).toEqual([]);
      expect(new Set(s.lines.map(lineKey)).size).toBe(s.lines.length);
    }
  });
});

describe('places', () => {
  it('opens a node, a link and a pair string where they are shown', () => {
    const m = model();
    const f = facts(m);
    expect(placeFor(f, 'ship')).toEqual({ level: 'unit', id: 'ship' });
    expect(placeFor(f, 'ship.send')).toEqual({ level: 'item', id: 'ship.send' });
    expect(placeFor(f, 'person')).toEqual({ level: 'item', id: 'person' });
    expect(placeFor(f, 'env')).toEqual({ level: 'overview' });
    const call = m.links.find((l) => l.to === 'proc.route' && l.kind === 'http')!;
    expect(placeForLink(f, call)).toEqual({ level: 'pair', a: 'ship', b: 'proc' });
    expect(parsePlace(f, 'pair|ship|proc')).toEqual({ level: 'pair', a: 'ship', b: 'proc' });
    expect(placeString({ level: 'pair', a: 'ship', b: 'proc' })).toBe('pair|ship|proc');
    expect(parsePlace(f, 'pair|ship|gone')).toBeUndefined();
    expect(trailFor(f, { level: 'item', id: 'ship.send' })).toEqual([{ level: 'overview' }, { level: 'unit', id: 'ship' }, { level: 'item', id: 'ship.send' }]);
  });

  it('remembers a pick apart from the place of the same part', () => {
    expect(pickedIn(pickString('ship'))).toBe('ship');
    expect(pickedIn('ship')).toBeUndefined();
    expect(pickedIn('pair|ship|proc')).toBeUndefined();
    expect(pickedIn(undefined)).toBeUndefined();
    // a part whose own id has such a line in it
    expect(pickedIn(pickString('a|b|c'))).toBe('a|b|c');
  });

  it('a pick says at which place it was made', () => {
    const f = facts();
    const pair = { level: 'pair', a: 'ship', b: 'proc' } as const;
    expect(pickedIn(pickString('note', pair))).toBe('note');
    expect(pickedAt(f, pickString('note', pair))).toEqual(pair);
    expect(pickedAt(f, pickString('note', { level: 'overview' }))).toEqual({ level: 'overview' });
    expect(pickedAt(f, pickString('note'))).toBeUndefined();
    expect(pickedAt(f, 'note')).toBeUndefined();
    // the place is gone since
    expect(pickedAt(f, pickString('note', { level: 'unit', id: 'closed' }))).toBeUndefined();
  });

  it('what is typed in Find is also found behind "+ 4 more apps"', () => {
    const more = Array.from({ length: 12 }, (_, i) => node(`app${i}`, 'app', `Tool ${String.fromCharCode(97 + i)}`, { parent: 'sys', file: `tools/${i}/app.ts` }));
    const f = facts(model(more));
    const scene = sceneFor(f, { level: 'overview' }, new Set());
    const box = scene.boxes.find((b) => b.more === 'apps')!;
    const behind = box.rest![0];
    expect(scene.boxes.some((b) => b.id === behind)).toBe(false);
    const name = f.index.byId.get(behind)!.name;
    const view = findIn(f, sceneView(scene), scene, name);
    expect(view.matches).toEqual([behind]);
    expect(view.nodes.filter((n) => n.match).map((n) => n.id)).toEqual([box.id]);
    expect(findIn(f, sceneView(scene), scene, ' ').matches).toEqual([]);
  });

  it('counts one of a thing as one', () => {
    const f = facts(model([], []));
    const texts = f.apps.flatMap((id) => sceneFor(f, { level: 'overview' }, new Set()).boxes.filter((b) => b.id === id).map((b) => b.sub));
    expect(texts.join(' | ')).toMatch(/writes 1 record type\b(?!s)/);
    expect(texts.join(' | ')).not.toMatch(/\b1 record types/);
  });

  it('find: apps first', () => {
    const f = facts();
    expect(search(f, 'proc').map((h) => h.id)[0]).toBe('proc');
    expect(search(f, 'shipping')[0].id).toBe('ship');
    expect(search(f, '')).toEqual([]);
  });

  it('find: every word that was typed, in any order, in its name or its id', () => {
    const f = facts();
    const all = [...f.unitOf.keys()].map((id) => f.index.byId.get(id)!).filter((n) => /^\w{3,}[-_ ]\w{3,}$/.test(n.name));
    expect(all.length).toBeGreaterThan(0);
    const [a, b] = all[0].name.split(/[-_ ]/);
    for (const q of [`${a} ${b}`, `${b}  ${a}`]) expect(search(f, q, 50).map((h) => h.id), q).toContain(all[0].id);
    expect(search(f, `${a} nosuchword`)).toEqual([]);
  });
});

describe('column layout', () => {
  it('stacks boxes in columns without overlap and draws every line', () => {
    const f = facts();
    const s = sceneFor(f, { level: 'unit', id: 'ship' }, none);
    const view = sceneView(s);
    const l = columnLayout(s, view);
    expect(l.nodes).toHaveLength(s.boxes.length);
    expect(l.edges).toHaveLength(s.lines.length);
    for (const a of l.nodes) {
      for (const b of l.nodes) {
        if (a === b) continue;
        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
        expect(apart).toBe(true);
      }
      expect(a.x + a.w).toBeLessThanOrEqual(l.width);
      expect(a.y + a.h).toBeLessThanOrEqual(l.height);
    }
    expect(columnLayout(s, view)).toEqual(l);
  });

  it('draws its lines with right angles, from the edge of one box to the edge of the other', () => {
    const f = facts();
    for (const place of [{ level: 'overview' }, { level: 'unit', id: 'ship' }] as const) {
      const s = sceneFor(f, place, none);
      const l = columnLayout(s, sceneView(s));
      const box = new Map(l.nodes.map((n) => [n.id, n]));
      for (const e of l.edges) {
        for (let i = 1; i < e.points.length; i++) expect(e.points[i].x === e.points[i - 1].x || e.points[i].y === e.points[i - 1].y).toBe(true);
        for (const [p, id] of [[e.points[0], e.from], [e.points.at(-1)!, e.to]] as const) {
          const b = box.get(id)!;
          expect([b.x, b.x + b.w]).toContain(p.x);
          expect(p.y > b.y && p.y < b.y + b.h).toBe(true);
        }
      }
    }
  });

  it('live traffic lands on the boxes and lines that stand for it', () => {
    const view = sceneView(sceneFor(facts(), { level: 'overview' }, none));
    const call = 'http|ship.send|proc.route';
    const deco = decorateView(view, {
      overlay: overlay({ links: { [call]: linkStats(call, { count: 40 }) }, nodes: { 'ship.send': nodeStats('ship.send', 40) } }),
      now: NOW,
    });
    expect(deco.edges.get('http|ship|proc')).toMatchObject({ count: 40, state: 'observed' });
    expect(deco.nodes.get('ship')).toMatchObject({ count: 40 });
  });

  it('every member of a box is found through it', () => {
    const view = sceneView(sceneFor(facts(), { level: 'overview' }, none));
    expect(view.rep.get('ship.send')).toBe('ship');
    expect(view.rep.get('person')).toBe('sys');
  });
});
