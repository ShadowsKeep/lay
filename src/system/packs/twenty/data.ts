/**
 * Where app code touches Twenty records and routes:
 *  - record helpers (`createTwentyRecord('people', …)`, `twentyPost('/batch/noteTargets', …)`);
 *  - GenQL selections (`client.query({ shipments: {…} })`, `client.mutation({ updateShipment: {…} })`),
 *    also through local pass-through wrappers;
 *  - REST paths (`/rest/<object>`) and GraphQL documents;
 *  - calls to logic-function routes (`/s/<path>`), env reads and request-authorization helpers.
 * Only statically known names count; anything decided at run time produces nothing.
 */
import type ts from 'typescript';
import type { AccessDetail, AccessOp } from '../../access-detail.js';
import type { Evidence, PackContext } from '../../types.js';
import { purposeOf } from './comments.js';
import { METADATA_NAMES, type ObjectRegistry } from './names.js';
import type { ObjectRef, Ref, Resolver } from './resolve.js';

export type Mode = 'read' | 'write';

/** What the code says about one access beyond the object: operation, fields, filter, values, nearest comment. */
export type AccessInfo = Omit<AccessDetail, 'file' | 'line' | 'via'>;

export interface Access {
  /** Object name as written (singular or plural). */
  name: string;
  mode: Mode;
  site: Evidence;
  detail?: AccessInfo;
}

export interface RouteCall {
  method?: string;
  path: string;
  site: Evidence;
}

export interface FileFacts {
  accesses: Access[];
  routeCalls: RouteCall[];
  envUses: Array<{ name: string; site: Evidence }>;
}

type Wrapper = { kind: 'query' | 'mutation'; index: number } | { kind: 'record'; index: number; modes: Set<Mode> };

export const TWENTY_ENV = ['SERVER_URL', 'TWENTY_API_URL', 'TWENTY_URL'];

const RECORD_HELPER = /^(?:cached|safe|try|maybe|bulk|batch)?(create|insert|add|update|patch|upsert|delete|destroy|remove|restore|find|list|get|fetch|count|search|query|read)[a-z]*twenty[a-z]*records?[a-z]*$/i;
const READ_VERBS = new Set(['find', 'list', 'get', 'fetch', 'count', 'search', 'query', 'read']);
/** `getTwentyRecordUrl` and friends build strings, they do not read records. */
const NOT_A_REQUEST = /(url|link|name|label|ids?|path|filter|key)$/i;
const PATH_HELPER = /^twenty(Get|Post|Put|Patch|Delete)$/;
const MUTATION = /^(create|update|delete|destroy|restore|upsert|merge)([A-Z]\w*)$/;
const VERBS = new Map([
  ['get', 'GET'],
  ['post', 'POST'],
  ['put', 'PUT'],
  ['patch', 'PATCH'],
  ['delete', 'DELETE'],
  ['del', 'DELETE'],
]);
const NAME = /^[a-z][A-Za-z0-9]*$/;
const lowerFirst = (s: string): string => s[0].toLowerCase() + s.slice(1);

function recordVerbWord(callee: string): string | undefined {
  if (/source|remote/i.test(callee) || NOT_A_REQUEST.test(callee)) return undefined;
  return RECORD_HELPER.exec(callee)?.[1]?.toLowerCase();
}

export function recordVerb(callee: string): Mode | undefined {
  const verb = recordVerbWord(callee);
  if (!verb) return undefined;
  return READ_VERBS.has(verb) ? 'read' : 'write';
}

/** The operation a record helper name stands for: `createTwentyRecord` is create, `listTwentyRecords` is find. */
export function recordOp(callee: string): AccessOp | undefined {
  const verb = recordVerbWord(callee);
  if (!verb) return undefined;
  if (READ_VERBS.has(verb)) return 'find';
  if (/^(create|insert|add)$/.test(verb)) return 'create';
  if (verb === 'upsert') return 'upsert';
  if (/^(delete|destroy|remove)$/.test(verb)) return 'delete';
  return 'update';
}

