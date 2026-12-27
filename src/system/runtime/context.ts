/**
 * PackContext implementation. One ContextCore per run holds the caches (file walk, texts, ASTs,
 * packages, entity index); each pack gets a thin PackContext view with its own options() and log().
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import { parse as parseYaml } from 'yaml';
import { InOrder, ReadAhead, startHelper } from '../../analyze/ahead.js';
import { limitMb } from '../../analyze/memory.js';
import { type Scope, createScope } from '../../analyze/scope.js';
import type { Entity, EntityId, Evidence, Model } from '../../model/types.js';
import { compareStrings } from '../../model/types.js';
import type { LayConfig, PackageInfo, PackContext } from '../types.js';
import { ParseSession } from './parsers.js';
import { isSecretFile, isSecretName } from './secrets.js';
import { serviceNode } from './services.js';
import {
  LineTable,
  MAP_FILE_GLOBS,
  absPosix,
  basename,
  createIgnore,
  dirname,
  firstNonSpaceCol,
  globMatcher,
  isRecord,
  makeEvidence,
  parseJsonLenient,
  readTextFile,
  safeRel,
  sortedUnique,
  walkFiles,
  type IgnoreRules,
} from './util.js';

const AST_CACHE_SIZE = 1500;

/**
 * How much text (MB) is kept for the next pack, when lay may use `limit` MB. Several packs look through every source
 * file: what is not kept is read again for each of them.
 */
export function textsMb(limit: number): number {
  return Math.max(96, limit / 16);
}

interface SymbolSpan {
  id: EntityId;
  startLine: number;
  endLine: number;
  startCol: number;
}

/** Script kind by extension; undefined for non TS/JS files. */
export function scriptKindFor(rel: string): ts.ScriptKind | undefined {
  const lower = rel.toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) return ts.ScriptKind.TS;
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return ts.ScriptKind.JS;
  return undefined;
}

function unwrap(expr: ts.Expression): ts.Expression {
  let e = expr;
  for (;;) {
    if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isTypeAssertionExpression(e)) {
      e = e.expression;
      continue;
    }
    return e;
  }
}

/** Env var name when `expr` reads one (see PackContext.envVarName). */
export function envVarNameOf(expr: ts.Expression): string | undefined {
  const e = unwrap(expr);
  const isEnvObject = (obj: ts.Expression): boolean => {
    const o = unwrap(obj);
    if (!ts.isPropertyAccessExpression(o) || o.name.text !== 'env') return false;
    const base = unwrap(o.expression);
    if (ts.isIdentifier(base)) return base.text === 'process' || base.text === 'Bun';
    if (ts.isMetaProperty(base)) return base.keywordToken === ts.SyntaxKind.ImportKeyword && base.name.text === 'meta';
    return false;
  };
  if (ts.isPropertyAccessExpression(e)) {
    if (isEnvObject(e.expression) && ts.isIdentifier(e.name)) return e.name.text;
    return undefined;
  }
  if (ts.isElementAccessExpression(e)) {
    const arg = e.argumentExpression;
    if (isEnvObject(e.expression) && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) return arg.text;
    return undefined;
  }
  if (ts.isCallExpression(e)) {
    const callee = unwrap(e.expression);
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'get') {
      const env = unwrap(callee.expression);
      if (ts.isPropertyAccessExpression(env) && env.name.text === 'env' && ts.isIdentifier(unwrap(env.expression)) && (unwrap(env.expression) as ts.Identifier).text === 'Deno') {
        const a = e.arguments[0];
        if (a && (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a))) return a.text;
      }
    }
  }
  return undefined;
}

function exprText(e: ts.Expression): string {
  const x = unwrap(e);
  if (ts.isIdentifier(x) || ts.isPrivateIdentifier(x)) return x.text;
  if (x.kind === ts.SyntaxKind.ThisKeyword) return 'this';
  if (x.kind === ts.SyntaxKind.SuperKeyword) return 'super';
  if (ts.isPropertyAccessExpression(x)) return `${exprText(x.expression)}.${x.name.text}`;
  if (ts.isElementAccessExpression(x)) {
    const a = x.argumentExpression;
    if (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) return `${exprText(x.expression)}.${a.text}`;
    return `${exprText(x.expression)}[]`;
  }
  if (ts.isCallExpression(x)) return `${exprText(x.expression)}()`;
  if (ts.isNewExpression(x)) return `new ${exprText(x.expression)}()`;
  if (ts.isAwaitExpression(x)) return exprText(x.expression);
  if (ts.isMetaProperty(x)) return x.keywordToken === ts.SyntaxKind.ImportKeyword ? `import.${x.name.text}` : `new.${x.name.text}`;
  return '(…)';
}

