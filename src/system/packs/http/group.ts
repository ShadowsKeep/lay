/**
 * Links merge on kind|from|to and the first attribute value wins, so an attribute may only be stated
 * when every site behind the future link agrees on it. This predicts which sites will share a source
 * node (the same walk as owner resolution, approximately) so the packs can group them first.
 */
import type { Evidence } from '../../../model/types.js';
import { compareStrings } from '../../../model/types.js';
import { NON_OWNER_KINDS, appBetween } from '../../runtime/owners.js';
import type { PackContext, SystemSnapshot } from '../../types.js';

export function ownerKeys(ctx: PackContext, system: SystemSnapshot): (site: Evidence) => string {
  const anchors = new Map<string, string>();
  for (const n of system.nodes) if (n.entity && n.pack !== 'code' && !NON_OWNER_KINDS.has(n.kind) && !anchors.has(n.entity)) anchors.set(n.entity, n.id);
  return (site) => {
    const chain = [ctx.entityAt(site.file, site.line), `file:${site.file}`];
    const pkg = ctx.packageFor(site.file)?.dir ?? '';
    const segments = site.file.split('/').slice(0, -1);
    while (segments.length) {
      const dir = segments.join('/');
      chain.push(`chunk:${dir}`, `package:${dir}`);
      if (dir === pkg) break;
      segments.pop();
    }
    if (!pkg) chain.push('project:.');
    for (const id of chain) {
      const node = id === undefined ? undefined : anchors.get(id);
      if (node !== undefined) return node;
    }
    return `package ${appBetween(site.file, pkg, (id) => system.node(id) !== undefined) ?? pkg}`;
  };
}

export const uniform = <T>(values: readonly (T | undefined)[]): T | undefined => (values.length && values.every((v) => v === values[0]) ? values[0] : undefined);

export const sortedSet = (values: Iterable<string>): string[] => Array.from(new Set(values)).sort(compareStrings);
