/** The way to what is open: folders and file, or the app and the part. Pure (unit tested). */
import type { SysIndex } from '../system/graph';

export interface PathStep {
  text: string;
  id: string;
}

const bodyOf = (id: string): string => id.slice(id.indexOf(':') + 1);

/** `ancestors` as the scan has them, nearest first; undefined while they are not known. */
export function codePath(id: string, ancestors: readonly string[] | undefined): PathStep[] {
  const steps: PathStep[] = [];
  let before = '';
  for (const step of [...[...(ancestors ?? [])].reverse(), id]) {
    const body = bodyOf(step);
    if (step.startsWith('project:') || body === '.' || body === before) continue;
    const inside = before && body.startsWith(before) && /^[/#.]/.test(body.slice(before.length));
    steps.push({ text: inside ? body.slice(before.length + 1) : body, id: step });
    before = body;
  }
  return steps;
}

export function partPath(id: string, index: SysIndex | undefined): PathStep[] {
  const steps: PathStep[] = [];
  const seen = new Set<string>();
  for (let node = index?.byId.get(id); node && !seen.has(node.id); node = node.parent ? index!.byId.get(node.parent) : undefined) {
    seen.add(node.id);
    steps.unshift({ text: node.name, id: node.id });
  }
  return steps;
}
