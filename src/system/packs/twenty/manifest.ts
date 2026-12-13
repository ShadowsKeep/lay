/**
 * The SDK declarations of an app, from every SDK generation:
 *  - `export const config: ApplicationConfig | ServerlessFunctionConfig | FunctionConfig = {...}`
 *    and `@Object` / `@Field` classes (0.0 - 0.2);
 *  - `defineApp`, `defineFunction({ triggers })`, `defineObject`, `extendObject` (0.3);
 *  - `defineApplication`, `defineLogicFunction`, `defineField`, `defineFrontComponent` (2.x).
 * Only names imported from "twenty-sdk[/...]" count, so other `define*` helpers never match.
 */
import type ts from 'typescript';
import type { Evidence, PackContext } from '../../types.js';
import type { ObjectRef, Ref, Resolver } from './resolve.js';

export const SDK_IMPORT = /^twenty-sdk(\/.*)?$/;

export type TriggerType = 'route' | 'cron' | 'databaseEvent' | 'postInstall' | 'preInstall' | 'tool' | 'workflowAction' | 'serverRoute';

export interface Trigger {
  type: TriggerType;
  site: Evidence;
  /** route */
  method?: string;
  path?: string;
  auth?: boolean;
  headers?: Array<{ name: string; site: Evidence }>;
  /** cron */
  pattern?: string;
  /** databaseEvent */
  event?: string;
  updatedFields?: string[];
}

export interface AppDef {
  rel: string;
  site: Evidence;
  displayName?: string;
  universalIdentifier?: string;
  variables: string[];
}

export interface FunctionDef {
  rel: string;
  site: Evidence;
  name: string;
  universalIdentifier?: string;
  timeoutSeconds?: number;
  triggers: Trigger[];
  /** Module the handler is imported from, when it is not declared next to the definition. */
  handlerRel?: string;
}

export interface ObjectDef {
  rel: string;
  site: Evidence;
  nameSingular: string;
  namePlural?: string;
  universalIdentifier?: string;
  label?: string;
}

export interface TargetRef {
  standard?: string;
  name?: string;
  universalIdentifier?: string;
}

export interface ExtensionDef {
  rel: string;
  site: Evidence;
  target: TargetRef;
  fields: string[];
}

export interface ComponentDef {
  rel: string;
  site: Evidence;
  name: string;
  universalIdentifier?: string;
  /** File holding the component itself. */
  sourceRel: string;
}

export interface CommandDef {
  rel: string;
  label: string;
  frontComponentUniversalIdentifier?: string;
}

export interface Definitions {
  apps: AppDef[];
  functions: FunctionDef[];
  objects: ObjectDef[];
  extensions: ExtensionDef[];
  components: ComponentDef[];
  commands: CommandDef[];
}

export const emptyDefinitions = (): Definitions => ({ apps: [], functions: [], objects: [], extensions: [], components: [], commands: [] });

const APP_CALLS = new Set(['defineApp', 'defineApplication']);
const FUNCTION_CALLS = new Set(['defineFunction', 'defineLogicFunction', 'defineServerlessFunction']);
const INSTALL_CALLS: Readonly<Record<string, TriggerType>> = {
  definePostInstallLogicFunction: 'postInstall',
  definePreInstallLogicFunction: 'preInstall',
  definePostInstallFunction: 'postInstall',
  definePreInstallFunction: 'preInstall',
};
const CONFIG_TYPES: Readonly<Record<string, 'app' | 'function'>> = {
  ApplicationConfig: 'app',
  FunctionConfig: 'function',
  ServerlessFunctionConfig: 'function',
};
const SETTINGS: ReadonlyArray<readonly [string, TriggerType]> = [
  ['httpRouteTriggerSettings', 'route'],
  ['cronTriggerSettings', 'cron'],
  ['databaseEventTriggerSettings', 'databaseEvent'],
  ['toolTriggerSettings', 'tool'],
  ['workflowActionTriggerSettings', 'workflowAction'],
  ['serverRouteTriggerSettings', 'serverRoute'],
];
const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const STANDARD_TABLE = /^STANDARD_OBJECTS?(_UNIVERSAL_IDENTIFIERS|_IDS|_ID)?$/;

