/**
 * Static reading of user map files and "@lay" comment directives. Parser only: nothing is executed, and a
 * value that cannot be known from the file itself is reported, never guessed.
 */
import ts from 'typescript';
import type { Evidence } from '../../../model/types.js';
import type { PackContext } from '../../types.js';

export { MAP_FILE_GLOBS } from '../../runtime/util.js';

export const WINDOWS = ['15m', '1h', '24h', '7d'] as const;
export type Window = (typeof WINDOWS)[number];

export interface Live {
  within?: Window;
  minCount?: number;
  correlate?: boolean;
}

/** A node reference as written, with the place it was written. */
export interface Ref {
  text: string;
  evidence: Evidence;
}

export interface NodeDecl {
  key: string;
  kind?: string;
  name?: string;
  match?: string[];
  parent?: Ref;
  evidence: Evidence;
  /** Set when a part that decides what the key stands for cannot be read. */
  unreadable?: string;
}

export interface LinkDecl {
  from?: Ref;
  to?: Ref;
  kind?: string;
  note?: string;
  optional: boolean;
  live?: Live;
  evidence: Evidence;
  /** Why the link cannot be checked. */
  unreadable?: string;
}

export interface FlowDecl {
  name: string;
  steps: Ref[];
  kinds?: string[];
  live?: Live;
  evidence: Evidence;
  unreadable?: string;
}

export interface MapBlock {
  name?: string;
  strict: boolean;
  nodes: NodeDecl[];
  links: LinkDecl[];
  flows: FlowDecl[];
}

export interface Problem {
  message: string;
  evidence: Evidence;
  /** Something that should have been checked is lost entirely: it counts as a failed assertion of its own. */
  fails: boolean;
}

export interface MapFileDecl {
  file: string;
  blocks: MapBlock[];
  problems: Problem[];
}

export interface Directive {
  file: string;
  /** Position among the directives of its file (stable without line numbers). */
  n: number;
  kind: string;
  target: string;
  note?: string;
  /** The "@lay" text itself. */
  evidence: Evidence;
  /** The place that decides which node owns the directive: the declaration it sits on, else the comment. */
  site: Evidence;
}

export interface DirectiveFile {
  file: string;
  directives: Directive[];
  problems: Problem[];
}

// ---------------------------------------------------------------------------------------------
// Static values
// ---------------------------------------------------------------------------------------------

type Value =
  | { t: 'string'; v: string; at: ts.Node }
  | { t: 'number'; v: number; at: ts.Node }
  | { t: 'boolean'; v: boolean; at: ts.Node }
  | { t: 'undefined'; at: ts.Node }
  | { t: 'array'; items: Value[]; at: ts.Node }
  | { t: 'object'; props: Map<string, Prop>; holes: ts.Node[]; at: ts.Node }
  | { t: 'dynamic'; at: ts.Node };

interface Prop {
  value: Value;
  at: ts.Node;
}

type ObjectValue = Extract<Value, { t: 'object' }>;

function unwrap(expr: ts.Expression): ts.Expression {
  let e = expr;
  while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isTypeAssertionExpression(e)) e = e.expression;
  return e;
}

function propertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) return name.expression.text;
  return undefined;
}

/** Top-level `const x = ...` of a file: the only identifiers a map may refer to. */
function topConsts(sf: ts.SourceFile): Map<string, ts.Expression> {
  const out = new Map<string, ts.Expression>();
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st) || !(st.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) out.set(d.name.text, d.initializer);
  }
  return out;
}

