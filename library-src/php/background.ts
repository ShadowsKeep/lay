/** Work no request waits for: jobs, listeners, mail, notifications, console commands and the schedule. */
import type { Evidence } from '../../src/model/types.js';
import type { App, PhpClass, PhpFile, Project } from './project.js';
import { typeName } from './project.js';
import { type Node, type Step, arg, argsOf, arrayOf, chainOf, classRef, compare, field, kids, lower, stringOf, variableName } from './php.js';

export type Role = 'job' | 'listener' | 'mail' | 'notification' | 'command' | 'event';

export interface Background {
  roles: Map<PhpClass, Role>;
  /** By lower-cased event class. */
  listeners: Map<string, PhpClass[]>;
  /** By the command's name, the first word of its signature. */
  commands: Map<string, PhpClass>;
}

export const isTestPath = (rel: string): boolean => /(^|\/)tests?\//i.test(rel);

/** The class in "X::class" or "new X(..)". */
export function classNamed(project: Project, node: Node | undefined, file: PhpFile): PhpClass | undefined {
  if (node?.type === 'object_creation_expression') {
    const name = kids(node).find((c) => c.type === 'name' || c.type === 'qualified_name');
    return name ? project.find(project.resolve(name.text, file), file.app) : undefined;
  }
  return project.classOf(node, file);
}

const extendsOne = (project: Project, cls: PhpClass, pattern: RegExp): boolean => project.ancestors(cls).some((a) => pattern.test(a));

export function readBackground(project: Project, app: App): Background {
  const out: Background = { roles: new Map(), listeners: new Map(), commands: new Map() };
  const classes = project.all(app).filter((c) => !isTestPath(c.file.rel));

  const listen = (event: string | undefined, listener: PhpClass | undefined) => {
    if (!event || !listener) return;
    const key = lower(event);
    const list = out.listeners.get(key) ?? [];
    if (!list.includes(listener)) out.listeners.set(key, [...list, listener]);
  };
  const eventOf = (node: Node | undefined, file: PhpFile) => {
    const written = classRef(node);
    return written ? project.resolve(written, file) : undefined;
  };

  // EventServiceProvider::$listen
  for (const cls of classes) {
    for (const { key, value } of arrayOf(cls.properties.get('listen')?.value)) {
      const event = eventOf(key, cls.file);
      for (const entry of arrayOf(value)) listen(event, classNamed(project, arrayOf(entry.value)[0]?.value ?? entry.value, cls.file));
    }
  }
  // Event::listen(A::class, B::class)
  for (const file of project.files) {
    if (file.app !== app || isTestPath(file.rel)) continue;
    for (const call of file.root.descendantsOfType('scoped_call_expression')) {
      if (field(call, 'name')?.text !== 'listen' || !/(^|\\)Event$/.test(field(call, 'scope')?.text ?? '')) continue;
      const second = arg(call, 1);
      listen(eventOf(arg(call, 0), file), classNamed(project, arrayOf(second)[0]?.value ?? second, file));
    }
  }
  // listeners Laravel finds by the type of handle()'s first parameter
  for (const cls of classes) {
    if (!/\\Listeners\\/.test(cls.fqcn) || cls.abstract) continue;
    const handle = cls.methods.get('handle') ?? cls.methods.get('__invoke');
    const first = handle && kids(field(handle, 'parameters') ?? handle)[0];
    const written = first && typeName(field(first, 'type'));
    if (written) listen(project.resolve(written, cls.file), cls);
  }
  const listening = new Set([...out.listeners.values()].flat());

  for (const cls of classes) {
    if (cls.abstract || cls.kind !== 'class') continue;
    const runs = !!project.method(cls, 'handle') || !!project.method(cls, '__invoke');
    let role: Role | undefined;
    if (extendsOne(project, cls, /(^|\\)Mailable$/)) role = 'mail';
    else if (extendsOne(project, cls, /^Illuminate\\Notifications\\Notification$/)) role = 'notification';
    else if (extendsOne(project, cls, /^Illuminate\\Console\\Command$/)) role = 'command';
    else if (listening.has(cls) || (/\\Listeners\\/.test(cls.fqcn) && runs)) role = 'listener';
    else if (runs && (/\\Jobs\\/.test(cls.fqcn) || extendsOne(project, cls, /(^|\\)ShouldQueue$/))) role = 'job';
    if (!role) continue;
    out.roles.set(cls, role);
    if (role === 'command') {
      const written = stringOf(cls.properties.get('signature')?.value) ?? stringOf(cls.properties.get('name')?.value);
      const name = written?.trim().split(/\s/)[0];
      if (name) out.commands.set(name, cls);
    }
  }
  return out;
}

