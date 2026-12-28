/**
 * Mastra on lay's system map: a node for every agent, tool, workflow and step, anchored on the const or
 * factory function that makes it, so that what a tool reads and writes shows under the tool. An agent is
 * linked to what its "tools", "agents" and "workflows" name, and to the provider of its model.
 */
import type ts from 'typescript';
import type { Evidence } from '../../src/model/types.js';
import type { LayPack, PackContext, PackEmitter } from '../../src/system/types.js';
import { type Binding, fileEntity, filesWith, imports, literal, props, resolveFile, symbolEntity, topName } from '../shared/ast.js';

type Kind = 'agent' | 'tool' | 'workflow' | 'step';
const MAKERS: Record<string, Kind> = { Agent: 'agent', createTool: 'tool', createVectorQueryTool: 'tool', createWorkflow: 'workflow', createStep: 'step' };
const PROVIDERS: Record<string, string> = { openai: 'openai', anthropic: 'anthropic', google: 'google-apis', groq: 'api.groq.com', cerebras: 'api.cerebras.ai', mistral: 'api.mistral.ai', openrouter: 'openrouter.ai' };
const KINDS: Record<Kind, string> = { agent: 'agent', tool: 'tool', workflow: 'workflow', step: 'step' };

interface Made {
  id: string;
  kind: Kind;
  file: string;
  /** The config object the thing is made with. */
  config?: ts.Expression;
  call: ts.Node;
}

/** What "file#name" made, so that another file can point at it. */
type Index = Map<string, Made[]>;

interface Source {
  rel: string;
  sf: ts.SourceFile;
  bound: Map<string, Binding>;
}

function declare(ctx: PackContext, emit: PackEmitter, source: Source, index: Index, all: Made[]): void {
  const { ts } = ctx;
  const { rel, sf, bound } = source;
  const count = new Map<string, number>();
  ctx.walk(sf, (node) => {
    const callee = ts.isNewExpression(node) || ts.isCallExpression(node) ? node.expression : undefined;
    if (!callee || !ts.isIdentifier(callee)) return;
    const from = bound.get(callee.text);
    const kind = from && /^@mastra\//.test(from.module) ? MAKERS[from.name] : undefined;
    if (!kind) return;
    const config = (node as ts.CallExpression).arguments?.[0];
    const given = props(ctx, config);
    const owner = topName(ctx, node);
    const written = literal(ctx, given.get('id')) ?? literal(ctx, given.get('name'));
    let key = written ?? owner ?? kind;
    const seen = count.get(`${kind}:${key}`) ?? 0;
    count.set(`${kind}:${key}`, seen + 1);
    if (seen) key = `${key} ${seen + 1}`;
    const pkg = ctx.packageFor(rel)?.dir ?? '';
    const line = ctx.evidenceAt(sf, node).line;
    const id = emit.node({
      id: `mastra:${kind}:${pkg ? `${pkg}:` : ''}${key}`,
      kind: KINDS[kind],
      name: key,
      file: rel,
      line,
      entity: owner ? (symbolEntity(ctx, rel, owner) ?? fileEntity(ctx, rel)) : fileEntity(ctx, rel),
    });
    const made: Made = { id, kind, file: rel, config, call: node };
    all.push(made);
    if (owner) index.set(`${rel}#${owner}`, [...(index.get(`${rel}#${owner}`) ?? []), made]);
  });
}

