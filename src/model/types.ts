/**
 * The typed analytical substrate. Everything lay shows is a projection of a Model.
 *
 * Rules every producer must follow:
 * - Deterministic: the same source tree produces byte-identical `entities`, `relations`
 *   and `diagnostics` (generatedAt aside). Sort entities by id, relations by id,
 *   evidence by (file, line, col). No Map/Set iteration order leaks, no absolute paths
 *   inside ids.
 * - Evidence-backed: every Relation carries at least one Evidence pointing at the exact
 *   source location that justifies it. No relation is ever inferred without a location.
 * - Paths are POSIX, relative to Model.root (e.g. "src/app/index.tsx").
 * - Lines and columns are 1-based.
 */

export const MODEL_VERSION = 1 as const;

/** Containment / structure kinds. */
export type StructureKind = 'project' | 'package' | 'chunk' | 'file';

/** Declared symbol kinds (always live inside a file, methods inside a class). */
export type SymbolKind =
  | 'component' // PascalCase function/const in .tsx/.jsx that returns or contains JSX
  | 'hook' // function/const named use[A-Z]...
  | 'function'
  | 'class'
  | 'method'
  | 'interface'
  | 'type'
  | 'enum'
  | 'variable';

/** A third-party / builtin module, collapsed to its package name ("react", "@supabase/supabase-js", "node:fs"). */
export type ExternalKind = 'external';

export type EntityKind = StructureKind | SymbolKind | ExternalKind;

export const STRUCTURE_KINDS: readonly StructureKind[] = ['project', 'package', 'chunk', 'file'];
export const SYMBOL_KINDS: readonly SymbolKind[] = [
  'component',
  'hook',
  'function',
  'class',
  'method',
  'interface',
  'type',
  'enum',
  'variable',
];

export type RelationKind =
  | 'imports' // file -> file | external. One per (from,to) pair; evidence = every import/export-from/require/import() site
  | 'exports' // file -> symbol it exposes (own declaration or re-export)
  | 'calls' // symbol|file -> symbol|external. Call/new expression resolved (through aliases) to its declaration
  | 'references' // symbol|file -> symbol|external. Non-call, non-JSX identifier/type use of another declaration
  | 'renders' // symbol|file -> component|external. JSX element <Foo/> resolved to its declaration
  | 'extends' // class|interface -> class|interface|external
  | 'implements'; // class -> interface|class|external

export const RELATION_KINDS: readonly RelationKind[] = [
  'imports',
  'exports',
  'calls',
  'references',
  'renders',
  'extends',
  'implements',
];

/**
 * Entity ids (stable across scans, independent of the absolute root):
 *   project:.                        the scanned root
 *   package:<relDir>                 a workspace package root (has its own package.json, below root)
 *   chunk:<relDir>                   a meaningful directory (see DESIGN.md "Chunks")
 *   file:<relPath>                   an analyzed source file
 *   sym:<relPath>#<qualifiedName>    a declaration; qualifiedName is "Name" or "Class.method";
 *                                    anonymous default export => "default"; duplicates => "Name~2", "Name~3" in source order
 *   ext:<packageName>                external module ("react", "@scope/pkg", "node:fs")
 */
export type EntityId = string;

export interface Position {
  line: number; // 1-based
  col: number; // 1-based
}

export interface Range {
  start: Position;
  end: Position;
}

export interface Evidence {
  file: string; // POSIX path relative to Model.root
  line: number; // 1-based
  col: number; // 1-based
  text: string; // the trimmed source line at `line`, truncated to 200 chars
}

export interface Entity {
  id: EntityId;
  kind: EntityKind;
  /** Display name: symbol name, file basename, chunk dir label ("components" or "app/(tabs)" when collapsed), package name. */
  name: string;
  /** Containment parent. Symbols -> file (methods -> class). Files -> nearest chunk/package/project. Externals have none. */
  parent?: EntityId;
  /** For files and symbols: the file it lives in (POSIX, relative). For chunks/packages: their directory. */
  file?: string;
  range?: Range;
  /** Symbols: exported from its module (directly or via `export { x }`). */
  exported?: boolean;
  /** Symbols: one-line declaration header, e.g. "function fetchUser(id: string): Promise<User>" (max 300 chars). */
  signature?: string;
  /** Symbols: first sentence of the JSDoc comment, if any. */
  doc?: string;
  /**
   * Symbols: short stable hash of the declaration's source text with whitespace collapsed.
   * Lets a diff tell "body changed" apart from "signature changed". Files: hash of file contents.
   */
  hash?: string;
  /** Lines of code: files = total lines, symbols = lines spanned by the declaration. Structure = sum of files. */
  loc?: number;
  /**
   * Free-form, sorted, deduped tags. Known tags:
   * 'test' (file looks like a test/spec), 'route' (file is an Expo Router / Next app-router route),
   * 'entry' (package.json main/bin/exports target or framework entry), 'async', 'default-export',
   * 'declaration' (.d.ts), 'js' (JavaScript source), 'generated' (header says generated), 'type-only'.
   */
  tags?: string[];
  /** Routes: the URL path derived from the file location, e.g. "/settings/[id]". */
  route?: string;
}

export interface RelationAttrs {
  /** imports/references: every evidence site is type-only (`import type`, type position). */
  typeOnly?: boolean;
  /** imports: at least one site is a dynamic import() or require(). */
  dynamic?: boolean;
  /** imports: at least one site is a re-export (`export ... from`). */
  reexport?: boolean;
}