/** "src/functions/sync.function.ts" -> "sync" */
const stem = (rel: string): string =>
  rel
    .slice(rel.lastIndexOf('/') + 1)
    .replace(/\.[cm]?[jt]sx?$/, '')
    .replace(/\.(function|logic-function|front-component|object)$/, '');

class Reader {
  private readonly t: typeof ts;

  constructor(
    private readonly ctx: PackContext,
    private readonly resolver: Resolver,
    private readonly rel: string,
    private readonly sf: ts.SourceFile,
    private readonly out: Definitions,
  ) {
    this.t = ctx.ts;
  }

  private at(node: ts.Node): Evidence {
    return this.ctx.evidenceAt(this.sf, node);
  }

  /** Evidence at `obj.key` when it is written in this file, else at the fallback. */
  private propSite(obj: ObjectRef, key: string, fallback: Evidence): Evidence {
    if (obj.rel !== this.rel) return fallback;
    const hit = obj.node.properties.find((p) => p.name && this.resolver.propName(p.name) === key);
    return hit ? this.at(hit) : fallback;
  }

  private str(obj: ObjectRef, key: string): string | undefined {
    return this.resolver.string(this.resolver.prop(obj, key));
  }

  private method(ref: Ref | undefined): string {
    if (!ref) return '*';
    const text = this.resolver.string(ref);
    const node = this.resolver.unwrap(ref.node);
    const value = (text ?? (this.t.isPropertyAccessExpression(node) ? node.name.text : '')).toUpperCase();
    return HTTP_METHODS.has(value) ? value : '*';
  }

  private trigger(type: TriggerType, settings: ObjectRef | undefined, site: Evidence): Trigger {
    const out: Trigger = { type, site };
    if (!settings) return out;
    if (type === 'route') {
      out.site = this.propSite(settings, 'path', site);
      out.path = this.str(settings, 'path');
      out.method = this.method(this.resolver.prop(settings, 'httpMethod'));
      out.auth = this.resolver.boolean(this.resolver.prop(settings, 'isAuthRequired'));
      out.headers = this.resolver.array(this.resolver.prop(settings, 'forwardedRequestHeaders')).flatMap((r) => {
        const name = this.resolver.string(r);
        return name === undefined ? [] : [{ name, site: r.rel === this.rel && r.node.pos >= 0 ? this.at(r.node) : out.site }];
      });
    } else if (type === 'cron') {
      out.site = this.propSite(settings, 'pattern', site);
      out.pattern = this.str(settings, 'pattern') ?? this.str(settings, 'schedule');
    } else if (type === 'databaseEvent') {
      out.site = this.propSite(settings, 'eventName', site);
      out.event = this.str(settings, 'eventName');
      const fields = this.resolver.strings(this.resolver.prop(settings, 'updatedFields'));
      if (fields.length) out.updatedFields = fields;
    }
    return out;
  }

  private triggers(config: ObjectRef, site: Evidence): Trigger[] {
    const out: Trigger[] = [];
    for (const [key, type] of SETTINGS) {
      const value = this.resolver.prop(config, key);
      if (!value) continue;
      out.push(this.trigger(type, this.resolver.object(value), this.propSite(config, key, site)));
    }
    for (const item of this.resolver.array(this.resolver.prop(config, 'triggers'))) {
      const obj = this.resolver.object(item);
      const type = obj && this.str(obj, 'type');
      if (type !== 'route' && type !== 'cron' && type !== 'databaseEvent') continue;
      out.push(this.trigger(type, obj, obj!.rel === this.rel && obj!.node.pos >= 0 ? this.at(obj!.node) : site));
    }
    if (this.resolver.boolean(this.resolver.prop(config, 'isTool'))) out.push({ type: 'tool', site: this.propSite(config, 'isTool', site) });
    return out;
  }

  /** Module of the handler: `handler`, or the identifier inside `handler: wrap('x', handler)`. */
  private handlerModule(config: ObjectRef): string | undefined {
    const value = this.resolver.prop(config, 'handler');
    if (!value || value.rel !== this.rel) return undefined;
    const node = this.resolver.unwrap(value.node);
    const candidates: ts.Expression[] = this.t.isCallExpression(node) ? Array.from(node.arguments) : [node];
    for (const c of candidates) {
      if (!this.t.isIdentifier(c)) continue;
      const imp = this.resolver.imports(this.sf).get(c.text);
      const file = imp && this.resolver.module(this.rel, imp.spec);
      if (file) return file;
    }
    return undefined;
  }

