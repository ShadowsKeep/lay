/**
 * One System scan: load packs, detect, order by `after`, extract, resolve owners, finalize, clean up
 * and assemble a deterministic SystemModel.
 */
import { performance } from 'node:perf_hooks';
import { compareStrings } from '../../model/types.js';
import { type KindStyle, type LayConfig, type LayPack, type PackRunInfo, type RunSystemOptions, SYSTEM_VERSION, type SystemModel } from '../types.js';
import { loadConfigDetailed } from './config.js';
import { ContextCore } from './context.js';
import { type LoadedPack, type PackFailure, SKIPPED_CODE_PREFIX, UNTRUSTED_CODE_PREFIX, discoverBuiltins, errorMessage, loadInstalledPacks, loadLocalPacks } from './load.js';
import { OwnerResolver } from './owners.js';
import { initParsers } from './parsers.js';
import { SystemStore, canonicalLink, canonicalNode, createEmitter, finalizeIssues } from './store.js';
import { DEFAULT_LINK_STYLES, DEFAULT_NODE_STYLES } from './styles.js';

/** Kept as an alias: the knobs live on RunSystemOptions (types.ts). */
export type RunOptions = RunSystemOptions;

/** `after` order, ties by name. Names that are not loaded are ignored; cycles are broken by name. */
export function orderPacks<T extends { pack: LayPack }>(entries: readonly T[], log: (m: string) => void = () => {}): T[] {
  const remaining = [...entries].sort((a, b) => compareStrings(a.pack.name, b.pack.name));
  const known = new Set(remaining.map((e) => e.pack.name));
  const done = new Set<string>();
  const out: T[] = [];
  while (remaining.length) {
    let i = remaining.findIndex((e) => (e.pack.after ?? []).every((a) => a === e.pack.name || !known.has(a) || done.has(a)));
    if (i < 0) {
      log(`"after" cycle between packs ${remaining.map((e) => e.pack.name).join(', ')}; breaking it at ${remaining[0].pack.name}`);
      i = 0;
    }
    const [next] = remaining.splice(i, 1);
    done.add(next.pack.name);
    out.push(next);
  }
  return out;
}

/** Drop parents that do not exist and break parent cycles (at the smallest id of each cycle). */
function fixParents(store: SystemStore, log: (m: string) => void): void {
  const ids = Array.from(store.nodes.keys()).sort(compareStrings);
  for (const id of ids) {
    const node = store.nodes.get(id)!;
    if (node.parent !== undefined && (node.parent === id || !store.nodes.has(node.parent))) {
      log(`node ${id}: dropped ${node.parent === id ? 'self' : 'unknown'} parent ${node.parent}`);
      delete node.parent;
    }
  }
  for (const id of ids) {
    const path: string[] = [];
    const seen = new Set<string>();
    let cur: string | undefined = id;
    while (cur !== undefined && !seen.has(cur)) {
      seen.add(cur);
      path.push(cur);
      cur = store.nodes.get(cur)!.parent;
    }
    if (cur === undefined) continue;
    const cycle = path.slice(path.indexOf(cur)).sort(compareStrings);
    log(`parent cycle ${cycle.join(' -> ')}; detaching ${cycle[0]}`);
    delete store.nodes.get(cycle[0])!.parent;
  }
}

function sortedRecord(map: Map<string, KindStyle>): Record<string, KindStyle> {
  const out: Record<string, KindStyle> = {};
  for (const k of Array.from(map.keys()).sort(compareStrings)) out[k] = { ...map.get(k)! };
  return out;
}