export interface Relation {
  /** `${kind}|${from}|${to}` */
  id: string;
  kind: RelationKind;
  from: EntityId;
  to: EntityId;
  /** Non-empty. Sorted by (file, line, col), deduped by (file, line, col). All sites live in the file of `from`. */
  evidence: Evidence[];
  attrs?: RelationAttrs;
}

export interface Diagnostic {
  level: 'info' | 'warn' | 'error';
  message: string;
  file?: string;
  line?: number;
}

/**
 * Broken links. An Issue is a place in the source where a link between pieces of code is missing,
 * wrong, or against the rules. Same evidence discipline as relations: exact file:line:col + line text.
 */
export type IssueKind =
  | 'unresolved-import' // relative / path-alias / workspace import whose target file cannot be found
  | 'missing-export' // imported or re-exported name the target module does not export (TS2305, TS2614, TS2724, TS2459, TS2460)
  | 'unresolved-name' // identifier that resolves to nothing (TS2304, TS2552)
  | 'missing-member' // property / method that does not exist on the type (TS2339, TS2551)
  | 'call-mismatch' // wrong argument count / not callable (TS2554, TS2555, TS2556, TS2349 = error) or argument type mismatch (TS2345 = warn)
  | 'undeclared-dependency' // bare import of a package not declared in the nearest package.json (and not a node builtin / workspace package)
  | 'orphan-file' // structure: no incoming imports and not an entry/route/test/config/story/script/migration/declaration
  | 'unused-export' // structure: exported symbol never used anywhere
  | 'import-cycle' // structure: file-level import cycle (one issue per cycle, at the first file's import site)
  | 'rule-violation'; // rules: relation that a lay.rules.json "forbid" rule disallows

export const ISSUE_KINDS: readonly IssueKind[] = [
  'unresolved-import',
  'missing-export',
  'unresolved-name',
  'missing-member',
  'call-mismatch',
  'undeclared-dependency',
  'rule-violation',
  'import-cycle',
  'orphan-file',
  'unused-export',
];

export type IssueSeverity = 'error' | 'warn' | 'info';

export interface Issue {
  /**
   * Stable across edits that only move lines (never contains a line number):
   *   `${kind}|${file}|${scope}|${target}|${n}`
   * n = 0-based occurrence index among issues sharing the same prefix, in source order.
   */
  id: string;
  kind: IssueKind;
  severity: IssueSeverity;
  /** One human sentence, e.g. "Cannot find module './utils/format'" or "Property 'fetchUsr' does not exist on type 'UserService'". */
  message: string;
  /** Evidence site (POSIX relative path, 1-based, trimmed line text max 200 chars). */
  file: string;
  line: number;
  col: number;
  text: string;
  /** Innermost model entity containing the site: method > symbol > file. */
  scope: EntityId;
  /** What is missing or wrong: the specifier, missing name, "obj.member", package name, cycle label or rule name. */
  target: string;
  /** Entity the broken link points at when partially resolved (e.g. the module lacking the export, the class lacking the member). */
  related?: EntityId;
  /** TypeScript diagnostic code for typecheck-derived issues. */
  code?: number;
  source: 'syntax' | 'typecheck' | 'structure' | 'rules';
}

export interface TypecheckInfo {
  /** Whether semantic diagnostics were computed for this model. */
  enabled: boolean;
  /** Why it was disabled/limited when it was ("node_modules missing", "repo larger than 2500 files; pass --typecheck on"). */
  reason?: string;
  files?: number;
  ms?: number;
}

export function compareIssues(a: Issue, b: Issue): number {
  return compareStrings(a.file, b.file) || a.line - b.line || a.col - b.col || compareStrings(a.id, b.id);
}

export interface Model {
  version: typeof MODEL_VERSION;
  tool: { name: 'lay'; version: string };
  /** Absolute path of the scanned root at scan time (informational only; never part of ids). */
  root: string;
  /** Basename of root, used as the project entity name. */
  rootName: string;
  /** ISO timestamp. The only field allowed to differ between two scans of an unchanged tree. */
  generatedAt: string;
  /** Optional label for where this model came from, e.g. "working tree" or "git:main". */
  source?: string;
  /** tsconfig files used, relative POSIX paths ("tsconfig.json", "packages/api/tsconfig.json"); empty if inferred. */
  tsconfigs: string[];
  entities: Entity[];
  relations: Relation[];
  diagnostics: Diagnostic[];
  /**
   * Analyzer-produced broken links (source 'syntax' and 'typecheck'), sorted with compareIssues.
   * Structure- and rules-derived issues are NOT stored; src/query computes them from the graph.
   */
  issues: Issue[];
  typecheck: TypecheckInfo;
  /** False when the root (or a package) has a package.json with dependencies but no node_modules: external types are unknown. */
  dependenciesInstalled: boolean;
}

export function relationId(kind: RelationKind, from: EntityId, to: EntityId): string {
  return `${kind}|${from}|${to}`;
}

export function isSymbolKind(kind: EntityKind): kind is SymbolKind {
  return (SYMBOL_KINDS as readonly string[]).includes(kind);
}

export function isStructureKind(kind: EntityKind): kind is StructureKind {
  return (STRUCTURE_KINDS as readonly string[]).includes(kind);
}

/** Total order used for every sort of strings in lay (locale-independent). */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareEvidence(a: Evidence, b: Evidence): number {
  return compareStrings(a.file, b.file) || a.line - b.line || a.col - b.col;
}
