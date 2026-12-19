/**
 * What lay knows about an Expo app's configuration, read from the text and never run: app.json or
 * app.config.json, app.config.ts|js over it, and the build profiles of eas.json. A value is written
 * in the file, taken from an environment variable, or unknown.
 *
 * Used by built-in packs and by the "expo" library pack, so TypeScript is a type here and comes as
 * ctx.ts.
 */
import type ts from 'typescript';
import type { PackContext, PackageInfo } from '../types.js';

export type ConfigValue =
  | { kind: 'written'; value: string }
  | { kind: 'env'; name: string; fallback?: string }
  | { kind: 'unknown' };

export interface ExpoConfig {
  /** Config files read, root-relative. */
  files: string[];
  name?: ConfigValue;
  slug?: ConfigValue;
  schemes: ConfigValue[];
  bundleIdentifier?: ConfigValue;
  androidPackage?: ConfigValue;
  associatedDomains: ConfigValue[];
  intentHosts: Array<{ host: string; pathPrefix?: string }>;
  /** expoConfig.extra, nested keys joined with ".". */
  extra: Record<string, ConfigValue>;
  /** expo-router settings; `redirects` holds rewrites too. `unreadable`: some may exist that lay cannot see. */
  router: { root?: ConfigValue; redirects: Array<{ source: ConfigValue; destination: ConfigValue }>; unreadable: boolean };
}

export interface EasProfile {
  name: string;
  file: string;
  /** EXPO_PUBLIC_* variables only. */
  env: Record<string, string>;
  channel?: string;
  environment?: string;
}

/** A value of the config as far as it can be told. `open`: there may be more keys or items than listed. */
type Value =
  | { t: 'str'; v: string }
  | { t: 'env'; name: string; fallback?: string }
  | { t: 'obj'; entries: Map<string, Value>; open: boolean }
  | { t: 'arr'; items: Value[]; open: boolean }
  | { t: 'other' }
  | { t: 'unknown' };

const UNKNOWN: Value = { t: 'unknown' };
const MAX_DEPTH = 12;
const CODE_NAMES = ['app.config.ts', 'app.config.js', 'app.config.mts', 'app.config.cts', 'app.config.mjs', 'app.config.cjs'];

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function fromJson(json: unknown, depth = 0): Value {
  if (typeof json === 'string') return { t: 'str', v: json };
  if (depth > MAX_DEPTH) return UNKNOWN;
  if (Array.isArray(json)) return { t: 'arr', items: json.map((v) => fromJson(v, depth + 1)), open: false };
  if (isRecord(json)) return { t: 'obj', entries: new Map(Object.entries(json).map(([k, v]) => [k, fromJson(v, depth + 1)])), open: false };
  return { t: 'other' };
}

/** `value[key]`: undefined when it certainly is not there. */
function get(value: Value | undefined, key: string): Value | undefined {
  if (!value) return undefined;
  if (value.t === 'obj') return value.entries.get(key) ?? (value.open ? UNKNOWN : undefined);
  return value.t === 'unknown' || value.t === 'env' ? UNKNOWN : undefined;
}

/** Expo reads a top "expo" key instead of the whole object. */
const unwrapExpo = (value: Value): Value => {
  const inner = value.t === 'obj' ? value.entries.get('expo') : undefined;
  return inner?.t === 'obj' ? inner : value;
};

const same = (a: Value | undefined, b: Value | undefined): boolean => a === b || (a?.t === 'str' && b?.t === 'str' && a.v === b.v);

/** What holds when it is not known which of the values applies. */
function either(values: Array<Value | undefined>): Value | undefined {
  const [first, ...rest] = values;
  if (rest.every((v) => same(v, first))) return first;
  if (values.every((v) => v === undefined || v.t === 'obj')) {
    const objects = values.map((v) => (v as Extract<Value, { t: 'obj' }> | undefined) ?? { t: 'obj' as const, entries: new Map<string, Value>(), open: false });
    const entries = new Map<string, Value>();
    for (const key of new Set(objects.flatMap((o) => [...o.entries.keys()]))) entries.set(key, either(objects.map((o) => get(o, key))) ?? UNKNOWN);
    return { t: 'obj', entries, open: objects.some((o) => o.open) };
  }
  return UNKNOWN;
}