/** `used` collects the consts holding an object or array the map is made of. */
function evaluator(consts: Map<string, ts.Expression>, isDefineMap: (call: ts.CallExpression) => boolean, used: Set<string>): (expr: ts.Expression) => Value {
  const active = new Set<ts.Expression>();
  const value = (expr: ts.Expression): Value => {
    const e = unwrap(expr);
    if (ts.isStringLiteralLike(e)) return { t: 'string', v: e.text, at: e };
    if (ts.isNumericLiteral(e)) return { t: 'number', v: Number(e.text), at: e };
    if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword) return { t: 'boolean', v: e.kind === ts.SyntaxKind.TrueKeyword, at: e };
    if (e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === 'undefined')) return { t: 'undefined', at: e };
    if (ts.isTemplateExpression(e)) {
      let out = e.head.text;
      for (const span of e.templateSpans) {
        const v = value(span.expression);
        if (v.t !== 'string' && v.t !== 'number') return { t: 'dynamic', at: e };
        out += String(v.v) + span.literal.text;
      }
      return { t: 'string', v: out, at: e };
    }
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const a = value(e.left);
      const b = value(e.right);
      if ((a.t === 'string' || a.t === 'number') && (b.t === 'string' || b.t === 'number') && (a.t === 'string' || b.t === 'string')) {
        return { t: 'string', v: String(a.v) + String(b.v), at: e };
      }
      return { t: 'dynamic', at: e };
    }
    if (ts.isIdentifier(e)) {
      const init = consts.get(e.text);
      if (!init || active.has(init)) return { t: 'dynamic', at: e };
      active.add(init);
      const v = value(init);
      active.delete(init);
      if (v.t === 'object' || v.t === 'array') used.add(e.text);
      return v;
    }
    if (ts.isPropertyAccessExpression(e)) {
      const of = value(e.expression);
      const hit = of.t === 'object' && !of.holes.length ? of.props.get(e.name.text) : undefined;
      return hit ? hit.value : { t: 'dynamic', at: e };
    }
    if (ts.isCallExpression(e) && isDefineMap(e) && e.arguments.length === 1) return value(e.arguments[0]);
    if (ts.isArrayLiteralExpression(e)) {
      const items: Value[] = [];
      for (const el of e.elements) {
        if (ts.isOmittedExpression(el)) continue;
        if (!ts.isSpreadElement(el)) {
          items.push(value(el));
          continue;
        }
        const v = value(el.expression);
        if (v.t === 'array') items.push(...v.items);
        else items.push({ t: 'dynamic', at: el });
      }
      return { t: 'array', items, at: e };
    }
    if (ts.isObjectLiteralExpression(e)) {
      const props = new Map<string, Prop>();
      const holes: ts.Node[] = [];
      for (const p of e.properties) {
        if (ts.isPropertyAssignment(p)) {
          const name = propertyName(p.name);
          if (name === undefined) holes.push(p);
          else props.set(name, { value: value(p.initializer), at: p });
        } else if (ts.isShorthandPropertyAssignment(p)) {
          props.set(p.name.text, { value: value(p.name), at: p });
        } else if (ts.isSpreadAssignment(p)) {
          const v = value(p.expression);
          if (v.t === 'object') {
            for (const [k, x] of v.props) props.set(k, x);
            holes.push(...v.holes);
          } else holes.push(p);
        } else holes.push(p);
      }
      return { t: 'object', props, holes, at: e };
    }
    return { t: 'dynamic', at: e };
  };
  return value;
}

// ---------------------------------------------------------------------------------------------
// Values changed after they are written
// ---------------------------------------------------------------------------------------------

const MUTATORS = new Set(['push', 'unshift', 'splice', 'pop', 'shift', 'sort', 'reverse', 'fill', 'copyWithin', 'set', 'add', 'delete', 'clear']);
const WRITERS = /^(Object\.(assign|defineProperty|defineProperties)|Reflect\.(set|defineProperty|deleteProperty))$/;
/** Calls that only read what they are given. */
const READERS = /^(console\.\w+|JSON\.stringify|structuredClone|Array\.(isArray|from)|Object\.(freeze|keys|values|entries|fromEntries))$/;

function rootOf(expr: ts.Expression): string | undefined {
  let e = unwrap(expr);
  while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) e = unwrap(e.expression);
  return ts.isIdentifier(e) ? e.text : undefined;
}

function boundNames(name: ts.BindingName, out: string[]): void {
  if (ts.isIdentifier(name)) out.push(name.text);
  else for (const el of name.elements) if (!ts.isOmittedExpression(el)) boundNames(el.name, out);
}

