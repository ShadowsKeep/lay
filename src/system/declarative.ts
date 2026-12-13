/**
 * The declarative pack engine: turns a DeclarativePack (JSON) into a LayPack.
 *
 * A rule has one trigger (call, jsx or import), takes static values from the site, renders its
 * templates and emits nodes, links and issues. It never guesses: when a value a rule needs is not a
 * static string, the rule does not fire at that site.
 */
import ts from 'typescript';
import { constInitializerOf } from './runtime/context.js';
import type { AttrValue, DeclarativePack, DeclarativeRule, Evidence, IssueSeverity, LayPack, PackContext, PackEmitter } from './types.js';

// ---------------------------------------------------------------------------------------------
// Patterns
// ---------------------------------------------------------------------------------------------

/** JS built-ins whose static methods ("Array.from", "Buffer.from") must not match "*.from". */
const GLOBAL_RECEIVERS = new Set(
  ('Array ArrayBuffer BigInt Boolean Buffer Date Error Float32Array Float64Array Headers Int8Array Int16Array Int32Array Iterator JSON Map Math ' +
    'Number Object Promise Readable ReadableStream Reflect RegExp Response Set String Symbol Uint8Array Uint16Array Uint32Array URL WeakMap WeakSet').split(' '),
);

function parseRegex(pattern: string): RegExp | undefined {
  const m = /^\/(.+)\/([dimsuvy]*)$/.exec(pattern);
  return m ? new RegExp(m[1], m[2]) : undefined;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function segmentMatcher(seg: string): (s: string) => boolean {
  if (seg === '*') return () => true;
  if (!seg.includes('*')) return (s) => s === seg;
  const re = new RegExp('^' + seg.split('*').map(escapeRegex).join('.*') + '$');
  return (s) => re.test(s);
}

const segmentsOf = (name: string): string[] => name.split('.').map((s) => s.replace(/\(\)$/, ''));

/**
 * Callee / JSX tag patterns: exact ("fetchUsers"), "*.from" (a leading * is any receiver chain),
 * "client.*.findMany" (an inner * is exactly one segment, ** any number) or "/regex/flags".
 */
export function calleeMatcher(pattern: string): (callee: string) => boolean {
  const re = parseRegex(pattern);
  if (re) return (callee) => ((re.lastIndex = 0), re.test(callee));
  const segs = segmentsOf(pattern);
  const anyReceiver = segs.length > 1 && (segs[0] === '*' || segs[0] === '**');
  const rest = (anyReceiver ? segs.slice(1) : segs).map((s) => (s === '**' ? null : segmentMatcher(s)));
  const match = (parts: string[], pi: number, si: number): boolean => {
    if (si === rest.length) return pi === parts.length;
    const m = rest[si];
    if (m === null) {
      for (let k = pi; k <= parts.length; k++) if (match(parts, k, si + 1)) return true;
      return false;
    }
    return pi < parts.length && m(parts[pi]) && match(parts, pi + 1, si + 1);
  };
  return (callee) => {
    const parts = segmentsOf(callee);
    if (!anyReceiver) return match(parts, 0, 0);
    if (parts.length > 1 && GLOBAL_RECEIVERS.has(parts[0]) && parts.length - 1 <= rest.length) return false;
    for (let start = 1; start < parts.length; start++) if (match(parts, start, 0)) return true;
    return false;
  };
}

/** Module specifier patterns: exact, "@aws-sdk/*" (* stays inside one path segment, ** does not) or /regex/. */
export function specifierMatcher(pattern: string): (spec: string) => boolean {
  const re = parseRegex(pattern);
  if (re) return (s) => ((re.lastIndex = 0), re.test(s));
  if (!pattern.includes('*')) return (s) => s === pattern;
  const src = pattern
    .split('**')
    .map((part) => part.split('*').map(escapeRegex).join('[^/]*'))
    .join('.*');
  const full = new RegExp(`^${src}$`);
  return (s) => full.test(s);
}

const asList = (v: string | string[] | undefined): string[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

const anyOf = (patterns: string[], make: (p: string) => (s: string) => boolean): ((s: string) => boolean) => {
  const list = patterns.map(make);
  return (s) => list.some((m) => m(s));
};

// ---------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------

const RULE_KEYS = new Set(['call', 'jsx', 'import', 'arg', 'attr', 'chainArg', 'files', 'node', 'link', 'issueIfMissing']);
const SEVERITIES = new Set(['error', 'warn', 'info']);
const PLACEHOLDER = /\{(arg\d+|attr|import|tag|file|package)\}/g;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isPatterns = (v: unknown) => isStr(v) || (Array.isArray(v) && v.length > 0 && v.every(isStr));
const isIndex = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** Every template string of a rule. */
function templates(rule: DeclarativeRule): string[] {
  const out: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(push);
  };
  if (rule.node) {
    push(rule.node.kind);
    push(rule.node.key);
    push(rule.node.name);
    push(rule.node.parent);
    Object.values(rule.node.attrs ?? {}).forEach(push);
  }
  if (rule.link) {
    push(rule.link.kind);
    push(rule.link.to);
    Object.values(rule.link.attrs ?? {}).forEach(push);
  }
  push(rule.issueIfMissing?.message);
  return out;
}

const placeholdersOf = (rule: DeclarativeRule): Set<string> => new Set(templates(rule).flatMap((t) => Array.from(t.matchAll(PLACEHOLDER), (m) => m[1])));

function checkRule(rule: unknown, where: string, errors: string[]): void {
  if (!isObj(rule)) return void errors.push(`${where}: expected an object`);
  const bad = (message: string) => errors.push(`${where}: ${message}`);
  for (const key of Object.keys(rule)) if (!RULE_KEYS.has(key)) bad(`unknown field "${key}"`);
  for (const key of ['call', 'jsx', 'import', 'files'] as const) {
    if (rule[key] !== undefined && !isPatterns(rule[key])) bad(`"${key}" must be a string or a list of strings`);
  }
  if (rule.call === undefined && rule.jsx === undefined && rule.import === undefined) bad('needs "call", "jsx" or "import"');
  if (rule.call !== undefined && rule.jsx !== undefined) bad('use "call" or "jsx", not both');
  if (rule.arg !== undefined && (!isIndex(rule.arg) || rule.call === undefined)) bad('"arg" is a 0-based argument index of a "call" rule');
  if (rule.attr !== undefined && (!isStr(rule.attr) || rule.jsx === undefined)) bad('"attr" names a JSX attribute of a "jsx" rule');
  const chain = rule.chainArg;
  if (chain !== undefined && (rule.call === undefined || !isObj(chain) || !isPatterns(chain.call) || !isIndex(chain.arg))) {
    bad('"chainArg" is { "call": pattern, "arg": index } on a "call" rule');
  }
  const node = rule.node;
  if (node !== undefined && (!isObj(node) || !isStr(node.kind) || !isStr(node.key))) bad('"node" needs "kind" and "key"');
  const link = rule.link;
  if (link !== undefined && (!isObj(link) || !isStr(link.kind))) bad('"link" needs "kind"');
  if (isObj(link)) {
    if (link.to !== undefined && !isStr(link.to)) bad('"link.to" must be a node id template');
    if (link.confidence !== undefined && link.confidence !== 'declared' && link.confidence !== 'inferred') bad('"link.confidence" is "declared" or "inferred"');
    if (link.to === undefined && node === undefined) bad('a "link" needs "node" or "link.to"');
  }
  const missing = rule.issueIfMissing;
  if (missing !== undefined) {
    if (!isObj(missing) || !isStr(missing.kind) || !isStr(missing.message) || !SEVERITIES.has(missing.severity as string)) {
      bad('"issueIfMissing" needs "kind", "severity" (error|warn|info) and "message"');
    }
    if (node === undefined && !(isObj(link) && link.to !== undefined)) bad('"issueIfMissing" needs a target: "link.to" or "node"');
  }
  if (node === undefined && link === undefined && missing === undefined) bad('does nothing: add "node", "link" or "issueIfMissing"');
  if (errors.some((e) => e.startsWith(where))) return;
  for (const pattern of [...asList(rule.call as string), ...asList(rule.jsx as string), ...asList(rule.import as string)]) {
    try {
      parseRegex(pattern);
    } catch (err) {
      bad(`bad regex ${pattern} (${(err as Error).message})`);
    }
  }
  const r = rule as unknown as DeclarativeRule;
  for (const p of placeholdersOf(r)) {
    if (p.startsWith('arg') && (p !== 'arg0' || r.call === undefined)) bad(`{${p}} is not available (only {arg0}, on "call" rules)`);
    if (p === 'attr' && r.attr === undefined) bad('{attr} needs "attr"');
    if (p === 'tag' && r.jsx === undefined) bad('{tag} is only available on "jsx" rules');
    if (p === 'import' && r.import === undefined) bad('{import} needs "import"');
  }
}

export function validateDeclarativePack(raw: unknown): { pack?: DeclarativePack; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw)) return { errors: ['a declarative pack is a JSON object'] };
  if (!isStr(raw.name)) errors.push('"name" is required');
  if (raw.rules !== undefined && !Array.isArray(raw.rules)) errors.push('"rules" must be a list');
  if (raw.detect !== undefined && !isObj(raw.detect)) errors.push('"detect" must be an object');
  const nodes = raw.nodes;
  if (nodes !== undefined && (!Array.isArray(nodes) || !nodes.every((n) => isObj(n) && isStr(n.id) && isStr(n.kind)))) {
    errors.push('"nodes" must be a list of nodes with "id" and "kind"');
  }
  if (Array.isArray(raw.rules)) raw.rules.forEach((r, i) => checkRule(r, `rules[${i}]`, errors));
  if (errors.length) return { errors };
  return { pack: { ...(raw as unknown as DeclarativePack), rules: (raw.rules ?? []) as DeclarativeRule[] }, errors };
}

