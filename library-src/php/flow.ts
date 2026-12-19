/**
 * Following a handler: what it reads and writes, dispatches, renders and calls, here and in the
 * project's own classes it calls, up to four calls deep. It reads the code top to bottom and keeps the
 * type each variable was given; what it cannot type, it leaves alone.
 */
import type { Evidence } from '../../src/model/types.js';
import type { Models } from './models.js';
import { type PhpClass, type PhpFile, type Project, typeName } from './project.js';
import { type Settings, hostOf, mailService, namespaceService } from './services.js';
import { type Node, type Step, arg, argsOf, arrayOf, chainOf, child, field, isCall, kids, lower, stringOf, stringsOf, variableName } from './php.js';

export type Effect =
  | { kind: 'reads' | 'writes'; table: string; model?: PhpClass; site: Evidence }
  /** A job or event sent off; which of the two is for the caller to say. */
  | { kind: 'dispatch'; cls: PhpClass; site: Evidence }
  | { kind: 'mail' | 'notification'; cls: PhpClass; site: Evidence }
  | { kind: 'command'; signature: string; site: Evidence }
  | { kind: 'http'; service: string; inferred?: boolean; site: Evidence }
  | { kind: 'view' | 'inertia' | 'route'; name: string; site: Evidence };

interface Query {
  t: 'query';
  table: string;
  cls?: PhpClass;
  pivot?: string;
  /** Results already fetched: later calls work on them, not on the database. */
  fetched?: boolean;
}

type Value =
  | { t: 'model'; cls: PhpClass }
  | Query
  | { t: 'object'; cls: PhpClass }
  | { t: 'http'; base?: string; key?: string }
  | { t: 'text'; text?: string; key?: string }
  | { t: 'request' | 'redirect' | 'response' | 'auth' | 'mail' | 'db' };

const MAX_DEPTH = 4;
/** Methods followed for one handler at most, so a tangle of services cannot run away. */
const MAX_FOLLOWS = 400;

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '));
const WRITES = set(
  'create forcecreate createquietly createmany insert insertgetid insertorignore update updatequietly updateorcreate firstorcreate createorfirst updateorinsert upsert delete deletequietly forcedelete destroy truncate increment decrement incrementeach save savequietly savemany push restore touch attach detach sync syncwithoutdetaching toggle updateexistingpivot',
);
const PIVOT_WRITES = set('attach detach sync syncwithoutdetaching toggle updateexistingpivot');
const ONE = set('find findorfail first firstorfail firstwhere create forcecreate createquietly firstornew firstorcreate updateorcreate createorfirst sole make findornew save');
const MANY = set('get all paginate simplepaginate cursorpaginate cursor lazy findmany');
const SCALAR = set('count exists doesntexist sum max min avg average value pluck implode');
const RELATION_READS = set('with load loadmissing loadcount loadsum loadexists withcount withsum withexists has wherehas orwherehas withwherehas doesnthave wheredoesnthave whererelation');
const JOINS = set('join leftjoin rightjoin crossjoin');
const DISPATCHES = set('dispatch dispatchsync dispatchif dispatchunless dispatchafterresponse dispatchaftercommit dispatchnow');
const EACH = set('each map filter transform flatmap reject every contains sortby groupby keyby sum chunk chunkbyid eachbyid mapwithkeys');
const HTTP_VERBS = set('get post put patch delete head');

export interface Flow {
  project: Project;
  models: Models;
  settings: Settings;
}

/** The effects of one handler. */
export class Walk {
  readonly effects: Effect[] = [];
  private readonly visited = new Set<string>();
  private readonly results = new Map<string, Value | undefined>();
  private follows = 0;

  /** `reading`: the properties whose type is being looked up, so that one is not asked for itself. */
  constructor(
    readonly flow: Flow,
    readonly reading = new Set<string>(),
  ) {}

  /** A controller action, a job's handle(), a mailable's build(): `entry` counts typed models as read. */
  method(cls: PhpClass, name: string, entry: boolean): void {
    const found = this.flow.project.method(cls, name);
    if (found) this.follow(found.cls, found.node, cls, 0, entry);
  }

  /** A closure written in a route or schedule file, or the statements of one. */
  closure(node: Node, file: PhpFile, self: PhpClass | undefined, entry: boolean): void {
    const frame = new Frame(this, file, self, 0);
    frame.params(node, entry);
    frame.visit(field(node, 'body'));
  }