/** Names a nested scope declares itself, which therefore do not mean the top-level ones. */
function localNames(node: ts.Node): string[] {
  const out: string[] = [];
  const declared = (list: ts.VariableDeclarationList) => list.declarations.forEach((d) => boundNames(d.name, out));
  if (ts.isFunctionLike(node)) for (const p of node.parameters) boundNames(p.name, out);
  if (ts.isBlock(node) || ts.isModuleBlock(node) || ts.isCaseClause(node) || ts.isDefaultClause(node)) {
    for (const st of node.statements) if (ts.isVariableStatement(st)) declared(st.declarationList);
  }
  if ((ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) && node.initializer && ts.isVariableDeclarationList(node.initializer)) declared(node.initializer);
  if (ts.isCatchClause(node) && node.variableDeclaration) boundNames(node.variableDeclaration.name, out);
  return out;
}

/**
 * Places that change a value the map is made of after it was written: `links.push(...)`, `map.links = x`,
 * `Object.assign(map, ...)`, passing the array to a function. What they add cannot be read, so a map with
 * one must not pass on the part that can.
 */
function changes(sf: ts.SourceFile, held: ReadonlySet<string>, isDefineMap: (call: ts.CallExpression) => boolean): Array<{ node: ts.Node; name: string }> {
  const out: Array<{ node: ts.Node; name: string }> = [];
  const exportsAccess = /^(module\.exports|exports\.default)\s*[.[!]/;

  const walk = (node: ts.Node, names: ReadonlySet<string>): void => {
    let visible = names;
    const local = node === sf ? [] : localNames(node);
    if (local.length) visible = new Set([...names].filter((n) => !local.includes(n)));
    // the loop variable of "for (const link of links)" is one of the entries
    if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer) && names.has(rootOf(node.expression) ?? '')) {
      visible = new Set([...visible, ...local]);
    }

    const hit = (target: ts.Expression): void => {
      const root = rootOf(target);
      if (exportsAccess.test(target.getText(sf))) out.push({ node, name: 'module.exports' });
      else if (root !== undefined && visible.has(root)) out.push({ node, name: root });
    };
    const isAccess = (e: ts.Expression) => ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e);

    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      const left = unwrap(node.left);
      if (isAccess(left)) hit(left);
    } else if (ts.isDeleteExpression(node)) {
      if (isAccess(unwrap(node.expression))) hit(node.expression);
    } else if (ts.isCallExpression(node) && !isDefineMap(node)) {
      const callee = unwrap(node.expression);
      const called = callee.getText(sf);
      if (ts.isPropertyAccessExpression(callee) && MUTATORS.has(callee.name.text)) hit(callee.expression);
      if (WRITERS.test(called)) {
        if (node.arguments[0]) hit(node.arguments[0]);
      } else if (!READERS.test(called)) {
        for (const arg of node.arguments) {
          const a = unwrap(arg);
          if (ts.isIdentifier(a) || (ts.isPropertyAccessExpression(a) && ['links', 'flows', 'nodes', 'steps'].includes(a.name.text))) hit(a);
        }
      }
    }
    ts.forEachChild(node, (child) => walk(child, visible));
  };
  walk(sf, held);
  return out;
}

/** The consts that hold the map or a part of it, and every other name the file gives to one of them. */
function heldNames(consts: Map<string, ts.Expression>, used: ReadonlySet<string>, exported: ts.Expression | undefined, isDefineMap: (call: ts.CallExpression) => boolean): Set<string> {
  const held = new Set(used);
  for (const [name, init] of consts) {
    const e = unwrap(init);
    if (ts.isCallExpression(e) && isDefineMap(e)) held.add(name);
  }
  if (exported) {
    const e = unwrap(exported);
    if (ts.isIdentifier(e) && consts.has(e.text)) held.add(e.text);
  }
  for (let size = -1; size !== held.size; ) {
    size = held.size;
    for (const [name, init] of consts) if (held.has(rootOf(init) ?? '')) held.add(name);
  }
  return held;
}

// ---------------------------------------------------------------------------------------------
// Map files
// ---------------------------------------------------------------------------------------------

const MAP_KEYS = ['name', 'nodes', 'links', 'live', 'flows', 'strict'];
const NODE_KEYS = ['kind', 'name', 'match', 'parent'];
const LINK_KEYS = ['from', 'to', 'kind', 'note', 'optional', 'live'];
const FLOW_KEYS = ['name', 'steps', 'kinds', 'live'];

