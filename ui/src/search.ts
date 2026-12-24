/** One search over the parts and the code. Pure (unit tested). */
import type { SearchHit } from '../../src/model/api';
import type { IconName } from './frame/icons';
import type { PageRef } from './pages';
import type { Hit } from './system/focus';

export interface Found {
  id: string;
  name: string;
  /** Its app, or its folder. */
  where: string;
  icon: IconName;
  page: PageRef;
  /** What to pick on that page, when the page is not about it alone. */
  pick?: string;
}

const PART_ICON: Record<string, IconName> = {
  app: 'app', system: 'system', service: 'service', external: 'external', object: 'object', endpoint: 'endpoint', screen: 'screen', function: 'function',
  component: 'component', datastore: 'datastore', scheduler: 'scheduler', queue: 'queue', config: 'config', library: 'library', layout: 'layout', group: 'group',
};
const CODE_ICON: Record<string, IconName> = {
  project: 'folder', package: 'folder', chunk: 'folder', file: 'file', component: 'component', hook: 'function', function: 'function', method: 'function',
  class: 'class', interface: 'type', type: 'type', enum: 'type', variable: 'value', external: 'external',
};

/** Undefined for a kind that a pack made up. */
export const knownPart = (kind: string): IconName | undefined => (Object.hasOwn(PART_ICON, kind) ? PART_ICON[kind] : undefined);
export const partIcon = (kind: string): IconName => knownPart(kind) ?? 'group';
export const codeIcon = (kind: string): IconName => CODE_ICON[kind] ?? 'value';

const fromPart = ({ id, title, sub, kind }: Hit): Found => {
  const it = { id, name: title, where: sub, icon: partIcon(kind) };
  if (kind === 'function' || kind === 'endpoint') return { ...it, page: { kind: 'function', id } };
  if (kind === 'object') return { ...it, page: { kind: 'fields', id } };
  return { ...it, page: { kind: 'system' }, pick: id };
};

const fromCode = ({ entity, context }: SearchHit): Found => ({
  id: entity.id,
  name: entity.name,
  where: context || entity.file || '',
  icon: codeIcon(entity.kind),
  page: { kind: 'map' },
  pick: entity.id,
});

/** Parts first, but never so many that code is pushed out: each has half of the rows, and what the other leaves. */
export function joinHits(parts: readonly Hit[], code: readonly SearchHit[], limit: number): Found[] {
  const room = Math.max(Math.floor(limit / 2), limit - code.length);
  const first = parts.slice(0, room).map(fromPart);
  return [...first, ...code.slice(0, limit - first.length).map(fromCode)];
}