  /** The code of a file outside any class. */
  script(file: PhpFile): void {
    new Frame(this, file, undefined, 0).visit(file.root);
  }

  follow(declaring: PhpClass, method: Node, self: PhpClass, depth: number, entry: boolean): Value | undefined {
    const key = `${self.fqcn}::${declaring.fqcn}::${field(method, 'name')?.text}`;
    // what the body returned the first time still holds when it is not followed again
    if (depth > MAX_DEPTH || this.visited.has(key) || this.follows >= MAX_FOLLOWS) return this.returned(declaring, method, self) ?? this.results.get(key);
    this.visited.add(key);
    this.follows++;
    const frame = new Frame(this, declaring.file, self, depth);
    frame.params(method, entry);
    frame.visit(field(method, 'body'));
    this.results.set(key, frame.result);
    return this.returned(declaring, method, self) ?? frame.result;
  }

  /** What the declared return type says comes back. */
  private returned(declaring: PhpClass, method: Node, self: PhpClass): Value | undefined {
    const written = typeName(field(method, 'return_type'));
    if (!written) return undefined;
    if (written === 'self' || written === 'static') return this.valueOf(self);
    const cls = this.flow.project.find(this.flow.project.resolve(written, declaring.file), declaring.file.app);
    return cls ? this.valueOf(cls) : undefined;
  }

  valueOf(cls: PhpClass): Value {
    return this.flow.models.is(cls) ? { t: 'model', cls } : { t: 'object', cls };
  }
}

/** One method or closure body: its variables. */
class Frame {
  private readonly env = new Map<string, Value>();
  result: Value | undefined;

  constructor(
    private readonly walk: Walk,
    private readonly file: PhpFile,
    private readonly self: PhpClass | undefined,
    private readonly depth: number,
  ) {}

  private get project(): Project {
    return this.walk.flow.project;
  }

  private get models(): Models {
    return this.walk.flow.models;
  }

  private site(node: Node): Evidence {
    return this.project.evidence(this.file, field(node, 'name') ?? field(node, 'function') ?? node);
  }

  private add(effect: Effect): void {
    this.walk.effects.push(effect);
  }

  private table(kind: 'reads' | 'writes', query: { table: string; cls?: PhpClass }, node: Node): void {
    this.add({ kind, table: query.table, ...(query.cls ? { model: query.cls } : {}), site: this.site(node) });
  }

  private queryOf(cls: PhpClass): Query {
    return { t: 'query', table: this.models.table(cls), cls };
  }

  private classNamed(written: string): PhpClass | undefined {
    return this.project.find(this.project.resolve(written, this.file), this.file.app);
  }

  private user(): Value | undefined {
    const user = this.project.find('App\\Models\\User', this.file.app);
    return user ? { t: 'model', cls: user } : undefined;
  }

  private typed(written: string | undefined): Value | undefined {
    if (!written) return undefined;
    const full = this.project.resolve(written, this.file);
    const cls = this.project.find(full, this.file.app);
    if (full.endsWith('\\Request') || full === 'Request' || (cls && this.project.ancestors(cls).some((a) => /\\(Form)?Request$/.test(a)))) return { t: 'request' };
    return cls ? this.walk.valueOf(cls) : undefined;
  }

  params(callable: Node, entry: boolean, hint?: Value): void {
    for (const [index, param] of kids(field(callable, 'parameters') ?? child(callable, 'formal_parameters') ?? callable).entries()) {
      if (!/(simple|property_promotion|variadic)_parameter/.test(param.type)) continue;
      const name = variableName(field(param, 'name'));
      if (!name) continue;
      const value = this.typed(typeName(field(param, 'type'))) ?? (index === 0 ? hint : undefined);
      if (!value) continue;
      this.env.set(name, value);
      if (entry && value.t === 'model') this.add({ kind: 'reads', table: this.models.table(value.cls), model: value.cls, site: this.project.evidence(this.file, param) });
    }
  }

