/**
 * PHP and Laravel on lay's system map: routes, pages, models, background work, the schedule, outside
 * services and the settings the code reads.
 */
import type { Evidence } from '../../src/model/types.js';
import type { LayPack, PackContext, PackEmitter } from '../../src/system/types.js';
import { type Background, type Role, closureCommands, entryMethods, isTestPath, readBackground, readSchedule } from './background.js';
import { type Effect, type Flow, Walk } from './flow.js';
import { type FrontUse, frontRoutes, usesZiggy } from './frontend.js';
import { Models } from './models.js';
import { type App, type PhpClass, Project } from './project.js';
import { type Route, type Routes, readRoutes } from './routes.js';
import { Settings, packageServices } from './services.js';
import { arg, compare, dirOf, field, lower, shortName, stringOf, variableName } from './php.js';

const key = (app: App | undefined): string => (app?.dir ? `${app.dir}:` : '');
const isLaravel = (app: App): boolean => [...app.require].some((name) => name === 'laravel/framework' || name.startsWith('illuminate/'));

/** Route names that packages register, which no file of the project declares. */
const AUTH_NAMES = /^(login|logout|register|home|password\.|verification\.|two-factor\.|passkey\.|user-profile-information\.|user-password\.|profile\.show$|api-tokens\.|teams\.|current-team\.|team-invitations\.|team-members\.|terms\.show$|policy\.show$|other-browser-sessions\.|current-user(-photo)?\.|confirmed-(password|two-factor))/;
const AUTH_PACKAGES = ['laravel/fortify', 'laravel/jetstream', 'laravel/ui'];
const FRAMEWORK_NAMES = /^(storage\.|sanctum\.|livewire\.|ignition\.)/;

/** Text that says a file may call something outside. */
const CALLS_OUT = /\bHttp\b|curl_init|curl_setopt|file_get_contents|GuzzleHttp|\b(Stripe|Resend|OpenAI|Anthropic|Twilio|Aws|Pusher|Postmark|Mailgun|SendGrid|Kreait|Yabacon)\b/;

class Scan {
  private readonly project: Project;
  private readonly flow: Flow;
  private readonly emitted = new Set<string>();
  /** Sites a handler already accounted for, so the sweep over the rest does not repeat them. */
  private readonly linked = new Set<string>();

  constructor(
    private readonly ctx: PackContext,
    private readonly emit: PackEmitter,
  ) {
    this.project = new Project(ctx);
    this.flow = { project: this.project, models: new Models(this.project), settings: new Settings(this.project) };
  }

