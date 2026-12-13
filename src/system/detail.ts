/** GET /api/system/node?id= (shape: SystemNodeDetail). Pure. */
import type { SystemModel, SystemNode, SystemNodeDetail } from './types.js';

export function systemNodeDetail(system: SystemModel, id: string): SystemNodeDetail | undefined {
  const byId = new Map(system.nodes.map((n) => [n.id, n]));
  const node = byId.get(id);
  if (!node) return undefined;

  const ancestors: SystemNode[] = [];
  const seen = new Set([id]);
  for (let p = node.parent; p !== undefined && !seen.has(p); p = byId.get(p)?.parent) {
    seen.add(p);
    const parent = byId.get(p);
    if (parent) ancestors.push(parent);
  }

  const childrenOf = new Map<string, SystemNode[]>();
  for (const n of system.nodes) {
    if (n.parent === undefined) continue;
    const list = childrenOf.get(n.parent);
    if (list) list.push(n);
    else childrenOf.set(n.parent, [n]);
  }
  const scope = new Set([id]);
  for (const cur of scope) for (const child of childrenOf.get(cur) ?? []) scope.add(child.id);

  const outgoing: SystemNodeDetail['outgoing'] = [];
  const incoming: SystemNodeDetail['incoming'] = [];
  for (const link of system.links) {
    const to = byId.get(link.to);
    const from = byId.get(link.from);
    if (link.from === id && to) outgoing.push({ link, other: to });
    if (link.to === id && from) incoming.push({ link, other: from });
  }

  return {
    node,
    ancestors,
    children: childrenOf.get(id) ?? [],
    outgoing,
    incoming,
    issues: system.issues.filter((i) => i.node !== undefined && scope.has(i.node)),
  };
}