const isLayMapSpecifier = (e: ts.Expression | undefined) => !!e && ts.isStringLiteralLike(e) && e.text === 'lay-map';

function requiresLayMap(e: ts.Expression | undefined): boolean {
  if (!e) return false;
  const u = unwrap(e);
  return ts.isCallExpression(u) && ts.isIdentifier(u.expression) && u.expression.text === 'require' && isLayMapSpecifier(u.arguments[0]);
}

/** Local names that mean lay-map's defineMap, and namespaces that carry it. */
function layMapBindings(sf: ts.SourceFile): { names: Set<string>; namespaces: Set<string>; imported: boolean } {
  const names = new Set(['defineMap']);
  const namespaces = new Set<string>();
  let imported = false;
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && isLayMapSpecifier(st.moduleSpecifier)) {
      imported = true;
      const clause = st.importClause;
      if (clause?.name) namespaces.add(clause.name.text);
      const bound = clause?.namedBindings;
      if (bound && ts.isNamespaceImport(bound)) namespaces.add(bound.name.text);
      else if (bound) for (const el of bound.elements) if ((el.propertyName ?? el.name).text === 'defineMap') names.add(el.name.text);
    }
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) {
      if (!requiresLayMap(d.initializer)) continue;
      imported = true;
      if (ts.isIdentifier(d.name)) namespaces.add(d.name.text);
      else if (ts.isObjectBindingPattern(d.name)) {
        for (const el of d.name.elements) {
          const from = el.propertyName ?? el.name;
          if (ts.isIdentifier(from) && from.text === 'defineMap' && ts.isIdentifier(el.name)) names.add(el.name.text);
        }
      }
    }
  }
  return { names, namespaces, imported };
}

/** `export default x` or `module.exports = x`. */
function defaultExport(sf: ts.SourceFile): ts.Expression | undefined {
  for (const st of sf.statements) {
    if (ts.isExportAssignment(st)) return st.expression;
    if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = st.expression.left.getText(sf);
      if (left === 'module.exports' || left === 'exports.default') return st.expression.right;
    }
  }
  return undefined;
}