/** Evaluates the expressions of one config module; `bound` holds the names the config function receives. */
class Module {
  constructor(
    private readonly ctx: PackContext,
    private readonly sf: ts.SourceFile,
    private readonly staticConfig: Value,
  ) {}

  /** The config the default export produces; undefined when the file does not show it. */
  result(): Value | undefined {
    const exported = this.exported();
    if (!exported || this.mutates()) return undefined;
    const value = this.isFunction(exported) ? this.call(exported) : this.eval(exported as ts.Expression, [], new Map(), 0);
    return value && unwrapExpo(value).t === 'obj' ? unwrapExpo(value) : undefined;
  }

  private get ts() {
    return this.ctx.ts;
  }

  private isFunction(node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration {
    return this.ts.isArrowFunction(node) || this.ts.isFunctionExpression(node) || this.ts.isFunctionDeclaration(node);
  }

  private unwrap(node: ts.Expression): ts.Expression {
    const { ts } = this;
    let e = node;
    while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isTypeAssertionExpression(e) || ts.isAwaitExpression(e)) e = e.expression;
    return e;
  }

  /** `export default x`, `export = x`, `module.exports = x` or `exports.default = x`, followed to the value. */
  private exported(): ts.Node | undefined {
    const { ts } = this;
    let found: ts.Node | undefined;
    for (const st of this.sf.statements) {
      if (ts.isExportAssignment(st)) found = st.expression;
      else if (ts.isFunctionDeclaration(st) && ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) found = st;
      else if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        if (['module.exports', 'exports.default'].includes(st.expression.left.getText(this.sf))) found = st.expression.right;
      }
    }
    if (!found || this.isFunction(found)) return found;
    const value = this.unwrap(found as ts.Expression);
    if (this.isFunction(value)) return value;
    if (!ts.isIdentifier(value)) return value;
    const fn = this.sf.statements.find((st): st is ts.FunctionDeclaration => ts.isFunctionDeclaration(st) && st.name?.text === value.text);
    if (fn) return fn;
    const init = this.constant(value.text, []);
    return init && this.isFunction(this.unwrap(init)) ? this.unwrap(init) : value;
  }

  /** `config.x = …` or `delete config.x` anywhere: what the file returns is not what it first says. */
  private mutates(): boolean {
    const { ts } = this;
    let found = false;
    const root = (e: ts.Expression): string | undefined => {
      let at = e;
      while (ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at)) at = at.expression;
      return ts.isIdentifier(at) ? at.text : undefined;
    };
    this.ctx.walk(this.sf, (node) => {
      const target =
        ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
          ? node.left
          : ts.isDeleteExpression(node)
            ? node.expression
            : undefined;
      if (!target || !(ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target))) return;
      const name = root(target);
      if (name !== 'module' && name !== 'exports' && name !== 'process') found = true;
    });
    return found;
  }

  /** The initializer of a `const` of this name in the enclosing blocks or the file. */
  private constant(name: string, blocks: readonly ts.Block[]): ts.Expression | undefined {
    const { ts } = this;
    for (const block of [...blocks, this.sf]) {
      for (const st of block.statements) {
        if (!ts.isVariableStatement(st) || !(st.declarationList.flags & ts.NodeFlags.Const)) continue;
        const decl = st.declarationList.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === name);
        if (decl) return decl.initializer;
      }
    }
    return undefined;
  }

  /** The config function, called with `{ config }`. Several returns are all possible. */
  private call(fn: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration): Value | undefined {
    const { ts } = this;
    const bound = new Map<string, Value>();
    const param = fn.parameters[0]?.name;
    if (param && ts.isIdentifier(param)) bound.set(param.text, { t: 'obj', entries: new Map([['config', this.staticConfig]]), open: true });
    else if (param && ts.isObjectBindingPattern(param)) {
      for (const el of param.elements) {
        if (!ts.isIdentifier(el.name)) continue;
        const from = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text;
        bound.set(el.name.text, from === 'config' ? this.staticConfig : UNKNOWN);
      }
    }
    const body = fn.body;
    if (!body) return undefined;
    if (!ts.isBlock(body)) return this.eval(body, [], bound, 0);
    const returns: Array<{ expr: ts.Expression; blocks: ts.Block[] }> = [];
    const visit = (node: ts.Node, blocks: ts.Block[]): void => {
      if (ts.isFunctionLike(node)) return;
      const inner = ts.isBlock(node) ? [node, ...blocks] : blocks;
      if (ts.isReturnStatement(node) && node.expression) returns.push({ expr: node.expression, blocks: inner });
      ts.forEachChild(node, (child) => visit(child, inner));
    };
    visit(body, []);
    if (!returns.length) return undefined;
    return either(returns.map((r) => this.eval(r.expr, r.blocks, bound, 0)));
  }

  private eval(expr: ts.Expression, blocks: readonly ts.Block[], bound: ReadonlyMap<string, Value>, depth: number): Value | undefined {
    const { ts } = this;
    if (depth > MAX_DEPTH) return UNKNOWN;
    const e = this.unwrap(expr);
    const at = (x: ts.Expression) => this.eval(x, blocks, bound, depth + 1);

    if (ts.isStringLiteralLike(e)) return { t: 'str', v: e.text };
    const env = this.ctx.envVarName(e);
    if (env) return { t: 'env', name: env };
    if (ts.isObjectLiteralExpression(e)) return this.object(e, blocks, bound, depth);
    if (ts.isArrayLiteralExpression(e)) {
      const items: Value[] = [];
      let open = false;
      for (const element of e.elements) {
        if (ts.isSpreadElement(element)) {
          const spread = at(element.expression);
          if (spread?.t === 'arr') {
            items.push(...spread.items);
            open ||= spread.open;
          } else if (spread) open = true;
        } else items.push(at(element) ?? { t: 'other' });
      }
      return { t: 'arr', items, open };
    }
    if (ts.isIdentifier(e)) {
      if (bound.has(e.text)) return bound.get(e.text);
      if (e.text === 'undefined') return undefined;
      const init = this.constant(e.text, blocks);
      return init ? this.eval(init, blocks, bound, depth + 1) : UNKNOWN;
    }
    if (ts.isPropertyAccessExpression(e)) return get(at(e.expression), e.name.text);
    if (ts.isElementAccessExpression(e)) return ts.isStringLiteralLike(e.argumentExpression) ? get(at(e.expression), e.argumentExpression.text) : UNKNOWN;
    if (ts.isTemplateExpression(e)) {
      let out = e.head.text;
      for (const span of e.templateSpans) {
        const value = at(span.expression);
        if (value?.t !== 'str') return UNKNOWN;
        out += value.v + span.literal.text;
      }
      return { t: 'str', v: out };
    }
    if (ts.isConditionalExpression(e)) return either([at(e.whenTrue), at(e.whenFalse)]);
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
        const left = at(e.left);
        if (left === undefined) return at(e.right);
        if (left.t !== 'env') return left;
        const right = at(e.right);
        const fallback = right?.t === 'str' ? right.v : right?.t === 'env' ? right.fallback : left.fallback;
        return fallback === undefined ? left : { ...left, fallback };
      }
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) return either([at(e.right), undefined]);
      if (op === ts.SyntaxKind.PlusToken) {
        const left = at(e.left);
        const right = at(e.right);
        return left?.t === 'str' && right?.t === 'str' ? { t: 'str', v: left.v + right.v } : UNKNOWN;
      }
      return UNKNOWN;
    }
    if (ts.isNumericLiteral(e) || e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword || e.kind === ts.SyntaxKind.NullKeyword) return { t: 'other' };
    return UNKNOWN;
  }

  private object(node: ts.ObjectLiteralExpression, blocks: readonly ts.Block[], bound: ReadonlyMap<string, Value>, depth: number): Value {
    const { ts } = this;
    const entries = new Map<string, Value>();
    let open = false;
    const set = (key: string, value: Value | undefined) => (value ? entries.set(key, value) : entries.delete(key));
    for (const p of node.properties) {
      if (ts.isSpreadAssignment(p)) {
        const spread = this.eval(p.expression, blocks, bound, depth + 1);
        if (spread?.t === 'obj') {
          if (spread.open) for (const key of entries.keys()) if (!spread.entries.has(key)) entries.set(key, UNKNOWN);
          for (const [key, value] of spread.entries) entries.set(key, value);
          open ||= spread.open;
        } else if (spread && spread.t !== 'other') {
          for (const key of entries.keys()) entries.set(key, UNKNOWN);
          open = true;
        }
        continue;
      }
      const name = p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ? p.name.text : undefined;
      if (name === undefined) open = true;
      else if (ts.isPropertyAssignment(p)) set(name, this.eval(p.initializer, blocks, bound, depth + 1));
      else if (ts.isShorthandPropertyAssignment(p)) set(name, this.eval(p.name as ts.Identifier, blocks, bound, depth + 1));
      else set(name, UNKNOWN);
    }
    return { t: 'obj', entries, open };
  }
}

