/** Where environment variables are read: process.env / import.meta.env / Deno.env / Bun.env, directly or through small helpers. */
import type ts from 'typescript';
import type { Evidence } from '../../../model/types.js';
import type { PackContext } from '../../types.js';
import { type FileScope, Sources, isGenerated, isTestFile } from '../http/sources.js';
import { Evaluator, scopeOf } from '../http/values.js';

export interface EnvRead {
  name: string;
  site: Evidence;
  /** Read through import.meta.env, which has built-ins of its own. */
  meta: boolean;
  /** The code gives a value for when it is not set. */
  optional?: boolean;
}

/** Files that are not parsed as TypeScript but still read env vars. */
export const TEMPLATE_FILES = '**/*.{astro,vue,svelte}';

export const ENV_HINT = /process\.env|import\.meta\.env|Deno\.env|Bun\.env/;

/** A helper of another file is given the name of a variable: `env('API_KEY')`. */
const GIVEN_NAME = /["'][A-Z][A-Z0-9_]+["']/;

/** `tests`: what tests read is left out, comes too, or is all that is wanted. */
export function findReads(ctx: PackContext, tests: 'skip' | 'too' | 'only'): EnvRead[] {
  const sources = new Sources(ctx);
  const evaluator = new Evaluator(sources);
  const { ts } = sources;
  const out: EnvRead[] = [];
  const accessors = new Map<ts.Node, number | undefined>();

  /** The parameter index of `(name) => process.env[name]`. */
  const accessorParam = (fn: ts.FunctionLikeDeclaration, file: FileScope): number | undefined => {
    if (accessors.has(fn)) return accessors.get(fn);
    let index: number | undefined;
    const visit = (n: ts.Node) => {
      if (index !== undefined) return;
      if (ts.isElementAccessExpression(n) && evaluator.isEnvObject(scopeOf(file), n.expression) && ts.isIdentifier(n.argumentExpression)) {
        const key = n.argumentExpression.text;
        const at = fn.parameters.findIndex((p) => ts.isIdentifier(p.name) && p.name.text === key);
        if (at >= 0) index = at;
      }
      ts.forEachChild(n, visit);
    };
    if (fn.body) visit(fn.body);
    accessors.set(fn, index);
    return index;
  };

  const isWrite = (node: ts.Node): boolean => {
    let n: ts.Node = node;
    while (ts.isParenthesizedExpression(n.parent) || ts.isNonNullExpression(n.parent) || ts.isAsExpression(n.parent)) n = n.parent;
    const p = n.parent;
    if (ts.isDeleteExpression(p)) return true;
    // "=", "??=", "+=" and friends: the code sets the variable, it does not need it from outside
    const op = ts.isBinaryExpression(p) && p.left === n ? p.operatorToken.kind : undefined;
    return op !== undefined && op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment;
  };
  const isMeta = (expr: ts.Expression): boolean => expr.getText().startsWith('import.meta');

  for (const rel of ctx.sourceFiles) {
    if (isGenerated(ctx, rel) || (tests !== 'too' && isTestFile(rel) !== (tests === 'only'))) continue;
    const text = ctx.readText(rel);
    // an imported helper can read env for a file that never mentions it
    const hinted = !!text && ENV_HINT.test(text);
    if (!text || (!hinted && !GIVEN_NAME.test(text))) continue;
    const file = sources.file(rel);
    if (!file) continue;
    const scope = scopeOf(file);
    const read = (name: string, node: ts.Node, meta: boolean) => out.push({ name, site: ctx.evidenceAt(file.sf, node), meta });
    /** `const { A, B: b } = process.env` */
    const destructured = (pattern: ts.BindingName, init: ts.Expression | undefined) => {
      if (!init || !ts.isObjectBindingPattern(pattern) || !evaluator.isEnvObject(scope, init)) return;
      for (const el of pattern.elements) {
        if (el.dotDotDotToken) continue;
        const key = el.propertyName ?? el.name;
        if (ts.isIdentifier(key) || ts.isStringLiteral(key)) read(key.text, el, isMeta(init));
      }
    };
    ctx.walk(file.sf, (node) => {
      if (hinted && (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))) {
        const name = evaluator.envName(scope, node);
        if (name !== undefined && /^[A-Za-z_]\w*$/.test(name) && !isWrite(node)) read(name, node, isMeta(node.expression));
      } else if (hinted && ts.isVariableDeclaration(node)) destructured(node.name, node.initializer);
      else if (hinted && ts.isParameter(node)) destructured(node.name, node.initializer);
      else if (ts.isCallExpression(node)) {
        const direct = hinted ? ctx.envVarName(node) : undefined; // Deno.env.get('X')
        if (direct !== undefined) return void read(direct, node, false);
        if (!ts.isIdentifier(node.expression) || !node.arguments.some((a) => ts.isStringLiteral(a) && /^[A-Z][A-Z0-9_]+$/.test(a.text))) return;
        const decl = sources.resolve(file, node.expression);
        if (decl?.kind !== 'function') return;
        const arg = node.arguments[accessorParam(decl.fn, decl.file) ?? -1];
        if (arg && ts.isStringLiteral(arg)) read(arg.text, node, false);
      }
    });
  }

  for (const rel of tests === 'only' ? [] : ctx.glob(TEMPLATE_FILES)) {
    if (isGenerated(ctx, rel)) continue;
    const lines = (ctx.readText(rel) ?? '').split(/\r\n|\n|\r/);
    lines.forEach((line, i) => {
      for (const m of line.matchAll(/(process|import\.meta)\.env\.([A-Za-z_]\w*)/g)) {
        out.push({ name: m[2], site: ctx.evidenceAtLine(rel, i + 1, m.index + 1), meta: m[1] === 'import.meta' });
      }
    });
  }
  return out;
}

