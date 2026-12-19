/**
 * The HTTP routes of one app, read from the files that declare them: bootstrap/app.php, the service
 * providers and the route files they load. A path or name the code builds at run time is not guessed.
 */
import type { Evidence } from '../../src/model/types.js';
import type { App, PhpClass, PhpFile, Project } from './project.js';
import { singular } from './models.js';
import { type Node, type Step, arg, argsOf, arrayOf, chainOf, classRef, field, isCall, joinPath, kids, lower, stringOf, stringsOf, variableName } from './php.js';

export type Action =
  | { type: 'controller'; cls: string; method: string }
  | { type: 'closure'; node: Node; file: PhpFile }
  | { type: 'view' | 'inertia'; name: string }
  | { type: 'none' };

export interface Route {
  methods: string[];
  path: string;
  name?: string;
  middleware: string[];
  domain?: string;
  site: Evidence;
  file: PhpFile;
  action: Action;
}

export interface Routes {
  routes: Route[];
  /** Name prefixes under which names are built at run time: "" means any name could exist. */
  unsure: Set<string>;
  /** Auth::routes() registers the login set. */
  auth: boolean;
}

interface Group {
  prefix: string;
  name: string;
  middleware: string[];
  controller?: string;
  namespace?: string;
  domain?: string;
}

const EMPTY: Group = { prefix: '', name: '', middleware: [] };
const VERBS: Record<string, string[]> = { get: ['GET'], post: ['POST'], put: ['PUT'], patch: ['PATCH'], delete: ['DELETE'], options: ['OPTIONS'], any: ['*'] };
const RESOURCE_ACTIONS: Array<[action: string, methods: string[], suffix: string, onMember: boolean]> = [
  ['index', ['GET'], '', false],
  ['create', ['GET'], 'create', false],
  ['store', ['POST'], '', false],
  ['show', ['GET'], '', true],
  ['edit', ['GET'], 'edit', true],
  ['update', ['PUT', 'PATCH'], '', true],
  ['destroy', ['DELETE'], '', true],
];

const uriPath = (...parts: string[]): string => `/${parts.map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/')}`;

export class RouteReader {
  readonly out: Routes = { routes: [], unsure: new Set(), auth: false };
  private readonly loaded = new Set<string>();
  private depth = 0;

  constructor(
    private readonly project: Project,
    private readonly app: App,
  ) {}

  read(): Routes {
    this.fromBootstrap();
    this.fromProviders();
    // an app that says nothing about these two still has them loaded by the framework
    const web = this.project.file(this.project.inApp(this.app, 'routes/web.php'));
    const api = this.project.file(this.project.inApp(this.app, 'routes/api.php'));
    if (web && !this.loaded.has(web.rel)) this.load(web, { ...EMPTY, middleware: ['web'] });
    if (api && !this.loaded.has(api.rel)) this.load(api, { ...EMPTY, prefix: 'api', middleware: ['api'] });
    return this.out;
  }

  private fromBootstrap(): void {
    const file = this.project.file(this.project.inApp(this.app, 'bootstrap/app.php'));
    if (!file) return;
    for (const call of file.root.descendantsOfType('member_call_expression')) {
      if (field(call, 'name')?.text !== 'withRouting') continue;
      const files = (name: string): string[] => {
        const value = arg(call, -1, name);
        const list = value?.type === 'array_creation_expression' ? arrayOf(value).map((e) => e.value) : value ? [value] : [];
        return list.flatMap((n) => this.project.pathOf(n, file) ?? []);
      };
      const prefix = stringOf(arg(call, -1, 'apiPrefix')) ?? 'api';
      for (const rel of files('web')) this.loadPath(rel, { ...EMPTY, middleware: ['web'] });
      for (const rel of files('api')) this.loadPath(rel, { ...EMPTY, prefix, middleware: ['api'] });
      for (const name of ['then', 'using']) {
        const closure = arg(call, -1, name);
        if (closure && field(closure, 'body')) this.statements(field(closure, 'body')!, file, EMPTY);
      }
    }
  }

  private fromProviders(): void {
    for (const cls of this.project.all(this.app)) {
      if (!this.project.ancestors(cls).some((a) => a.endsWith('ServiceProvider'))) continue;
      for (const method of cls.methods.values()) {
        const body = field(method, 'body');
        if (body) this.statements(body, cls.file, EMPTY);
      }
    }
  }