// ---------------------------------------------------------------------------------------------
// Sites
// ---------------------------------------------------------------------------------------------

/** A string known exactly: literals, same-file consts of literals, and concatenations of those. */
function literalString(sf: ts.SourceFile, expr: ts.Expression, depth = 0): string | undefined {
  if (depth > 8) return undefined;
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr) || ts.isNonNullExpression(expr)) {
    return literalString(sf, expr.expression, depth + 1);
  }
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
  if (ts.isIdentifier(expr)) {
    const init = constInitializerOf(sf, expr);
    return init && literalString(sf, init, depth + 1);
  }
  if (ts.isTemplateExpression(expr)) {
    let out = expr.head.text;
    for (const span of expr.templateSpans) {
      const part = literalString(sf, span.expression, depth + 1);
      if (part === undefined) return undefined;
      out += part + span.literal.text;
    }
    return out;
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const a = literalString(sf, expr.left, depth + 1);
    const b = a === undefined ? undefined : literalString(sf, expr.right, depth + 1);
    return b === undefined ? undefined : a! + b;
  }
  return undefined;
}

interface ImportSite {
  spec: string;
  /** The specifier literal (evidence line). */
  at: ts.Node;
  /** local name -> imported name ("default", "*" for a namespace). */
  bindings: Map<string, string>;
}

