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
import type { Evidence, PackContext } from '../../types.js';
import { METADATA_NAMES, type ObjectRegistry } from './names.js';
import type { Resolver } from './resolve.js';

export type Mode = 'read' | 'write';

export interface Access {
  /** Object name as written (singular or plural). */
  name: string;
  mode: Mode;
  site: Evidence;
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

export function recordVerb(callee: string): Mode | undefined {
  if (/source|remote/i.test(callee) || NOT_A_REQUEST.test(callee)) return undefined;
  const verb = RECORD_HELPER.exec(callee)?.[1]?.toLowerCase();
  if (!verb) return undefined;
  return READ_VERBS.has(verb) ? 'read' : 'write';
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

  private selection(rel: string, sf: ts.SourceFile, kind: 'query' | 'mutation', arg: ts.Expression | undefined, out: Access[]): void {
    const obj = arg && this.resolver.object({ rel, sf, node: arg });
    if (!obj || obj.rel !== rel) return;
    for (const p of obj.node.properties) {
      if (!this.t.isPropertyAssignment(p)) continue;
      const key = this.resolver.propName(p.name);
      const value = this.resolver.unwrap(p.initializer);
      if (!key || !this.t.isObjectLiteralExpression(value)) continue;
      const name = kind === 'mutation' ? this.mutationObject(key) : this.isRecordQuery(key, value) ? key : undefined;
      if (name) out.push({ name, mode: kind === 'query' ? 'read' : 'write', site: this.ctx.evidenceAt(sf, p) });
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
    for (const f of fields) {
      const record = this.registry.isKnown(f.name) || (/^\{\s*edges\b/.test(f.body) && !METADATA_NAMES.has(this.registry.singular(f.name)));
      const name = kind === 'mutation' ? this.mutationObject(f.name) : record ? f.name : undefined;
      if (!name || /^(find[A-Z]|current[A-Z])/.test(f.name)) continue;
      const line = sf.getLineAndCharacterOfPosition(start + f.at);
      out.push({ name, mode: kind === 'query' ? 'read' : 'write', site: this.ctx.evidenceAtLine(rel, line.line + 1, line.character + 1) });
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
      if (object && NAME.test(object)) facts.accesses.push({ name: object, mode: record, site: this.ctx.evidenceAt(sf, node.arguments[0]) });
      return;
    }
    const helper = PATH_HELPER.exec(name)?.[1];
    if (helper) {
      const path = urlPath(literal(0) ?? '');
      const segments = path?.split('/').filter(Boolean);
      const object = segments && restObject(segments[0] === 'rest' ? segments.slice(1) : segments);
      if (object) facts.accesses.push({ name: object, mode: helper === 'Get' ? 'read' : 'write', site: this.ctx.evidenceAt(sf, node.arguments[0]) });
      return;
    }
    const wrapper = this.wrapperFor(rel, sf, node.expression);
    if (wrapper) {
      if (wrapper.kind !== 'record') this.selection(rel, sf, wrapper.kind, node.arguments[wrapper.index], facts.accesses);
      else {
        const object = literal(wrapper.index);
        if (object && NAME.test(object)) {
          for (const mode of Array.from(wrapper.modes).sort()) facts.accesses.push({ name: object, mode, site: this.ctx.evidenceAt(sf, node.arguments[wrapper.index]) });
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
        if (object) facts.accesses.push({ name: object, mode: method === 'GET' || method === '*' ? 'read' : 'write', site });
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