function syntaxError(sf: ts.SourceFile): { pos: number; message: string } | undefined {
  const d = (sf as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics?.[0];
  return d && { pos: d.start ?? 0, message: ts.flattenDiagnosticMessageText(d.messageText, ' ') };
}

/** Turns one defineMap object into declarations, collecting what could not be read. */
class BlockReader {
  private window?: Window;

  constructor(
    private readonly at: (node: ts.Node) => Evidence,
    private readonly problems: Problem[],
  ) {}

  private warn(node: ts.Node, message: string): void {
    this.problems.push({ message, evidence: this.at(node), fails: false });
  }

  private lose(node: ts.Node, message: string): void {
    this.problems.push({ message, evidence: this.at(node), fails: true });
  }

  private unknownKeys(obj: ObjectValue, known: readonly string[], what: string): void {
    this.duplicates(obj, what);
    for (const [key, p] of obj.props) if (!known.includes(key)) this.warn(p.at, `Unknown property "${key}" in ${what}`);
  }

  /** `{ links: [a], links: [b] }` silently drops `a`, so it must not count as checked. */
  private duplicates(obj: ObjectValue, what: string): void {
    if (!ts.isObjectLiteralExpression(obj.at)) return;
    const seen = new Set<string>();
    for (const p of obj.at.properties) {
      const name = ts.isPropertyAssignment(p) ? propertyName(p.name) : ts.isShorthandPropertyAssignment(p) ? p.name.text : undefined;
      if (name === undefined) continue;
      if (seen.has(name)) this.lose(p, `"${name}" is written twice in ${what}; only the last one counts, so what the first declares is not checked`);
      seen.add(name);
    }
  }

  /** `quiet`: the caller reports the problem itself, as part of a bigger one. */
  private string(obj: ObjectValue, key: string, what: string, quiet = false): { value?: string; bad: boolean } {
    const prop = obj.props.get(key);
    if (!prop || prop.value.t === 'undefined') return { bad: false };
    if (prop.value.t === 'string') return { value: prop.value.v, bad: false };
    if (!quiet) this.warn(prop.at, `"${key}" of ${what} must be a static string`);
    return { bad: true };
  }

  /** A string or an array of strings; undefined when absent, null when unreadable. */
  private strings(obj: ObjectValue, key: string, what: string, quiet = false): Array<{ text: string; node: ts.Node }> | null | undefined {
    const prop = obj.props.get(key);
    if (!prop || prop.value.t === 'undefined') return undefined;
    const items = prop.value.t === 'array' ? prop.value.items : [prop.value];
    const out: Array<{ text: string; node: ts.Node }> = [];
    for (const item of items) {
      if (item.t !== 'string' || !item.v.trim()) {
        if (!quiet) this.warn(item.t === 'dynamic' ? item.at : prop.at, `"${key}" of ${what} must contain only static, non-empty strings`);
        return null;
      }
      // a value taken from a const keeps the place where it is used, not where the const is declared
      const node = item.at.pos >= prop.at.pos && item.at.end <= prop.at.end ? item.at : prop.at;
      out.push({ text: item.v.trim(), node });
    }
    return out;
  }

  private live(obj: ObjectValue, what: string, flow: boolean): Live | undefined {
    const prop = obj.props.get('live');
    if (!prop) return undefined;
    const v = prop.value;
    if (v.t === 'undefined' || (v.t === 'boolean' && !v.v)) return undefined;
    const out: Live = {};
    if (v.t === 'object') {
      this.unknownKeys(v, flow ? ['within', 'minCount', 'correlate'] : ['within', 'minCount'], `"live" of ${what}`);
      out.within = this.windowOf(v, 'within', what);
      const min = v.props.get('minCount');
      if (min) {
        if (min.value.t === 'number' && Number.isInteger(min.value.v) && min.value.v >= 1) out.minCount = min.value.v;
        else this.warn(min.at, `"minCount" of ${what} must be a whole number of at least 1`);
      }
      const correlate = v.props.get('correlate');
      if (flow && correlate?.value.t === 'boolean' && correlate.value.v) out.correlate = true;
    } else if (v.t !== 'boolean') {
      this.warn(prop.at, `"live" of ${what} must be true, false or { within, minCount }; the live test checks it as live: true`);
    }
    out.within ??= this.window;
    if (out.within === undefined) delete out.within;
    return out;
  }

  private windowOf(obj: ObjectValue, key: string, what: string): Window | undefined {
    const prop = obj.props.get(key);
    if (!prop || prop.value.t === 'undefined') return undefined;
    const v = prop.value.t === 'string' ? prop.value.v : undefined;
    if (v !== undefined && (WINDOWS as readonly string[]).includes(v)) return v as Window;
    this.warn(prop.at, `"${key}" of ${what} must be one of ${WINDOWS.join(', ')}`);
    return undefined;
  }

  read(map: ObjectValue): MapBlock {
    this.unknownKeys(map, MAP_KEYS, 'the map');
    for (const hole of map.holes) this.lose(hole, 'Part of the map cannot be read statically (spread or computed property); what it declares is not checked');
    this.window = undefined;
    const live = map.props.get('live');
    if (live?.value.t === 'object') {
      this.unknownKeys(live.value, ['window'], '"live" of the map');
      this.window = this.windowOf(live.value, 'window', 'the map');
    } else if (live) this.warn(live.at, '"live" of the map must be { window }');

    const block: MapBlock = { strict: false, nodes: [], links: [], flows: [] };
    const name = this.string(map, 'name', 'the map').value;
    if (name) block.name = name;
    const strict = map.props.get('strict');
    if (strict) {
      if (strict.value.t === 'boolean') block.strict = strict.value.v;
      else this.warn(strict.at, '"strict" must be true or false');
    }
    this.nodes(map, block);
    for (const item of this.list(map, 'links')) block.links.push(this.link(item));
    for (const item of this.list(map, 'flows')) block.flows.push(this.flow(item));
    return block;
  }

  /** Objects of an array property; anything unreadable counts as a lost assertion. */
  private list(map: ObjectValue, key: string): ObjectValue[] {
    const prop = map.props.get(key);
    if (!prop || prop.value.t === 'undefined') return [];
    if (prop.value.t !== 'array') {
      this.lose(prop.at, `"${key}" must be an array written in this file; nothing in it is checked`);
      return [];
    }
    const out: ObjectValue[] = [];
    for (const item of prop.value.items) {
      if (item.t === 'object') out.push(item);
      else this.lose(item.at, `An entry of "${key}" cannot be read statically; it is not checked`);
    }
    return out;
  }

  private nodes(map: ObjectValue, block: MapBlock): void {
    const prop = map.props.get('nodes');
    if (!prop || prop.value.t === 'undefined') return;
    if (prop.value.t !== 'object') {
      this.lose(prop.at, '"nodes" must be an object written in this file');
      return;
    }
    this.duplicates(prop.value, '"nodes"');
    for (const hole of prop.value.holes) this.lose(hole, 'Part of "nodes" cannot be read statically');
    for (const [key, entry] of prop.value.props) {
      const decl: NodeDecl = { key, evidence: this.at(entry.at) };
      const v = entry.value;
      const what = `node "${key}"`;
      if (v.t !== 'object') {
        this.warn(entry.at, `${what} must be an object written in this file`);
        decl.unreadable = `${what} cannot be read statically`;
        block.nodes.push(decl);
        continue;
      }
      this.unknownKeys(v, NODE_KEYS, what);
      const kind = this.string(v, 'kind', what);
      const name = this.string(v, 'name', what);
      const match = this.strings(v, 'match', what);
      const parent = this.strings(v, 'parent', what);
      if (kind.value) decl.kind = kind.value;
      if (name.value) decl.name = name.value;
      if (match?.length) decl.match = match.map((m) => m.text);
      if (parent?.length) decl.parent = { text: parent[0].text, evidence: this.at(parent[0].node) };
      if (kind.bad || name.bad || match === null || parent === null || v.holes.length) decl.unreadable = `${what} cannot be read statically`;
      block.nodes.push(decl);
    }
  }

  private link(obj: ObjectValue): LinkDecl {
    this.unknownKeys(obj, LINK_KEYS, 'a link');
    const decl: LinkDecl = { optional: false, evidence: this.at(obj.at) };
    const bad: string[] = [];
    for (const end of ['from', 'to'] as const) {
      const v = this.strings(obj, end, 'a link', true);
      if (v && v.length === 1) decl[end] = { text: v[0].text, evidence: this.at(v[0].node) };
      else bad.push(v === undefined ? `"${end}" is missing` : `"${end}" is not one static string`);
    }
    const kind = this.string(obj, 'kind', 'a link', true);
    if (kind.value) decl.kind = kind.value;
    if (kind.bad) bad.push('"kind" is not a static string');
    if (obj.holes.length) bad.push('a spread or computed property hides part of it');
    const note = this.string(obj, 'note', 'a link').value;
    if (note) decl.note = note;
    const optional = obj.props.get('optional');
    if (optional) {
      if (optional.value.t === 'boolean') decl.optional = optional.value.v;
      else if (optional.value.t !== 'undefined') this.warn(optional.at, '"optional" must be true or false; the link is treated as required');
    }
    const live = this.live(obj, 'a link', false);
    if (live) decl.live = live;
    if (bad.length) {
      decl.unreadable = `Link cannot be checked: ${bad.join('; ')}`;
      this.problems.push({ message: decl.unreadable, evidence: decl.evidence, fails: false });
    }
    return decl;
  }

  private flow(obj: ObjectValue): FlowDecl {
    this.unknownKeys(obj, FLOW_KEYS, 'a flow');
    const name = this.string(obj, 'name', 'a flow').value;
    if (!name) this.warn(obj.at, 'A flow needs a "name"');
    const decl: FlowDecl = { name: name || '(unnamed)', steps: [], evidence: this.at(obj.at) };
    const bad: string[] = [];
    const steps = this.strings(obj, 'steps', 'a flow', true);
    if (steps) decl.steps = steps.map((s) => ({ text: s.text, evidence: this.at(s.node) }));
    if (!steps || steps.length < 2) bad.push('"steps" must list at least two static node references');
    const kinds = this.strings(obj, 'kinds', 'a flow', true);
    if (kinds?.length) decl.kinds = kinds.map((k) => k.text);
    if (kinds === null) bad.push('"kinds" is not a list of static strings');
    if (obj.holes.length) bad.push('a spread or computed property hides part of it');
    const live = this.live(obj, 'a flow', true);
    if (live) decl.live = live;
    if (bad.length) {
      decl.unreadable = `Flow "${decl.name}" cannot be checked: ${bad.join('; ')}`;
      this.problems.push({ message: decl.unreadable, evidence: decl.evidence, fails: false });
    }
    return decl;
  }
}

/**
 * Parse one map file. Undefined when the file merely has a map-like name: it has code of its own, never
 * mentions lay-map and default-exports nothing that looks like a map.
 */
export function readMapFile(ctx: PackContext, file: string): MapFileDecl | undefined {
  const sf = ctx.ast(file);
  if (!sf) return undefined;
  const out: MapFileDecl = { file, blocks: [], problems: [] };
  const at = (node: ts.Node) => ctx.evidenceAt(sf, node);

  const broken = syntaxError(sf);
  if (broken) {
    const line = sf.getLineAndCharacterOfPosition(broken.pos).line + 1;
    out.problems.push({ message: `Syntax error: ${broken.message}`, evidence: ctx.evidenceAtLine(file, line), fails: true });
  }

  const bindings = layMapBindings(sf);
  const isDefineMap = (call: ts.CallExpression) => {
    const callee = unwrap(call.expression);
    if (ts.isIdentifier(callee)) return bindings.names.has(callee.text);
    return ts.isPropertyAccessExpression(callee) && callee.name.text === 'defineMap' && ts.isIdentifier(callee.expression) && bindings.namespaces.has(callee.expression.text);
  };
  const calls: ts.CallExpression[] = [];
  const find = (node: ts.Node) => {
    if (ts.isCallExpression(node) && isDefineMap(node)) calls.push(node);
    else ts.forEachChild(node, find);
  };
  find(sf);

  const consts = topConsts(sf);
  const used = new Set<string>();
  const value = evaluator(consts, isDefineMap, used);
  const reader = new BlockReader(at, out.problems);
  const exported = defaultExport(sf);
  /** Called once the map is read: only then is it known which values it is made of. */
  const checkChanges = () => {
    const reported = new Set<string>();
    for (const { node, name } of changes(sf, heldNames(consts, used, exported, isDefineMap), isDefineMap)) {
      const evidence = at(node);
      if (reported.has(`${name}:${evidence.line}`)) continue;
      reported.add(`${name}:${evidence.line}`);
      out.problems.push({ message: `"${name}" may be changed here, after it was written, and what that adds cannot be read; write the whole value where it is declared`, evidence, fails: true });
    }
  };
  for (const call of calls) {
    const arg = call.arguments[0];
    const v = arg && value(arg);
    if (v?.t === 'object') out.blocks.push(reader.read(v));
    else out.problems.push({ message: 'defineMap() needs an object written in this file; nothing in it is checked', evidence: at(call), fails: true });
  }
  if (calls.length) {
    checkChanges();
    return out;
  }

  const v = exported && value(exported);
  if (v?.t === 'object' && ['links', 'flows', 'nodes', 'strict'].some((k) => v.props.has(k))) {
    out.blocks.push(reader.read(v));
    checkChanges();
    return out;
  }
  if (bindings.imported && exported && v?.t !== 'object') {
    out.problems.push({ message: 'The default export of this map cannot be read statically; nothing in it is checked', evidence: at(exported), fails: true });
    return out;
  }
  return bindings.imported || sf.statements.length === 0 || broken ? out : undefined;
}

// ---------------------------------------------------------------------------------------------
// Comment directives
// ---------------------------------------------------------------------------------------------

/** Cheap pre-check: only files that pass are parsed for comments. */
export const mentionsDirective = (text: string): boolean => /@lay\s/.test(text);

function isDeclaration(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isVariableStatement(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isExportAssignment(node)
  );
}

function declarationPosition(sf: ts.SourceFile, node: ts.Node): number {
  if (ts.isVariableStatement(node)) return node.declarationList.declarations[0].name.getStart(sf);
  const name = (node as { name?: ts.Node }).name;
  return name ? name.getStart(sf) : node.getStart(sf);
}

/** Every comment of a file, with the declaration it documents (no blank line in between). */
function commentsOf(sf: ts.SourceFile): Array<{ pos: number; end: number; owner?: ts.Node }> {
  const text = sf.text;
  const found = new Map<number, { pos: number; end: number; owner?: ts.Node }>();
  // "// words" between two JSX tags is text on the screen, though the scanner would call it a comment
  const jsxText: ts.Node[] = [];
  const add = (ranges: readonly ts.CommentRange[] | undefined, owner?: ts.Node) => {
    for (const r of ranges ?? []) {
      let hit = found.get(r.pos);
      if (!hit) found.set(r.pos, (hit = { pos: r.pos, end: r.end }));
      if (owner && !/\n[ \t\r]*\n/.test(text.slice(r.end, owner.getStart(sf)))) hit.owner = owner;
    }
  };
  const visit = (node: ts.Node) => {
    if (node.kind === ts.SyntaxKind.JsxText) {
      jsxText.push(node);
      return;
    }
    // JSDoc nodes live inside a comment that is collected anyway
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    add(ts.getLeadingCommentRanges(text, node.pos), isDeclaration(node) ? node : undefined);
    const children = node.getChildren(sf);
    if (!children.length) {
      const opensJsx = node.parent && (ts.isJsxOpeningElement(node.parent) || ts.isJsxOpeningFragment(node.parent));
      if (!(opensJsx && node.kind === ts.SyntaxKind.GreaterThanToken)) add(ts.getTrailingCommentRanges(text, node.end));
    }
    for (const child of children) visit(child);
  };
  visit(sf);
  return Array.from(found.values())
    .filter((c) => !jsxText.some((t) => c.pos >= t.pos && c.pos < t.end))
    .sort((a, b) => a.pos - b.pos);
}

/** "@lay" at the start of a comment line (after //, slash-star or a leading star). */
const DIRECTIVE = /^([ \t]*(?:\/\/+|\/\*+|\*+(?!\/))?[ \t]*)@lay(?![\w-])(.*)$/;

export function readDirectives(ctx: PackContext, file: string): DirectiveFile | undefined {
  const text = ctx.readText(file);
  if (text === undefined || !mentionsDirective(text)) return undefined;
  const sf = ctx.ast(file);
  if (!sf) return undefined;
  const out: DirectiveFile = { file, directives: [], problems: [] };
  for (const comment of commentsOf(sf)) {
    let offset = comment.pos;
    for (const line of sf.text.slice(comment.pos, comment.end).split('\n')) {
      const start = offset;
      offset += line.length + 1;
      const m = DIRECTIVE.exec(line.replace(/\r$/, ''));
      if (!m) continue;
      const lc = sf.getLineAndCharacterOfPosition(start + m[1].length);
      const evidence = ctx.evidenceAtLine(file, lc.line + 1, lc.character + 1);
      let rest = m[2].replace(/\*\/.*$/, '').trim();
      let note: string | undefined;
      const dashes = rest.indexOf(' -- ');
      if (dashes >= 0) {
        note = rest.slice(dashes + 4).trim();
        rest = rest.slice(0, dashes).trim();
      }
      const parts = /^([A-Za-z][\w-]*)\s+(.+)$/.exec(rest);
      const target = parts?.[2].trim().replace(/^(["'`])(.*)\1$/, '$2');
      if (!parts || !target) {
        out.problems.push({ message: 'Expected "@lay <kind> <target>", for example "@lay writes shipments"', evidence, fails: true });
        continue;
      }
      let site = evidence;
      if (comment.owner) {
        const at = sf.getLineAndCharacterOfPosition(declarationPosition(sf, comment.owner));
        site = ctx.evidenceAtLine(file, at.line + 1, at.character + 1);
      }
      const directive: Directive = { file, n: out.directives.length, kind: parts[1], target, evidence, site };
      if (note) directive.note = note;
      out.directives.push(directive);
    }
  }
  return out.directives.length || out.problems.length ? out : undefined;
}