/** Callee text: "fetch", "axios.get", "client.people.findMany", "db.from().insert". */
export function calleeTextOf(call: ts.CallExpression | ts.NewExpression): string {
  return exprText(call.expression);
}

const constMaps = new WeakMap<ts.SourceFile, Map<string, ts.Expression | null>>();

/** File-wide const table, used only for trees parsed without parent pointers. */
function constMap(sf: ts.SourceFile): Map<string, ts.Expression | null> {
  let m = constMaps.get(sf);
  if (m) return m;
  m = new Map();
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclarationList(node) && node.flags & ts.NodeFlags.Const) {
      for (const d of node.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        const name = d.name.text;
        if (m!.has(name)) m!.set(name, null);
        else m!.set(name, d.initializer ?? null);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  constMaps.set(sf, m);
  return m;
}

function bindsName(binding: ts.BindingName, name: string): boolean {
  if (ts.isIdentifier(binding)) return binding.text === name;
  return binding.elements.some((el) => !ts.isOmittedExpression(el) && bindsName(el.name, name));
}

/** What a declaration list says about `name`: its const initializer, "shadowed", or nothing. */
function fromList(list: ts.VariableDeclarationList, name: string): ts.Expression | 'shadowed' | undefined {
  for (const d of list.declarations) {
    if (!bindsName(d.name, name)) continue;
    if (list.flags & ts.NodeFlags.Const && ts.isIdentifier(d.name) && d.initializer) return d.initializer;
    return 'shadowed';
  }
  return undefined;
}

/**
 * Initializer of the same-file `const` that `id` refers to, respecting lexical shadowing:
 * a parameter, `let`, function or import of the same name in a nearer scope wins (-> undefined).
 */
export function constInitializerOf(sf: ts.SourceFile, id: ts.Identifier): ts.Expression | undefined {
  const name = id.text;
  if (!id.parent) return constMap(sf).get(name) ?? undefined;
  for (let n: ts.Node | undefined = id.parent; n; n = n.parent) {
    if (ts.isFunctionLike(n) && n.parameters.some((p) => bindsName(p.name, name))) return undefined;
    if (ts.isCatchClause(n) && n.variableDeclaration && bindsName(n.variableDeclaration.name, name)) return undefined;
    if ((ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n)) && n.initializer && ts.isVariableDeclarationList(n.initializer)) {
      if (fromList(n.initializer, name) !== undefined) return undefined;
    }
    let statements: ts.NodeArray<ts.Statement> | undefined;
    if (ts.isSourceFile(n) || ts.isBlock(n) || ts.isModuleBlock(n)) statements = n.statements;
    else if (ts.isCaseBlock(n)) statements = ts.factory.createNodeArray(n.clauses.flatMap((c) => Array.from(c.statements)));
    if (!statements) continue;
    for (const st of statements) {
      if (ts.isVariableStatement(st)) {
        const hit = fromList(st.declarationList, name);
        if (hit === 'shadowed') return undefined;
        if (hit) return hit;
      } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name?.text === name) {
        return undefined;
      }
    }
  }
  return undefined;
}

/** See PackContext.staticString. */
export function staticStringOf(sf: ts.SourceFile, expr: ts.Expression, depth = 0): string | undefined {
  if (depth > 8) return undefined;
  const e = unwrap(expr);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isIdentifier(e)) {
    const init = constInitializerOf(sf, e);
    if (!init) return undefined;
    return staticStringOf(sf, init, depth + 1);
  }
  if (ts.isTemplateExpression(e)) {
    let out = e.head.text;
    for (const span of e.templateSpans) {
      out += substitution(sf, span.expression, depth) + span.literal.text;
    }
    return out;
  }
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const parts: Array<{ text: string; literal: boolean }> = [];
    const collect = (x: ts.Expression): boolean => {
      const u = unwrap(x);
      if (ts.isBinaryExpression(u) && u.operatorToken.kind === ts.SyntaxKind.PlusToken) return collect(u.left) && collect(u.right);
      if (ts.isNumericLiteral(u)) {
        parts.push({ text: u.text, literal: true });
        return true;
      }
      const env = envVarNameOf(u);
      if (env) {
        parts.push({ text: '${' + env + '}', literal: false });
        return true;
      }
      const s = staticStringOf(sf, u, depth + 1);
      if (s === undefined) return false;
      parts.push({ text: s, literal: true });
      return true;
    };
    if (!collect(e)) return undefined;
    if (!parts.some((p) => p.literal)) return undefined;
    return parts.map((p) => p.text).join('');
  }
  return undefined;
}

