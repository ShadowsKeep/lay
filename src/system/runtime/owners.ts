/**
 * Owner resolution: which node does a code site belong to? The innermost node whose `entity` anchor
 * contains the site: symbols (innermost first), then the file, then the directories up to the site's
 * package. Sites outside the code model (YAML, .astro, ...) use the same directory walk. When nothing
 * matches, the site belongs to an auto-created `code:app:<package dir>` node.
 */
import type { Evidence } from '../../model/types.js';
import { compareStrings } from '../../model/types.js';
import type { PackageInfo, SystemNode } from '../types.js';
import type { ContextCore } from './context.js';
import type { SystemStore } from './store.js';
import { basename, dirname } from './util.js';

/** Link targets and meta nodes: anchoring one only serves "jump to code", it never owns code sites. */
export const NON_OWNER_KINDS: ReadonlySet<string> = new Set(['external', 'datastore', 'object', 'queue', 'scheduler', 'library', 'config']);

/** Tie-break when several nodes anchor the same entity: the most specific kind of code owner first. */
const RANK: Readonly<Record<string, number>> = { function: 0, screen: 1, layout: 2, component: 3, endpoint: 4, app: 7, service: 8, system: 9 };
const rank = (kind: string): number => RANK[kind] ?? 5;

export const FALLBACK_PACK = 'code';

/** Nearest package.json that describes a package (has a name or dependencies), not a bare marker. */
function manifestFor(core: ContextCore, file: string): PackageInfo | undefined {
  let dir = dirname(file);
  for (;;) {
    const p = core.packageAt(dir);
    if (p && (p.name !== undefined || p.deps.length > 0)) return p;
    if (dir === '') return undefined;
    dir = dirname(dir);
  }
}

/**
 * The innermost folder below `packageDir` that holds `file` and has an app of its own, which a pack made
 * from another manifest (composer.json inside a package.json repository).
 */
export function appBetween(file: string, packageDir: string, has: (id: string) => boolean): string | undefined {
  for (let d = dirname(file); d !== '' && d !== packageDir; d = dirname(d)) {
    if (has(`code:app:${d}`)) return d;
  }
  return undefined;
}

export class OwnerResolver {
  private anchors = new Map<string, string>();

  constructor(
    private readonly core: ContextCore,
    private readonly store: SystemStore,
  ) {}

  /** Rebuild the anchor index from the nodes emitted so far. */
  private index(): void {
    const best = new Map<string, SystemNode>();
    for (const n of this.store.nodes.values()) {
      if (!n.entity || n.pack === FALLBACK_PACK || NON_OWNER_KINDS.has(n.kind)) continue;
      const prev = best.get(n.entity);
      if (!prev || rank(n.kind) - rank(prev.kind) < 0 || (rank(n.kind) === rank(prev.kind) && compareStrings(n.id, prev.id) < 0)) best.set(n.entity, n);
    }
    this.anchors = new Map(Array.from(best, ([entity, n]) => [entity, n.id]));
  }

  /** Entity ids that contain the site, innermost first. */
  private chain(site: Evidence): string[] {
    const out: string[] = [...this.core.symbolsAt(site.file, site.line), `file:${site.file}`];
    const boundary = manifestFor(this.core, site.file)?.dir ?? '';
    let dir = dirname(site.file);
    while (dir !== '') {
      out.push(`chunk:${dir}`, `package:${dir}`);
      if (dir === boundary) return out;
      dir = dirname(dir);
    }
    out.push('project:.');
    return out;
  }

  private fallback(site: Evidence): string {
    const pkg = manifestFor(this.core, site.file);
    const dir = pkg?.dir ?? '';
    const inner = appBetween(site.file, dir, (id) => this.store.nodes.has(id));
    if (inner !== undefined) return `code:app:${inner}`;
    const id = `code:app:${dir || '.'}`;
    if (!this.store.nodes.has(id)) {
      const node: SystemNode = { id, kind: 'app', name: pkg?.name ?? (dir ? basename(dir) : this.core.rootName), pack: FALLBACK_PACK, tags: ['fallback'] };
      const entity = dir === '' ? 'project:.' : [`package:${dir}`, `chunk:${dir}`].find((e) => this.core.hasEntity(e));
      if (entity && this.core.hasEntity(entity)) node.entity = entity;
      const manifest = dir ? `${dir}/package.json` : 'package.json';
      if (pkg) {
        node.file = manifest;
        node.line = 1;
      }
      this.store.addNode(node);
    }
    return id;
  }

  private ownerOf(site: Evidence): string {
    for (const id of this.chain(site)) {
      const node = this.anchors.get(id);
      if (node !== undefined) return node;
    }
    return this.fallback(site);
  }

  /** Turn every pending linkFromSite / ownerless issue into a concrete one. */
  resolvePending(): void {
    if (!this.store.pendingLinks.length && !this.store.pendingIssues.length) return;
    this.index();
    for (const l of this.store.pendingLinks) {
      this.store.addLink({ kind: l.kind, from: this.ownerOf(l.site), to: l.to, pack: l.pack, evidence: l.evidence, confidence: l.confidence, attrs: l.attrs });
    }
    this.store.pendingLinks = [];
    for (const i of this.store.pendingIssues) this.store.issues.push({ ...i, node: this.ownerOf(i) });
    this.store.pendingIssues = [];
  }
}