  private loadPath(rel: string | undefined, group: Group): void {
    const file = this.project.file(rel);
    if (file) this.load(file, group);
    else if (rel) this.out.unsure.add(group.name);
  }

  private load(file: PhpFile, group: Group): void {
    if (this.depth > 10) return;
    this.loaded.add(file.rel);
    this.depth++;
    this.statements(file.root, file, group);
    this.depth--;
  }

  private statements(block: Node, file: PhpFile, group: Group): void {
    // an arrow function's body is one expression
    if (block.type !== 'compound_statement' && block.type !== 'program') return this.expression(block, file, group);
    for (const statement of kids(block)) this.statement(statement, file, group);
  }

  private statement(statement: Node, file: PhpFile, group: Group): void {
    switch (statement.type) {
      case 'expression_statement':
      case 'return_statement': {
        const expression = kids(statement)[0];
        if (expression) this.expression(expression, file, group);
        return;
      }
      case 'foreach_statement':
        return this.loop(statement, file, group);
      case 'if_statement':
      case 'else_clause':
      case 'else_if_clause':
      case 'compound_statement':
      case 'try_statement':
      case 'colon_block':
        for (const c of kids(statement)) if (c.type !== 'parenthesized_expression') this.statement(c, file, group);
        return;
    }
  }

  /** `foreach (glob(__DIR__.'/api/*.php') as $file) { require $file; }`. */
  private loop(statement: Node, file: PhpFile, group: Group): void {
    const [source] = kids(statement);
    const body = field(statement, 'body') ?? kids(statement)[kids(statement).length - 1];
    if (!source || !body) return;
    // also written "glob(..) ?: []", "array_merge(glob(..), ..)" and the like
    const isGlob = (n: Node) => field(n, 'function')?.text.replace(/^\\/, '') === 'glob';
    const globs = [source, ...source.descendantsOfType('function_call_expression')].filter(isGlob);
    if (globs.length === 1) {
      const pattern = this.project.pathOf(arg(globs[0]!, 0), file);
      if (!pattern) return void this.out.unsure.add('');
      for (const rel of this.project.ctx.glob(pattern)) this.loadPath(rel, group);
      return;
    }
    // routes made from a list, or files from one lay cannot read: their names are not knowable here
    if (/\bRoute::|\$router->|\b(require|include)(_once)?\b/.test(body.text)) this.out.unsure.add(group.name);
  }

  private expression(expression: Node, file: PhpFile, group: Group): void {
    if (/^(require|include)(_once)?_expression$/.test(expression.type)) {
      const target = kids(expression)[0];
      // `require $file` inside a glob loop is the loop's to handle
      if (target && target.type !== 'variable_name') this.loadPath(this.project.pathOf(target, file), group);
      return;
    }
    if (!isCall(expression)) return;
    const chain = chainOf(expression);
    if (chain.kind === 'static') {
      const scope = this.project.resolve(chain.base.text, file);
      if (scope === 'Route' || scope === 'Illuminate\\Support\\Facades\\Route' || chain.base.text === 'Route') return this.route(chain.steps, file, group);
      if (chain.base.text === 'Auth' && chain.steps[0]?.name === 'routes') this.out.auth = true;
      // Volt::route() is the Volt way to write Route::livewire()
      if (/(^|\\)Volt$/.test(scope) && chain.steps[0]?.name === 'route') return this.route([{ ...chain.steps[0], name: 'livewire' }, ...chain.steps.slice(1)], file, group);
      // anything else that names a route: it exists, though not where lay can read it
      for (const step of chain.steps) {
        const name = lower(step.name) === 'name' ? stringOf(arg(step.node, 0)) : undefined;
        if (name) this.out.unsure.add(group.name + name);
      }
      return;
    }
    if (chain.kind === 'value') {
      const base = variableName(chain.base);
      if (base === 'router') return this.route(chain.steps, file, group);
      // $this->loadRoutesFrom(..), $this->routes(function () { .. }), $this->app->booted(..)
      for (const step of chain.steps) {
        if (step.name === 'loadRoutesFrom') this.loadPath(this.project.pathOf(arg(step.node, 0), file), group);
        for (const a of argsOf(step.node)) {
          if (a.value.type === 'anonymous_function' || a.value.type === 'arrow_function') this.statements(field(a.value, 'body')!, file, group);
        }
      }
    }
  }