  visit(node: Node | undefined): Value | undefined {
    if (!node) return undefined;
    if (isCall(node)) return this.call(node);
    switch (node.type) {
      case 'object_creation_expression':
        return this.create(node);
      case 'assignment_expression': {
        const value = this.visit(field(node, 'right'));
        const left = field(node, 'left');
        const name = variableName(left);
        if (!name) this.visit(left);
        else if (value) this.env.set(name, value);
        else {
          const text = this.textValue(field(node, 'right'));
          if (text) this.env.set(name, text);
          else this.env.delete(name);
        }
        return value;
      }
      case 'variable_name': {
        const name = variableName(node)!;
        if (name === 'this') return this.self ? this.walk.valueOf(this.self) : undefined;
        return this.env.get(name);
      }
      case 'member_access_expression':
      case 'nullsafe_member_access_expression':
        return this.property(node);
      case 'anonymous_function':
      case 'arrow_function':
        this.params(node, false);
        this.visit(field(node, 'body'));
        return undefined;
      case 'foreach_statement':
        this.foreach(node);
        return undefined;
      case 'return_statement': {
        const value = this.visit(kids(node)[0]);
        this.result ??= value;
        return undefined;
      }
      case 'parenthesized_expression':
      case 'clone_expression':
        return this.visit(kids(node)[0]);
      case 'conditional_expression':
      case 'binary_expression': {
        // "a ?? b" and "x ? a : b" take the first side that has a type
        const values = kids(node).map((c) => this.visit(c));
        return values.find((v) => v !== undefined);
      }
      case 'class_declaration':
        return undefined;
      default:
        for (const c of kids(node)) this.visit(c);
        return undefined;
    }
  }

  private foreach(node: Node): void {
    const [source, binding] = kids(node);
    const value = this.visit(source);
    const target = binding?.type === 'pair' ? kids(binding)[1] : binding;
    const name = variableName(target?.type === 'by_ref' ? kids(target)[0] : target);
    if (name && value?.t === 'query' && value.cls) this.env.set(name, { t: 'model', cls: value.cls });
    const body = field(node, 'body');
    if (body) this.visit(body);
    else for (const c of kids(node).slice(2)) this.visit(c);
  }

  private property(node: Node): Value | undefined {
    const object = this.visit(field(node, 'object'));
    const name = field(node, 'name')?.text ?? '';
    if (object?.t === 'model') {
      const relation = this.models.relations(object.cls).get(lower(name));
      if (relation) {
        const query: Query = { ...this.queryOf(relation.target), fetched: true };
        this.table('reads', query, node);
        return /s$/i.test(name) ? query : { t: 'model', cls: relation.target };
      }
    }
    if (object?.t === 'object' || object?.t === 'model') return this.member(object.cls, name);
    if (object?.t === 'request' && name === 'user') return this.user();
    return undefined;
  }

  /** `$this->payments`: by its declared type, else by what the constructor puts there. */
  private member(cls: PhpClass, name: string): Value | undefined {
    for (const at of this.project.lineage(cls)) {
      const property = at.properties.get(name);
      if (property?.type) {
        const found = this.project.find(property.type, at.file.app);
        if (found) return this.walk.valueOf(found);
      }
    }
    const built = this.builtFrom(cls, name);
    if (built !== undefined) return built.value;
    for (const at of this.project.lineage(cls)) {
      const value = at.properties.get(name)?.value;
      const text = value && this.walk.flow.settings.text(value, at.file, at);
      if (text) return { t: 'text', text };
    }
    return undefined;
  }

  /** What the constructor writes into a property, when it does. */
  private builtFrom(cls: PhpClass, name: string): { value: Value | undefined } | undefined {
    const key = `${cls.fqcn}::${name}`;
    if (this.walk.reading.has(key)) return { value: undefined };
    const constructor = this.project.method(cls, '__construct');
    for (const assignment of constructor ? (field(constructor.node, 'body')?.descendantsOfType('assignment_expression') ?? []) : []) {
      const left = field(assignment, 'left');
      if (left?.type !== 'member_access_expression' || variableName(field(left, 'object')) !== 'this' || field(left, 'name')?.text !== name) continue;
      // looked at for its type only: a constructor's own effects are not this handler's
      const quiet = new Frame(new Walk(this.walk.flow, this.walk.reading), constructor!.cls.file, cls, MAX_DEPTH);
      quiet.params(constructor!.node, false);
      const right = field(assignment, 'right');
      this.walk.reading.add(key);
      try {
        return { value: quiet.visit(right) ?? quiet.textValue(right) };
      } finally {
        this.walk.reading.delete(key);
      }
    }
    return undefined;
  }

