/** The PHP files of a scan, the composer apps they belong to and an index of their classes. */
import type { Evidence } from '../../src/model/types.js';
import type { PackContext } from '../../src/system/types.js';
import { type Node, arg, child, classRef, compare, dirOf, field, joinPath, kids, lower, shortName, stringOf } from './php.js';

export interface App {
  /** Folder of composer.json, "" for the root. */
  dir: string;
  id: string;
  name: string;
  require: Set<string>;
  /** [namespace prefix, folder] from autoload.psr-4. */
  psr4: Array<[string, string]>;
  hasPackageJson: boolean;
}

export interface PhpFile {
  rel: string;
  root: Node;
  app?: App;
  namespace: string;
  /** Lower-cased alias -> imported name. */
  uses: Map<string, string>;
}

export interface PhpClass {
  fqcn: string;
  kind: 'class' | 'trait' | 'interface' | 'enum';
  abstract: boolean;
  file: PhpFile;
  node: Node;
  parent?: string;
  interfaces: string[];
  traits: string[];
  /** By lower-cased name. */
  methods: Map<string, Node>;
  constants: Map<string, Node>;
  properties: Map<string, { value?: Node; type?: string }>;
}

const DECLARATIONS: Record<string, PhpClass['kind']> = {
  class_declaration: 'class',
  trait_declaration: 'trait',
  interface_declaration: 'interface',
  enum_declaration: 'enum',
};

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The written class name of a type: "?Event" -> "Event". Unions and built-in types give nothing. */
export function typeName(node: Node | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'named_type') return kids(node)[0]?.text;
  if (node.type === 'optional_type') return typeName(kids(node)[0]);
  return undefined;
}

export class Project {
  readonly apps: App[] = [];
  readonly files: PhpFile[] = [];
  private readonly byRel = new Map<string, PhpFile>();
  /** lower-cased fqcn -> the classes of that name (one per app, mostly). */
  private readonly classes = new Map<string, PhpClass[]>();

  constructor(readonly ctx: PackContext) {
    this.readApps();
    for (const rel of ctx.glob('**/*.php')) {
      if (rel.endsWith('.blade.php') || this.generated(rel)) continue;
      const tree = ctx.parse(rel, 'php');
      if (!tree) continue;
      const file: PhpFile = { rel, root: tree.rootNode, namespace: '', uses: new Map(), app: this.appOf(rel) };
      this.files.push(file);
      this.byRel.set(rel, file);
      this.index(file, tree.rootNode);
    }
  }

  private readApps(): void {
    for (const manifest of this.ctx.glob('**/composer.json')) {
      const json = this.ctx.readJson<unknown>(manifest);
      if (!isRecord(json)) continue;
      const dir = dirOf(manifest);
      const require = new Set<string>();
      for (const key of ['require', 'require-dev']) {
        const deps = json[key];
        if (isRecord(deps)) for (const name of Object.keys(deps)) require.add(lower(name));
      }
      const psr4: Array<[string, string]> = [];
      const autoload = isRecord(json.autoload) && isRecord(json.autoload['psr-4']) ? json.autoload['psr-4'] : {};
      for (const [prefix, folders] of Object.entries(autoload)) {
        for (const folder of Array.isArray(folders) ? folders : [folders]) if (typeof folder === 'string') psr4.push([prefix, joinPath(dir, folder) ?? '']);
      }
      const pkg = this.ctx.packages.find((p) => p.dir === dir);
      const own = typeof json.name === 'string' && json.name !== 'laravel/laravel' ? json.name : undefined;
      const name = pkg?.name ?? own ?? (dir ? shortName(dir.split('/').join('\\')) : this.ctx.rootName);
      this.apps.push({ dir, id: `code:app:${dir || '.'}`, name, require, psr4, hasPackageJson: !!pkg });
    }
    // the innermost app first
    this.apps.sort((a, b) => b.dir.length - a.dir.length || compare(a.dir, b.dir));
  }

  /**
   * Files tools write: IDE helpers declare the project's classes and the framework's a second time, and
   * the framework's caches can hold the values of secret settings.
   */
  private generated(rel: string): boolean {
    if (/(^|\/)(_ide_helper[\w]*|\.phpstorm\.meta)\.php$/.test(rel)) return true;
    const app = this.appOf(rel);
    const inside = app?.dir ? rel.slice(app.dir.length + 1) : rel;
    return /^(bootstrap\/cache|storage)\//.test(inside);
  }

  appOf(rel: string): App | undefined {
    return this.apps.find((a) => a.dir === '' || rel.startsWith(`${a.dir}/`));
  }

