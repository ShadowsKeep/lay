/**
 * "ignorePackages" (lay.config.json): packages whose issues are never marked as broken.
 *
 * Only issues that are about a package are left out: an import of an npm package that package.json does
 * not declare, an import of one of the project's own workspace packages that has no such entry, and a
 * name a package should export but does not. A broken relative or alias import, or a typecheck error,
 * is the project's own link and stays.
 */
import type { Entity, EntityId, Issue } from '../model/types.js';

const escapeRegExp = (text: string): string => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

/**
 * A test for a package name against the patterns: `*` stands for any run of characters (so `@scope/*` and
 * `*` work). Undefined when there is no pattern, so that callers can skip the work.
 */
export function compilePackageIgnore(patterns: readonly string[] | undefined): ((name: string) => boolean) | undefined {
  const list = [...new Set((patterns ?? []).map((p) => p.trim()).filter((p) => p !== ''))];
  if (!list.length) return undefined;
  const exact = new Set(list.filter((p) => !p.includes('*')));
  const globs = list.filter((p) => p.includes('*')).map((p) => new RegExp(`^${p.split('*').map(escapeRegExp).join('.*')}$`));
  return (name) => exact.has(name) || globs.some((re) => re.test(name));
}

/** The name of the package an entity is, or sits inside: an external, a workspace package, or a file in one. */
function packageNameOf(id: EntityId | undefined, byId: ReadonlyMap<EntityId, Entity>): string | undefined {
  const seen = new Set<EntityId>();
  for (let cur = id; cur !== undefined && !seen.has(cur); ) {
    seen.add(cur);
    const e = byId.get(cur);
    if (!e) return cur.startsWith('ext:') ? cur.slice('ext:'.length) : undefined;
    if (e.kind === 'external' || e.kind === 'package') return e.name;
    cur = e.parent;
  }
  return undefined;
}

/** The package an issue is about, or undefined when it is about the project's own code. */
export function packageOfIssue(issue: Issue, byId: ReadonlyMap<EntityId, Entity>): string | undefined {
  switch (issue.kind) {
    case 'undeclared-dependency':
      return issue.target;
    case 'unresolved-import':
      // Only a workspace package that has no such entry names one; a relative or alias import does not.
      return issue.related?.startsWith('package:') ? packageNameOf(issue.related, byId) : undefined;
    case 'missing-export':
      return packageNameOf(issue.related, byId);
    default:
      return undefined;
  }
}