/** Runtime import sites of a file (type-only imports say nothing about how code runs). */
function importSites(sf: ts.SourceFile): ImportSite[] {
  const out: ImportSite[] = [];
  const add = (literal: ts.StringLiteralLike, bindings = new Map<string, string>()) => out.push({ spec: literal.text, at: literal, bindings });
  const patternBindings = (name: ts.BindingName, bindings: Map<string, string>) => {
    if (ts.isIdentifier(name)) bindings.set(name.text, '*');
    else if (ts.isObjectBindingPattern(name)) {
      for (const el of name.elements) {
        if (!ts.isIdentifier(el.name)) continue;
        const from = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text;
        bindings.set(el.name.text, from);
      }
    }
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = new Map<string, string>();
      let typeOnly = false;
      if (clause) {
        const named = clause.namedBindings;
        typeOnly = clause.phaseModifier === ts.SyntaxKind.TypeKeyword;
        if (clause.name) bindings.set(clause.name.text, 'default');
        if (named && ts.isNamespaceImport(named)) bindings.set(named.name.text, '*');
        if (named && ts.isNamedImports(named)) {
          for (const el of named.elements) if (!el.isTypeOnly) bindings.set(el.name.text, (el.propertyName ?? el.name).text);
          if (!clause.name && named.elements.length && named.elements.every((el) => el.isTypeOnly)) typeOnly = true;
        }
      }
      if (!typeOnly) add(node.moduleSpecifier, bindings);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      if (!node.isTypeOnly) add(node.moduleSpecifier);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const literal = node.moduleReference.expression;
      if (!node.isTypeOnly && ts.isStringLiteralLike(literal)) add(literal, new Map([[node.name.text, '*']]));
    } else if (ts.isCallExpression(node)) {
      const dynamic = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const required = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      const literal = node.arguments[0];
      if ((dynamic || required) && literal && ts.isStringLiteralLike(literal)) {
        const bindings = new Map<string, string>();
        let parent: ts.Node = node.parent;
        while (parent && (ts.isAwaitExpression(parent) || ts.isParenthesizedExpression(parent))) parent = parent.parent;
        if (parent && ts.isVariableDeclaration(parent)) patternBindings(parent.name, bindings);
        add(literal, bindings);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** "client" for client.people.findMany(), "Ui" for <Ui.Button>. */
function rootIdentifier(expr: ts.Node): string | undefined {
  let e: ts.Node = expr;
  for (;;) {
    if (ts.isIdentifier(e)) return e.text;
    if (
      ts.isPropertyAccessExpression(e) ||
      ts.isElementAccessExpression(e) ||
      ts.isCallExpression(e) ||
      ts.isNewExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isParenthesizedExpression(e) ||
      ts.isAwaitExpression(e) ||
      ts.isAsExpression(e)
    ) {
      e = e.expression;
    } else return undefined;
  }
}

/** The earlier call of a chain (db.from('x').insert()) whose callee matches. */
function chainedCall(ctx: PackContext, call: ts.CallExpression | ts.NewExpression, matches: (s: string) => boolean): ts.CallExpression | undefined {
  let e: ts.Expression = call.expression;
  for (;;) {
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e) || ts.isAwaitExpression(e) || ts.isAsExpression(e)) {
      e = e.expression;
    } else if (ts.isCallExpression(e)) {
      if (matches(ctx.calleeText(e))) return e;
      e = e.expression;
    } else return undefined;
  }
}

/** True when the call is what a variable or default export is defined as. */
function definesSymbol(node: ts.Node): boolean {
  let p = node.parent;
  while (p && (ts.isAwaitExpression(p) || ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isSatisfiesExpression(p))) p = p.parent;
  return !!p && (ts.isVariableDeclaration(p) || ts.isExportAssignment(p));
}

function isTopLevel(node: ts.Node): boolean {
  for (let p = node.parent; p && !ts.isSourceFile(p); p = p.parent) if (ts.isFunctionLike(p) || ts.isClassLike(p)) return false;
  return true;
}

// ---------------------------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------------------------

type Values = Partial<Record<'arg0' | 'attr' | 'import' | 'tag' | 'file' | 'package', string>>;

/** Undefined when a used placeholder has no value. */
function render(template: string, values: Values): string | undefined {
  let ok = true;
  const out = template.replace(PLACEHOLDER, (_, name: keyof Values) => {
    const v = values[name];
    if (v === undefined || v === '') ok = false;
    return v ?? '';
  });
  return ok ? out : undefined;
}

function renderAttrs(attrs: Record<string, AttrValue> | undefined, values: Values): Record<string, AttrValue> | undefined {
  if (!attrs) return undefined;
  const out: Record<string, AttrValue> = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === 'string') {
      const r = render(v, values);
      if (r !== undefined) out[k] = r;
    } else if (Array.isArray(v)) out[k] = v.map((x) => render(x, values)).filter((x): x is string => x !== undefined);
    else out[k] = v;
  }
  return out;
}