  // ---- one Route:: chain ----------------------------------------------------------------------

  private route(steps: Step[], file: PhpFile, outer: Group): void {
    let group = outer;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      const method = lower(step.name);
      const rest = steps.slice(i + 1);
      const first = arg(step.node, 0);
      if (Object.hasOwn(VERBS, method)) return this.verb(VERBS[method]!, arg(step.node, 0, 'uri'), arg(step.node, 1, 'action'), step, rest, file, group);
      switch (method) {
        case 'group': {
          const [a, b] = argsOf(step.node).map((x) => x.value);
          const inner = a?.type === 'array_creation_expression' && b ? this.attributes(group, a, file) : group;
          const body = b ?? a;
          if (!body) return;
          if (body.type === 'anonymous_function' || body.type === 'arrow_function') return this.statements(field(body, 'body')!, file, inner);
          return this.loadPath(this.project.pathOf(body, file), inner);
        }
        case 'match':
          return this.verb(stringsOf(first).map((m) => m.toUpperCase()), arg(step.node, 1), arg(step.node, 2), step, rest, file, group);
        case 'resource':
        case 'apiresource':
          return this.resource(stringOf(first), arg(step.node, 1), method === 'apiresource', step, rest, file, group);
        case 'resources':
        case 'apiresources':
          for (const entry of arrayOf(first)) this.resource(stringOf(entry.key), entry.value, method === 'apiresources', step, rest, file, group);
          return;
        case 'singleton':
        case 'apisingleton':
          return this.singleton(stringOf(first), arg(step.node, 1), method === 'apisingleton', step, rest, file, group);
        case 'view':
          return this.verb(['GET'], first, undefined, step, rest, file, group, this.named('view', arg(step.node, 1)));
        case 'inertia':
          return this.verb(['GET'], first, undefined, step, rest, file, group, this.named('inertia', arg(step.node, 1)));
        case 'redirect':
        case 'permanentredirect':
          return this.verb(['GET'], first, undefined, step, rest, file, group);
        case 'livewire':
          return this.verb(['GET'], first, undefined, step, rest, file, group);
        case 'fallback':
          return;
        case 'prefix':
          group = { ...group, prefix: uriPath(group.prefix, stringOf(first) ?? '*') };
          break;
        case 'name':
        case 'as':
          group = this.withName(group, first);
          break;
        case 'middleware':
          group = { ...group, middleware: [...group.middleware, ...this.middlewareOf(step.node, file)] };
          break;
        case 'can':
          group = { ...group, middleware: [...group.middleware, `can:${stringOf(first) ?? '*'}`] };
          break;
        case 'controller': {
          const written = classRef(first);
          group = { ...group, controller: written ? this.project.resolve(written, file) : stringOf(first) };
          break;
        }
        case 'namespace':
          group = { ...group, namespace: stringOf(first) };
          break;
        case 'domain':
          group = { ...group, domain: stringOf(first) };
          break;
      }
    }
    // named, yet no step registered a route lay knows: a macro did
    if (group.name !== outer.name) this.out.unsure.add(group.name);
  }

  private withName(group: Group, node: Node | undefined): Group {
    const part = stringOf(node);
    if (part !== undefined) return { ...group, name: group.name + part };
    this.out.unsure.add(group.name);
    return { ...group, name: `${group.name}\u0000` };
  }

  private middlewareOf(call: Node, file: PhpFile): string[] {
    return argsOf(call).flatMap((a) => {
      const list = a.value.type === 'array_creation_expression' ? arrayOf(a.value).map((e) => e.value) : [a.value];
      return list.flatMap((n) => {
        const written = classRef(n);
        return written ? [this.project.resolve(written, file)] : (stringOf(n) ?? []);
      });
    });
  }

  /** The old array form: ['prefix' => .., 'middleware' => .., 'as' => .., 'namespace' => ..]. */
  private attributes(group: Group, array: Node, file: PhpFile): Group {
    let out = group;
    for (const { key, value } of arrayOf(array)) {
      switch (stringOf(key)) {
        case 'prefix':
          out = { ...out, prefix: uriPath(out.prefix, stringOf(value) ?? '*') };
          break;
        case 'as':
          out = this.withName(out, value);
          break;
        case 'middleware':
          out = { ...out, middleware: [...out.middleware, ...stringsOf(value), ...arrayOf(value).flatMap((e) => (classRef(e.value) ? [this.project.resolve(classRef(e.value)!, file)] : []))] };
          break;
        case 'namespace':
          out = { ...out, namespace: stringOf(value) };
          break;
        case 'domain':
          out = { ...out, domain: stringOf(value) };
          break;
      }
    }
    return out;
  }

  private named(type: 'view' | 'inertia', node: Node | undefined): Action {
    const name = stringOf(node);
    return name ? { type, name } : { type: 'none' };
  }

  private controllerName(written: string, file: PhpFile, group: Group): string {
    const cls = written.replace(/^\\/, '');
    if (this.project.find(cls, this.app)) return cls;
    const namespace = group.namespace ?? (cls.includes('\\') ? '' : 'App\\Http\\Controllers');
    const full = namespace ? `${namespace}\\${cls}` : cls;
    return this.project.find(full, this.app) || !file.namespace ? full : this.project.resolve(written, file);
  }

  private action(node: Node | undefined, file: PhpFile, group: Group): Action {
    if (!node) return { type: 'none' };
    if (node.type === 'anonymous_function' || node.type === 'arrow_function') return { type: 'closure', node, file };
    const written = classRef(node);
    if (written) return { type: 'controller', cls: this.project.resolve(written, file), method: '__invoke' };
    if (node.type === 'array_creation_expression') {
      const uses = arrayOf(node).find((e) => stringOf(e.key) === 'uses');
      if (uses) return this.action(uses.value, file, group);
      const [target, method] = arrayOf(node).map((e) => e.value);
      const cls = classRef(target) ? this.project.resolve(classRef(target)!, file) : stringOf(target);
      const name = stringOf(method);
      return cls && name ? { type: 'controller', cls, method: name } : { type: 'none' };
    }
    const text = stringOf(node);
    if (!text) return { type: 'none' };
    const [left = '', right] = text.split('@');
    if (right) return { type: 'controller', cls: this.controllerName(left, file, group), method: right };
    if (group.controller) return { type: 'controller', cls: group.controller, method: left };
    return { type: 'controller', cls: this.controllerName(left, file, group), method: '__invoke' };
  }

  private verb(methods: string[], uri: Node | undefined, action: Node | undefined, step: Step, rest: Step[], file: PhpFile, outer: Group, made?: Action): void {
    const text = stringOf(uri);
    let group = outer;
    let name: string | undefined;
    for (const next of rest) {
      const method = lower(next.name);
      const first = arg(next.node, 0);
      if (method === 'name' || method === 'as') {
        const part = stringOf(first);
        if (part === undefined) this.out.unsure.add(group.name);
        else name = (name ?? '') + part;
      } else if (method === 'middleware') group = { ...group, middleware: [...group.middleware, ...this.middlewareOf(next.node, file)] };
      else if (method === 'can') group = { ...group, middleware: [...group.middleware, `can:${stringOf(first) ?? '*'}`] };
      else if (method === 'domain') group = { ...group, domain: stringOf(first) };
    }
    const array = action?.type === 'array_creation_expression' ? arrayOf(action) : [];
    const as = stringOf(array.find((e) => stringOf(e.key) === 'as')?.value);
    name ??= as;
    const full = name === undefined ? undefined : outer.name + name;
    if (text === undefined || methods.length === 0) {
      this.out.unsure.add(full ?? outer.name);
      return;
    }
    const route: Route = {
      methods,
      path: uriPath(group.prefix, text),
      middleware: group.middleware,
      site: this.project.evidence(file, field(step.node, 'name') ?? step.node),
      file,
      action: made ?? this.action(action, file, group),
    };
    if (full !== undefined && !full.includes('\u0000')) route.name = full;
    if (group.domain) route.domain = group.domain;
    this.out.routes.push(route);
  }

  private resource(name: string | undefined, controller: Node | undefined, api: boolean, step: Step, rest: Step[], file: PhpFile, group: Group): void {
    if (!name) return void this.out.unsure.add(group.name);
    const written = classRef(controller);
    const cls = written ? this.project.resolve(written, file) : stringOf(controller);
    if (!cls) return void this.out.unsure.add(group.name);
    let only: string[] | undefined;
    let except: string[] = [];
    let shallow = false;
    let middleware = group.middleware;
    const names: Record<string, string> = {};
    const params: Record<string, string> = {};
    let base = name;
    for (const next of rest) {
      const method = lower(next.name);
      const first = arg(next.node, 0);
      if (method === 'only') only = argsOf(next.node).flatMap((a) => stringsOf(a.value));
      else if (method === 'except') except = argsOf(next.node).flatMap((a) => stringsOf(a.value));
      else if (method === 'shallow') shallow = true;
      else if (method === 'middleware') middleware = [...middleware, ...this.middlewareOf(next.node, file)];
      else if (method === 'parameters' || method === 'names') {
        if (method === 'names' && first?.type !== 'array_creation_expression') base = stringOf(first) ?? base;
        for (const { key, value } of arrayOf(first)) {
          const k = stringOf(key);
          const v = stringOf(value);
          if (k && v) (method === 'names' ? names : params)[k] = v;
        }
      } else if (method === 'name' || method === 'parameter') {
        const v = stringOf(arg(next.node, 1));
        const k = stringOf(first);
        if (k && v) (method === 'name' ? names : params)[k] = v;
      }
    }
    // "admin/photos" is a prefix; "photos.comments" is nested
    const slash = name.lastIndexOf('/');
    const prefix = slash >= 0 ? name.slice(0, slash) : '';
    const parts = name.slice(slash + 1).split('.');
    const param = (segment: string) => `{${params[segment] ?? singular(segment).replace(/-/g, '_')}}`;
    const parents = parts.slice(0, -1).map((p) => `${p}/${param(p)}`);
    const last = parts[parts.length - 1]!;
    const nameBase = slash >= 0 && base === name ? parts.join('.') : base;
    for (const [action, methods, suffix, onMember] of RESOURCE_ACTIONS) {
      if (api && (action === 'create' || action === 'edit')) continue;
      if ((only && !only.includes(action)) || except.includes(action)) continue;
      const head = shallow && onMember ? [] : parents;
      this.out.routes.push({
        methods,
        path: uriPath(group.prefix, prefix, ...head, last, onMember ? param(last) : '', suffix),
        name: names[action] ?? `${group.name}${shallow && onMember ? last : nameBase}.${action}`,
        middleware,
        ...(group.domain ? { domain: group.domain } : {}),
        site: this.project.evidence(file, field(step.node, 'name') ?? step.node),
        file,
        action: { type: 'controller', cls, method: action },
      });
    }
  }

  private singleton(name: string | undefined, controller: Node | undefined, api: boolean, step: Step, rest: Step[], file: PhpFile, group: Group): void {
    const written = classRef(controller);
    if (!name || !written) return void this.out.unsure.add(group.name);
    const creatable = rest.some((s) => lower(s.name) === 'creatable');
    const cls = this.project.resolve(written, file);
    const actions: Array<[string, string[], string]> = [['show', ['GET'], ''], ['update', ['PUT', 'PATCH'], ''], ...(api ? [] : ([['edit', ['GET'], 'edit']] as Array<[string, string[], string]>)), ...(creatable ? ([['store', ['POST'], ''], ['destroy', ['DELETE'], '']] as Array<[string, string[], string]>) : [])];
    for (const [action, methods, suffix] of actions) {
      this.out.routes.push({
        methods,
        path: uriPath(group.prefix, name, suffix),
        name: `${group.name}${name.replace(/\//g, '.')}.${action}`,
        middleware: group.middleware,
        site: this.project.evidence(file, field(step.node, 'name') ?? step.node),
        file,
        action: { type: 'controller', cls, method: action },
      });
    }
  }
}

export const readRoutes = (project: Project, app: App): Routes => new RouteReader(project, app).read();
export type { PhpClass };
export { joinPath };
