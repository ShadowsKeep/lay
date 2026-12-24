/**
 * What a saved scan covered. It is kept in the header of model.ndjson, so that a later command does not
 * present a scan of something else as the one asked for. No times and no output paths in it: two scans of
 * the same thing must give the same bytes.
 */
import { realpathSync } from 'node:fs';
import { createScope } from '../analyze/scope.js';
import { absPosix, normalizeExcludes, pathKey } from '../analyze/util.js';
import type { Model } from '../model/types.js';

export interface ScanScope {
  include: string[];
  exclude: string[];
  /** --tsconfig, absolute; null when lay found the tsconfig files itself. */
  tsconfig: string | null;
  /** "ignorePackages": only present when some are listed, so that earlier scans stay current. */
  ignorePackages?: string[];
}

type Recorded = Model & { scanScope?: ScanScope };

const sorted = (list: readonly string[]): string[] => [...new Set(list)].sort();

export function scanScopeOf(scope: { include?: string[]; exclude?: string[]; ignorePackages?: string[] }, tsconfig?: string): ScanScope {
  const out: ScanScope = {
    include: sorted(createScope(scope.include)?.patterns ?? []),
    exclude: sorted(normalizeExcludes(scope.exclude)),
    tsconfig: tsconfig ? pathKey(absPosix(tsconfig)) : null,
  };
  const ignored = sorted((scope.ignorePackages ?? []).map((p) => p.trim()).filter((p) => p !== ''));
  if (ignored.length) out.ignorePackages = ignored;
  return out;
}

/** The model as it is saved. */
export function withScanScope(model: Model, scope: ScanScope): Model {
  const recorded: Recorded = { ...model, scanScope: scope };
  return recorded;
}

function recordedScope(model: Model): ScanScope | undefined {
  const s = (model as Recorded).scanScope;
  return s && Array.isArray(s.include) && Array.isArray(s.exclude) ? s : undefined;
}

const folder = (p: string): string => {
  try {
    return pathKey(absPosix(realpathSync.native(p)));
  } catch {
    return pathKey(absPosix(p));
  }
};

export const sameFolder = (a: string, b: string): boolean => folder(a) === folder(b);

/**
 * Why a saved scan is not the one asked for, or undefined when it is. A scan with no record (saved by an
 * earlier lay) is taken to cover the whole project.
 */
export function scanMismatch(model: Model, root: string, wanted: ScanScope): string | undefined {
  const recorded = recordedScope(model);
  if (recorded && !sameFolder(model.root, root)) return 'the saved scan is of another folder';
  const had = recorded ?? scanScopeOf({});
  const value = (s: ScanScope, key: 'include' | 'exclude' | 'tsconfig' | 'ignorePackages') => (key === 'ignorePackages' ? (s.ignorePackages ?? []) : s[key]);
  const differing = (['include', 'exclude', 'tsconfig', 'ignorePackages'] as const).filter((key) => JSON.stringify(value(had, key)) !== JSON.stringify(value(wanted, key)));
  if (!differing.length) return undefined;
  return recorded ? `the saved scan was made with a different ${differing.join(' and ')}` : `the saved scan does not say which ${differing.join(' and ')} it was made with`;
}

/** How old the saved scan is, in words. */
export function scanAge(model: Model, now: number = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(model.generatedAt)) / 60_000);
  if (!Number.isFinite(minutes)) return 'at an unknown time';
  if (minutes < 1) return 'less than a minute ago';
  if (minutes < 120) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / (24 * 60))} days ago`;
}

/** For the one line that says a saved scan is being used: undefined for a scan with no record. */
export function scanLimits(model: Model): string | undefined {
  const s = recordedScope(model);
  if (!s) return undefined;
  const some = (list: string[]) => (list.length > 3 ? `${list.slice(0, 3).join(', ')} and ${list.length - 3} more` : list.join(', '));
  const parts: string[] = [];
  if (s.include.length) parts.push(`include ${some(s.include)}`);
  if (s.exclude.length) parts.push(`exclude ${some(s.exclude)}`);
  if (s.tsconfig) parts.push(`tsconfig ${s.tsconfig}`);
  if (s.ignorePackages?.length) parts.push(`ignore packages ${some(s.ignorePackages)}`);
  return parts.join('; ');
}