interface Compiled {
  rule: DeclarativeRule;
  trigger: 'call' | 'jsx' | 'import';
  match: (s: string) => boolean;
  chain?: (s: string) => boolean;
  from?: (s: string) => boolean;
  needs: Set<string>;
  files?: Set<string>;
}

interface Declaration {
  input: Parameters<PackEmitter['node']>[0];
  at: ts.Node;
}

interface Pending {
  target: string;
  kind: string;
  severity: IssueSeverity;
  message: string;
  label: string;
  site: Evidence;
}

function nodeId(pack: string, kind: string, key: string): string {
  return `${pack}:${kind}:${key}`;
}

/** Apply one rule at one site: render, emit, remember what must exist. */
function fire(
  pack: string,
  c: Compiled,
  values: Values,
  site: Evidence,
  at: ts.Node,
  emit: PackEmitter,
  declarations: Declaration[],
  pending: Pending[],
): void {
  const { rule } = c;
  let id: string | undefined;
  let input: Declaration['input'] | undefined;
  if (rule.node) {
    const kind = render(rule.node.kind, values);
    const key = render(rule.node.key, values);
    if (kind === undefined || key === undefined) return;
    id = nodeId(pack, kind, key);
    const name = rule.node.name === undefined ? key : render(rule.node.name, values);
    if (name === undefined) return;
    input = { kind, key, name };
    if (rule.node.parent !== undefined) {
      const parent = render(rule.node.parent, values);
      if (parent === undefined) return;
      input.parent = parent;
    }
    const attrs = renderAttrs(rule.node.attrs, values);
    if (attrs) input.attrs = attrs;
  }
  const to = rule.link?.to === undefined ? id : render(rule.link.to, values);
  if (rule.link && to === undefined) return;
  const linkKind = rule.link ? render(rule.link.kind, values) : undefined;
  if (rule.link && linkKind === undefined) return;

  // With issueIfMissing and no explicit link.to the node template only names the target:
  // creating it here would make the check pass by definition.
  const targetOnly = !!rule.issueIfMissing && rule.link?.to === undefined;
  if (input && !targetOnly) {
    if (rule.link || rule.issueIfMissing) emit.node(input);
    else declarations.push({ input: { ...input, file: site.file, line: site.line }, at });
  }
  if (rule.link) {
    emit.linkFromSite({ kind: linkKind!, to: to!, site, evidence: [site], confidence: rule.link.confidence, attrs: renderAttrs(rule.link.attrs, values) });
  }
  if (rule.issueIfMissing && to !== undefined) {
    const { kind, severity, message } = rule.issueIfMissing;
    pending.push({ target: to, kind, severity, message: render(message, values) ?? message, label: values.attr ?? values.arg0 ?? values.tag ?? to, site });
  }
}