const SOURCE = /\.([cm]?[jt]sx?)$/i;
/**
 * Only these may be searched for a mention. JSON is limited to project manifests: any other JSON file
 * can be the real settings or credentials file that sits next to an example, and is never opened.
 */
const MENTIONING = [
  '**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs,sh,ps1,yml,yaml,toml,prisma,py,php,rb,go,rs,java,kt,cs,astro,vue,svelte}',
  '**/{package,app,vercel,project,nx,deno,firebase}.json',
  '**/Dockerfile*',
  '**/*.Dockerfile',
  '**/Makefile',
  '**/Procfile',
];
/** Config files that by their name hold real values. */
const PRIVATE_CONFIG = /(secret|credential|service[-_]?account|\.local\.)[^/]*\.(ya?ml|toml)$/i;

/**
 * Which of `names` appear anywhere else: a string in code (lists read with process.env[name]), a test,
 * a compose file, script, Dockerfile, CI workflow or schema. A mention only silences "env/unused".
 * The names are of variables that no code reads, so of the reads only those in tests are new.
 */
export function mentioned(ctx: PackContext, names: ReadonlySet<string>, skip: ReadonlySet<string>): Set<string> {
  const found = new Set<string>();
  if (!names.size) return found;
  const sources = new Sources(ctx);
  const { ts } = sources;
  for (const read of findReads(ctx, 'only')) if (names.has(read.name)) found.add(read.name);
  if (found.size === names.size) return found;
  const wanted = ctx.glob(MENTIONING).filter((rel) => {
    const base = rel.slice(rel.lastIndexOf('/') + 1);
    return !skip.has(rel) && !PRIVATE_CONFIG.test(base) && !/^\.env(\.|$)/.test(base) && !/(^|[-.])lock(\.|$)|package-lock/.test(base);
  });
  ctx.readSoon(wanted);
  for (const rel of wanted) {
    if (found.size === names.size) break;
    if (isGenerated(ctx, rel)) continue;
    const text = ctx.readText(rel);
    if (!text || text.length > 1_000_000) continue;
    const hits = (text.match(/[A-Za-z_]\w*/g) ?? []).filter((t) => names.has(t) && !found.has(t));
    if (!hits.length) continue;
    const file = SOURCE.test(rel) ? sources.file(rel) : undefined;
    if (!file) {
      for (const h of hits) found.add(h);
      continue;
    }
    // in code, only strings count: an object key that declares a variable is not a use of it
    ctx.walk(file.sf, (node) => {
      if (ts.isStringLiteralLike(node) && names.has(node.text)) found.add(node.text);
    });
  }
  return found;
}
