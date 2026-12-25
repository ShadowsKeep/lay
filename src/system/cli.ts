/**
 * `lay system`, `lay packs` and `lay test`. src/cli-main.ts dispatches here; argv excludes the command word.
 * Each scans fresh (code model, then packs) and leaves the saved code model alone.
 * Exit codes: 0 ok, 1 failed assertions (test only), 2 could not run.
 */
import { statSync } from 'node:fs';
import * as path from 'node:path';
import { readArgs } from '../args.js';
import { type IssueSeverity, type Model, compareStrings } from '../model/types.js';
import { type MapTestReport, mapTestReport } from './packs/map/report.js';
import { saveSystem } from './persist.js';
import { type Project, loadProject, scanSystem } from './project.js';
import type { SystemModel } from './types.js';
import { prepareOutDir, resolveOutDir } from '../store/outdir.js';

export interface SystemCliIO {
  stdout(text: string): void;
  stderr(text: string): void;
  cwd: string;
  signal?: AbortSignal;
}

export type SystemCommand = 'system' | 'packs' | 'test';

const MAX_LISTED_ISSUES = 40;
const SEVERITY_RANK: Record<IssueSeverity, number> = { error: 0, warn: 1, info: 2 };

interface Options {
  root: string;
  outDir: string;
  json: boolean;
  only: string[];
  project: Project;
}

/** What only `lay test --live` takes (src/live/cli.ts). */
const LIVE_ONLY = /^--(?:strict|window|since|require-observable|all)(?:=|$)/;

function parseOptions(command: SystemCommand, argv: string[], io: SystemCliIO): Options {
  const live = command === 'test' ? argv.find((a) => LIVE_ONLY.test(a)) : undefined;
  if (live !== undefined) throw new Error(`${live.replace(/=.*/, '')} is for the test against live traffic: lay test --live ${live}`);
  const { values, positionals } = readArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      out: { type: 'string', short: 'o' },
      config: { type: 'string' },
      exclude: { type: 'string', multiple: true },
      json: { type: 'boolean' },
      'local-packs': { type: 'boolean' },
      'no-local-packs': { type: 'boolean' },
      'no-installed-packs': { type: 'boolean' },
      only: { type: 'string', multiple: true },
    },
  });
  if (positionals.length > 1) throw new Error(`${command} takes at most one directory (got ${positionals.length})`);
  const root = path.resolve(io.cwd, positionals[0] ?? '.');
  if (!isDirectory(root)) throw new Error(`not a directory: ${root}`);
  if (command === 'test' && values.only) throw new Error('test always runs every pack (--only is not supported)');
  const project = loadProject({
    root,
    ...(values.config !== undefined ? { configPath: path.resolve(io.cwd, values.config) } : {}),
    ...(values.exclude?.length ? { exclude: values.exclude } : {}),
    localPacks: !values['no-local-packs'],
    localCode: !!values['local-packs'],
    installedPacks: !values['no-installed-packs'],
  });
  for (const w of project.warnings) io.stderr(`lay: warning: ${w}\n`);
  return {
    root,
    // only `system` writes; it is checked before the scan so that a refusal costs nothing
    outDir: command === 'system' || values.out !== undefined ? resolveOutDir({ root, out: values.out, cwd: io.cwd }) : '',
    json: !!values.json,
    only: values.only ?? [],
    project,
  };
}

function isDirectory(abs: string): boolean {
  try {
    return statSync(abs).isDirectory();
  } catch {
    return false;
  }
}

async function codeModel(project: Project, io: SystemCliIO): Promise<Model> {
  const { analyze } = await import('../analyze/index.js');
  return analyze({
    root: project.root,
    ...project.analyzeScope,
    // packs read facts, not diagnostics
    typecheck: 'off',
    onProgress: (m) => io.stderr(`  ${m}\n`),
  });
}

async function scan(options: Options, io: SystemCliIO): Promise<SystemModel> {
  io.stderr(`analyzing ${options.root}\n`);
  const model = await codeModel(options.project, io);
  return scanSystem(options.project, model, { only: options.only, onProgress: (m) => io.stderr(`  ${m}\n`) });
}

// ---------------------------------------------------------------------------------------------
// formatting
// ---------------------------------------------------------------------------------------------

function table(rows: string[][], right: readonly number[] = []): string[] {
  const widths: number[] = [];
  for (const row of rows) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)));
  return rows.map((row) =>
    row
      .map((cell, i) => (right.includes(i) ? cell.padStart(widths[i]) : cell.padEnd(widths[i])))
      .join('  ')
      .trimEnd(),
  );
}

function countBy(values: string[]): string {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return (
    Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || compareStrings(a[0], b[0]))
      .map(([k, n]) => `${k} ${n}`)
      .join(' · ') || 'none'
  );
}

const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;