/** What a name in a file stands for: made here, imported, or re-exported by the file it is imported from. */
function lookup(ctx: PackContext, index: Index, source: Source, name: string): Made[] {
  const from = source.bound.get(name);
  if (!from) return index.get(`${source.rel}#${name}`) ?? [];
  let file = resolveFile(ctx, source.rel, from.module);
  const wanted = from.name === 'default' ? name : from.name;
  for (let hop = 0; file && hop < 3; hop++) {
    const found = index.get(`${file}#${wanted}`);
    if (found) return found;
    const sf = ctx.ast(file);
    let next: string | undefined;
    for (const st of sf?.statements ?? []) {
      if (!ctx.ts.isExportDeclaration(st) || !st.moduleSpecifier || !ctx.ts.isStringLiteralLike(st.moduleSpecifier)) continue;
      const clause = st.exportClause;
      if (clause && ctx.ts.isNamedExports(clause) && !clause.elements.some((e) => e.name.text === wanted)) continue;
      const target = resolveFile(ctx, file, st.moduleSpecifier.text);
      if (target && (index.has(`${target}#${wanted}`) || clause)) next = target;
      else next ??= target;
    }
    file = next;
  }
  return [];
}

/** The names an expression mentions, following the consts of the same file. */
function mentioned(ctx: PackContext, source: Source, expr: ts.Node): Array<{ name: string; node: ts.Node }> {
  const { ts } = ctx;
  const consts = new Map<string, ts.Expression>();
  ctx.walk(source.sf, (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && !consts.has(node.name.text)) consts.set(node.name.text, node.initializer);
  });
  const out: Array<{ name: string; node: ts.Node }> = [];
  const seen = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      // a property's name is not a use of it
      if ((ts.isPropertyAccessExpression(parent) && parent.name === node) || (ts.isPropertyAssignment(parent) && parent.name === node)) return;
      if (seen.has(node.text)) return;
      seen.add(node.text);
      out.push({ name: node.text, node });
      const value = consts.get(node.text);
      if (value) visit(value);
    }
    ts.forEachChild(node, visit);
  };
  visit(expr);
  return out;
}

/** The function a name stands for, with the file it is written in; re-exports are followed. */
function functionNamed(ctx: PackContext, source: Source, name: string): { source: Source; body: ts.Node } | undefined {
  const { ts } = ctx;
  const from = source.bound.get(name);
  let file = from ? resolveFile(ctx, source.rel, from.module) : source.rel;
  const wanted = from && from.name !== 'default' ? from.name : name;
  for (let hop = 0; file && hop < 3; hop++) {
    const sf = ctx.ast(file);
    let next: string | undefined;
    for (const st of sf?.statements ?? []) {
      let body: ts.Node | undefined;
      if (ts.isFunctionDeclaration(st) && st.name?.text === wanted) body = st.body;
      else if (ts.isVariableStatement(st)) {
        const value = st.declarationList.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === wanted)?.initializer;
        if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) body = value.body;
      } else if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteralLike(st.moduleSpecifier)) {
        const clause = st.exportClause;
        if (!clause || (ts.isNamedExports(clause) && clause.elements.some((e) => e.name.text === wanted))) next ??= resolveFile(ctx, file, st.moduleSpecifier.text);
      }
      if (body) return { source: { rel: file, sf: sf!, bound: imports(ctx, sf!) }, body };
    }
    file = next;
  }
  return undefined;
}

/**
 * Everything made that an expression reaches: named in it, or in a function it calls, such as a
 * createTools() of another file. "at" is the place in the first file.
 */
function reached(ctx: PackContext, index: Index, source: Source, expr: ts.Node, seen = new Set<string>(), depth = 0): Array<{ made: Made; at: ts.Node; direct: boolean }> {
  return mentioned(ctx, source, expr).flatMap(({ name, node }) => {
    const found = lookup(ctx, index, source, name);
    if (found.length) return found.map((made) => ({ made, at: node, direct: depth === 0 }));
    const fn = depth < 3 ? functionNamed(ctx, source, name) : undefined;
    const key = fn && `${fn.source.rel}#${name}`;
    if (!fn || seen.has(key!)) return [];
    seen.add(key!);
    return reached(ctx, index, fn.source, fn.body, seen, depth + 1).map((r) => ({ ...r, at: node }));
  });
}