  private fn(config: ObjectRef, site: Evidence, install?: TriggerType): void {
    const triggers = this.triggers(config, site);
    if (install) triggers.push({ type: install, site });
    const def: FunctionDef = { rel: this.rel, site, name: this.str(config, 'name') || stem(this.rel), triggers };
    const uid = this.str(config, 'universalIdentifier');
    if (uid) def.universalIdentifier = uid;
    const timeout = this.resolver.number(this.resolver.prop(config, 'timeoutSeconds'));
    if (timeout !== undefined) def.timeoutSeconds = timeout;
    const handlerRel = this.handlerModule(config);
    if (handlerRel) def.handlerRel = handlerRel;
    this.out.functions.push(def);
  }

  private app(config: ObjectRef, site: Evidence): void {
    const def: AppDef = { rel: this.rel, site, variables: [] };
    const name = this.str(config, 'displayName') ?? this.str(config, 'name');
    if (name) def.displayName = name;
    const uid = this.str(config, 'universalIdentifier');
    if (uid) def.universalIdentifier = uid;
    const value = this.resolver.prop(config, 'applicationVariables');
    const vars = value && this.resolver.object(value);
    if (vars) def.variables = vars.node.properties.flatMap((p) => (p.name ? [this.resolver.propName(p.name) ?? ''] : [])).filter(Boolean).sort();
    this.out.apps.push(def);
  }

  private object(config: ObjectRef, site: Evidence): void {
    const nameSingular = this.str(config, 'nameSingular');
    if (!nameSingular) return;
    const def: ObjectDef = { rel: this.rel, site, nameSingular };
    const plural = this.str(config, 'namePlural');
    if (plural) def.namePlural = plural;
    const uid = this.str(config, 'universalIdentifier');
    if (uid) def.universalIdentifier = uid;
    const label = this.str(config, 'labelSingular');
    if (label) def.label = label;
    this.out.objects.push(def);
  }

  /** What an extension points at: a standard object table entry, or a universalIdentifier. */
  private target(ref: Ref | undefined): TargetRef | undefined {
    let cur = ref;
    for (let i = 0; cur && i < 8; i++) {
      const node = this.resolver.unwrap(cur.node);
      const chain: string[] = [];
      let base: ts.Expression = node;
      while (this.t.isPropertyAccessExpression(base)) {
        chain.unshift(base.name.text);
        base = this.resolver.unwrap(base.expression);
      }
      if (this.t.isIdentifier(base) && chain.length && STANDARD_TABLE.test(base.text)) return { standard: chain[0] };
      if (!this.t.isIdentifier(node)) break;
      // follow one alias at a time, so a standard-object expression is still visible as such
      const init = this.resolver.local(node, node.text);
      const imp = this.resolver.imports(cur.sf).get(node.text);
      const file = !init && imp ? this.resolver.module(cur.rel, imp.spec) : undefined;
      cur = init ? { ...cur, node: init } : file ? this.resolver.exported(file, imp!.name) : undefined;
    }
    const uid = this.resolver.string(ref);
    return uid ? { universalIdentifier: uid } : undefined;
  }

  private fieldNames(config: ObjectRef): string[] {
    return this.resolver.array(this.resolver.prop(config, 'fields')).flatMap((f) => {
      const obj = this.resolver.object(f);
      const name = obj && this.str(obj, 'name');
      return name ? [name] : [];
    });
  }

  private extension(config: ObjectRef, site: Evidence): void {
    const targetObject = this.resolver.prop(config, 'targetObject');
    const obj = targetObject && this.resolver.object(targetObject);
    if (!obj) return;
    const name = this.str(obj, 'nameSingular');
    const target = name ? { name } : this.target(this.resolver.prop(obj, 'universalIdentifier'));
    if (target) this.out.extensions.push({ rel: this.rel, site, target, fields: this.fieldNames(config) });
  }

  private field(config: ObjectRef, site: Evidence): void {
    const target = this.target(this.resolver.prop(config, 'objectUniversalIdentifier'));
    const name = this.str(config, 'name');
    if (target) this.out.extensions.push({ rel: this.rel, site, target, fields: name ? [name] : [] });
  }