export function formatSystemSummary(system: SystemModel): string {
  const applied = system.packs.filter((p) => p.applied).map((p) => p.name);
  const lines = [
    `system · ${system.rootName} · ${count(system.nodes.length, 'node')} · ${count(system.links.length, 'link')} · ${count(system.issues.length, 'issue')}`,
    `packs   ${applied.join(', ') || 'none apply'}`,
    `nodes   ${countBy(system.nodes.map((n) => n.kind))}`,
    `links   ${countBy(system.links.map((l) => l.kind))}`,
  ];
  if (system.issues.length) {
    const issues = [...system.issues].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
    lines.push('', 'issues');
    lines.push(...table(issues.slice(0, MAX_LISTED_ISSUES).map((i) => ['', `${i.file}:${i.line}:${i.col}`, i.severity, i.kind, i.message])));
    if (issues.length > MAX_LISTED_ISSUES) lines.push(`  ... ${issues.length - MAX_LISTED_ISSUES} more (--json for all)`);
  }
  for (const p of system.packs) if (p.error) lines.push(`pack ${p.name} failed: ${p.error}`);
  return lines.join('\n') + '\n';
}

export function formatPacks(system: SystemModel): string {
  const rows = [['pack', 'source', 'applied', 'nodes', 'links', 'issues', 'why']];
  for (const p of system.packs) {
    const why = p.error ? `ERROR ${p.error}` : [p.reason, p.origin].filter(Boolean).join(' · ');
    rows.push([p.name, p.source, p.error && !p.applied ? 'failed' : p.applied ? 'yes' : 'no', String(p.nodes), String(p.links), String(p.issues), why]);
  }
  return table(rows, [3, 4, 5]).join('\n') + '\n';
}

export function formatMapReport(report: MapTestReport, rootName: string): string {
  if (report.noMapFiles) return `lay test · ${rootName}: no lay.ts or *.lay.ts map files and no @lay comments, so nothing was tested\n`;
  const lines = [`lay test · ${rootName}`];
  const width = Math.max(1, ...report.files.flatMap((f) => f.assertions.map((a) => String(a.line).length)));
  for (const f of report.files) {
    lines.push('', f.file);
    for (const a of f.assertions) {
      const mark = a.status === 'pass' ? '✓' : a.status === 'fail' ? '✗' : '-';
      lines.push(`  ${mark} ${String(a.line).padStart(width)}  ${a.label}`);
      // also for a line that passes: it says which code made it pass, so that a wrong match can be seen
      if (a.message) lines.push(`    ${' '.repeat(width)}  ${a.message}`);
    }
  }
  const skipped = report.files.reduce((n, f) => n + f.assertions.filter((a) => a.status === 'skip').length, 0);
  lines.push('', `${report.passed} passed · ${report.failed} failed${skipped ? ` · ${skipped} skipped` : ''}`);
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------------------------
// commands
// ---------------------------------------------------------------------------------------------

async function run(command: SystemCommand, argv: string[], io: SystemCliIO): Promise<number> {
  const options = parseOptions(command, argv, io);
  const system = await scan(options, io);
  if (command === 'system') {
    // a partial scan (--only) must not replace the saved full one
    let saved: string | undefined;
    if (!options.only.length) {
      await prepareOutDir(options.outDir);
      saved = await saveSystem(options.outDir, system);
    }
    if (options.json) io.stdout(JSON.stringify(system, null, 2) + '\n');
    else io.stdout(formatSystemSummary(system) + (saved ? `wrote ${saved.replace(/\\/g, '/')}\n` : ''));
    return 0;
  }
  if (command === 'packs') {
    io.stdout(options.json ? JSON.stringify({ root: system.root, packs: system.packs }, null, 2) + '\n' : formatPacks(system));
    return 0;
  }
  const map = system.packs.find((p) => p.name === 'map');
  if (!map) throw new Error('the map pack did not load, so lay.ts files cannot be checked');
  if (!map.applied && map.reason === 'disabled in lay.config.json') throw new Error('the map pack is disabled in the config, so there is nothing to check with');
  for (const p of system.packs) if (p.error && p.name !== 'map') io.stderr(`lay: warning: pack ${p.name} failed, so some connections may be missing: ${p.error}\n`);
  const report = mapTestReport(system);
  io.stdout(options.json ? JSON.stringify(report, null, 2) + '\n' : formatMapReport(report, system.rootName));
  return report.failed > 0 ? 1 : 0;
}

/** `lay test --live` belongs to src/live; it gets the System scan from here. */
async function runLive(argv: string[], io: SystemCliIO): Promise<number> {
  const { runLiveTest } = await import('../live/cli.js');
  return runLiveTest(argv, io, {
    loadSystem: async (root, { configPath, localPacks, localCode, installedPacks }) => {
      const project = loadProject({ root, ...(configPath ? { configPath } : {}), localPacks, localCode, installedPacks });
      return scanSystem(project, await codeModel(project, io), { onProgress: (m) => io.stderr(`  ${m}\n`) });
    },
  });
}

export async function runSystemCommand(command: SystemCommand, argv: string[], io: SystemCliIO): Promise<number> {
  try {
    if (command === 'test' && argv.includes('--live')) return await runLive(argv, io);
    return await run(command, argv, io);
  } catch (err) {
    const message = err instanceof Error ? err.message.split(/\r?\n/)[0] || err.name : String(err);
    io.stderr(`lay: ${message}\n`);
    if (process.env.LAY_DEBUG && err instanceof Error && err.stack) io.stderr(err.stack + '\n');
    return 2;
  }
}
