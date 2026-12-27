#!/usr/bin/env node
/**
 * The entry of the `lay` command (docs/DESIGN.md "CLI"): it checks the Node version, then loads the command from
 * src/cli-main.ts.
 *
 * An old Node cannot link or parse some of what the command loads, and every static import is linked before the
 * first line here runs. So this file statically imports only what any Node with ES modules has (types are erased),
 * and loads everything else after the check. Keep it that way: test/cli-entry.test.ts checks it.
 */
import { realpathSync, writeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export type * from './cli-main.js';

/** The oldest Node lay runs on: the same as "engines" in package.json. */
export const MIN_NODE = '22.12';

/** The one line to print for a Node that is too old; undefined for one that will do. */
export function oldNodeMessage(version: string): string | undefined {
  const [major, minor] = version.split('.').map(Number);
  const [needMajor, needMinor] = MIN_NODE.split('.').map(Number);
  if (major! > needMajor! || (major === needMajor && minor! >= needMinor!)) return undefined;
  return `lay: Node ${MIN_NODE} or newer is needed, and this is Node ${version}`;
}

/** True when this file is what Node was asked to run (also through a link, or without its extension). */
function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const windows = process.platform === 'win32';
  let self: string;
  try {
    self = realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
  for (const candidate of [entry, entry + '.js']) {
    try {
      const real = realpathSync(candidate);
      if (windows ? real.toLowerCase() === self.toLowerCase() : real === self) return true;
    } catch {
      /* try the next candidate */
    }
  }
  return false;
}

const asProgram = isMainModule();
const tooOld = asProgram ? oldNodeMessage(process.versions.node) : undefined;
if (tooOld) {
  // written at once: a pipe would lose a queued line when the process exits
  writeSync(2, tooOld + '\n');
  process.exit(2);
}

const command = await import('./cli-main.js');

export const {
  CliError,
  MAX_HEAP_MB,
  USAGE,
  alignRows,
  atOrAbove,
  browserCommand,
  buildCheckReport,
  changedFilesBetween,
  defaultUiDir,
  formatCheck,
  formatCycles,
  formatDiff,
  formatEntityDetail,
  formatFlow,
  formatIssueLine,
  formatIssues,
  formatPaths,
  formatScanStats,
  formatSearch,
  formatSummary,
  formatTable,
  heapRespawnPlan,
  isIgnoredWatchPath,
  labelOf,
  liveDeps,
  main,
  openInBrowser,
  resolveEntity,
  respawnEnv,
  runServe,
  sameFacts,
  scanStats,
  targetHeapMB,
  watchModel,
  whereOf,
} = command;

if (asProgram) command.runProgram();
