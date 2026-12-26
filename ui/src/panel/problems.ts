/** One list of what is wrong: in the code, and between the parts. Pure (unit tested). */
import type { IssueView } from '../../../src/model/api';
import type { IssueSeverity } from '../../../src/model/types';
import type { SystemIssue } from '../../../src/system/types';
import { compareStrings, pathScopeOfId } from '../util';

export interface Problem {
  id: string;
  severity: IssueSeverity;
  message: string;
  file: string;
  line: number;
  col: number;
  /** The rule that found it. */
  source: string;
  /** The code it is in. */
  entity?: string;
  /** The part of the system it is in. */
  part?: string;
  /** The number that TypeScript gives it. */
  code?: number;
  /** What it is about, such as the file that lacks the export. */
  other?: { id: string; name: string };
  /** What it was made from. The code and the parts are read one after the other: a new one here says that its line is new too. */
  from: IssueView | SystemIssue;
}

export interface ProblemFile {
  file: string;
  items: Problem[];
}

const RANK: Record<IssueSeverity, number> = { error: 0, warn: 1, info: 2 };

export function problemsOf(code: readonly IssueView[], parts: readonly SystemIssue[]): Problem[] {
  const found = new Map<string, Problem>();
  const add = (p: Problem) => {
    const key = [p.file, p.line, p.col, p.message].join('\n');
    const same = found.get(key);
    if (!same) found.set(key, p);
    else found.set(key, { ...same, entity: same.entity ?? p.entity, part: same.part ?? p.part, severity: RANK[p.severity] < RANK[same.severity] ? p.severity : same.severity });
  };
  for (const i of code) add({ from: i, id: i.id, severity: i.severity, message: i.message, file: i.file, line: i.line, col: i.col, source: i.kind, entity: i.scopeSummary?.id, ...(i.code ? { code: i.code } : {}), ...(i.relatedSummary ? { other: { id: i.relatedSummary.id, name: i.relatedSummary.name } } : {}) });
  for (const i of parts) add({ from: i, id: `part ${i.id}`, severity: i.severity, message: i.message, file: i.file, line: i.line, col: i.col, source: i.kind, entity: i.scope, part: i.node });
  return [...found.values()];
}

/** By file, as in VS Code: files with an error first, then by path; in a file the worst first, then from top to bottom. */
export function problemFiles(problems: readonly Problem[]): ProblemFile[] {
  const files = new Map<string, Problem[]>();
  for (const p of problems) {
    const items = files.get(p.file);
    if (items) items.push(p);
    else files.set(p.file, [p]);
  }
  return [...files]
    .map(([file, items]) => ({ file, items: items.sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.line - b.line || a.col - b.col || compareStrings(a.id, b.id)) }))
    .sort((a, b) => RANK[a.items[0].severity] - RANK[b.items[0].severity] || compareStrings(a.file, b.file));
}

/** Every word must be there; one with "!" before it must not. */
export function shownProblems(problems: readonly Problem[], text: string, show: Record<IssueSeverity, boolean>): Problem[] {
  const words = text.toLowerCase().split(/\s+/).filter((w) => w && w !== '!');
  return problems.filter((p) => {
    if (!show[p.severity]) return false;
    const all = `${p.message} ${p.file} ${p.source}`.toLowerCase();
    return words.every((w) => (w.startsWith('!') ? !all.includes(w.slice(1)) : all.includes(w)));
  });
}

export function countsOf(problems: readonly Problem[]): Record<IssueSeverity, number> {
  const n = { error: 0, warn: 0, info: 0 };
  for (const p of problems) n[p.severity]++;
  return n;
}

// ------------------------------------------------------------------ the page

const NAMES: Record<string, string> = {
  'unresolved-import': 'Import not found',
  'missing-export': 'Missing export',
  'unresolved-name': 'Unknown name',
  'missing-member': 'Unknown property',
  'call-mismatch': 'Wrong call',
  'undeclared-dependency': 'Package not declared',
  'rule-violation': 'Against your rules',
  'import-cycle': 'Import cycle',
  'orphan-file': 'Unused file',
  'unused-export': 'Unused export',
  'next/unknown-route': 'Unknown route (Next.js)',
  'astro/unknown-route': 'Unknown route (Astro)',
  'expo-router/unknown-route': 'Unknown route (Expo Router)',
  'env/undeclared': 'Undeclared variable',
  'env/unused': 'Unused variable',
  'map/missing-link': 'Link in your map, not found',
  'map/unknown-node': 'Part in your map, not found',
  'map/undeclared-link': 'Link not in your map',
  'map/ambiguous-ref': 'More than one part fits',
  'map/broken-flow': 'Flow in your map, not found',
  'map/unparsable': 'Your map, not readable',
  'compose/unparsable': 'Compose file, not readable',
  'compose/unknown-dependency': 'Service not found',
};