  /** `$this->url()` or `self::url()` whose body has one `return`: the string it gives. */
  private returnedText(node: Node): Value | undefined {
    const own =
      (node.type === 'member_call_expression' && variableName(field(node, 'object')) === 'this') ||
      (node.type === 'scoped_call_expression' && /^(self|static)$/i.test(field(node, 'scope')?.text ?? ''));
    if (!own || !this.self || this.depth >= MAX_DEPTH) return undefined;
    const found = this.project.method(this.self, field(node, 'name')?.text ?? '');
    const returns = found && field(found.node, 'body')?.descendantsOfType('return_statement');
    // two returns are two answers, and which one is not knowable here
    if (!found || returns?.length !== 1) return undefined;
    return new Frame(this.walk, found.cls.file, this.self, this.depth + 1).textValue(kids(returns[0]!)[0]);
  }

  /** A string the code builds, with the config key it comes from. */
  textValue(node: Node | undefined): Value | undefined {
    if (!node) return undefined;
    const returned = this.returnedText(node);
    if (returned) return returned;
    const settings = this.walk.flow.settings;
    const text = settings.text(node, this.file, this.self, {
      variable: (n) => {
        const value = n.type === 'variable_name' ? this.env.get(variableName(n)!) : variableName(field(n, 'object')) === 'this' && this.self ? this.member(this.self, field(n, 'name')?.text ?? '') : undefined;
        return value?.t === 'text' ? value.text : undefined;
      },
    });
    let key = settings.serviceKey(node);
    if (!key) {
      const inner = node.type === 'variable_name' || node.type === 'member_access_expression' ? [node] : node.descendantsOfType(['variable_name', 'member_access_expression']);
      for (const n of inner) {
        const name = variableName(n);
        if (name === 'this') continue;
        const value = name ? this.env.get(name) : variableName(field(n, 'object')) === 'this' && this.self ? this.member(this.self, field(n, 'name')?.text ?? '') : undefined;
        if (value?.t === 'text' && value.key) key = value.key;
      }
    }
    return text !== undefined || key ? { t: 'text', ...(text !== undefined ? { text } : {}), ...(key ? { key } : {}) } : undefined;
  }

  // ---- outside calls --------------------------------------------------------------------------

  private request(url: Node | undefined, node: Node, base?: { base?: string; key?: string }): void {
    const value = this.textValue(url);
    const text = value?.t === 'text' ? value.text : undefined;
    const full = text && !/^https?:/i.test(text) && base?.base ? `${base.base.replace(/\/+$/, '')}/${text.replace(/^\/+/, '')}` : (text ?? base?.base);
    const host = hostOf(full);
    if (host) return this.add({ kind: 'http', service: host, site: this.site(node) });
    const key = (value?.t === 'text' ? value.key : undefined) ?? base?.key;
    // no address in the files, but the setting is named after a service lay knows
    if (key) this.add({ kind: 'http', service: key, inferred: true, site: this.site(node) });
  }

  // ---- "new" ----------------------------------------------------------------------------------

  private create(node: Node): Value | undefined {
    for (const a of argsOf(node)) this.visit(a.value);
    const name = kids(node).find((c) => c.type === 'name' || c.type === 'qualified_name' || c.type === 'relative_scope');
    if (!name) return undefined;
    if (name.type === 'relative_scope') return this.self ? this.walk.valueOf(this.self) : undefined;
    const full = this.project.resolve(name.text, this.file);
    const cls = this.project.find(full, this.file.app);
    if (cls) return this.walk.valueOf(cls);
    if (/^GuzzleHttp\\Client$/.test(full)) {
      const uri = arrayOf(arg(node, 0)).find((e) => stringOf(e.key) === 'base_uri')?.value;
      const value = this.textValue(uri);
      return { t: 'http', ...(value?.t === 'text' ? { base: value.text, key: value.key } : {}) };
    }
    const service = namespaceService(full);
    if (service) this.add({ kind: 'http', service, site: this.site(node) });
    return undefined;
  }

  /** The class of `new X` or a variable holding an object, for dispatch(), send() and notify(). */
  private classes(node: Node | undefined): PhpClass[] {
    if (!node) return [];
    if (node.type === 'array_creation_expression') return arrayOf(node).flatMap((e) => this.classes(e.value));
    let at = node;
    while (isCall(at)) {
      const chain = chainOf(at);
      // (new SendReceipt($t))->delay(..), SendReceipt::forUser(..)
      if (chain.kind === 'static') return chain.base.type === 'name' || chain.base.type === 'qualified_name' ? [this.classNamed(chain.base.text)].filter((c) => !!c) : [];
      if (chain.kind !== 'value') return [];
      at = chain.base;
    }
    if (at.type === 'parenthesized_expression') return this.classes(kids(at)[0]);
    if (at.type === 'object_creation_expression') {
      const name = kids(at).find((c) => c.type === 'name' || c.type === 'qualified_name');
      return name ? [this.classNamed(name.text)].filter((c) => !!c) : [];
    }
    const value = this.env.get(variableName(at) ?? '');
    return value?.t === 'object' ? [value.cls] : [];
  }

