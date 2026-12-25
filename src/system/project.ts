/**
 * The glue between a command line (or the server) and a scan: one lay.config.json read that drives
 * both the code analyzer (include / exclude) and the System layer, and the scan itself.
 */
import type { Model } from '../model/types.js';
import { checkExclude, loadConfigDetailed } from './runtime/config.js';
import type { LayConfig, SystemModel } from './types.js';

export interface ProjectOptions {
  /** Absolute scan root. */
  root: string;
  /** --config: a config file anywhere (absolute, or relative to the process cwd). */
  configPath?: string;
  /** --exclude values, added to the config's "exclude". */
  exclude?: string[];
  /** false = load no lay-packs/, "packs" or "declarativePacks" at all (--no-local-packs). */
  localPacks?: boolean;
  /** true = also import the code packs among them (--local-packs). Default false. */
  localCode?: boolean;
  /** false = leave the installed kits out (--no-installed-packs). Default true. */
  installedPacks?: boolean;
}

export interface Project {
  root: string;
  /** The effective config ("exclude" already includes --exclude). */
  config: LayConfig;
  warnings: string[];
  localPacks: boolean;
  localCode: boolean;
  installedPacks: boolean;
  /** What to pass to analyze(): only the keys that restrict something. */
  analyzeScope: { include?: string[]; exclude?: string[]; ignorePackages?: string[]; maxFiles?: number };
}

/** Throws when an explicit --config is missing or invalid, or an --exclude cannot be used (scanning the wrong thing would be worse). */
export function loadProject(options: ProjectOptions): Project {
  checkExclude(options.exclude);
  const loaded = loadConfigDetailed(options.root, options.configPath);
  const config: LayConfig = { ...loaded.config };
  const exclude = [...(config.exclude ?? []), ...(options.exclude ?? [])];
  if (exclude.length) config.exclude = exclude;
  const analyzeScope: Project['analyzeScope'] = {};
  if (config.include?.length) analyzeScope.include = config.include;
  if (exclude.length) analyzeScope.exclude = exclude;
  if (config.ignorePackages?.length) analyzeScope.ignorePackages = config.ignorePackages;
  if (config.maxFiles !== undefined) analyzeScope.maxFiles = config.maxFiles;
  return {
    root: options.root,
    config,
    warnings: loaded.warnings,
    localPacks: options.localPacks !== false,
    localCode: options.localCode === true,
    installedPacks: options.installedPacks !== false,
    analyzeScope,
  };
}

export async function scanSystem(project: Project, model: Model, opts: { onProgress?: (message: string) => void; only?: string[] } = {}): Promise<SystemModel> {
  // loaded here so that reading a config (every lay command) does not load the TypeScript compiler
  const { runSystem } = await import('./runtime/run.js');
  return runSystem({
    root: project.root,
    model,
    config: project.config,
    localPacks: project.localPacks,
    localCode: project.localCode,
    installedPacks: project.installedPacks,
    ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
    ...(opts.only?.length ? { only: opts.only } : {}),
  });
}