function configValue(value: Value | undefined): ConfigValue | undefined {
  if (!value || value.t === 'other') return undefined;
  if (value.t === 'str') return { kind: 'written', value: value.v };
  if (value.t === 'env') return { kind: 'env', name: value.name, ...(value.fallback !== undefined ? { fallback: value.fallback } : {}) };
  return { kind: 'unknown' };
}

/** A value that may be one string or a list of them. */
function list(value: Value | undefined): ConfigValue[] {
  const items = value?.t === 'arr' ? (value.open ? [...value.items, UNKNOWN] : value.items) : [value];
  return items.map(configValue).filter((v): v is ConfigValue => !!v);
}

const text = (value: Value | undefined): string | undefined => (value?.t === 'str' ? value.v : undefined);

function intentHosts(filters: Value | undefined): ExpoConfig['intentHosts'] {
  const out: ExpoConfig['intentHosts'] = [];
  for (const filter of filters?.t === 'arr' ? filters.items : []) {
    const data = get(filter, 'data');
    for (const entry of data?.t === 'arr' ? data.items : [data]) {
      const host = text(get(entry, 'host'));
      if (!host || !/^https?$/.test(text(get(entry, 'scheme')) ?? '')) continue;
      const pathPrefix = text(get(entry, 'pathPrefix'));
      out.push(pathPrefix ? { host, pathPrefix } : { host });
    }
  }
  return out;
}

