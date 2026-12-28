/**
 * Supabase on lay's system map: the database with its tables and functions (from the migrations), the
 * edge functions and how they are reached, storage buckets, and what every part of the code reads and
 * writes.
 *
 * One folder can hold several repositories. A repository without a "supabase/" folder of its own is
 * joined to another one's table only when that is the only Supabase project and it declares the table.
 */
import type ts from 'typescript';
import type { Evidence } from '../../src/model/types.js';
import { type AccessOp, encodeDetail } from '../../src/system/access-detail.js';
import type { LayPack, PackContext, PackEmitter, PackageInfo } from '../../src/system/types.js';
import { baseName, dirName, fileEntity, filesWith, folderEntity, literal, props, under } from '../shared/ast.js';
import { SUPABASE_URL_ENV, edgeFunctionId, edgeFunctionOf } from '../shared/supabase.js';
import { type Schema, readSchema } from './migrations.js';

const SDK = ['@supabase/supabase-js', '@supabase/ssr'];
const usesSdk = (pkg: PackageInfo | undefined): boolean => !!pkg && SDK.some((name) => pkg.deps.includes(name));

const migrations = (ctx: PackContext): string[] => ctx.glob('**/supabase/migrations/*.sql');
const functionEntries = (ctx: PackContext): string[] => ctx.glob('**/supabase/functions/*/index.{ts,tsx,js,mjs}').filter((f) => edgeFunctionOf(f));
const rootOfMigration = (rel: string): string => rel.replace(/(^|\/)supabase\/migrations\/[^/]+$/, '');

interface Project {
  root: string;
  repository: string;
  system: string;
  database: string;
  schema: Schema;
  functions: Set<string>;
}

const key = (root: string): string => root || '.';

function at(ctx: PackContext, where: { file: string; line: number }): Evidence {
  return ctx.evidenceAtLine(where.file, where.line);
}