  private component(config: ObjectRef, site: Evidence): void {
    const def: ComponentDef = { rel: this.rel, site, name: this.str(config, 'name') || stem(this.rel), sourceRel: this.rel };
    const uid = this.str(config, 'universalIdentifier');
    if (uid) def.universalIdentifier = uid;
    const component = this.resolver.prop(config, 'component');
    const node = component && this.resolver.unwrap(component.node);
    if (component?.rel === this.rel && node && this.t.isIdentifier(node)) {
      const imp = this.resolver.imports(this.sf).get(node.text);
      const file = imp && this.resolver.module(this.rel, imp.spec);
      if (file) def.sourceRel = file;
    }
    this.out.components.push(def);
  }

  private command(config: ObjectRef): void {
    const label = this.str(config, 'label');
    if (!label) return;
    const def: CommandDef = { rel: this.rel, label };
    const uid = this.str(config, 'frontComponentUniversalIdentifier');
    if (uid) def.frontComponentUniversalIdentifier = uid;
    this.out.commands.push(def);
  }

  private call(name: string, node: ts.CallExpression): void {
    const arg = node.arguments[0];
    const config = arg && this.resolver.object({ rel: this.rel, sf: this.sf, node: arg });
    if (!config) return;
    const site = this.at(node);
    if (APP_CALLS.has(name)) this.app(config, site);
    else if (FUNCTION_CALLS.has(name)) this.fn(config, site);
    else if (INSTALL_CALLS[name]) this.fn(config, site, INSTALL_CALLS[name]);
    else if (name === 'defineObject') this.object(config, site);
    else if (name === 'extendObject') this.extension(config, site);
    else if (name === 'defineField') this.field(config, site);
    else if (name === 'defineFrontComponent') this.component(config, site);
    else if (name === 'defineCommandMenuItem') this.command(config);
  }

  /** `@Object({...}) class X { @Field(...) name: string }` */
  private decorated(node: ts.ClassDeclaration, sdkName: (e: ts.Expression) => string | undefined): void {
    for (const dec of this.t.getDecorators(node) ?? []) {
      const call = dec.expression;
      if (!this.t.isCallExpression(call) || sdkName(call.expression) !== 'Object') continue;
      const arg = call.arguments[0];
      const config = arg && this.resolver.object({ rel: this.rel, sf: this.sf, node: arg });
      if (config) this.object(config, this.at(dec));
    }
  }

  read(): void {
    const imports = this.resolver.imports(this.sf);
    const sdk = new Map<string, string>();
    for (const [local, imp] of imports) if (SDK_IMPORT.test(imp.spec)) sdk.set(local, imp.name);
    if (!sdk.size) return;
    const sdkName = (callee: ts.Expression): string | undefined => {
      const c = this.resolver.unwrap(callee);
      if (this.t.isIdentifier(c)) {
        const name = sdk.get(c.text);
        return name === '*' ? undefined : name;
      }
      if (this.t.isPropertyAccessExpression(c) && this.t.isIdentifier(c.expression) && sdk.get(c.expression.text) === '*') return c.name.text;
      return undefined;
    };
    this.ctx.walk(this.sf, (node) => {
      if (this.t.isCallExpression(node)) {
        const name = sdkName(node.expression);
        if (name) this.call(name, node);
      } else if (this.t.isClassDeclaration(node)) this.decorated(node, sdkName);
      else if (this.t.isVariableDeclaration(node) && node.type && this.t.isTypeReferenceNode(node.type) && node.initializer && this.t.isIdentifier(node.type.typeName)) {
        const kind = CONFIG_TYPES[sdk.get(node.type.typeName.text) ?? ''];
        const config = kind && this.resolver.object({ rel: this.rel, sf: this.sf, node: node.initializer });
        if (!config) return;
        if (kind === 'app') this.app(config, this.at(node));
        else this.fn(config, this.at(node));
      }
    });
  }
}

export function readDefinitions(ctx: PackContext, resolver: Resolver, rel: string, out: Definitions): void {
  const sf = ctx.ast(rel);
  if (sf) new Reader(ctx, resolver, rel, sf, out).read();
}