  private sent(kind: 'dispatch' | 'mail' | 'notification', node: Node | undefined, at: Node): void {
    for (const cls of this.classes(node)) this.add({ kind, cls, site: this.site(at) });
    if (kind !== 'mail') return;
    const service = this.file.app && mailService(this.file.app.require);
    if (service) this.add({ kind: 'http', service, inferred: true, site: this.site(at) });
  }

  private route(node: Node | undefined, at: Node): void {
    const name = stringOf(node);
    if (name) this.add({ kind: 'route', name, site: this.site(at) });
  }

  private page(kind: 'view' | 'inertia', node: Node | undefined, at: Node): void {
    const name = stringOf(node);
    if (name) this.add({ kind, name, site: this.site(at) });
  }

  // ---- calls ----------------------------------------------------------------------------------

  private call(call: Node): Value | undefined {
    const chain = chainOf(call);
    let value: Value | undefined;
    let steps = chain.steps;
    if (chain.kind === 'static') {
      this.args(steps[0]!.node);
      value = this.staticCall(chain.base, steps[0]!);
      steps = steps.slice(1);
    } else if (chain.kind === 'function') {
      this.args(steps[0]!.node);
      value = this.functionCall(steps[0]!);
      steps = steps.slice(1);
    } else {
      value = chain.base === call ? this.invoked(call) : this.visit(chain.base);
    }
    // a query that no step wrote to was read
    let open: { query: Query; node: Node } | undefined = value?.t === 'query' && !value.fetched ? { query: value, node: chain.steps[0]!.node } : undefined;
    for (const step of steps) {
      this.args(step.node, value);
      const next = this.memberCall(value, step);
      // a step that wrote or fetched has said what it did
      const method = lower(step.name);
      if (value?.t === 'query' && (WRITES.has(method) || ONE.has(method) || MANY.has(method) || SCALAR.has(method))) open = undefined;
      if (next?.t === 'query' && !next.fetched && next.table !== open?.query.table) {
        if (open) this.table('reads', open.query, open.node);
        open = { query: next, node: step.node };
      }
      value = next;
    }
    if (open) this.table('reads', open.query, open.node);
    return value;
  }

  private args(call: Node, on?: Value): void {
    const method = lower(field(call, 'name')?.text ?? '');
    const hint: Value | undefined = on?.t === 'query' && on.cls && EACH.has(method) ? { t: 'model', cls: on.cls } : undefined;
    for (const a of argsOf(call)) {
      if (hint && (a.value.type === 'anonymous_function' || a.value.type === 'arrow_function')) {
        this.params(a.value, false, hint);
        this.visit(field(a.value, 'body'));
      } else this.visit(a.value);
    }
  }

  /** `$action($x)`. */
  private invoked(call: Node): Value | undefined {
    const value = this.visit(field(call, 'function'));
    for (const a of argsOf(call)) this.visit(a.value);
    return value?.t === 'object' ? this.enter(value.cls, '__invoke') : undefined;
  }

  private enter(cls: PhpClass, method: string): Value | undefined {
    const found = this.project.method(cls, method);
    return found ? this.walk.follow(found.cls, found.node, cls, this.depth + 1, false) : undefined;
  }