function emitProject(ctx: PackContext, emit: PackEmitter, root: string, files: string[], entries: string[]): Project {
  const schema = readSchema(files.map((file) => ({ file, text: ctx.readText(file) ?? '' })));
  const label = root ? baseName(root) : ctx.rootName;
  const first = files[0] ?? entries[0];
  const system = emit.node({ id: `supabase:system:${key(root)}`, kind: 'system', name: `Supabase ${label}`, file: first, line: 1 });
  const database = emit.node({ id: `supabase:datastore:${key(root)}`, kind: 'datastore', name: `Database ${label}`, parent: system, file: first, line: 1 });
  const project: Project = { root, repository: ctx.repositoryFor(first), system, database, schema, functions: new Set() };

  const prefix = root ? `${root}:` : '';
  const tableId = (name: string) => `supabase:object:${prefix}${name}`;
  const rpcId = (name: string) => `supabase:rpc:${prefix}${name}`;
  for (const [name, table] of schema.tables) {
    emit.node({ id: tableId(name), kind: 'object', name, parent: database, file: table.file, line: table.line, ...(table.view ? { attrs: { view: true } } : {}) });
  }
  for (const [name, fn] of schema.functions) {
    const id = emit.node({ id: rpcId(name), kind: 'function', name: `${name}()`, parent: database, file: fn.file, line: fn.line, tags: ['database'] });
    for (const touch of fn.touches) {
      if (!schema.tables.has(touch.table)) continue;
      emit.link({ kind: touch.write ? 'writes' : 'reads', from: id, to: tableId(touch.table), evidence: [at(ctx, touch)], confidence: 'inferred' });
    }
  }
  for (const trigger of schema.triggers) {
    if (schema.tables.has(trigger.table) && schema.functions.has(trigger.fn)) {
      emit.link({ kind: 'triggers', from: tableId(trigger.table), to: rpcId(trigger.fn), evidence: [at(ctx, trigger)] });
    }
  }

  for (const entry of entries) {
    const found = edgeFunctionOf(entry)!;
    const text = ctx.readText(entry) ?? '';
    const served = /\b(Deno\.serve|serve)\s*\(/.exec(text);
    const id = emit.node({
      id: edgeFunctionId(root, found.name),
      kind: 'function',
      name: found.name,
      parent: system,
      file: entry,
      line: served ? text.slice(0, served.index).split('\n').length : 1,
      entity: folderEntity(ctx, found.dir) ?? fileEntity(ctx, entry),
      attrs: { runtime: 'edge', path: `/functions/v1/${found.name}` },
    });
    project.functions.add(found.name);
    for (const path of [`/functions/v1/${found.name}`, `/functions/v1/${found.name}/[...path]`]) {
      emit.endpoint({ nodeId: id, method: '*', path, baseEnv: SUPABASE_URL_ENV });
    }
  }

  for (const job of schema.jobs) {
    const clock = emit.node({ id: `supabase:scheduler:${prefix}${job.name}`, kind: 'scheduler', name: `${job.name} (${job.schedule})`, parent: database, file: job.file, line: job.line, attrs: { schedule: job.schedule } });
    const to = job.edge && project.functions.has(job.edge) ? edgeFunctionId(root, job.edge) : job.fn && schema.functions.has(job.fn) ? rpcId(job.fn) : undefined;
    if (to) emit.link({ kind: 'triggers', from: clock, to, evidence: [at(ctx, job)] });
  }
  return project;
}

/**
 * A variable that an example file gives the address of one edge function ("…/functions/v1/api"): code
 * that calls through it calls that function.
 */
function bindAddresses(ctx: PackContext, emit: PackEmitter, projects: readonly Project[]): void {
  const found = new Map<string, Set<string>>();
  const other = new Set<string>();
  for (const file of ctx.glob(['**/.env.{example,sample,template}', '**/.env.*.example'])) {
    for (const text of (ctx.readText(file) ?? '').split('\n')) {
      const line = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*["']?([^"'\s#]*)/.exec(text);
      if (!line || !line[2]) continue;
      const name = /\/functions\/v1\/([A-Za-z0-9_-]+)\/?$/.exec(line[2])?.[1];
      if (!name) other.add(line[1]);
      else found.set(line[1], (found.get(line[1]) ?? new Set()).add(name));
    }
  }
  for (const [variable, names] of found) {
    if (names.size !== 1 || other.has(variable)) continue;
    const [name] = names;
    const owners = projects.filter((p) => p.functions.has(name));
    if (owners.length === 1) emit.bindEnv(variable, edgeFunctionId(owners[0].root, name));
  }
}

const READ: ReadonlySet<string> = new Set(['select']);
const WRITE: Record<string, AccessOp> = { insert: 'create', update: 'update', upsert: 'upsert', delete: 'delete' };
const FILTERS = /^(eq|neq|gt|gte|lt|lte|like|ilike|is|in|contains|containedBy|overlaps|order)$/;
const NOT_TABLES = /^(Array|Buffer|Object|Set|Map|Uint8Array|Int8Array|Float32Array)$/;

interface Use {
  op: AccessOp;
  write: boolean;
  fields: string[];
  where: string[];
  dynamic: boolean;
}

/** What a chain after `.from('x')` does: ".update({a}).eq('id', …)" writes "a" where "id". */
function chain(ctx: PackContext, from: ts.CallExpression): Use | undefined {
  const { ts } = ctx;
  let op: AccessOp | undefined;
  let selected: string[] = [];
  const written: string[] = [];
  const where: string[] = [];
  let dynamic = false;
  for (let at: ts.Node = from; ts.isPropertyAccessExpression(at.parent) && ts.isCallExpression(at.parent.parent); at = at.parent.parent) {
    const method = at.parent.name.text;
    const call = at.parent.parent;
    const [first] = call.arguments;
    if (method in WRITE) {
      op = WRITE[method];
      for (const row of first && ts.isArrayLiteralExpression(first) ? first.elements : first ? [first] : []) {
        if (!ts.isObjectLiteralExpression(row)) dynamic = true;
        else {
          if (row.properties.some((p) => ts.isSpreadAssignment(p))) dynamic = true;
          written.push(...props(ctx, row).keys());
        }
      }
    } else if (READ.has(method)) {
      const columns = literal(ctx, first);
      if (columns && columns !== '*') selected = columns.split(/,(?![^(]*\))/).map((c) => c.trim()).filter((c) => c && !c.includes('(') && c !== '*');
      op ??= 'find';
    } else if (FILTERS.test(method) && method !== 'order') {
      const column = literal(ctx, first);
      if (column) where.push(column);
    } else if (method === 'match') where.push(...props(ctx, first).keys());
  }
  if (!op) return undefined;
  const write = op !== 'find';
  return { op, write, fields: write ? written : selected, where, dynamic };
}

/** "db.schema('billing').from('x')" means billing.x. */
function schemaOf(ctx: PackContext, receiver: ts.Expression): string {
  const { ts } = ctx;
  if (ts.isCallExpression(receiver) && ts.isPropertyAccessExpression(receiver.expression) && receiver.expression.name.text === 'schema') {
    const name = literal(ctx, receiver.arguments[0]);
    if (name && name !== 'public') return `${name}.`;
  }
  return '';
}

/** The declared table a name means: itself, or the only one of that name in another schema. */
function tableOf(schema: Schema, name: string): string | undefined {
  if (schema.tables.has(name)) return name;
  if (name.includes('.')) return undefined;
  const others = [...schema.tables.keys()].filter((key) => key.endsWith(`.${name}`));
  return others.length === 1 ? others[0] : undefined;
}

class Code {
  private readonly made = new Set<string>();

  constructor(
    private readonly ctx: PackContext,
    private readonly emit: PackEmitter,
    private readonly projects: readonly Project[],
  ) {}

  private own(file: string): Project | undefined {
    const repository = this.ctx.repositoryFor(file);
    const near = this.projects.filter((p) => p.repository === repository);
    const above = near.filter((p) => under(file, p.root)).sort((a, b) => b.root.length - a.root.length);
    return above[0] ?? (near.length === 1 ? near[0] : undefined);
  }

  /** The project a name of the database means, and whether that is a guess. */
  private project(file: string, declares: (schema: Schema) => boolean): { project?: Project; inferred: boolean } {
    const own = this.own(file);
    if (own) return { project: own, inferred: false };
    const [only] = this.projects;
    return this.projects.length === 1 && declares(only.schema) ? { project: only, inferred: true } : { inferred: false };
  }

  /** A repository that uses a database whose migrations are not in the scan. */
  private elsewhere(file: string): { database: string; prefix: string } {
    const repository = this.ctx.repositoryFor(file);
    const prefix = repository ? `${repository}:` : '';
    const database = `supabase:datastore:repo:${key(repository)}`;
    if (!this.made.has(database)) {
      this.made.add(database);
      this.emit.node({ id: database, kind: 'datastore', name: `Database of ${repository ? baseName(repository) : this.ctx.rootName}`, attrs: { migrations: 'not in this folder' } });
    }
    return { database, prefix };
  }

  private object(file: string, kind: 'table' | 'rpc' | 'bucket', name: string): { id: string; inferred: boolean } {
    const found = this.project(file, (schema) => (kind === 'rpc' ? schema.functions.has(name) : kind === 'table' && !!tableOf(schema, name)));
    const { project } = found;
    let { inferred } = found;
    // a client set to another schema writes only the table's own name
    const declaredAs = project && kind === 'table' ? tableOf(project.schema, name) : undefined;
    if (declaredAs && declaredAs !== name) {
      name = declaredAs;
      inferred = true;
    }
    const home = project ? { database: project.database, prefix: project.root ? `${project.root}:` : '' } : this.elsewhere(file);
    const id = `supabase:${kind === 'table' ? 'object' : kind}:${home.prefix}${name}`;
    const declared = project && (kind === 'rpc' ? project.schema.functions.has(name) : kind === 'table' && project.schema.tables.has(name));
    if (!declared && !this.made.has(id)) {
      this.made.add(id);
      this.emit.node({
        id,
        kind: kind === 'rpc' ? 'function' : 'object',
        name: kind === 'rpc' ? `${name}()` : kind === 'bucket' ? `${name} (bucket)` : name,
        parent: home.database,
        ...(kind === 'bucket' ? {} : { tags: ['not-in-migrations'] }),
      });
    }
    return { id, inferred };
  }

  file(rel: string): void {
    const { ctx } = this;
    const { ts } = ctx;
    const sf = ctx.ast(rel);
    if (!sf) return;
    const sdk = usesSdk(ctx.packageFor(rel)) || /(^|\/)supabase\/functions\//.test(rel);
    ctx.walk(sf, (node) => {
      if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
      const method = node.expression.name.text;
      const receiver = node.expression.expression;
      const name = literal(ctx, node.arguments[0]);
      if (name === undefined) return;
      const site = ctx.evidenceAt(sf, node.expression.name);
      if (method === 'invoke' && /\.functions$/.test(receiver.getText(sf))) this.invoke(rel, name.split(/[/?]/)[0], site);
      else if (!sdk) return;
      else if (method === 'rpc') this.link('uses', this.object(rel, 'rpc', name), site);
      else if (method !== 'from' || (ts.isIdentifier(receiver) && NOT_TABLES.test(receiver.text))) return;
      else if (/\.storage$/.test(receiver.getText(sf))) this.bucket(rel, name, node, site);
      // the API takes a name as it is written: "Order" is not "order"
      else this.table(rel, (schemaOf(ctx, receiver) + name).replace(/^public\./, ''), node, receiver, site);
    });
  }

  private link(kind: string, to: { id: string; inferred: boolean }, site: Evidence, attrs?: Record<string, string[]>): void {
    this.emit.linkFromSite({ kind, to: to.id, site, evidence: [site], confidence: to.inferred ? 'inferred' : 'declared', ...(attrs ? { attrs } : {}) });
  }

  private table(rel: string, name: string, from: ts.CallExpression, receiver: ts.Expression, site: Evidence): void {
    const known = this.projects.some((p) => p.schema.tables.has(name));
    let use = chain(this.ctx, from);
    // a builder kept for later: only a table the migrations declare, on something that reads like a client
    if (!use) {
      if (!known || !/supabase|client|admin|\bdb\b|sb/i.test(receiver.getText())) return;
      use = { op: 'find', write: false, fields: [], where: [], dynamic: true };
    }
    const detail = encodeDetail({ file: site.file, line: site.line, op: use.op, fields: use.fields, where: use.where, ...(use.dynamic ? { dynamic: true as const } : {}) });
    this.link(use.write ? 'writes' : 'reads', this.object(rel, 'table', name), site, { detail: [detail] });
  }

  private bucket(rel: string, name: string, from: ts.CallExpression, site: Evidence): void {
    const next = this.ctx.ts.isPropertyAccessExpression(from.parent) ? from.parent.name.text : '';
    this.link(/^(upload|update|remove|move|copy|uploadToSignedUrl|createSignedUploadUrl)$/.test(next) ? 'writes' : 'reads', this.object(rel, 'bucket', name), site);
  }

  private invoke(rel: string, name: string, site: Evidence): void {
    const own = this.own(rel);
    const owners = own?.functions.has(name) ? [own] : this.projects.filter((p) => p.functions.has(name));
    if (owners.length === 1) {
      this.emit.linkFromSite({ kind: 'http', to: edgeFunctionId(owners[0].root, name), site, evidence: [site], attrs: { path: `/functions/v1/${name}` } });
    } else if (!owners.length && own) {
      this.emit.issue({ kind: 'supabase/unknown-function', severity: 'warn', message: `No edge function named "${name}" in ${own.root ? `${own.root}/` : ''}supabase/functions`, target: name, ...site });
    }
  }
}

const pack: LayPack = {
  name: 'supabase',
  detect(ctx) {
    const pkg = ctx.packages.find(usesSdk);
    if (pkg) return { applies: true, reason: `supabase-js in ${pkg.dir ? `${pkg.dir}/` : ''}package.json` };
    const file = migrations(ctx)[0] ?? functionEntries(ctx)[0];
    return file ? { applies: true, reason: `${dirName(file)}/` } : { applies: false, reason: 'no supabase-js dependency and no supabase/ folder' };
  },
  extract(ctx, emit) {
    emit.nodeStyle('object', { label: 'table', glyph: 'tbl', color: '#3ecf8e' });
    const sql = migrations(ctx);
    const entries = functionEntries(ctx);
    ctx.readSoon?.(sql); // lay 0.7 has none
    const roots = [...new Set([...sql.map(rootOfMigration), ...entries.map((f) => edgeFunctionOf(f)!.root)])].sort();
    const projects = roots.map((root) =>
      emitProject(
        ctx,
        emit,
        root,
        sql.filter((f) => rootOfMigration(f) === root).sort(),
        entries.filter((f) => edgeFunctionOf(f)!.root === root),
      ),
    );
    bindAddresses(ctx, emit, projects);
    const code = new Code(ctx, emit, projects);
    for (const rel of filesWith(ctx, /\.(from|rpc)\s*\(|functions\s*\.\s*invoke/)) code.file(rel);
  },
};

export default pack;
