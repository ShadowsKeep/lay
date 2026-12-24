/** The parts and the links of a system in the few groups a person thinks in. Pure (unit tested). */
import type { SystemLink, SystemModel, SystemNode } from './types.js';

export interface PartGroup {
  id: string;
  title: string;
  ids: string[];
}

export interface LinkGroup {
  id: string;
  title: string;
  kinds: string[];
  count: number;
}

type Known = ReadonlyArray<readonly [id: string, title: string, kinds: readonly string[]]>;

const PARTS: Known = [
  ['runs', 'Runs', ['service', 'function', 'endpoint', 'scheduler', 'queue']],
  ['screens', 'Screens', ['screen', 'layout', 'component']],
  ['stores', 'Stores', ['datastore', 'object']],
  ['outside', 'Outside services', ['external']],
  ['apps', 'Apps and config files', ['system', 'app', 'config', 'library']],
];

const LINKS: Known = [
  ['starts', 'Starts', ['triggers', 'webhook', 'emits', 'subscribes']],
  ['calls', 'Calls', ['http', 'navigates']],
  ['data', 'Reads and writes', ['reads', 'writes']],
  ['connects', 'Connects', ['connects', 'depends-on']],
  ['contains', 'Contains', ['contains', 'defines', 'uses']],
];

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Each thing under its group: the known ones first, then one for every other kind, under the name its pack gave it. */
function grouped<T extends { id: string; kind: string }>(known: Known, things: readonly T[], label: (kind: string) => string) {
  const own = new Map(known.flatMap(([id, , kinds]) => kinds.map((kind) => [kind, id] as const)));
  const groups = new Map<string, { id: string; title: string; things: T[] }>(known.map(([id, title]) => [id, { id, title, things: [] }]));
  const others = [...new Set(things.map((t) => t.kind))].filter((kind) => !own.has(kind)).sort(byText);
  for (const kind of others) groups.set(`kind:${kind}`, { id: `kind:${kind}`, title: label(kind), things: [] });
  for (const t of things) groups.get(own.get(t.kind) ?? `kind:${t.kind}`)!.things.push(t);
  return [...groups.values()].filter((g) => g.things.length);
}

const labelIn = (styles: Record<string, { label?: string }> | undefined) => (kind: string) => (styles && Object.hasOwn(styles, kind) && styles[kind]?.label) || kind;

export function partGroups(nodes: readonly SystemNode[], styles: SystemModel['styles'] | undefined): PartGroup[] {
  return grouped(PARTS, nodes, labelIn(styles?.nodes)).map(({ id, title, things }) => ({ id, title, ids: things.map((n) => n.id) }));
}

export function linkGroups(links: readonly SystemLink[], styles: SystemModel['styles'] | undefined): LinkGroup[] {
  return grouped(LINKS, links, labelIn(styles?.links)).map(({ id, title, things }) => ({ id, title, kinds: [...new Set(things.map((l) => l.kind))].sort(byText), count: things.length }));
}