const mutationOp = (prefix: string): AccessOp => (prefix === 'create' ? 'create' : prefix === 'upsert' ? 'upsert' : prefix === 'delete' || prefix === 'destroy' ? 'delete' : 'update');
const methodOp = (method: string | undefined): AccessOp | undefined =>
  method === 'GET' ? 'find' : method === 'POST' ? 'create' : method === 'PUT' || method === 'PATCH' ? 'update' : method === 'DELETE' ? 'delete' : undefined;

/** Connection plumbing in a GenQL selection, not record fields. */
const CONNECTION = new Set(['__args', '__typename', 'edges', 'pageInfo', 'totalCount']);
const VALUE_MAX = 40;
const sortedList = (xs: Iterable<string>): string[] => Array.from(new Set(xs)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** Only the parts that have something to say; the rest stay absent. */
function accessInfo(op: AccessOp | undefined, parts: { fields?: Iterable<string>; where?: Iterable<string>; set?: ReadonlyMap<string, string | undefined>; dynamic?: boolean; why?: string } = {}): AccessInfo {
  const out: AccessInfo = {};
  if (op) out.op = op;
  const fields = sortedList(parts.fields ?? []);
  if (fields.length) out.fields = fields;
  const where = sortedList(parts.where ?? []);
  if (where.length) out.where = where;
  const set = sortedList(parts.set?.keys() ?? []).filter((k) => parts.set!.get(k) !== undefined);
  if (set.length) out.set = Object.fromEntries(set.map((k) => [k, parts.set!.get(k)!]));
  if (parts.dynamic) out.dynamic = true;
  if (parts.why) out.why = parts.why;
  return out;
}

/** Fields written by one `data` argument; undefined values are decided at run time. */
interface Written {
  fields: Map<string, string | undefined>;
  dynamic: boolean;
}

/** The path of a URL whose origin may be literal, an env var or unknown. */
export function urlPath(text: string): string | undefined {
  const rest = text.replace(/^(?:https?:\/\/[^/?#]*|\$\{[^}]*\}|\*)+/, '');
  if (!rest.startsWith('/')) return undefined;
  return rest.split(/[?#]/)[0].replace(/\/{2,}/g, '/');
}

/** Object of a REST path below /rest: "/people/x" -> people, "/batch/notes" -> notes. */
function restObject(segments: string[]): string | undefined {
  const [first, second] = segments;
  if (first === 'metadata') return undefined;
  const name = first === 'batch' ? second : first;
  return name && NAME.test(name) ? name : undefined;
}

export class DataScanner {
  private readonly t: typeof ts;
  private readonly wrapperCache = new Map<string, Map<string, Wrapper>>();

  constructor(
    private readonly ctx: PackContext,
    private readonly resolver: Resolver,
    private readonly registry: ObjectRegistry,
  ) {
    this.t = ctx.ts;
  }

  private lastName(callee: ts.Expression): string | undefined {
    const c = this.resolver.unwrap(callee);
    if (this.t.isIdentifier(c)) return c.text;
    if (this.t.isPropertyAccessExpression(c)) return c.name.text;
    return undefined;
  }

  /** `x.query` / `x.mutation`, also behind `(client.query as Fn)`. */
  private genqlCallee(callee: ts.Expression): { kind: 'query' | 'mutation'; receiver: ts.Expression } | undefined {
    const c = this.resolver.unwrap(callee);
    if (!this.t.isPropertyAccessExpression(c)) return undefined;
    const kind = c.name.text;
    return kind === 'query' || kind === 'mutation' ? { kind, receiver: c.expression } : undefined;
  }

  private isMetadataClient(sf: ts.SourceFile, receiver: ts.Expression): boolean {
    const t = this.t;
    const r = this.resolver.unwrap(receiver);
    if (/metadata/i.test(r.getText(sf))) return true;
    if (t.isIdentifier(r)) {
      const init = this.resolver.local(r, r.text);
      if (init) return /Metadata/.test(init.getText(sf));
      for (let n: ts.Node | undefined = r.parent; n; n = n.parent) {
        const param = t.isFunctionLike(n) ? n.parameters.find((p) => t.isIdentifier(p.name) && p.name.text === r.text) : undefined;
        if (param?.type && /Metadata|CoreApi/.test(param.type.getText(sf))) return /Metadata/.test(param.type.getText(sf));
        if (param) break;
      }
    }
    // a file that only knows the metadata client is talking to the metadata API
    const imports = this.resolver.imports(sf);
    return imports.has('MetadataApiClient') && !imports.has('CoreApiClient');
  }

  /** Functions of a module that hand a parameter on to a record helper or to query/mutation. */
  private wrappers(rel: string): Map<string, Wrapper> {
    let map = this.wrapperCache.get(rel);
    if (map) return map;
    map = new Map();
    this.wrapperCache.set(rel, map);
    const sf = this.ctx.ast(rel);
    if (!sf) return map;
    const t = this.t;
    const inspect = (name: string, fn: ts.FunctionLikeDeclaration) => {
      if (!fn.body || recordVerb(name)) return;
      const params = fn.parameters.map((p) => (t.isIdentifier(p.name) ? p.name.text : ''));
      const paramIndex = (e: ts.Expression | undefined) => {
        const u = e && this.resolver.unwrap(e);
        return u && t.isIdentifier(u) ? params.indexOf(u.text) : -1;
      };
      const record = (index: number, mode: Mode) => {
        const prev = map!.get(name);
        if (prev?.kind === 'record' && prev.index === index) prev.modes.add(mode);
        else if (!prev) map!.set(name, { kind: 'record', index, modes: new Set([mode]) });
      };
      const visit = (node: ts.Node) => {
        if (t.isCallExpression(node)) {
          const genql = this.genqlCallee(node.expression);
          const index = paramIndex(node.arguments[0]);
          const mode = recordVerb(this.lastName(node.expression) ?? '');
          if (index >= 0 && genql && node.arguments.length === 1) map!.set(name, { kind: genql.kind, index });
          else if (index >= 0 && mode) record(index, mode);
          else if (genql && node.arguments[0] && !this.isMetadataClient(sf, genql.receiver)) {
            const named = this.computedObjectParam(genql.kind, node.arguments[0], paramIndex);
            if (named >= 0) record(named, genql.kind === 'query' ? 'read' : 'write');
          }
        }
        t.forEachChild(node, visit);
      };
      visit(fn.body);
    };
    this.ctx.walk(sf, (node) => {
      if (t.isFunctionDeclaration(node) && node.name) inspect(node.name.text, node);
      else if (t.isVariableDeclaration(node) && t.isIdentifier(node.name) && node.initializer) {
        const init = this.resolver.unwrap(node.initializer);
        if (t.isArrowFunction(init) || t.isFunctionExpression(init)) inspect(node.name.text, init);
      }
    });
    return map;
  }

  /**
   * The parameter that names the object in a generic helper: `query({ [plural]: {…} })` or
   * `mutation({ [`update${cap}`]: {…} })` with `cap` built from a parameter. -1 when there is none.
   */
  private computedObjectParam(kind: 'query' | 'mutation', arg: ts.Expression, paramIndex: (e: ts.Expression) => number): number {
    const t = this.t;
    const selection = this.resolver.unwrap(arg);
    if (!t.isObjectLiteralExpression(selection)) return -1;
    for (const p of selection.properties) {
      if (!p.name || !t.isComputedPropertyName(p.name)) continue;
      const key = this.resolver.unwrap(p.name.expression);
      if (kind === 'query') {
        const index = paramIndex(key);
        if (index >= 0) return index;
        continue;
      }
      if (!t.isTemplateExpression(key) || !/^(create|update|delete|destroy|restore|upsert|merge)$/.test(key.head.text)) continue;
      const [span, ...more] = key.templateSpans;
      if (more.length || span.literal.text !== '') continue;
      const direct = paramIndex(span.expression);
      if (direct >= 0) return direct;
      const id = this.resolver.unwrap(span.expression);
      const init = t.isIdentifier(id) ? this.resolver.local(id, id.text) : undefined;
      if (!init) continue;
      const used = new Set<number>();
      const collect = (n: ts.Node) => {
        if (t.isIdentifier(n) && paramIndex(n) >= 0) used.add(paramIndex(n));
        t.forEachChild(n, collect);
      };
      collect(init);
      if (used.size === 1) return used.values().next().value as number;
    }
    return -1;
  }

  private wrapperFor(rel: string, sf: ts.SourceFile, callee: ts.Expression): Wrapper | undefined {
    const c = this.resolver.unwrap(callee);
    if (!this.t.isIdentifier(c)) return undefined;
    const local = this.wrappers(rel).get(c.text);
    if (local) return local;
    const imp = this.resolver.imports(sf).get(c.text);
    const file = imp && this.resolver.module(rel, imp.spec);
    return file ? this.wrappers(file).get(imp!.name) : undefined;
  }

  /** Is `key: {…}` of a query selection a record read? Known objects, or a connection/filter shape. */
  private isRecordQuery(key: string, value: ts.ObjectLiteralExpression): boolean {
    if (/^(__|find[A-Z]|get[A-Z]|current[A-Z]|my[A-Z])/.test(key)) return false;
    if (this.registry.isKnown(key)) return true;
    if (METADATA_NAMES.has(this.registry.singular(key))) return false;
    for (const p of value.properties) {
      if (!p.name) continue;
      const name = this.resolver.propName(p.name);
      if (name === 'edges') return true;
      if (name === '__args' && this.t.isPropertyAssignment(p) && this.t.isObjectLiteralExpression(p.initializer)) {
        if (p.initializer.properties.some((a) => a.name && this.resolver.propName(a.name) === 'filter')) return true;
      }
    }
    return false;
  }

  private mutationObject(key: string): string | undefined {
    const rest = MUTATION.exec(key)?.[2];
    if (!rest) return undefined;
    const name = lowerFirst(rest);
    if (!this.registry.isKnown(name) && METADATA_NAMES.has(this.registry.singular(name))) return undefined;
    return name;
  }

  /** The value the code states for a field: a short literal, or undefined when it depends on the run. */
  private literalText(ref: Ref): string | undefined {
    const t = this.t;
    const text = this.resolver.string(ref);
    if (text !== undefined) return text.length > VALUE_MAX ? `${text.slice(0, VALUE_MAX - 1)}…` : text;
    const e = this.resolver.deref(ref).node;
    if (t.isNumericLiteral(e)) return e.text;
    if (t.isPrefixUnaryExpression(e) && e.operator === t.SyntaxKind.MinusToken && t.isNumericLiteral(e.operand)) return `-${e.operand.text}`;
    if (e.kind === t.SyntaxKind.TrueKeyword) return 'true';
    if (e.kind === t.SyntaxKind.FalseKeyword) return 'false';
    if (e.kind === t.SyntaxKind.NullKeyword) return 'null';
    return undefined;
  }

  /** Fields written by an object literal, or an array of them. A spread of something unknown, or a computed key, makes the list incomplete. */
  private written(ref: Ref, into: Written, depth = 0): void {
    const t = this.t;
    const d = this.resolver.deref(ref);
    const node = d.node;
    if (depth > 4) {
      into.dynamic = true;
      return;
    }
    if (t.isArrayLiteralExpression(node)) {
      for (const el of node.elements) {
        if (t.isSpreadElement(el)) into.dynamic = true;
        else this.written({ ...d, node: el }, into, depth + 1);
      }
      return;
    }
    if (!t.isObjectLiteralExpression(node)) {
      into.dynamic = true;
      return;
    }
    for (const p of node.properties) {
      if (t.isSpreadAssignment(p)) {
        this.written({ ...d, node: p.expression }, into, depth + 1);
        continue;
      }
      const name = t.isComputedPropertyName(p.name) ? this.resolver.string({ ...d, node: p.name.expression }) : this.resolver.propName(p.name);
      if (!name) {
        into.dynamic = true;
        continue;
      }
      const value = t.isPropertyAssignment(p) ? this.literalText({ ...d, node: p.initializer }) : t.isShorthandPropertyAssignment(p) ? this.literalText({ ...d, node: p.name }) : undefined;
      if (!into.fields.has(name)) into.fields.set(name, value);
      else if (into.fields.get(name) !== value) into.fields.set(name, undefined);
    }
  }

  /** Field names a filter object looks at: its top level, and one level inside and / or / not. */
  private filterKeys(ref: Ref | undefined, into: Set<string>, depth = 0): void {
    const obj = ref && depth < 3 ? this.resolver.object(ref) : undefined;
    if (!obj) return;
    for (const p of obj.node.properties) {
      if (this.t.isSpreadAssignment(p)) continue;
      const name = this.resolver.propName(p.name);
      if (!name) continue;
      if (name !== 'and' && name !== 'or' && name !== 'not') {
        into.add(name);
        continue;
      }
      const value = this.resolver.prop(obj, name);
      if (!value) continue;
      for (const el of this.resolver.array(value)) this.filterKeys(el, into, depth + 1);
      this.filterKeys(value, into, depth + 1);
    }
  }

  private queryInfo(rel: string, sf: ts.SourceFile, value: ts.ObjectLiteralExpression, why: string | undefined): AccessInfo {
    const root = this.resolver.object({ rel, sf, node: value })!;
    const fields = new Set<string>();
    const take = (o: ObjectRef) => {
      for (const p of o.node.properties) {
        if (this.t.isSpreadAssignment(p)) continue;
        const name = this.resolver.propName(p.name);
        if (name && !CONNECTION.has(name)) fields.add(name);
      }
    };
    const edges = this.resolver.prop(root, 'edges');
    if (!edges) take(root);
    else {
      const e = this.resolver.object(edges);
      const node = e && this.resolver.prop(e, 'node');
      const selected = node && this.resolver.object(node);
      if (selected) take(selected);
    }
    const where = new Set<string>();
    const args = this.resolver.prop(root, '__args');
    const argsObj = args && this.resolver.object(args);
    this.filterKeys(argsObj ? this.resolver.prop(argsObj, 'filter') : undefined, where);
    return accessInfo('find', { fields, where, why });
  }

  private mutationInfo(rel: string, sf: ts.SourceFile, value: ts.ObjectLiteralExpression, prefix: string | undefined, why: string | undefined): AccessInfo {
    const root = this.resolver.object({ rel, sf, node: value })!;
    const args = this.resolver.prop(root, '__args');
    const argsObj = args && this.resolver.object(args);
    const data = argsObj && this.resolver.prop(argsObj, 'data');
    const into: Written = { fields: new Map(), dynamic: false };
    if (data) this.written(data, into);
    return accessInfo(mutationOp(prefix ?? 'update'), { fields: into.fields.keys(), set: into.fields, dynamic: into.dynamic, why });
  }

  /** Record helper call: `createTwentyRecord('people', { name: 'x' })`, `listTwentyRecords('people', { city: 'y' })`. */
  private recordInfo(rel: string, sf: ts.SourceFile, call: ts.CallExpression, op: AccessOp | undefined, why: string | undefined): AccessInfo {
    const rest = call.arguments.slice(1);
    const data = rest.map((a) => this.resolver.object({ rel, sf, node: a })).find((o): o is ObjectRef => !!o);
    if (op === 'find') {
      const where = new Set<string>();
      if (data) this.filterKeys(data, where);
      return accessInfo(op, { where, why });
    }
    if (op === 'delete') return accessInfo(op, { why });
    const into: Written = { fields: new Map(), dynamic: false };
    if (data) this.written(data, into);
    else if (rest.length) into.dynamic = true;
    return accessInfo(op, { fields: into.fields.keys(), set: into.fields, dynamic: into.dynamic, why });
  }

  private selection(rel: string, sf: ts.SourceFile, kind: 'query' | 'mutation', arg: ts.Expression | undefined, out: Access[]): void {
    const obj = arg && this.resolver.object({ rel, sf, node: arg });
    if (!obj || obj.rel !== rel) return;
    for (const p of obj.node.properties) {
      if (!this.t.isPropertyAssignment(p)) continue;
      const key = this.resolver.propName(p.name);
      const value = this.resolver.unwrap(p.initializer);
      if (!key || !this.t.isObjectLiteralExpression(value)) continue;
      const name = kind === 'mutation' ? this.mutationObject(key) : this.isRecordQuery(key, value) ? key : undefined;
      if (!name) continue;
      const why = purposeOf(this.t, sf, p);
      const detail = kind === 'query' ? this.queryInfo(rel, sf, value, why) : this.mutationInfo(rel, sf, value, MUTATION.exec(key)?.[1], why);
      out.push({ name, mode: kind === 'query' ? 'read' : 'write', site: this.ctx.evidenceAt(sf, p), detail });
    }
  }

  /** Root fields of a GraphQL document, one selection deep. */
  private document(rel: string, sf: ts.SourceFile, node: ts.Node, out: Access[]): void {
    const raw = node.getText(sf);
    const head = /^[`'"]\s*(query|mutation)\b/.exec(raw);
    if (!head) return;
    const kind = head[1] as 'query' | 'mutation';
    const start = node.getStart(sf);
    let braces = 0;
    let parens = 0;
    let i = head[0].length;
    const fields: Array<{ name: string; at: number; body: string }> = [];
    let pending: { name: string; at: number } | undefined;
    while (i < raw.length - 1) {
      const c = raw[i];
      if (c === '$' && raw[i + 1] === '{') {
        // a template substitution is opaque
        let depth = 1;
        for (i += 2; i < raw.length && depth; i++) depth += raw[i] === '{' ? 1 : raw[i] === '}' ? -1 : 0;
        continue;
      }
      if (c === '(') parens++;
      else if (c === ')') parens--;
      else if (parens === 0 && c === '{') {
        if (braces === 1 && pending) {
          fields.push({ ...pending, body: raw.slice(i, i + 200) });
          pending = undefined;
        }
        braces++;
      } else if (parens === 0 && c === '}') braces--;
      else if (parens === 0 && braces === 1) {
        const word = /^[A-Za-z_]\w*/.exec(raw.slice(i))?.[0];
        if (word) {
          pending = { name: word, at: i };
          i += word.length;
          continue;
        }
      }
      i++;
    }
    const why = fields.length ? purposeOf(this.t, sf, node) : undefined;
    for (const f of fields) {
      const record = this.registry.isKnown(f.name) || (/^\{\s*edges\b/.test(f.body) && !METADATA_NAMES.has(this.registry.singular(f.name)));
      const name = kind === 'mutation' ? this.mutationObject(f.name) : record ? f.name : undefined;
      if (!name || /^(find[A-Z]|current[A-Z])/.test(f.name)) continue;
      const line = sf.getLineAndCharacterOfPosition(start + f.at);
      const op = kind === 'query' ? 'find' : mutationOp(MUTATION.exec(f.name)?.[1] ?? 'update');
      out.push({ name, mode: kind === 'query' ? 'read' : 'write', site: this.ctx.evidenceAtLine(rel, line.line + 1, line.character + 1), detail: accessInfo(op, { why }) });
    }
  }

  private staticText(rel: string, sf: ts.SourceFile, expr: ts.Expression): string | undefined {
    const direct = this.ctx.staticString(sf, expr);
    if (direct !== undefined && !/^\*+$/.test(direct)) return direct;
    return this.resolver.string({ rel, sf, node: expr });
  }

  /** HTTP method of a request-like call; undefined when the call is not one. */
  private requestMethod(rel: string, sf: ts.SourceFile, call: ts.CallExpression): string | undefined {
    const name = this.lastName(call.expression) ?? '';
    const verb = VERBS.get(name);
    if (verb) return verb;
    for (const arg of call.arguments) {
      const text = this.t.isStringLiteralLike(arg) ? arg.text : undefined;
      if (text && /^(GET|POST|PUT|PATCH|DELETE)$/.test(text)) return text;
    }
    if (!/fetch|request/i.test(name)) return undefined;
    for (const arg of call.arguments) {
      const options = this.resolver.object({ rel, sf, node: arg });
      const method = options && this.resolver.string(this.resolver.prop(options, 'method'));
      if (method) return method.toUpperCase();
    }
    return /fetch/i.test(name) ? 'GET' : '*';
  }

  private call(rel: string, sf: ts.SourceFile, node: ts.CallExpression, facts: FileFacts): void {
    const t = this.t;
    const name = this.lastName(node.expression) ?? '';
    const genql = this.genqlCallee(node.expression);
    if (genql) {
      if (!this.isMetadataClient(sf, genql.receiver)) this.selection(rel, sf, genql.kind, node.arguments[0], facts.accesses);
      return;
    }
    const record = recordVerb(name);
    const literal = (i: number): string | undefined => {
      const arg = node.arguments[i];
      return arg ? this.staticText(rel, sf, arg) : undefined;
    };
    if (record) {
      const object = literal(0);
      if (object && NAME.test(object)) {
        const detail = this.recordInfo(rel, sf, node, recordOp(name), purposeOf(t, sf, node));
        facts.accesses.push({ name: object, mode: record, site: this.ctx.evidenceAt(sf, node.arguments[0]), detail });
      }
      return;
    }
    const helper = PATH_HELPER.exec(name)?.[1];
    if (helper) {
      const path = urlPath(literal(0) ?? '');
      const segments = path?.split('/').filter(Boolean);
      const object = segments && restObject(segments[0] === 'rest' ? segments.slice(1) : segments);
      if (object) {
        const detail = accessInfo(methodOp(helper.toUpperCase()), { why: purposeOf(t, sf, node) });
        facts.accesses.push({ name: object, mode: helper === 'Get' ? 'read' : 'write', site: this.ctx.evidenceAt(sf, node.arguments[0]), detail });
      }
      return;
    }
    const wrapper = this.wrapperFor(rel, sf, node.expression);
    if (wrapper) {
      if (wrapper.kind !== 'record') this.selection(rel, sf, wrapper.kind, node.arguments[wrapper.index], facts.accesses);
      else {
        const object = literal(wrapper.index);
        if (object && NAME.test(object)) {
          const why = purposeOf(t, sf, node);
          for (const mode of Array.from(wrapper.modes).sort()) {
            const detail = accessInfo(mode === 'read' ? 'find' : undefined, { why });
            facts.accesses.push({ name: object, mode, site: this.ctx.evidenceAt(sf, node.arguments[wrapper.index]), detail });
          }
        }
      }
      return;
    }
    // a function argument means this declares a route, it does not call one
    if (node.arguments.some((a) => t.isArrowFunction(a) || t.isFunctionExpression(a))) return;
    for (const arg of node.arguments.slice(0, 2)) {
      if (t.isObjectLiteralExpression(arg)) continue;
      const path = urlPath(this.staticText(rel, sf, arg) ?? '');
      if (!path) continue;
      const rest = path.startsWith('/rest/');
      if (!rest && !path.startsWith('/s/')) continue;
      const method = this.requestMethod(rel, sf, node);
      if (!method) return;
      const site = this.ctx.evidenceAt(sf, arg);
      if (rest) {
        const object = restObject(path.split('/').filter(Boolean).slice(1));
        if (object) {
          const detail = accessInfo(methodOp(method), { why: purposeOf(t, sf, node) });
          facts.accesses.push({ name: object, mode: method === 'GET' || method === '*' ? 'read' : 'write', site, detail });
        }
      } else facts.routeCalls.push({ path, site, ...(method === '*' ? {} : { method }) });
      return;
    }
  }

  scan(rel: string): FileFacts {
    const facts: FileFacts = { accesses: [], routeCalls: [], envUses: [] };
    const sf = this.ctx.ast(rel);
    if (!sf) return facts;
    const t = this.t;
    this.ctx.walk(sf, (node) => {
      if (t.isCallExpression(node)) this.call(rel, sf, node, facts);
      else if (t.isStringLiteralLike(node) || t.isTemplateExpression(node)) this.document(rel, sf, node, facts.accesses);
      if (t.isPropertyAccessExpression(node) || t.isElementAccessExpression(node)) {
        const env = this.ctx.envVarName(node);
        if (env && TWENTY_ENV.includes(env)) facts.envUses.push({ name: env, site: this.ctx.evidenceAt(sf, node) });
      }
    });
    return facts;
  }
}