/** The name of a rule in plain words. A pack may bring rules that lay does not know: then its own name will do. */
export function kindName(kind: string): string {
  if (Object.hasOwn(NAMES, kind)) return NAMES[kind];
  const words = kind.slice(kind.lastIndexOf('/') + 1).replaceAll('-', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Is it in this folder, file, class or function? */
export function insideOf(p: Problem, id: string): boolean {
  if (id.startsWith('sym:')) return p.entity === id || !!p.entity?.startsWith(`${id}.`);
  const scope = pathScopeOfId(id);
  if (!scope) return false;
  if (scope.file !== undefined) return p.file === scope.file;
  return !scope.dir || scope.dir === '.' || p.file.startsWith(`${scope.dir}/`);
}

export interface ProblemFilter {
  severities: readonly IssueSeverity[];
  /** The kinds that are not shown. */
  kindsOff: readonly string[];
  q: string;
  /** Only what is inside this. */
  scopeId: string | null;
}

export interface Narrowed {
  shown: Problem[];
  bySeverity: Record<IssueSeverity, number>;
  /** Every kind there is, the worst first, with how many are left of it, and how many are switched off by how bad they are. */
  byKind: Array<[string, number, number]>;
}

const EVERY = { error: true, warn: true, info: true };

/** Each count leaves out its own filter: it says how many there would be. */
export function narrowed(problems: readonly Problem[], f: ProblemFilter): Narrowed {
  const inside = shownProblems(f.scopeId ? problems.filter((p) => insideOf(p, f.scopeId!)) : problems, f.q, EVERY);
  const ofKind = inside.filter((p) => !f.kindsOff.includes(p.source));
  const bad = (p: Problem) => f.severities.includes(p.severity);
  return {
    shown: ofKind.filter(bad),
    bySeverity: countsOf(ofKind),
    byKind: problemKinds(inside).map(({ kind, items }) => {
      const left = items.filter(bad).length;
      return [kind, left, items.length - left];
    }),
  };
}

export interface ProblemKind {
  kind: string;
  items: Problem[];
}

/** By kind: those with an error first, then by name; in a kind from file to file. */
export function problemKinds(problems: readonly Problem[]): ProblemKind[] {
  const kinds = new Map<string, Problem[]>();
  for (const p of problems) {
    const items = kinds.get(p.source);
    if (items) items.push(p);
    else kinds.set(p.source, [p]);
  }
  return [...kinds]
    .map(([kind, items]) => ({ kind, items: items.sort((a, b) => RANK[a.severity] - RANK[b.severity] || compareStrings(a.file, b.file) || a.line - b.line || a.col - b.col || compareStrings(a.id, b.id)) }))
    .sort((a, b) => RANK[a.items[0].severity] - RANK[b.items[0].severity] || compareStrings(kindName(a.kind), kindName(b.kind)));
}

/** What is not in the list because it was not looked for, and what is wrong with the rules. */
export function notChecked(scan: { typecheck?: { enabled?: boolean; reason?: string }; dependenciesInstalled?: boolean } | null, rulesErrors: readonly string[]): string[] {
  const why = scan?.typecheck?.reason?.trim();
  return [
    ...(scan?.typecheck?.enabled === false ? [`Types were not checked${why ? ` (${why})` : ''}, so unknown names, unknown properties and wrong calls are not in this list.`] : []),
    ...(scan?.dependenciesInstalled === false ? ['The packages are not installed, so what they contain is not known.'] : []),
    ...rulesErrors.map((e) => (e.startsWith('lay.rules.json') ? e : `lay.rules.json: ${e}`).replace(/\brules\[(\d+)\]/, (_, n: string) => `rule ${Number(n) + 1}`)),
  ];
}

interface Half {
  read: boolean;
  error?: string;
}

/** What to say beside a list that has only one half of the problems, or an old one. */
export function missingOf(code: Half, parts: Half): string[] {
  const halves = [
    ['Problems in the code', code],
    ['Problems between the parts', parts],
  ] as const;
  return halves.flatMap(([what, half]) => (half.error ? [`${what} could not be read: ${half.error}`] : half.read ? [] : [`${what} are not here yet. Still reading...`]));
}