  private functionCall(step: Step): Value | undefined {
    const node = step.node;
    const first = arg(node, 0);
    switch (lower(step.name)) {
      case 'dispatch':
      case 'dispatch_sync':
      case 'dispatch_now':
      case 'event':
      case 'broadcast':
        this.sent('dispatch', first, node);
        return undefined;
      case 'view':
        this.page('view', first, node);
        return undefined;
      case 'inertia':
        this.page('inertia', first, node);
        return undefined;
      case 'route':
      case 'to_route':
        this.route(first, node);
        return undefined;
      case 'redirect':
        return { t: 'redirect' };
      case 'response':
        return { t: 'response' };
      case 'auth':
        return { t: 'auth' };
      case 'request':
        return first ? undefined : { t: 'request' };
      case 'app':
      case 'resolve': {
        const cls = this.project.classOf(first, this.file);
        return cls ? this.walk.valueOf(cls) : undefined;
      }
      case 'tap':
      case 'optional':
        return this.visit(first);
      case 'curl_init':
        if (first) this.request(first, node);
        return undefined;
      case 'curl_setopt':
        if (arg(node, 1)?.text === 'CURLOPT_URL') this.request(arg(node, 2), node);
        return undefined;
      case 'file_get_contents': {
        const value = this.textValue(first);
        if (value?.t === 'text' && /^https?:/i.test(value.text ?? '')) this.request(first, node);
        return undefined;
      }
      default:
        return undefined;
    }
  }

  private staticCall(scope: Node, step: Step): Value | undefined {
    const node = step.node;
    const method = lower(step.name);
    const first = arg(node, 0);
    if (scope.type === 'relative_scope') {
      const cls = lower(scope.text) === 'parent' ? (this.self?.parent ? this.project.find(this.self.parent, this.file.app) : undefined) : this.self;
      return cls ? this.onClass(cls, step) : undefined;
    }
    if (scope.type !== 'name' && scope.type !== 'qualified_name') {
      const value = this.visit(scope);
      return value?.t === 'object' || value?.t === 'model' ? this.onClass(value.cls, step) : undefined;
    }
    const full = this.project.resolve(scope.text, this.file);
    const cls = this.project.find(full, this.file.app);
    if (cls) return this.onClass(cls, step);
    // a facade, written with its full name or its global alias
    const facade = /^(?:Illuminate\\Support\\Facades\\)?(\w+)$/.exec(full)?.[1] ?? (full === 'Inertia\\Inertia' ? 'Inertia' : /^(DB|Http|Mail|Notification|Bus|Queue|Event|Artisan|Auth|View|Redirect|URL|Inertia)$/.exec(scope.text)?.[1]);
    switch (facade) {
      case 'DB':
        return this.memberCall({ t: 'db' }, step);
      case 'Http':
        return this.memberCall({ t: 'http' }, step);
      case 'Inertia':
        if (method === 'render' || method === 'modal') this.page('inertia', first, node);
        return undefined;
      case 'View':
        if (method === 'make') this.page('view', first, node);
        return undefined;
      case 'Mail':
        return this.memberCall({ t: 'mail' }, step);
      case 'Notification':
        if (method === 'send' || method === 'sendnow') this.sent('notification', arg(node, 1), node);
        return undefined;
      case 'Bus':
      case 'Queue':
      case 'Event': {
        for (const a of argsOf(node)) this.sent('dispatch', a.value, node);
        return undefined;
      }
      case 'Artisan': {
        const signature = stringOf(first);
        if ((method === 'call' || method === 'queue') && signature) this.add({ kind: 'command', signature: signature.split(' ')[0]!, site: this.site(node) });
        return undefined;
      }
      case 'Auth':
        return method === 'user' ? this.user() : { t: 'auth' };
      case 'Redirect':
        return this.memberCall({ t: 'redirect' }, step);
      case 'URL':
        if (method.endsWith('route')) this.route(first, node);
        return undefined;
      default: {
        const service = namespaceService(full);
        if (service) this.add({ kind: 'http', service, site: this.site(node) });
        return undefined;
      }
    }
  }

  /** `Ticket::where(..)`, `SendReceipt::dispatch(..)`, `Prices::total(..)`. */
  private onClass(cls: PhpClass, step: Step): Value | undefined {
    const method = lower(step.name);
    const node = step.node;
    if (DISPATCHES.has(method) && !this.project.method(cls, method)) {
      this.add({ kind: 'dispatch', cls, site: this.site(node) });
      return undefined;
    }
    if (!this.models.is(cls)) return this.enter(cls, step.name);
    const query = this.queryOf(cls);
    if (this.project.method(cls, `scope${step.name}`)) return query;
    if (this.project.method(cls, step.name)) return this.enter(cls, step.name);
    if (method === 'factory') return undefined;
    if (WRITES.has(method)) {
      this.table('writes', query, node);
      return ONE.has(method) ? { t: 'model', cls } : undefined;
    }
    if (ONE.has(method) || SCALAR.has(method) || MANY.has(method)) {
      this.table('reads', query, node);
      return ONE.has(method) ? { t: 'model', cls } : MANY.has(method) ? { ...query, fetched: true } : undefined;
    }
    if (RELATION_READS.has(method)) this.relationReads(cls, node);
    return query;
  }