export async function runSystem(options: RunOptions): Promise<SystemModel> {
  const progress = (message: string) => {
    try {
      options.onProgress?.(message);
    } catch {
      /* a broken progress callback must not break the scan */
    }
  };
  let config = options.config;
  if (!config) {
    const loaded = loadConfigDetailed(options.root, options.configPath);
    for (const w of loaded.warnings) progress(w);
    config = loaded.config;
  }
  const builtins = options.builtins !== false ? await discoverBuiltins() : undefined;
  // installed kits are read before the context exists, so that their packOptions reach ctx.options()
  const installed = options.installedPacks === true ? await loadInstalledPacks(options.root, new Set(builtins?.packs.map((e) => e.pack.name))) : undefined;
  // the project's own entry for a pack replaces a kit's one whole
  const merged: LayConfig = installed ? { ...config, packOptions: { ...installed.packOptions, ...config.packOptions } } : config;
  const core = new ContextCore(options.root, options.model, merged, progress);
  const store = new SystemStore((m) => progress(m));
  const owners = new OwnerResolver(core, store);

  // ---- load ---------------------------------------------------------------------------------
  const byName = new Map<string, LoadedPack>();
  const failures: PackFailure[] = [];
  const register = (entry: LoadedPack) => {
    const prev = byName.get(entry.pack.name);
    if (prev) progress(`pack "${entry.pack.name}" from ${entry.origin ?? entry.source} replaces the ${prev.source} pack of the same name`);
    byName.set(entry.pack.name, entry);
  };
  if (builtins) {
    builtins.packs.forEach(register);
    failures.push(...builtins.failures);
  }
  if (installed) {
    installed.packs.forEach(register);
    failures.push(...installed.failures);
    installed.problems.forEach(progress);
    if (installed.untrusted.length) progress(UNTRUSTED_CODE_PREFIX + installed.untrusted.join(', '));
  }
  if (options.localPacks !== false) {
    const found = await loadLocalPacks(core.root, config, { code: options.localCode === true });
    found.packs.forEach(register);
    failures.push(...found.failures);
    if (found.skipped?.length) progress(SKIPPED_CODE_PREFIX + found.skipped.join(', '));
  }
  for (const pack of options.extraPacks ?? []) register({ pack, source: 'local' });

  const known = new Set([...byName.keys(), ...failures.map((f) => f.name)]);
  const strange = options.only?.find((name) => !known.has(name));
  if (strange !== undefined) throw new Error(`unknown pack "${strange}" (one of ${[...known].sort(compareStrings).join(', ')})`);
  // a pack that is installed on another computer is no mistake, so this is only told
  const gone = (options.config ?? config).disable?.filter((name) => !known.has(name)) ?? [];
  if (gone.length) progress(`"disable" names ${gone.join(', ')}, and there is no pack with ${gone.length === 1 ? 'that name' : 'these names'} here`);

  const only = options.only?.length ? new Set(options.only) : undefined;
  const disabled = new Set([...(config.disable ?? []), ...(installed?.disable.keys() ?? [])]);
  const infos: PackRunInfo[] = [];
  const describe = (e: LoadedPack): PackRunInfo => {
    const info: PackRunInfo = { name: e.pack.name, source: e.source, applied: false, nodes: 0, links: 0, issues: 0 };
    if (e.pack.version !== undefined) info.version = e.pack.version;
    if (e.pack.description !== undefined) info.description = e.pack.description;
    if (e.origin !== undefined) info.origin = e.origin;
    return info;
  };

  // ---- detect -------------------------------------------------------------------------------
  try {
    await initParsers();
  } catch (err) {
    progress(`the parsers cannot start: ${errorMessage(err, core.root)}`);
  }
  interface Active {
    entry: LoadedPack;
    info: PackRunInfo;
    ms: number;
    /** Place in the run order, which packs that join late keep. */
    order: number;
  }
  const selected = Array.from(byName.values()).filter((e) => !only || only.has(e.pack.name));
  const active: Active[] = [];
  /** Said no, and may be asked again once every pack has extracted. */
  const waiting: Active[] = [];
  for (const [order, entry] of orderPacks(selected, progress).entries()) {
    const info = describe(entry);
    infos.push(info);
    const name = entry.pack.name;
    if (disabled.has(name)) {
      info.reason = config.disable?.includes(name) ? 'disabled in lay.config.json' : `disabled by kit ${installed?.disable.get(name)}`;
      continue;
    }
    const log = (m: string) => progress(`[${name}] ${m}`);
    try {
      const result = entry.pack.detect(core.forPack(name, log));
      const applies = typeof result === 'boolean' ? result : !!result?.applies;
      if (typeof result === 'object' && result?.reason) info.reason = result.reason;
      info.applied = applies;
      if (applies) active.push({ entry, info, ms: 0, order });
      else if (entry.pack.detectLate) waiting.push({ entry, info, ms: 0, order });
    } catch (err) {
      info.error = `detect: ${errorMessage(err, core.root)}`;
      log(info.error);
    }
  }
  for (const f of failures) {
    if (only && !only.has(f.name)) continue;
    const info: PackRunInfo = { name: f.name, source: f.source, applied: false, nodes: 0, links: 0, issues: 0, error: f.error };
    if (f.origin !== undefined) info.origin = f.origin;
    infos.push(info);
    progress(`[${f.name}] failed to load: ${f.error}`);
  }

  // ---- extract / finalize -------------------------------------------------------------------
  const contexts = new Map<Active, { ctx: ReturnType<ContextCore['forPack']>; log: (m: string) => void }>();
  const entityAt = (file: string, line: number) => core.entityAt(file, line);
  const stage = async (a: Active, phase: 'extract' | 'finalize'): Promise<void> => {
    const { ctx, log } = contexts.get(a)!;
    const staged = createEmitter(a.entry.pack.name, store, entityAt, log);
    const t0 = performance.now();
    try {
      if (phase === 'extract') await a.entry.pack.extract(ctx, staged.emit);
      else await a.entry.pack.finalize!(ctx, staged.emit, store.snapshot());
      staged.commit();
    } catch (err) {
      a.info.error = `${phase}: ${errorMessage(err, core.root)}`;
      log(a.info.error);
    }
    a.ms += performance.now() - t0;
  };
  // one context per pack for both phases, so a pack may key per-run state on it
  const prepare = (a: Active) => {
    const log = (m: string) => progress(`[${a.entry.pack.name}] ${m}`);
    contexts.set(a, { ctx: core.forPack(a.entry.pack.name, log), log });
  };
  active.forEach(prepare);
  try {
    for (const a of active) {
      progress(`pack ${a.entry.pack.name}: extract`);
      await stage(a, 'extract');
    }
    owners.resolvePending();
    for (const a of waiting) {
      prepare(a);
      const { ctx, log } = contexts.get(a)!;
      try {
        const result = a.entry.pack.detectLate!(ctx, store.snapshot());
        if (!(typeof result === 'boolean' ? result : result?.applies)) continue;
        if (typeof result === 'object' && result.reason) a.info.reason = result.reason;
      } catch (err) {
        a.info.error = `detectLate: ${errorMessage(err, core.root)}`;
        log(a.info.error);
        continue;
      }
      a.info.applied = true;
      active.push(a);
      progress(`pack ${a.entry.pack.name}: extract`);
      await stage(a, 'extract');
      owners.resolvePending();
    }
    active.sort((a, b) => a.order - b.order);
    for (const a of active) {
      if (a.info.error || !a.entry.pack.finalize) continue;
      await stage(a, 'finalize');
      owners.resolvePending();
    }
  } finally {
    core.parsers.dispose();
  }

  if (core.refused.size) {
    const names = Array.from(core.refused).sort(compareStrings);
    progress(`not read (env or secrets files, ${names.length}): ${names.slice(0, 3).join(', ')}${names.length > 3 ? ', …' : ''}`);
  }

  // ---- clean up and assemble ----------------------------------------------------------------
  fixParents(store, progress);
  const dropped: string[] = [];
  for (const [id, l] of store.links) {
    if (store.nodes.has(l.from) && store.nodes.has(l.to)) continue;
    dropped.push(id);
    store.links.delete(id);
  }
  if (dropped.length) {
    dropped.sort(compareStrings);
    progress(`left out ${dropped.length} ${dropped.length === 1 ? 'link' : 'links'} with a missing end, e.g. ${dropped.slice(0, 3).join(', ')}`);
  }
  for (const issue of store.issues) if (issue.node !== undefined && !store.nodes.has(issue.node)) delete issue.node;

  const nodes = Array.from(store.nodes.values())
    .sort((a, b) => compareStrings(a.id, b.id))
    .map(canonicalNode);
  const links = Array.from(store.links.values())
    .sort((a, b) => compareStrings(a.id, b.id))
    .map(canonicalLink);
  const issues = finalizeIssues(store.issues);

  for (const info of infos) {
    info.nodes = nodes.filter((n) => n.pack === info.name).length;
    info.links = links.filter((l) => l.pack === info.name).length;
    info.issues = issues.filter((i) => i.pack === info.name).length;
  }
  for (const a of active) a.info.ms = Math.round(a.ms);

  return {
    version: SYSTEM_VERSION,
    generatedAt: new Date().toISOString(),
    root: core.root,
    rootName: core.rootName,
    packs: infos,
    nodes,
    links,
    issues,
    styles: {
      nodes: sortedRecord(new Map([...Object.entries(DEFAULT_NODE_STYLES), ...store.nodeStyles])),
      links: sortedRecord(new Map([...Object.entries(DEFAULT_LINK_STYLES), ...store.linkStyles])),
    },
  };
}