function flatten(value: Value | undefined, prefix: string, out: Record<string, ConfigValue>, depth: number): void {
  if (value?.t !== 'obj' || depth > 4) return;
  for (const [key, entry] of value.entries) {
    const name = prefix + key;
    if (entry.t === 'obj') flatten(entry, `${name}.`, out, depth + 1);
    else if (entry.t !== 'arr') {
      const v = configValue(entry);
      if (v) out[name] = v;
    }
  }
}

function router(root: Value): ExpoConfig['router'] {
  const out: ExpoConfig['router'] = { redirects: [], unreadable: false };
  let at = configValue(get(get(get(root, 'extra'), 'router'), 'root'));
  const plugins = get(root, 'plugins');
  if (plugins && plugins.t !== 'arr') out.unreadable = true;
  if (plugins?.t === 'arr') {
    if (plugins.open) out.unreadable = true;
    for (const plugin of plugins.items) {
      if (plugin.t !== 'arr' || text(plugin.items[0]) !== 'expo-router') continue;
      const options = plugin.items[1];
      if (!options || options.t === 'other') continue;
      if (options.t !== 'obj' || options.open) out.unreadable = true;
      at = configValue(get(options, 'root')) ?? at;
      for (const key of ['redirects', 'rewrites']) {
        const entries = get(options, key);
        if (!entries || entries.t === 'other') continue;
        if (entries.t !== 'arr' || entries.open) out.unreadable = true;
        for (const entry of entries.t === 'arr' ? entries.items : []) {
          const source = configValue(get(entry, 'source'));
          if (!source) out.unreadable = true;
          else out.redirects.push({ source, destination: configValue(get(entry, 'destination')) ?? { kind: 'unknown' } });
        }
      }
    }
  }
  if (at) out.root = at;
  return out;
}