  run(): void {
    for (const app of this.project.apps) {
      if (!app.hasPackageJson) this.emit.node({ id: app.id, kind: 'app', name: app.name, file: `${app.dir ? `${app.dir}/` : ''}composer.json`, line: 1 });
      this.packages(app);
      if (!isLaravel(app)) continue;
      try {
        new LaravelApp(this, app).run();
      } catch (error) {
        this.ctx.log(`could not read the Laravel app in ${app.dir || '.'}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    this.sweep();
    this.settings();
  }

  // ---- shared by the Laravel reader -----------------------------------------------------------

  get context(): PackContext {
    return this.ctx;
  }

  get emitter(): PackEmitter {
    return this.emit;
  }

  get reader(): Project {
    return this.project;
  }

  get handlers(): Flow {
    return this.flow;
  }

  has(id: string): boolean {
    return this.emitted.has(id);
  }

  once(id: string, make: () => void): string {
    if (!this.emitted.has(id)) {
      this.emitted.add(id);
      make();
    }
    return id;
  }

  table(app: App | undefined, table: string, model?: PhpClass): string {
    const id = `php:object:${key(app)}${table}`;
    const found = model ?? (app ? this.flow.models.of(app).find((c) => this.flow.models.table(c) === table) : undefined);
    return this.once(id, () => {
      this.emit.node({
        id,
        kind: 'object',
        name: table,
        ...(app ? { parent: app.id } : {}),
        ...(found ? { file: found.file.rel, line: found.node.startPosition.row + 1, attrs: { model: shortName(found.fqcn) } } : {}),
      });
    });
  }

  service(name: string): string {
    const node = this.ctx.service(name);
    return this.once(node.id, () => void this.emit.node(node));
  }

  attributed(site: Evidence): void {
    this.linked.add(`${site.file}:${site.line}:${site.col}`);
  }

  // ---- what needs no framework ----------------------------------------------------------------

  private packages(app: App): void {
    const manifest = `${app.dir ? `${app.dir}/` : ''}composer.json`;
    const lines = (this.ctx.readText(manifest) ?? '').split('\n');
    for (const { package: name, service } of packageServices(app.require)) {
      const at = lines.findIndex((line) => line.toLowerCase().includes(`"${name}"`));
      this.emit.link({ kind: 'uses', from: app.id, to: this.service(service), evidence: [this.ctx.evidenceAtLine(manifest, Math.max(at, 0) + 1)] });
    }
  }

  /** What `run` finds in one place. A failure there drops only what it had not found yet. */
  walked(rel: string, run: (walk: Walk) => void): Effect[] {
    const walk = new Walk(this.flow);
    try {
      run(walk);
    } catch (error) {
      this.ctx.log(`could not read part of ${rel}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return walk.effects;
  }

  /** Calls to outside that no route or job was followed to. */
  private sweep(): void {
    for (const file of this.project.files) {
      if (isTestPath(file.rel) || !CALLS_OUT.test(file.root.text)) continue;
      for (const effect of this.walked(file.rel, (walk) => walk.script(file))) this.outside(effect);
    }
    for (const app of [...this.project.apps, undefined]) {
      for (const cls of this.project.all(app)) {
        if (isTestPath(cls.file.rel) || !CALLS_OUT.test(cls.file.root.text)) continue;
        for (const name of [...cls.methods.keys()].sort(compare)) {
          for (const effect of this.walked(cls.file.rel, (walk) => walk.method(cls, name, false))) this.outside(effect);
        }
      }
    }
  }

  private outside(effect: Effect): void {
    if (effect.kind !== 'http' || this.linked.has(`${effect.site.file}:${effect.site.line}:${effect.site.col}`)) return;
    this.emit.linkFromSite({ kind: 'http', to: this.service(effect.service), site: effect.site, evidence: [effect.site], confidence: effect.inferred ? 'inferred' : 'declared' });
  }

  /** env('X'), getenv('X'), $_ENV['X'], Env::get('X'). */
  private settings(): void {
    for (const file of this.project.files) {
      const read = (name: string | undefined, node: Parameters<Project['evidence']>[1], hasDefault: boolean) => {
        if (name && /^[A-Za-z_]\w*$/.test(name)) this.emit.envRead({ name, site: this.project.evidence(file, node), ...(hasDefault ? { hasDefault } : {}) });
      };
      for (const node of file.root.descendantsOfType(['function_call_expression', 'scoped_call_expression', 'subscript_expression'])) {
        if (node.type === 'subscript_expression') {
          const [base, index] = node.namedChildren;
          if (variableName(base) === '_ENV' || variableName(base) === '_SERVER') {
            const name = stringOf(index);
            if (variableName(base) === '_ENV' || /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(name ?? '')) {
              if (!/^(HTTP_|REQUEST_|SERVER_|REMOTE_|SCRIPT_|DOCUMENT_|PATH_|QUERY_|PHP_|CONTENT_|GATEWAY_)/.test(name ?? '')) read(name, node, node.parent?.type === 'binary_expression');
            }
          }
          continue;
        }
        const fn = node.type === 'function_call_expression' ? field(node, 'function')?.text.replace(/^\\/, '') : `${shortName(field(node, 'scope')?.text ?? '')}::${field(node, 'name')?.text}`;
        if (fn !== 'env' && fn !== 'getenv' && fn !== 'Env::get') continue;
        const fallback = arg(node, 1);
        read(stringOf(arg(node, 0)), node, fn !== 'getenv' && !!fallback && lower(fallback.text) !== 'null');
      }
    }
  }
}

/** One Laravel app: its routes, pages, models, background work, schedule and front end. */
class LaravelApp {
  private readonly routes: Routes;
  private readonly background: Background;
  private readonly pages = new Map<string, string>();
  private readonly views = new Map<string, string>();
  /** Route name -> the endpoint it leads to. */
  private readonly named = new Map<string, { id: string; methods: string[] }>();
  private readonly cache = new Map<string, Effect[]>();
  private readonly prefix: string;

  constructor(
    private readonly scan: Scan,
    private readonly app: App,
  ) {
    this.prefix = app.dir ? `${app.dir}/` : '';
    this.routes = readRoutes(scan.reader, app);
    this.background = readBackground(scan.reader, app);
    this.readFiles();
  }

  private readFiles(): void {
    const ctx = this.scan.context;
    for (const rel of ctx.glob(`${this.prefix}resources/js/{Pages,pages}/**/*.{tsx,jsx,ts,js,vue,svelte}`)) {
      const name = rel.slice(this.prefix.length).replace(/^resources\/js\/[Pp]ages\//, '').replace(/\.\w+$/, '');
      if (!this.pages.has(name)) this.pages.set(name, rel);
    }
    for (const rel of ctx.glob(`${this.prefix}resources/views/**/*.php`)) {
      const name = rel.slice(this.prefix.length + 'resources/views/'.length).replace(/(\.blade)?\.php$/, '').replace(/\//g, '.');
      if (!this.views.has(name)) this.views.set(name, rel);
    }
  }

  run(): void {
    const models = this.scan.handlers.models;
    for (const model of models.of(this.app)) {
      this.scan.table(this.app, models.table(model), model);
    }
    this.endpoints();
    this.classes();
    this.closures();
    this.schedule();
    this.front();
  }

  // ---- routes ---------------------------------------------------------------------------------

  private endpoints(): void {
    const emit = this.scan.emitter;
    const routes = [...this.routes.routes].sort((a, b) => compare(a.path, b.path) || compare(a.methods.join(), b.methods.join()));
    // every name first: a handler may redirect to a route that sorts after its own
    for (const route of routes) {
      if (route.name && !this.named.has(route.name)) this.named.set(route.name, { id: this.endpointId(shownMethods(route)[0]!, route.path), methods: route.methods });
    }
    for (const route of routes) {
      for (const method of shownMethods(route)) {
        const id = this.endpointId(method, route.path);
        emit.node({
          id,
          kind: 'endpoint',
          name: `${method === '*' ? 'ANY' : method} ${route.path}`,
          parent: this.app.id,
          file: route.site.file,
          line: route.site.line,
          attrs: this.attrs(method, route),
        });
        const verbs = method === 'PUT' && route.methods.includes('PATCH') ? ['PUT', 'PATCH'] : [method];
        for (const path of paths(route.path)) for (const verb of verbs) emit.endpoint({ nodeId: id, method: verb, path });
        this.handler(id, route);
      }
    }
  }

  private endpointId(method: string, path: string): string {
    return `php:endpoint:${key(this.app)}${method} ${path}`;
  }

  private attrs(method: string, route: Route): Record<string, string | string[]> {
    const action = route.action;
    return {
      method,
      path: route.path,
      ...(route.name ? { route: route.name } : {}),
      ...(route.middleware.length ? { middleware: [...new Set(route.middleware)].map((m) => (m.includes('\\') ? shortName(m) : m)) } : {}),
      ...(route.domain ? { domain: route.domain } : {}),
      ...(action.type === 'controller' ? { handler: `${shortName(action.cls)}@${action.method}` } : {}),
    };
  }

  private handler(id: string, route: Route): void {
    const action = route.action;
    const project = this.scan.reader;
    if (action.type === 'view' || action.type === 'inertia') return this.page(id, action.type, action.name, route.site);
    if (action.type === 'closure') {
      return this.link(id, this.scan.walked(action.file.rel, (walk) => walk.closure(action.node, action.file, undefined, true)), true);
    }
    if (action.type !== 'controller') return;
    const cls = project.find(action.cls, this.app);
    if (!cls) {
      if (project.isOwnName(action.cls, this.app)) this.missing(id, route, action.cls, `${shortName(action.cls)} is not in the project`);
      return;
    }
    if (!project.method(cls, action.method)) {
      if (project.isComplete(cls)) this.missing(id, route, `${action.cls}@${action.method}`, `${shortName(action.cls)} has no method ${action.method}()`);
      return;
    }
    this.link(id, this.effects(cls, [action.method], true), true);
  }

  private missing(id: string, route: Route, target: string, why: string): void {
    this.scan.emitter.issue({
      kind: 'php/missing-handler',
      severity: 'error',
      message: `${route.methods[0]} ${route.path}: ${why}`,
      target,
      file: route.site.file,
      line: route.site.line,
      col: route.site.col,
      text: route.site.text,
      node: id,
    });
  }

  private effects(cls: PhpClass, methods: string[], entry: boolean): Effect[] {
    const cacheKey = `${cls.fqcn}::${methods.join()}`;
    let found = this.cache.get(cacheKey);
    if (!found) {
      found = this.scan.walked(cls.file.rel, (walk) => {
        for (const method of methods) walk.method(cls, method, entry);
      });
      this.cache.set(cacheKey, found);
    }
    return found;
  }

  // ---- what a handler did ---------------------------------------------------------------------

  private link(from: string, effects: Effect[], pages: boolean): void {
    const emit = this.scan.emitter;
    for (const effect of effects) {
      this.scan.attributed(effect.site);
      const evidence = [effect.site];
      switch (effect.kind) {
        case 'reads':
        case 'writes':
          emit.link({ kind: effect.kind, from, to: this.scan.table(this.app, effect.table, effect.model), evidence });
          break;
        case 'http':
          emit.link({ kind: 'http', from, to: this.scan.service(effect.service), evidence, confidence: effect.inferred ? 'inferred' : 'declared' });
          break;
        case 'dispatch':
          this.dispatch(from, effect.cls, effect.site);
          break;
        case 'mail':
        case 'notification': {
          const to = this.worker(effect.cls, effect.kind);
          if (to !== from) emit.link({ kind: 'emits', from, to, evidence });
          break;
        }
        case 'command': {
          const cls = this.background.commands.get(effect.signature);
          if (cls) emit.link({ kind: 'emits', from, to: this.worker(cls, 'command'), evidence });
          break;
        }
        case 'view':
        case 'inertia':
          if (pages) this.page(from, effect.kind, effect.name, effect.site);
          break;
        case 'route':
          this.checkName(effect.name, effect.site, from);
          break;
      }
    }
  }

  private dispatch(from: string, cls: PhpClass, site: Evidence): void {
    const emit = this.scan.emitter;
    const listeners = this.background.listeners.get(lower(cls.fqcn));
    if (listeners) {
      for (const listener of listeners) {
        const to = this.worker(listener, 'listener');
        if (to !== from) emit.link({ kind: 'emits', from, to, evidence: [site], attrs: { event: shortName(cls.fqcn) } });
      }
      return;
    }
    const project = this.scan.reader;
    const role = this.background.roles.get(cls);
    const runs = !!project.method(cls, 'handle') || !!project.method(cls, '__invoke');
    const broadcast = project.ancestors(cls).some((a) => /ShouldBroadcast(Now)?$/.test(a));
    if (!role && !runs && !broadcast) return;
    const to = this.worker(cls, role ?? (runs ? 'job' : 'event'));
    if (to !== from) emit.link({ kind: 'emits', from, to, evidence: [site] });
  }

  private workerId(cls: PhpClass): string {
    return `php:function:${key(this.app)}${cls.fqcn}`;
  }

  /** The node of a job, listener, mail, notification or command; its own effects hang off it. */
  private worker(cls: PhpClass, role: Role): string {
    const id = this.workerId(cls);
    return this.scan.once(id, () => {
      const actual = this.background.roles.get(cls) ?? role;
      const signature = actual === 'command' ? [...this.background.commands].find(([, c]) => c === cls)?.[0] : undefined;
      this.scan.emitter.node({
        id,
        kind: 'function',
        name: signature ?? shortName(cls.fqcn),
        parent: this.app.id,
        file: cls.file.rel,
        line: cls.node.startPosition.row + 1,
        attrs: { role: actual, class: cls.fqcn },
      });
      if (actual !== 'event') this.link(id, this.effects(cls, entryMethods(cls, actual), false), false);
    });
  }

  private classes(): void {
    const classes = [...this.background.roles].sort((a, b) => compare(a[0].fqcn, b[0].fqcn));
    for (const [cls, role] of classes) this.worker(cls, role);
  }

  private closureId(name: string): string {
    return `php:function:${key(this.app)}command:${name}`;
  }

  private closures(): void {
    for (const command of closureCommands(this.scan.reader, this.app)) {
      const id = this.closureId(command.name);
      this.scan.emitter.node({ id, kind: 'function', name: command.name, parent: this.app.id, file: command.site.file, line: command.site.line, attrs: { role: 'command' } });
      this.link(id, this.scan.walked(command.file.rel, (walk) => walk.closure(command.closure, command.file, undefined, true)), false);
    }
  }

  // ---- pages ----------------------------------------------------------------------------------

  private page(from: string, type: 'view' | 'inertia', name: string, site: Evidence): void {
    if (name.includes('::')) return;
    const found = type === 'inertia' ? this.pages.get(name) : this.views.get(name.replace(/\//g, '.'));
    if (!found) {
      // an app that keeps its pages somewhere else is not missing them
      if (type === 'inertia' ? !this.pages.size : !this.views.size) return;
      this.scan.emitter.issue({ kind: 'php/unknown-page', severity: 'error', message: `No ${type === 'inertia' ? 'page' : 'view'} file for "${name}"`, target: name, file: site.file, line: site.line, col: site.col, text: site.text, node: from });
      return;
    }
    const component = type === 'inertia' ? name : `view:${name.replace(/\//g, '.')}`;
    const id = `php:screen:${key(this.app)}${component}`;
    this.scan.once(id, () => {
      this.scan.emitter.node({
        id,
        kind: 'screen',
        name: type === 'inertia' ? name : name.replace(/\//g, '.'),
        parent: this.app.id,
        file: found,
        line: 1,
        ...(this.scan.context.sourceFiles.includes(found) ? { entity: `file:${found}` } : {}),
      });
    });
    this.scan.emitter.link({ kind: 'renders', from, to: id, evidence: [site] });
  }

  // ---- schedule -------------------------------------------------------------------------------

  private schedule(): void {
    const emit = this.scan.emitter;
    const targets = new Map<string, { sites: Evidence[]; crons: Set<string> }>();
    const counts = new Map<string, number>();
    const commands = closureCommands(this.scan.reader, this.app);
    for (const entry of readSchedule(this.scan.reader, this.app)) {
      const target = entry.target;
      let id: string | undefined;
      if (target.kind === 'command') {
        const cls = this.background.commands.get(target.name);
        if (cls) id = this.worker(cls, 'command');
        else if (commands.some((c) => c.name === target.name)) id = this.closureId(target.name);
      } else if (target.kind === 'class') {
        const role = this.background.roles.get(target.cls);
        id = this.worker(target.cls, role ?? 'job');
        if (!role && target.method) this.link(id, this.effects(target.cls, [target.method], false), false);
      } else {
        const n = (counts.get(entry.file.rel) ?? 0) + 1;
        counts.set(entry.file.rel, n);
        id = `php:function:${key(this.app)}schedule:${target.name ?? `${entry.file.rel}:${n}`}`;
        emit.node({ id, kind: 'function', name: target.name ?? `scheduled closure ${n}`, parent: this.app.id, file: entry.site.file, line: entry.site.line, attrs: { role: 'closure' } });
        this.link(id, this.scan.walked(entry.file.rel, (walk) => walk.closure(target.node, entry.file, undefined, false)), false);
      }
      if (!id) continue;
      const found = targets.get(id) ?? { sites: [], crons: new Set<string>() };
      found.sites.push(entry.site);
      if (entry.cron) found.crons.add(entry.cron);
      targets.set(id, found);
    }
    if (!targets.size) return;
    const scheduler = `php:scheduler:${key(this.app) || '.'}`;
    emit.node({ id: scheduler, kind: 'scheduler', name: 'schedule', parent: this.app.id });
    for (const [to, { sites, crons }] of targets) {
      const all = [...crons].sort(compare);
      emit.link({ kind: 'triggers', from: scheduler, to, evidence: sites, ...(all.length ? { attrs: { schedule: all.length === 1 ? all[0]! : all } } : {}) });
    }
  }

  // ---- route names ----------------------------------------------------------------------------

  private known(name: string): boolean {
    if (this.named.has(name) || !this.routes.routes.length || name.includes('::') || name.includes('*') || FRAMEWORK_NAMES.test(name)) return true;
    for (const prefix of this.routes.unsure) if (name.startsWith(prefix.split('\u0000')[0]!)) return true;
    const first = name.split('.')[0]!;
    for (const required of this.app.require) if (required.slice(required.indexOf('/') + 1) === first) return true;
    return AUTH_NAMES.test(name) && (this.routes.auth || AUTH_PACKAGES.some((p) => this.app.require.has(p)));
  }

  private checkName(name: string, site: Evidence, from?: string): void {
    if (this.known(name)) return;
    this.scan.emitter.issue({ kind: 'php/unknown-route', severity: 'warn', message: `No route is named "${name}"`, target: name, file: site.file, line: site.line, col: site.col, text: site.text, ...(from ? { node: from } : {}) });
  }

  private front(): void {
    const ctx = this.scan.context;
    if (!usesZiggy(ctx, this.app)) return;
    const emit = this.scan.emitter;
    const screens = new Map([...this.pages].map(([name, rel]) => [rel, `php:screen:${key(this.app)}${name}`]));
    const uses: FrontUse[] = frontRoutes(ctx, this.app, (rel) => this.scan.reader.appOf(rel) === this.app);
    for (const use of uses) {
      const route = this.named.get(use.name);
      if (!route) {
        this.checkName(use.name, use.site);
        continue;
      }
      const kind = use.sends || !route.methods.includes('GET') ? 'http' : 'navigates';
      const screen = screens.get(use.rel);
      // a page file the code map does not read (.vue) has no entity to own the site, so it is named
      if (screen && this.scan.has(screen) && !ctx.sourceFiles.includes(use.rel)) emit.link({ kind, from: screen, to: route.id, evidence: [use.site] });
      else emit.linkFromSite({ kind, to: route.id, site: use.site, evidence: [use.site] });
    }
  }
}

/** PUT and PATCH are one handler under two verbs, shown once. */
const shownMethods = (route: Route): string[] => (route.methods.includes('PUT') && route.methods.includes('PATCH') ? route.methods.filter((m) => m !== 'PATCH') : route.methods);

/** "/events/{event?}" is served with and without its last part; "{a:slug}" binds by another column. */
function paths(path: string): string[] {
  const plain = path.replace(/\{(\w+):\w+(\??)\}/g, '{$1$2}');
  if (!plain.includes('?}')) return [plain];
  const full = plain.replace(/\?\}/g, '}');
  const without = plain.replace(/\/\{\w+\?\}/g, '') || '/';
  return [full, without];
}

const pack: LayPack = {
  name: 'php',
  detect(ctx) {
    if (typeof ctx.parse !== 'function') return { applies: false, reason: 'needs a lay that ships the PHP parser; update lay' };
    const manifest = ctx.glob('**/composer.json')[0];
    if (manifest) return { applies: true, reason: manifest };
    const first = ctx.glob('**/*.php')[0];
    return first ? { applies: true, reason: first } : { applies: false, reason: 'no composer.json or .php file' };
  },
  extract(ctx, emit) {
    new Scan(ctx, emit).run();
  },
  finalize(ctx, emit) {
    // a folder with a package.json too has its app node from the other packs; this joins it, or makes it
    for (const manifest of ctx.glob('**/composer.json')) {
      const dir = dirOf(manifest);
      const own = ctx.packages.find((p) => p.dir === dir);
      if (own) emit.node({ id: `code:app:${dir || '.'}`, kind: 'app', name: own.name ?? (dir.split('/').pop() || ctx.rootName), file: manifest, line: 1 });
    }
  },
};

export default pack;
