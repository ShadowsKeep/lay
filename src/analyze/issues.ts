/**
 * Broken-link helpers shared by extraction and assembly: stable issue ids, canonical key order,
 * the typecheck mode decision and the "are dependencies installed" probe.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Issue, IssueKind, IssueSeverity, TypecheckInfo } from '../model/types.js';
import { compareIssues, compareStrings } from '../model/types.js';
import type { PackageIndex } from './routes.js';
import { dirname } from './util.js';

export type TypecheckMode = 'auto' | 'on' | 'off';

/** Files above which `auto` typecheck turns itself off. */
export const TYPECHECK_AUTO_MAX_FILES = 2500;

/** TypeScript diagnostic codes mapped to issue kinds (everything else is ignored). */
export const TYPECHECK_CODES: ReadonlyMap<number, { kind: IssueKind; severity: IssueSeverity }> = new Map([
  [2304, { kind: 'unresolved-name', severity: 'error' }],
  [2552, { kind: 'unresolved-name', severity: 'error' }],
  [2339, { kind: 'missing-member', severity: 'error' }],
  [2551, { kind: 'missing-member', severity: 'error' }],
  [2554, { kind: 'call-mismatch', severity: 'error' }],
  [2555, { kind: 'call-mismatch', severity: 'error' }],
  [2556, { kind: 'call-mismatch', severity: 'error' }],
  [2349, { kind: 'call-mismatch', severity: 'error' }],
  [2345, { kind: 'call-mismatch', severity: 'warn' }],
]);

/** Rebuild an issue with a fixed key order and no undefined optionals. */
export function canonicalIssue(i: Issue): Issue {
  return {
    id: i.id,
    kind: i.kind,
    severity: i.severity,
    message: i.message,
    file: i.file,
    line: i.line,
    col: i.col,
    text: i.text,
    scope: i.scope,
    target: i.target,
    ...(i.related !== undefined ? { related: i.related } : {}),
    ...(i.code !== undefined ? { code: i.code } : {}),
    source: i.source,
  };
}

/**
 * Dedupe, assign stable ids (`kind|file|scope|target|n`, n = occurrence index in source order among
 * issues sharing the prefix) and sort. Input issues may carry any `id` (ignored).
 */
export function finalizeIssues(issues: Issue[]): Issue[] {
  const ordered = [...issues].sort(
    (a, b) =>
      compareStrings(a.file, b.file) ||
      a.line - b.line ||
      a.col - b.col ||
      compareStrings(a.kind, b.kind) ||
      compareStrings(a.target, b.target) ||
      (a.code ?? 0) - (b.code ?? 0) ||
      compareStrings(a.message, b.message),
  );
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  const out: Issue[] = [];
  for (const i of ordered) {
    const dedupeKey = `${i.file}\u0000${i.line}\u0000${i.col}\u0000${i.kind}\u0000${i.target}\u0000${i.code ?? ''}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const prefix = `${i.kind}|${i.file}|${i.scope}|${i.target}`;
    const n = counts.get(prefix) ?? 0;
    counts.set(prefix, n + 1);
    out.push(canonicalIssue({ ...i, id: `${prefix}|${n}` }));
  }
  return out.sort(compareIssues);
}

/**
 * False when the root (or a workspace package) has a package.json with dependencies but none of them is
 * installed in a node_modules at or above it (within root).
 */
export function dependenciesInstalled(rootAbs: string, packageDirs: string[], pkgs: PackageIndex): boolean {
  for (const dir of ['', ...packageDirs]) {
    const pkg = pkgs.at(dir);
    if (!pkg || pkg.deps.size === 0) continue;
    const deps = Array.from(pkg.deps).sort(compareStrings);
    let found = false;
    let d = dir;
    for (;;) {
      const nm = path.join(rootAbs, d, 'node_modules');
      if (fs.existsSync(nm) && deps.some((dep) => fs.existsSync(path.join(nm, dep)))) {
        found = true;
        break;
      }
      if (d === '') break;
      d = dirname(d);
    }
    if (!found) return false;
  }
  return true;
}

export interface TypecheckDecision {
  enabled: boolean;
  reason?: string;
}

export function decideTypecheck(mode: TypecheckMode, depsInstalled: boolean, fileCount: number): TypecheckDecision {
  if (mode === 'off') return { enabled: false, reason: 'turned off' };
  if (mode === 'on') return { enabled: true };
  if (!depsInstalled) return { enabled: false, reason: 'node_modules missing' };
  if (fileCount > TYPECHECK_AUTO_MAX_FILES) {
    return { enabled: false, reason: `repo larger than ${TYPECHECK_AUTO_MAX_FILES} files; pass --typecheck on` };
  }
  return { enabled: true };
}

/** `none`: why no file was checked although the check is on, when that is known. */
export function typecheckInfo(decision: TypecheckDecision, files: number, none?: string): TypecheckInfo {
  if (decision.enabled && files === 0 && none !== undefined) return { enabled: false, reason: none };
  if (!decision.enabled) return { enabled: false, ...(decision.reason ? { reason: decision.reason } : {}) };
  return { enabled: true, files };
}