/** The methods the framework itself calls on a class of that role. */
export function entryMethods(cls: PhpClass, role: Role): string[] {
  if (role === 'mail') return ['build', 'envelope', 'content', 'attachments'];
  if (role === 'notification') return [...cls.methods.keys()].filter((name) => name.startsWith('to') || name === 'via').sort(compare);
  return ['handle', '__invoke'];
}

// ---------------------------------------------------------------------------------------------
// commands written as closures, and the schedule
// ---------------------------------------------------------------------------------------------

export interface ClosureCommand {
  name: string;
  closure: Node;
  file: PhpFile;
  site: Evidence;
}

export function closureCommands(project: Project, app: App): ClosureCommand[] {
  const file = project.file(project.inApp(app, 'routes/console.php'));
  if (!file) return [];
  const out: ClosureCommand[] = [];
  for (const call of file.root.descendantsOfType('scoped_call_expression')) {
    if (field(call, 'name')?.text !== 'command' || !/(^|\\)Artisan$/.test(field(call, 'scope')?.text ?? '')) continue;
    const name = stringOf(arg(call, 0))?.trim().split(/\s/)[0];
    const closure = arg(call, 1);
    if (name && closure) out.push({ name, closure, file, site: project.evidence(file, field(call, 'name')!) });
  }
  return out;
}

export type Target =
  | { kind: 'command'; name: string }
  | { kind: 'class'; cls: PhpClass; method?: string }
  | { kind: 'closure'; node: Node; name?: string };

