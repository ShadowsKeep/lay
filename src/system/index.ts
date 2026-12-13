/**
 * The System layer: runSystem() turns a code Model plus the repo's files into a SystemModel by
 * running packs (builtin, local, declarative). See src/system/types.ts and docs/PACKS.md.
 */
import { discoverBuiltins } from './runtime/load.js';
import type { LayPack } from './types.js';

export * from './types.js';
export { loadConfig, loadConfigDetailed, CONFIG_FILE, type LoadedConfig } from './runtime/config.js';
export { runSystem, orderPacks, type RunOptions } from './runtime/run.js';
export { declarativeToPack, validateDeclarativePack } from './declarative.js';

/** The packs shipped in src/system/packs/<name>/, sorted by name (ones that fail to import are skipped). */
export async function builtinPacks(): Promise<LayPack[]> {
  return (await discoverBuiltins()).packs.map((p) => p.pack);
}