  private relationReads(cls: PhpClass, node: Node): void {
    const names = argsOf(node).flatMap((a) =>
      a.value.type === 'array_creation_expression'
        ? arrayOf(a.value).flatMap((e) => stringsOf(e.key ?? e.value))
        : stringsOf(a.value),
    );
    for (const path of names) {
      let at: PhpClass | undefined = cls;
      for (const part of path.split('.')) {
        const relation: { target: PhpClass } | undefined = at && this.models.relations(at).get(lower(part.split(/[: ]/)[0]!));
        if (!relation) break;
        this.table('reads', this.queryOf(relation.target), node);
        at = relation.target;
      }
    }
  }

  private memberCall(on: Value | undefined, step: Step): Value | undefined {
    const method = lower(step.name);
    const node = step.node;
    const first = arg(node, 0);
    if (method === 'notify' || method === 'notifynow') {
      this.sent('notification', first, node);
      return undefined;
    }
    switch (on?.t) {
      case 'model': {
        const relation = this.models.relations(on.cls).get(method);
        if (relation) return { ...this.queryOf(relation.target), ...(relation.pivot ? { pivot: relation.pivot } : {}) };
        if (this.project.method(on.cls, step.name)) return this.enter(on.cls, step.name);
        if (WRITES.has(method)) this.table('writes', this.queryOf(on.cls), node);
        else if (RELATION_READS.has(method)) this.relationReads(on.cls, node);
        else if (method === 'fresh' || method === 'refresh') this.table('reads', this.queryOf(on.cls), node);
        return method === 'load' || method === 'loadmissing' || method === 'fresh' || method === 'refresh' ? on : undefined;
      }
      case 'query': {
        if (on.fetched && !WRITES.has(method)) {
          if (ONE.has(method)) return on.cls ? { t: 'model', cls: on.cls } : undefined;
          if (RELATION_READS.has(method) && on.cls) this.relationReads(on.cls, node);
          return SCALAR.has(method) ? undefined : on;
        }
        if (WRITES.has(method)) {
          if (PIVOT_WRITES.has(method) && on.pivot) this.table('writes', { table: on.pivot }, node);
          else this.table('writes', on, node);
          return ONE.has(method) && on.cls ? { t: 'model', cls: on.cls } : undefined;
        }
        if (JOINS.has(method)) {
          const table = stringOf(first)?.split(' ')[0];
          if (table) this.table('reads', { table }, node);
          return on;
        }
        if (RELATION_READS.has(method) && on.cls) this.relationReads(on.cls, node);
        if (ONE.has(method) || MANY.has(method) || SCALAR.has(method)) {
          this.table('reads', on, node);
          if (SCALAR.has(method)) return { ...on, fetched: true };
          return ONE.has(method) ? (on.cls ? { t: 'model', cls: on.cls } : undefined) : { ...on, fetched: true };
        }
        return on;
      }
      case 'object':
        return this.enter(on.cls, step.name);
      case 'db': {
        if (method === 'table') {
          const table = stringOf(first)?.split(' ')[0];
          return table ? { t: 'query', table } : undefined;
        }
        return method === 'connection' ? on : undefined;
      }
      case 'http': {
        if (method === 'baseurl') {
          const value = this.textValue(first);
          return { t: 'http', ...(value?.t === 'text' ? { base: value.text, key: value.key } : {}) };
        }
        if (HTTP_VERBS.has(method)) {
          this.request(first, node, on);
          return undefined;
        }
        if (method === 'send' || method === 'request') {
          this.request(arg(node, 1), node, on);
          return undefined;
        }
        return on;
      }
      case 'mail': {
        if (method === 'send' || method === 'queue' || method === 'later' || method === 'sendnow') {
          this.sent('mail', method === 'later' ? arg(node, 1) : first, node);
          return undefined;
        }
        return on;
      }
      case 'redirect':
        if (method === 'route' || method === 'signedroute') this.route(first, node);
        return on;
      case 'response':
        if (method === 'view') this.page('view', first, node);
        return on;
      case 'request':
        return method === 'user' ? this.user() : undefined;
      case 'auth':
        return method === 'user' ? this.user() : on;
      default:
        return undefined;
    }
  }
}