export interface Scheduled {
  target: Target;
  /** A cron pattern; missing when the code works the time out as it runs. */
  cron?: string;
  file: PhpFile;
  site: Evidence;
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const EVERY_MINUTES: Record<string, string> = { everyminute: '*', everytwominutes: '*/2', everythreeminutes: '*/3', everyfourminutes: '*/4', everyfiveminutes: '*/5', everytenminutes: '*/10', everyfifteenminutes: '*/15', everythirtyminutes: '*/30' };
const EVERY_HOURS: Record<string, string> = { everytwohours: '*/2', everythreehours: '*/3', everyfourhours: '*/4', everysixhours: '*/6', everyoddhour: '1-23/2' };

/** The cron pattern the frequency methods of a schedule chain build, mirroring Laravel's. */
export function cronOf(steps: Step[]): string | undefined {
  let parts = ['*', '*', '*', '*', '*'];
  let unknown = false;
  const value = (node: Node | undefined): string | undefined => {
    if (!node) return undefined;
    if (node.type === 'integer') return node.text;
    if (node.type === 'class_constant_access_expression') {
      const day = DAYS.indexOf(lower(kids(node)[1]?.text ?? ''));
      return day >= 0 ? String(day) : undefined;
    }
    if (node.type === 'array_creation_expression') {
      const items = arrayOf(node).map((e) => value(e.value));
      return items.every((i) => i !== undefined) ? items.join(',') : undefined;
    }
    return stringOf(node);
  };
  for (const step of steps) {
    const method = lower(step.name);
    const written = (index: number, fallback: string): string => {
      const node = arg(step.node, index);
      if (!node) return fallback;
      const text = value(node);
      if (text === undefined) unknown = true;
      return text ?? fallback;
    };
    const at = (time: string) => {
      const [hour = '0', minute = '0'] = time.split(':');
      parts[0] = String(Number(minute));
      parts[1] = String(Number(hour));
    };
    const day = DAYS.indexOf(method.replace(/s$/, ''));
    if (EVERY_MINUTES[method]) parts[0] = EVERY_MINUTES[method]!;
    else if (EVERY_HOURS[method]) parts.splice(0, 2, written(0, '0'), EVERY_HOURS[method]!);
    else if (day >= 0 && method.endsWith('s')) parts[4] = String(day);
    else if (method === 'hourly') parts[0] = '0';
    else if (method === 'hourlyat') parts[0] = written(0, '0');
    else if (method === 'daily') parts.splice(0, 2, '0', '0');
    else if (method === 'at' || method === 'dailyat') at(written(0, '0:0'));
    else if (method === 'twicedaily') parts.splice(0, 2, '0', `${written(0, '1')},${written(1, '13')}`);
    else if (method === 'weekly') parts.splice(0, 5, '0', '0', '*', '*', '0');
    else if (method === 'weeklyon') {
      parts[4] = written(0, '1');
      at(written(1, '0:0'));
    } else if (method === 'monthly') parts.splice(0, 3, '0', '0', '1');
    else if (method === 'monthlyon') {
      parts[2] = written(0, '1');
      at(written(1, '0:0'));
    } else if (method === 'twicemonthly') parts.splice(0, 3, '0', '0', `${written(0, '1')},${written(1, '16')}`);
    else if (method === 'lastdayofmonth') {
      parts[2] = 'L';
      at(written(0, '0:0'));
    } else if (method === 'quarterly') parts.splice(0, 4, '0', '0', '1', '1-12/3');
    else if (method === 'yearly') parts.splice(0, 4, '0', '0', '1', '1');
    else if (method === 'yearlyon') {
      parts[3] = written(0, '1');
      parts[2] = written(1, '1');
      at(written(2, '0:0'));
    } else if (method === 'weekdays') parts[4] = '1-5';
    else if (method === 'weekends') parts[4] = '6,0';
    else if (method === 'days') parts[4] = argsOf(step.node).length > 1 ? argsOf(step.node).map((a) => value(a.value) ?? '*').join(',') : written(0, '*');
    else if (method === 'cron') {
      const text = written(0, '').trim();
      if (text) parts = text.split(/\s+/);
    } else if (method === 'everysecond' || /^every\w+seconds$/.test(method)) unknown = true;
  }
  return unknown ? undefined : parts.join(' ');
}

/** The frequency steps of every `Schedule::daily()->group(..)` a call is written in. */
function groupSteps(call: Node): Step[] {
  const out: Step[] = [];
  for (let at = call.parent; at; at = at.parent) {
    if (at.type !== 'anonymous_function' && at.type !== 'arrow_function') continue;
    // closure -> argument -> arguments -> the call it is handed to
    const owner = at.parent?.parent?.parent;
    if (owner && /_call_expression$/.test(owner.type) && field(owner, 'name')?.text === 'group') out.unshift(...chainOf(owner).steps.slice(0, -1));
  }
  return out;
}

export function readSchedule(project: Project, app: App): Scheduled[] {
  const files = new Set<PhpFile>();
  for (const path of ['routes/console.php', 'bootstrap/app.php', 'app/Console/Kernel.php']) {
    const file = project.file(project.inApp(app, path));
    if (file) files.add(file);
  }
  for (const cls of project.all(app)) if (/ServiceProvider$/.test(cls.parent ?? '') && /\bSchedule\b/.test(cls.node.text)) files.add(cls.file);

  const out: Scheduled[] = [];
  for (const file of [...files].sort((a, b) => compare(a.rel, b.rel))) {
    for (const call of file.root.descendantsOfType(['scoped_call_expression', 'member_call_expression'])) {
      const scope = field(call, 'scope')?.text ?? '';
      const onSchedule = call.type === 'scoped_call_expression' ? /(^|\\)(Schedule|Artisan)$/.test(scope) : variableName(field(call, 'object')) === 'schedule';
      if (!onSchedule) continue;
      // the outermost call of the chain this one starts
      let outer = call;
      while (outer.parent && /member_call_expression$/.test(outer.parent.type) && field(outer.parent, 'object')?.startIndex === outer.startIndex) outer = outer.parent;
      const [first, ...rest] = chainOf(outer).steps;
      if (!first) continue;
      const target = targetOf(project, file, scope, first, rest);
      if (!target) continue;
      const often = [...groupSteps(outer), ...rest];
      // a closure command only counts when something says how often
      if (/(^|\\)Artisan$/.test(scope) && !often.some((s) => /^(every|hourly|daily|weekly|monthly|quarterly|yearly|twice|cron|at$)/i.test(s.name))) continue;
      const cron = cronOf(often);
      out.push({ target, ...(cron ? { cron } : {}), file, site: project.evidence(file, field(first.node, 'name') ?? first.node) });
    }
  }
  return out;
}

function targetOf(project: Project, file: PhpFile, scope: string, first: Step, rest: Step[]): Target | undefined {
  const method = lower(first.name);
  const value = arg(first.node, 0);
  const text = () => stringOf(value)?.trim().split(/\s/)[0];
  if (/(^|\\)Artisan$/.test(scope)) {
    const name = method === 'command' ? text() : undefined;
    return name ? { kind: 'command', name } : undefined;
  }
  if (!value) return undefined;
  if (method === 'command') {
    const cls = classNamed(project, value, file);
    if (cls) return { kind: 'class', cls };
    const name = text();
    return name ? { kind: 'command', name } : undefined;
  }
  if (method === 'job') {
    const cls = classNamed(project, value, file);
    return cls ? { kind: 'class', cls } : undefined;
  }
  if (method !== 'call') return undefined;
  if (value.type === 'anonymous_function' || value.type === 'arrow_function') {
    const named = rest.find((s) => /^(name|description)$/.test(s.name));
    const name = named && stringOf(arg(named.node, 0));
    return { kind: 'closure', node: value, ...(name ? { name } : {}) };
  }
  if (value.type === 'array_creation_expression') {
    const [target, action] = arrayOf(value).map((e) => e.value);
    const cls = classNamed(project, target, file);
    const name = stringOf(action);
    return cls && name ? { kind: 'class', cls, method: name } : undefined;
  }
  const cls = classNamed(project, value, file);
  return cls ? { kind: 'class', cls, method: '__invoke' } : undefined;
}