  file(rel: string | undefined): PhpFile | undefined {
    return rel === undefined ? undefined : this.byRel.get(rel);
  }

  /** A path inside an app, root-relative. */
  inApp(app: App | undefined, path: string): string {
    return joinPath(app?.dir ?? '', path) ?? path;
  }

  private index(file: PhpFile, node: Node): void {
    for (const statement of kids(node)) {
      if (statement.type === 'namespace_definition') {
        file.namespace = field(statement, 'name')?.text ?? '';
        const body = field(statement, 'body');
        if (body) this.index(file, body);
      } else if (statement.type === 'namespace_use_declaration') this.addUses(file, statement);
      else if (DECLARATIONS[statement.type]) this.addClass(file, statement, DECLARATIONS[statement.type]!);
      else if (statement.type === 'if_statement' || statement.type === 'compound_statement') this.index(file, statement);
    }
  }

  private addUses(file: PhpFile, declaration: Node): void {
    // function and constant imports do not name classes
    if (declaration.children.some((c) => c.type === 'function' || c.type === 'const')) return;
    const group = child(declaration, 'namespace_use_group');
    const prefix = group ? `${child(declaration, 'namespace_name')?.text ?? ''}\\` : '';
    for (const clause of kids(group ?? declaration).filter((c) => c.type === 'namespace_use_clause')) {
      const [first] = kids(clause);
      if (!first) continue;
      const full = prefix + first.text.replace(/^\\/, '');
      file.uses.set(lower(field(clause, 'alias')?.text ?? shortName(full)), full);
    }
  }

  /** The full name a written one means in that file. */
  resolve(written: string, file: PhpFile): string {
    if (written.startsWith('\\')) return written.slice(1);
    const [head = '', ...rest] = written.split('\\');
    const used = file.uses.get(lower(head));
    if (used) return [used, ...rest].join('\\');
    return file.namespace ? `${file.namespace}\\${written}` : written;
  }

  private addClass(file: PhpFile, node: Node, kind: PhpClass['kind']): void {
    const short = field(node, 'name')?.text;
    if (!short) return;
    const names = (clause: string) => kids(child(node, clause) ?? node).filter(() => !!child(node, clause)).map((n) => this.resolve(n.text, file));
    const cls: PhpClass = {
      fqcn: file.namespace ? `${file.namespace}\\${short}` : short,
      kind,
      abstract: !!child(node, 'abstract_modifier'),
      file,
      node,
      interfaces: names('class_interface_clause'),
      traits: [],
      methods: new Map(),
      constants: new Map(),
      properties: new Map(),
    };
    const [parent] = names('base_clause');
    if (parent && kind === 'class') cls.parent = parent;
    for (const member of kids(field(node, 'body') ?? node)) {
      if (member.type === 'method_declaration') {
        const name = field(member, 'name')?.text;
        if (!name) continue;
        cls.methods.set(lower(name), member);
        if (lower(name) === '__construct') this.addPromoted(cls, member);
      } else if (member.type === 'use_declaration') {
        cls.traits.push(...kids(member).filter((n) => n.type === 'name' || n.type === 'qualified_name').map((n) => this.resolve(n.text, file)));
      } else if (member.type === 'const_declaration') {
        for (const element of kids(member).filter((n) => n.type === 'const_element')) {
          const [name, value] = kids(element);
          if (name && value) cls.constants.set(name.text, value);
        }
      } else if (member.type === 'property_declaration') {
        const type = typeName(field(member, 'type'));
        for (const element of kids(member).filter((n) => n.type === 'property_element')) {
          const name = field(element, 'name')?.text.slice(1) ?? kids(element)[0]?.text.slice(1);
          if (name) cls.properties.set(name, { value: field(element, 'default_value') ?? kids(element)[1], type: type ? this.resolve(type, file) : undefined });
        }
      }
    }
    const key = lower(cls.fqcn);
    this.classes.set(key, [...(this.classes.get(key) ?? []), cls]);
  }

  private addPromoted(cls: PhpClass, constructor: Node): void {
    for (const param of kids(field(constructor, 'parameters') ?? constructor)) {
      if (param.type !== 'property_promotion_parameter') continue;
      const name = field(param, 'name')?.text.slice(1);
      const type = typeName(field(param, 'type'));
      if (name) cls.properties.set(name, { type: type ? this.resolve(type, cls.file) : undefined });
    }
  }

  find(fqcn: string, app: App | undefined): PhpClass | undefined {
    const found = this.classes.get(lower(fqcn));
    return found?.find((c) => c.file.app === app) ?? found?.[0];
  }