function wire(ctx: PackContext, emit: PackEmitter, source: Source, index: Index, made: Made): void {
  const { ts } = ctx;
  const given = props(ctx, made.config);
  const link = (kind: string, to: string, at: ts.Node, direct = true) => {
    const site: Evidence = ctx.evidenceAt(source.sf, at);
    if (to !== made.id) emit.link({ kind, from: made.id, to, evidence: [site], confidence: direct ? 'declared' : 'inferred' });
  };
  const uses = (expr: ts.Node) => {
    for (const r of reached(ctx, index, source, expr)) link('uses', r.made.id, r.at, r.direct);
  };
  if (made.kind === 'agent') {
    for (const property of ['tools', 'agents', 'workflows']) {
      const value = given.get(property);
      if (value) uses(value);
    }
    const model = given.get('model');
    if (model) {
      const written = literal(ctx, model);
      const called = ts.isCallExpression(model) && ts.isIdentifier(model.expression) ? model.expression.text : undefined;
      const provider = written?.includes('/') ? written.split('/')[0] : called && /^@ai-sdk\//.test(source.bound.get(called)?.module ?? '') ? called : undefined;
      if (provider && PROVIDERS[provider]) link('uses', emit.node(ctx.service(PROVIDERS[provider])), model);
    }
  }
  if (made.kind === 'workflow') {
    // createWorkflow(…).then(step).parallel([a, b]).commit()
    for (let at: ts.Node = made.call; ts.isPropertyAccessExpression(at.parent) && ts.isCallExpression(at.parent.parent); at = at.parent.parent) {
      const call = at.parent.parent;
      for (const arg of call.arguments) uses(arg);
    }
  }
}

function apiRoutes(ctx: PackContext, emit: PackEmitter, source: Source): void {
  const { ts } = ctx;
  ctx.walk(source.sf, (node) => {
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || source.bound.get(node.expression.text)?.name !== 'registerApiRoute') return;
    const path = literal(ctx, node.arguments[0]);
    if (path === undefined) return;
    const method = (literal(ctx, props(ctx, node.arguments[1]).get('method')) ?? 'ALL').toUpperCase();
    const any = method === 'ALL' ? '*' : method;
    const pkg = ctx.packageFor(source.rel)?.dir ?? '';
    const id = emit.node({
      id: `mastra:endpoint:${pkg ? `${pkg}:` : ''}${any} ${path}`,
      kind: 'endpoint',
      name: `${any} ${path}`,
      file: source.rel,
      line: ctx.evidenceAt(source.sf, node).line,
      attrs: { method: any, path, servedPath: path },
    });
    emit.endpoint({ nodeId: id, method: any, path });
  });
}

const dependsOnMastra = (deps: readonly string[]): boolean => deps.some((d) => d === 'mastra' || d.startsWith('@mastra/'));

const pack: LayPack = {
  name: 'mastra',
  detect(ctx) {
    const pkg = ctx.packages.find((p) => dependsOnMastra(p.deps));
    return pkg ? { applies: true, reason: `Mastra in ${pkg.dir ? `${pkg.dir}/` : ''}package.json` } : { applies: false, reason: 'no package depends on Mastra' };
  },
  extract(ctx, emit) {
    emit.nodeStyle('agent', { label: 'agent', glyph: 'agt', color: '#8b5cf6' });
    emit.nodeStyle('tool', { label: 'tool', glyph: 'tool', color: '#0ea5e9' });
    emit.nodeStyle('workflow', { label: 'workflow', glyph: 'flow', color: '#f59e0b' });
    emit.nodeStyle('step', { label: 'step', glyph: 'step', color: '#f59e0b' });
    const sources: Source[] = [];
    for (const rel of filesWith(ctx, /@mastra\//)) {
      const sf = ctx.ast(rel);
      if (sf) sources.push({ rel, sf, bound: imports(ctx, sf) });
    }
    const index: Index = new Map();
    const made: Made[] = [];
    for (const source of sources) declare(ctx, emit, source, index, made);
    for (const source of sources) {
      for (const thing of made.filter((m) => m.file === source.rel)) wire(ctx, emit, source, index, thing);
      apiRoutes(ctx, emit, source);
    }
  },
};

export default pack;