function substitution(sf: ts.SourceFile, expr: ts.Expression, depth: number): string {
  const e = unwrap(expr);
  const env = envVarNameOf(e);
  if (env) return '${' + env + '}';
  if (ts.isBinaryExpression(e) && (e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || e.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
    const leftEnv = envVarNameOf(e.left);
    if (leftEnv) return '${' + leftEnv + '}';
  }
  const s = staticStringOf(sf, e, depth + 1);
  if (s !== undefined) return s;
  if (ts.isNumericLiteral(e)) return e.text;
  if (ts.isIdentifier(e)) {
    const init = constInitializerOf(sf, e);
    if (init) {
      const ienv = envVarNameOf(init);
      if (ienv) return '${' + ienv + '}';
      const u = unwrap(init);
      if (ts.isBinaryExpression(u) && (u.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || u.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
        const le = envVarNameOf(u.left);
        if (le) return '${' + le + '}';
      }
      return '${' + e.text + '}';
    }
  }
  return '*';
}

export function walkAst(sf: ts.SourceFile, visit: (node: ts.Node) => void): void {
  const rec = (node: ts.Node) => {
    visit(node);
    ts.forEachChild(node, rec);
  };
  ts.forEachChild(sf, rec);
}

function isFile(abs: string): boolean {
  try {
    return fs.statSync(abs).isFile();
  } catch {
    return false;
  }
}

/** The code model restricted to the included files (structure and externals are kept). */
function scopedModel(model: Model, scope: Scope): Model {
  const outside = (e: Entity) => e.kind !== 'external' && e.kind !== 'project' && !!e.file && !scope.file(e.file) && !(e.kind !== 'file' && scope.dir(e.file));
  const entities = model.entities.filter((e) => !outside(e));
  if (entities.length === model.entities.length) return model;
  const ids = new Set(entities.map((e) => e.id));
  return {
    ...model,
    entities,
    relations: model.relations.filter((r) => ids.has(r.from) && ids.has(r.to)),
    issues: model.issues.filter((i) => ids.has(i.scope)),
  };
}

/** Per-run shared state behind every pack's PackContext. */
export class ContextCore {
  readonly root: string;
  readonly rootName: string;
  readonly model: Model;
  readonly config: LayConfig;
  readonly ignore: IgnoreRules;
  /** Env and secrets files some pack asked for and did not get. */
  readonly refused = new Set<string>();
  private files?: string[];
  private texts = new Map<string, { text: string | null; table?: LineTable }>();
  private textChars = 0;
  private readonly mostChars = textsMb(limitMb()) * 1024 * 1024;
  private asts = new Map<string, ts.SourceFile | null>();
  /** Nearly every scan reads each package.json and source file once: some packs look for a word in all of them. */
  private readonly usual: InOrder;
  /** Those that a pack said it reads next. */
  private next?: InOrder;
  readonly parsers = new ParseSession((rel) => this.readText(rel));
  private pkgs?: PackageInfo[];
  private pkgByDir?: Map<string, PackageInfo>;
  /** Folder to the folder of its repository. */
  private readonly repositories = new Map<string, string>();
  private symbolIndex?: Map<string, SymbolSpan[]>;
  private entityIds?: Set<string>;
  readonly entityById: Map<string, Entity>;
  readonly sourceFiles: readonly string[];
  /** include + packInclude: what packs may read. Undefined = the whole root. */
  private readonly readScope?: Scope;
  /** See aboveScope(). */
  private above?: Set<string>;

  constructor(
    root: string,
    model: Model,
    config: LayConfig,
    private readonly logSink: (message: string) => void,
    private readonly ahead: ReadAhead = new ReadAhead(() => startHelper(true)),
  ) {
    this.root = absPosix(root);
    this.rootName = model.rootName || basename(this.root) || this.root;
    this.config = config;
    this.ignore = createIgnore(config.exclude, this.root);
    const codeScope = createScope(config.include);
    this.readScope = config.include?.length ? createScope([...config.include, ...(config.packInclude ?? [])]) : undefined;
    this.model = codeScope ? scopedModel(model, codeScope) : model;
    this.entityById = new Map(this.model.entities.map((e) => [e.id, e]));
    this.sourceFiles = Object.freeze(
      sortedUnique(this.model.entities.filter((e) => e.kind === 'file' && typeof e.file === 'string' && e.file).map((e) => e.file as string)),
    );
    this.usual = this.inOrder(() => [...this.allFiles().filter((rel) => basename(rel) === 'package.json'), ...this.sourceFiles]);
  }

  log(message: string): void {
    this.logSink(message);
  }

  /** The scan is over. */
  dispose(): void {
    this.parsers.dispose();
    this.ahead.close();
  }

  readSoon(files: readonly string[]): void {
    this.usual.pause();
    this.next = this.inOrder(() => files);
  }

  /** What `ahead` may open of these: no more than a pack may read. Where a link goes is looked at there. */
  private inOrder(files: () => readonly string[]): InOrder {
    return new InOrder(this.ahead, () =>
      files().flatMap((rel) => {
        const safe = safeRel(rel);
        return safe !== undefined && !isSecretName(safe) && this.readable(safe) ? [path.join(this.root, safe)] : [];
      }),
    );
  }

  allFiles(): string[] {
    if (!this.files) {
      const onLimit = (n: number) => this.log(`file walk stopped at ${n} files (limit)`);
      const scope = this.readScope;
      if (!scope) this.files = walkFiles(this.root, this.ignore, onLimit);
      else {
        const found = new Set<string>(this.aboveScope());
        for (const start of scope.walkRoots) {
          if (start !== '' && this.ignore.dir(start)) continue;
          for (const rel of walkFiles(this.root, this.ignore, onLimit, start)) if (scope.file(rel)) found.add(rel);
          // a walk root may itself be a file ("deploy/docker-compose.yml")
          if (start !== '' && scope.file(start) && !this.ignore.file(start) && isFile(path.join(this.root, start))) found.add(start);
        }
        this.files = sortedUnique(found);
      }
    }
    return this.files;
  }

  /**
   * What stays readable above the included folders: package.json files, which describe the included code,
   * and map files. "include" narrows what is scanned, not what is tested: without this, `lay test` passed
   * while the connections declared in <root>/lay.ts were never checked. "exclude" still applies.
   */
  private aboveScope(): Set<string> {
    if (!this.above) {
      const found = (this.above = new Set<string>());
      const add = (rel: string) => {
        if (!this.ignore.file(rel) && isFile(path.join(this.root, rel))) found.add(rel);
      };
      const isMap = globMatcher(MAP_FILE_GLOBS);
      const listed = new Set<string>();
      const addMaps = (dir: string) => {
        if (listed.has(dir)) return;
        listed.add(dir);
        let names: string[] = [];
        try {
          names = fs.readdirSync(path.join(this.root, dir));
        } catch {
          /* a walk root may be a file or missing */
        }
        for (const name of names) {
          const rel = dir ? `${dir}/${name}` : name;
          if (isMap(rel)) add(rel);
        }
      };
      addMaps('');
      for (const start of this.readScope?.walkRoots ?? []) {
        for (let d = start; d !== ''; d = dirname(d)) {
          addMaps(d);
          const up = dirname(d);
          add(up ? `${up}/package.json` : 'package.json');
        }
        add('package.json');
      }
    }
    return this.above;
  }

  /** False for files outside include + packInclude (see aboveScope for the exceptions). */
  readable(rel: string): boolean {
    return !this.readScope || this.readScope.file(rel) || this.aboveScope().has(rel);
  }

  hasEntity(id: string): boolean {
    if (!this.entityIds) this.entityIds = new Set(this.entityById.keys());
    return this.entityIds.has(id);
  }

  glob(patterns: string | readonly string[]): string[] {
    return this.allFiles().filter(globMatcher(patterns));
  }

  private textEntry(rel: string): { text: string | null; table?: LineTable } {
    const hit = this.texts.get(rel);
    if (hit) return hit;
    const safe = safeRel(rel);
    let text: string | null = null;
    // Every file read of every pack comes through here: real env and key files are refused by name.
    if (safe !== undefined && this.readable(safe)) {
      const abs = path.join(this.root, safe);
      if (isSecretFile(abs)) this.refused.add(safe);
      else {
        const from = performance.now();
        text = readTextFile(abs) ?? null;
        this.ahead.took(abs, performance.now() - from);
        if (!this.next?.at(abs)) this.usual.at(abs);
      }
    }
    const entry = { text } as { text: string | null; table?: LineTable };
    if (text !== null) {
      this.textChars += text.length;
      if (this.textChars > this.mostChars) {
        // drop the oldest half of the cache
        const keys = Array.from(this.texts.keys());
        for (const k of keys.slice(0, Math.ceil(keys.length / 2))) {
          const t = this.texts.get(k)?.text;
          if (t) this.textChars -= t.length;
          this.texts.delete(k);
        }
      }
    }
    this.texts.set(rel, entry);
    return entry;
  }

  readText(rel: string): string | undefined {
    return this.textEntry(rel).text ?? undefined;
  }

  lineTable(rel: string): LineTable | undefined {
    const entry = this.textEntry(rel);
    if (entry.text === null) return undefined;
    if (!entry.table) entry.table = new LineTable(entry.text);
    return entry.table;
  }

  readJson<T>(rel: string): T | undefined {
    const t = this.readText(rel);
    if (t === undefined) return undefined;
    try {
      return parseJsonLenient(t) as T;
    } catch {
      return undefined;
    }
  }

  readYaml<T>(rel: string, log: (m: string) => void): T | undefined {
    const t = this.readText(rel);
    if (t === undefined) return undefined;
    try {
      return parseYaml(t, { merge: true, maxAliasCount: -1 }) as T;
    } catch (err) {
      log(`YAML parse error in ${rel}: ${(err as Error).message.split('\n')[0]}`);
      return undefined;
    }
  }

  ast(rel: string): ts.SourceFile | undefined {
    if (this.asts.has(rel)) {
      const sf = this.asts.get(rel)!;
      // refresh LRU position
      this.asts.delete(rel);
      this.asts.set(rel, sf);
      return sf ?? undefined;
    }
    const kind = scriptKindFor(rel);
    const text = kind === undefined ? undefined : this.readText(rel);
    let sf: ts.SourceFile | null = null;
    if (kind !== undefined && text !== undefined) {
      try {
        sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, kind);
      } catch {
        sf = null;
      }
    }
    this.asts.set(rel, sf);
    if (this.asts.size > AST_CACHE_SIZE) {
      const oldest = this.asts.keys().next().value;
      if (oldest !== undefined) this.asts.delete(oldest);
    }
    return sf ?? undefined;
  }

  evidenceAt(sf: ts.SourceFile, node: ts.Node): Evidence {
    const pos = node.getStart(sf);
    const lc = sf.getLineAndCharacterOfPosition(pos);
    const starts = sf.getLineStarts();
    const start = starts[lc.line];
    let end = lc.line + 1 < starts.length ? starts[lc.line + 1] : sf.text.length;
    while (end > start && (sf.text.charCodeAt(end - 1) === 10 || sf.text.charCodeAt(end - 1) === 13)) end--;
    return makeEvidence(sf.fileName, lc.line + 1, lc.character + 1, sf.text.slice(start, end));
  }

  evidenceAtLine(rel: string, line: number, col?: number): Evidence {
    const table = this.lineTable(rel);
    const raw = table ? table.lineText(line) : '';
    return makeEvidence(rel, line, col ?? firstNonSpaceCol(raw), raw);
  }

  private buildSymbolIndex(): Map<string, SymbolSpan[]> {
    const idx = new Map<string, SymbolSpan[]>();
    for (const e of this.model.entities) {
      if (!e.range || !e.file || e.kind === 'file' || e.kind === 'project' || e.kind === 'package' || e.kind === 'chunk' || e.kind === 'external') continue;
      let list = idx.get(e.file);
      if (!list) idx.set(e.file, (list = []));
      list.push({ id: e.id, startLine: e.range.start.line, endLine: e.range.end.line, startCol: e.range.start.col });
    }
    return idx;
  }

  /** Symbols of `rel` whose range contains `line`, innermost first. */
  symbolsAt(rel: string, line: number): EntityId[] {
    if (!this.symbolIndex) this.symbolIndex = this.buildSymbolIndex();
    const list = this.symbolIndex.get(rel);
    if (!list) return [];
    return list
      .filter((s) => s.startLine <= line && line <= s.endLine)
      .sort((a, b) => a.endLine - a.startLine - (b.endLine - b.startLine) || b.startLine - a.startLine || b.startCol - a.startCol || compareStrings(a.id, b.id))
      .map((s) => s.id);
  }

  entityAt(rel: string, line: number): EntityId | undefined {
    const syms = this.symbolsAt(rel, line);
    if (syms.length) return syms[0];
    const fileId = `file:${rel}`;
    return this.entityById.has(fileId) ? fileId : undefined;
  }

  packages(): PackageInfo[] {
    if (this.pkgs) return this.pkgs;
    const out: PackageInfo[] = [];
    for (const rel of this.allFiles()) {
      if (basename(rel) !== 'package.json') continue;
      const dir = dirname(rel);
      const raw = this.readJson<unknown>(rel);
      const json = isRecord(raw) ? raw : {};
      const deps = new Set<string>();
      for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        const d = json[field];
        if (isRecord(d)) for (const k of Object.keys(d)) deps.add(k);
      }
      const info: PackageInfo = { dir, json, deps: sortedUnique(deps) };
      if (typeof json.name === 'string' && json.name) info.name = json.name;
      out.push(info);
    }
    out.sort((a, b) => compareStrings(a.dir, b.dir));
    this.pkgs = out;
    this.pkgByDir = new Map(out.map((p) => [p.dir, p]));
    return out;
  }

  packageFor(rel: string): PackageInfo | undefined {
    this.packages();
    let d = dirname(rel);
    for (;;) {
      const p = this.pkgByDir!.get(d);
      if (p) return p;
      if (d === '') return undefined;
      d = dirname(d);
    }
  }

  repositoryFor(rel: string): string {
    const dir = dirname(rel);
    if (dir === '') return '';
    let found = this.repositories.get(dir);
    if (found === undefined) this.repositories.set(dir, (found = fs.existsSync(path.join(this.root, dir, '.git')) ? dir : this.repositoryFor(dir)));
    return found;
  }

  packageAt(dir: string): PackageInfo | undefined {
    this.packages();
    return this.pkgByDir!.get(dir);
  }

  hasDependency(name: string | RegExp, packageDir?: string): boolean {
    const test = (dep: string) => (typeof name === 'string' ? dep === name : name.test(dep));
    const pkgs = packageDir === undefined ? this.packages() : [this.packageAt(packageDir)].filter((p): p is PackageInfo => !!p);
    return pkgs.some((p) => p.deps.some(test));
  }

  /** A PackContext view for one pack. */
  forPack(packName: string, log: (message: string) => void): PackContext {
    const core = this;
    const all = core.config.packOptions;
    // own entries only: a pack may be named "constructor"
    const options = ((all && Object.hasOwn(all, packName) ? all[packName] : undefined) ?? {}) as Record<string, unknown>;
    const ctx: PackContext = {
      root: core.root,
      rootName: core.rootName,
      model: core.model,
      ts,
      sourceFiles: core.sourceFiles,
      get packages() {
        return core.packages();
      },
      glob: (patterns) => core.glob(patterns),
      readSoon: (files) => core.readSoon(files),
      readText: (rel) => core.readText(rel),
      readJson: <T>(rel: string) => core.readJson<T>(rel),
      readYaml: <T>(rel: string) => core.readYaml<T>(rel, log),
      ast: (rel) => core.ast(rel),
      parse: (rel, grammar) => core.parsers.parse(rel, grammar, log),
      service: (hostOrPackage) => serviceNode(hostOrPackage),
      evidenceAt: (sf, node) => core.evidenceAt(sf, node),
      evidenceAtLine: (rel, line, col) => core.evidenceAtLine(rel, line, col),
      entityAt: (rel, line) => core.entityAt(rel, line),
      packageFor: (rel) => core.packageFor(rel),
      repositoryFor: (rel) => core.repositoryFor(rel),
      hasDependency: (name, dir) => core.hasDependency(name, dir),
      staticString: (sf, expr) => staticStringOf(sf, expr),
      envVarName: (expr) => envVarNameOf(expr),
      calleeText: (call) => calleeTextOf(call),
      walk: (sf, visit) => walkAst(sf, visit),
      options: <T>() => options as T,
      log,
    };
    return ctx;
  }
}