  all(app: App | undefined): PhpClass[] {
    const out: PhpClass[] = [];
    for (const list of this.classes.values()) for (const c of list) if (c.file.app === app) out.push(c);
    return out.sort((a, b) => compare(a.fqcn, b.fqcn) || compare(a.file.rel, b.file.rel));
  }

  /** The class and what it extends, as far as the project has them. */
  lineage(cls: PhpClass): PhpClass[] {
    const out = [cls];
    for (let at = cls; at.parent; ) {
      const up = this.find(at.parent, cls.file.app);
      if (!up || out.includes(up)) break;
      out.push((at = up));
    }
    return out;
  }

  /** Every class name this one is, by inheritance: parents and interfaces, project or not. */
  ancestors(cls: PhpClass): string[] {
    return this.lineage(cls).flatMap((c) => [...(c.parent ? [c.parent] : []), ...c.interfaces]);
  }

  method(cls: PhpClass, name: string, seen = new Set<PhpClass>()): { cls: PhpClass; node: Node } | undefined {
    const key = lower(name);
    for (const at of this.lineage(cls)) {
      if (seen.has(at)) continue;
      seen.add(at);
      const own = at.methods.get(key);
      if (own) return { cls: at, node: own };
      for (const trait of at.traits) {
        const from = this.find(trait, at.file.app);
        const hit = from && this.method(from, name, seen);
        if (hit) return hit;
      }
    }
    return undefined;
  }

  /** Whether every parent and trait is in the project (or a base that adds no actions), so "not there" is certain. */
  isComplete(cls: PhpClass, seen = new Set<PhpClass>()): boolean {
    const harmless = /^(Illuminate\\Routing\\Controller|Illuminate\\Foundation\\Bus\\DispatchesJobs|Illuminate\\Foundation\\Validation\\ValidatesRequests|Illuminate\\Foundation\\Auth\\Access\\AuthorizesRequests)$/;
    return this.lineage(cls).every((at) => {
      if (seen.has(at)) return true;
      seen.add(at);
      // a syntax error can swallow the very method that is looked for
      if (at.file.root.hasError || at.methods.has('__call')) return false;
      if (at.parent && !harmless.test(at.parent) && !this.find(at.parent, cls.file.app)) return false;
      return at.traits.every((name) => {
        if (harmless.test(name)) return true;
        const trait = this.find(name, at.file.app);
        return !!trait && this.isComplete(trait, seen);
      });
    });
  }

  /** Whether the app's autoload says a class of this name would be in the project. */
  isOwnName(fqcn: string, app: App | undefined): boolean {
    return (app?.psr4 ?? []).some(([prefix]) => prefix !== '' && fqcn.startsWith(prefix));
  }

  /** A class constant's text, "self::X" and "Other::X" alike. */
  constant(scope: Node, name: string, file: PhpFile, self: PhpClass | undefined, depth = 0): string | undefined {
    const cls = scope.type === 'relative_scope' ? self : this.find(this.resolve(scope.text, file), file.app);
    for (const at of cls ? this.lineage(cls) : []) {
      const value = at.constants.get(name);
      if (value) return stringOf(value, { constant: (s, n) => (depth < 5 ? this.constant(s, n, at.file, at, depth + 1) : undefined) });
    }
    return undefined;
  }

  evidence(file: PhpFile, node: Node): Evidence {
    const at = node.startPosition;
    return this.ctx.evidenceAtLine(file.rel, at.row + 1, at.column + 1);
  }

  /** The file a path expression names: a literal, __DIR__ . '/x', base_path('x'). Root-relative. */
  pathOf(node: Node | undefined, file: PhpFile, self?: PhpClass): string | undefined {
    const appDir = file.app?.dir ?? '';
    const absolute = '\u0001';
    const text = stringOf(node, {
      dir: `${absolute}${dirOf(file.rel)}`,
      constant: (s, n) => this.constant(s, n, file, self),
      call: (call) => {
        const name = field(call, 'function')?.text.replace(/^\\/, '');
        const folder = name === 'base_path' ? '' : name === 'app_path' ? 'app' : name === 'resource_path' ? 'resources' : undefined;
        if (folder === undefined) return undefined;
        const rest = arg(call, 0);
        const tail = rest ? stringOf(rest) : '';
        return tail === undefined ? undefined : `${absolute}${[appDir, folder, tail].filter(Boolean).join('/')}`;
      },
    });
    if (text === undefined) return undefined;
    return text.startsWith(absolute) ? joinPath(text.slice(1)) : joinPath(appDir, text);
  }

  /** The class "X::class" names in that file. */
  classOf(node: Node | undefined, file: PhpFile): PhpClass | undefined {
    const written = classRef(node);
    return written ? this.find(this.resolve(written, file), file.app) : undefined;
  }
}