function scanFile(pack: string, ctx: PackContext, emit: PackEmitter, rel: string, rules: Compiled[], pending: Pending[]): void {
  const sf = ctx.ast(rel);
  if (!sf) return;
  const imports = importSites(sf);
  const declarations: Declaration[] = [];
  const pkg = ctx.packageFor(rel);
  const base: Values = { file: rel, package: pkg?.name ?? (pkg?.dir || ctx.rootName) };

  for (const c of rules) {
    if (c.trigger !== 'import') continue;
    for (const site of imports) {
      if (c.match(site.spec)) fire(pack, c, { ...base, import: site.spec }, ctx.evidenceAt(sf, site.at), site.at, emit, declarations, pending);
    }
  }

  /** The import behind a local name, for rules filtered by "import". */
  const importOf = (c: Compiled, local: string | undefined): ImportSite | undefined =>
    local === undefined ? undefined : imports.find((i) => i.bindings.has(local) && c.from!(i.spec));

  const calls = rules.filter((c) => c.trigger === 'call');
  const jsx = rules.filter((c) => c.trigger === 'jsx');
  ctx.walk(sf, (node) => {
    if (calls.length && (ts.isCallExpression(node) || ts.isNewExpression(node))) {
      const callee = ctx.calleeText(node);
      for (const c of calls) {
        if (!c.match(callee)) continue;
        const values: Values = { ...base };
        if (c.from) {
          const site = importOf(c, rootIdentifier(node.expression));
          if (!site) continue;
          values.import = site.spec;
        }
        let argOf: ts.CallExpression | ts.NewExpression | undefined = node;
        let index = c.rule.arg;
        if (c.chain) {
          argOf = chainedCall(ctx, node, c.chain);
          if (!argOf) continue;
          index = c.rule.chainArg!.arg;
        } else if (index === undefined && c.needs.has('arg0')) index = 0;
        if (index !== undefined) {
          const arg = argOf.arguments?.[index];
          const value = arg && literalString(sf, arg);
          if (!value) continue;
          values.arg0 = value;
        }
        const nameNode = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node;
        fire(pack, c, values, ctx.evidenceAt(sf, nameNode), node, emit, declarations, pending);
      }
    } else if (jsx.length && (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) {
      const tag = node.tagName.getText(sf);
      for (const c of jsx) {
        if (!c.match(tag)) continue;
        const values: Values = { ...base, tag };
        if (c.from) {
          const local = rootIdentifier(node.tagName);
          const site = importOf(c, local);
          if (!site) continue;
          values.import = site.spec;
          // the exported name, so <TButton/> and <Button/> are one component
          const imported = site.bindings.get(local!)!;
          const members = tag.split('.').slice(1);
          values.tag = imported === '*' ? members.join('.') || tag : [imported === 'default' ? local! : imported, ...members].join('.');
        }
        if (c.rule.attr !== undefined) {
          const attr = node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === c.rule.attr);
          const init = attr?.initializer;
          const value = !init ? undefined : ts.isStringLiteral(init) ? init.text : ts.isJsxExpression(init) && init.expression ? literalString(sf, init.expression) : undefined;
          if (!value) continue;
          values.attr = value;
        }
        fire(pack, c, values, ctx.evidenceAt(sf, node.tagName), node, emit, declarations, pending);
      }
    }
  });

  // Declaration rules (a node and nothing else) declare the thing at this site. Anchor it so the code
  // inside owns its own calls: the variable it defines, or the whole file when it is the only one.
  for (const d of declarations) {
    const line = d.input.line!;
    let entity: string | undefined;
    if (definesSymbol(d.at)) {
      const id = ctx.entityAt(rel, line);
      if (id?.startsWith('sym:')) entity = id;
    }
    if (!entity && declarations.length === 1 && isTopLevel(d.at) && ctx.model.entities.some((e) => e.id === `file:${rel}`)) entity = `file:${rel}`;
    emit.node(entity ? { ...d.input, entity } : d.input);
  }
}