function fields(root: Value, files: string[]): ExpoConfig {
  const ios = get(root, 'ios');
  const android = get(root, 'android');
  const extra: Record<string, ConfigValue> = {};
  flatten(get(root, 'extra'), '', extra, 0);
  const out: ExpoConfig = {
    files,
    schemes: list(get(root, 'scheme')),
    associatedDomains: list(get(ios, 'associatedDomains')),
    intentHosts: intentHosts(get(android, 'intentFilters')),
    extra,
    router: router(root),
  };
  for (const [key, value] of [
    ['name', get(root, 'name')],
    ['slug', get(root, 'slug')],
    ['bundleIdentifier', get(ios, 'bundleIdentifier')],
    ['androidPackage', get(android, 'package')],
  ] as const) {
    const v = configValue(value);
    if (v) out[key] = v;
  }
  return out;
}

const under = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);

const configs = new WeakMap<PackContext, Map<string, ExpoConfig>>();

/** The configuration of the app in package folder `dir`. */
export function readExpoConfig(ctx: PackContext, dir: string): ExpoConfig {
  let cached = configs.get(ctx);
  if (!cached) configs.set(ctx, (cached = new Map()));
  let config = cached.get(dir);
  if (!config) cached.set(dir, (config = readConfig(ctx, dir)));
  return config;
}

function readConfig(ctx: PackContext, dir: string): ExpoConfig {
  const files: string[] = [];
  let staticConfig: Value = { t: 'obj', entries: new Map(), open: false };
  for (const name of ['app.config.json', 'app.json']) {
    const json = ctx.readJson<unknown>(under(dir, name));
    if (json === undefined) continue;
    files.push(under(dir, name));
    staticConfig = unwrapExpo(fromJson(json));
    break;
  }
  const code = CODE_NAMES.map((name) => under(dir, name)).find((file) => ctx.readText(file) !== undefined);
  if (!code) return fields(staticConfig, files);
  files.push(code);
  const sf = ctx.ast(code);
  const result = sf ? new Module(ctx, sf, staticConfig).result() : undefined;
  if (result) return fields(result, files);

  // the code file does not show its result: keep what names the app and its routes, and nothing else
  const known = fields(staticConfig, files);
  return {
    files,
    ...(known.name ? { name: known.name } : {}),
    schemes: [],
    associatedDomains: [],
    intentHosts: [],
    extra: {},
    router: { ...(known.router.root ? { root: known.router.root } : {}), redirects: known.router.redirects, unreadable: true },
  };
}

/** The build profiles of eas.json, each with what it `extends` merged in. */
export function readEasProfiles(ctx: PackContext, dir: string): EasProfile[] {
  const file = under(dir, 'eas.json');
  const build = ctx.readJson<{ build?: unknown }>(file)?.build;
  if (!isRecord(build)) return [];
  const profile = (name: string, seen: Set<string>): Omit<EasProfile, 'name' | 'file'> => {
    const own = build[name];
    if (!isRecord(own) || seen.has(name)) return { env: {} };
    seen.add(name);
    const base = typeof own.extends === 'string' ? profile(own.extends, seen) : { env: {} };
    const env: Record<string, string> = { ...base.env };
    for (const [key, value] of Object.entries(isRecord(own.env) ? own.env : {})) {
      if (key.startsWith('EXPO_PUBLIC_') && typeof value === 'string') env[key] = value;
    }
    return {
      ...base,
      env,
      ...(typeof own.channel === 'string' ? { channel: own.channel } : {}),
      ...(typeof own.environment === 'string' ? { environment: own.environment } : {}),
    };
  };
  return Object.keys(build).map((name) => ({ name, file, ...profile(name, new Set()) }));
}

/** An app that runs on a phone: it depends on expo or react-native itself, and is not a Next.js app. */
export function isPhoneApp(pkg: PackageInfo | undefined): boolean {
  if (!pkg) return false;
  const names = ['dependencies', 'devDependencies'].flatMap((field) => {
    const deps = pkg.json[field];
    return isRecord(deps) ? Object.keys(deps) : [];
  });
  return (names.includes('expo') || names.includes('react-native')) && !names.includes('next');
}