const SCRIPT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
const DECLARATION_FILE = /\.d\.([^/]+\.)?[cm]?ts$/i;

export function declarativeToPack(def: DeclarativePack): LayPack {
  const pendingByRun = new WeakMap<PackContext, Pending[]>();
  const pack: LayPack = {
    name: def.name,
    detect(ctx) {
      const deps = asList(def.detect?.dependency);
      const files = asList(def.detect?.file);
      if (!deps.length && !files.length) return { applies: true, reason: 'always applies' };
      for (const d of deps) {
        const match = specifierMatcher(d);
        const found = ctx.packages.find((p) => p.deps.some(match));
        if (found) return { applies: true, reason: `dependency ${found.deps.find(match)} in ${found.dir || 'root'}` };
      }
      for (const f of files) {
        const hit = ctx.glob(f)[0];
        if (hit) return { applies: true, reason: `file ${hit}` };
      }
      return { applies: false, reason: `no ${[...deps.map((d) => `dependency ${d}`), ...files.map((f) => `file ${f}`)].join(' or ')}` };
    },
    extract(ctx, emit) {
      for (const [kind, style] of Object.entries(def.nodeStyles ?? {})) emit.nodeStyle(kind, style);
      for (const [kind, style] of Object.entries(def.linkStyles ?? {})) emit.linkStyle(kind, style);
      for (const node of def.nodes ?? []) emit.node({ ...node, name: node.name ?? node.id });

      const sources = ctx.sourceFiles.filter((f) => !DECLARATION_FILE.test(f));
      const compiled: Compiled[] = def.rules.map((rule) => {
        const trigger = rule.call !== undefined ? 'call' : rule.jsx !== undefined ? 'jsx' : 'import';
        const c: Compiled = {
          rule,
          trigger,
          match:
            trigger === 'import'
              ? anyOf(asList(rule.import), specifierMatcher)
              : anyOf(asList(trigger === 'call' ? rule.call : rule.jsx), calleeMatcher),
          needs: placeholdersOf(rule),
        };
        if (rule.chainArg) c.chain = anyOf(asList(rule.chainArg.call), calleeMatcher);
        if (trigger !== 'import' && rule.import !== undefined) c.from = anyOf(asList(rule.import), specifierMatcher);
        if (rule.files !== undefined) c.files = new Set(ctx.glob(rule.files).filter((f) => SCRIPT.test(f) && !DECLARATION_FILE.test(f)));
        return c;
      });

      const inSources = new Set(sources);
      const all = new Set(sources.filter(() => compiled.some((c) => !c.files)));
      for (const c of compiled) for (const f of c.files ?? []) all.add(f);
      const pending: Pending[] = [];
      for (const rel of Array.from(all).sort()) {
        const rules = compiled.filter((c) => (c.files ? c.files.has(rel) : inSources.has(rel)));
        if (rules.length) scanFile(def.name, ctx, emit, rel, rules, pending);
      }
      pendingByRun.set(ctx, pending);
    },
    finalize(ctx, emit, system) {
      for (const p of pendingByRun.get(ctx) ?? []) {
        if (system.node(p.target)) continue;
        emit.issue({
          kind: p.kind,
          severity: p.severity,
          message: p.message,
          file: p.site.file,
          line: p.site.line,
          col: p.site.col,
          text: p.site.text,
          target: p.label,
        });
      }
    },
  };
  if (def.version !== undefined) pack.version = def.version;
  if (def.description !== undefined) pack.description = def.description;
  return pack;
}

