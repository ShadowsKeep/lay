/**
 * Prisma on lay's system map: the database of each schema, a table for each model, and the reads and
 * writes of "prisma.<model>.<call>()" with the fields they name.
 */
import type ts from 'typescript';
import { type AccessOp, encodeDetail } from '../../src/system/access-detail.js';
import type { LayPack, PackContext, PackEmitter } from '../../src/system/types.js';
import { baseName, dirName, filesWith, props, under } from '../shared/ast.js';

const OPS: Record<string, AccessOp> = {
  findMany: 'find',
  findUnique: 'find',
  findUniqueOrThrow: 'find',
  findFirst: 'find',
  findFirstOrThrow: 'find',
  count: 'find',
  aggregate: 'find',
  groupBy: 'find',
  create: 'create',
  createMany: 'create',
  createManyAndReturn: 'create',
  update: 'update',
  updateMany: 'update',
  updateManyAndReturn: 'update',
  upsert: 'upsert',
  delete: 'delete',
  deleteMany: 'delete',
};

interface Database {
  /** The folder whose code uses the schema. */
  root: string;
  repository: string;
  /** "prisma.apiKey" -> the model's node. */
  models: Map<string, string>;
}

const schemaFiles = (ctx: PackContext): string[] => ctx.glob('**/*.prisma');
/** "apps/api/prisma/schema.prisma" and "apps/api/prisma/schema/user.prisma" belong to apps/api. */
const rootOf = (rel: string): string => /^(.*?)(?:^|\/)prisma(\/|$)/.exec(dirName(rel))?.[1] ?? dirName(rel);

function emitDatabases(ctx: PackContext, emit: PackEmitter): Database[] {
  const byRoot = new Map<string, string[]>();
  for (const file of schemaFiles(ctx)) byRoot.set(rootOf(file), [...(byRoot.get(rootOf(file)) ?? []), file]);
  return [...byRoot].map(([root, files]) => {
    const provider = files.map((f) => /\bdatasource\s+\w+\s*\{[^}]*?\bprovider\s*=\s*"([^"]+)"/.exec(ctx.readText(f) ?? '')?.[1]).find(Boolean);
    const database = emit.node({
      id: `prisma:datastore:${root || '.'}`,
      kind: 'datastore',
      name: `Database ${root ? baseName(root) : ctx.rootName}${provider ? ` (${provider})` : ''}`,
      file: files[0],
      line: 1,
    });
    const models = new Map<string, string>();
    for (const file of files) {
      const text = ctx.readText(file) ?? '';
      const re = /^[ \t]*(?:model|view)\s+(\w+)\s*\{([\s\S]*?)^[ \t]*\}/gm;
      for (let m = re.exec(text); m; m = re.exec(text)) {
        const [, name, body] = m;
        const fields = body.split('\n').flatMap((line) => /^\s*(\w+)\s+\w/.exec(line)?.[1] ?? []);
        const table = /@@map\(\s*"([^"]+)"/.exec(body)?.[1];
        const id = emit.node({
          id: `prisma:object:${root ? `${root}:` : ''}${name}`,
          kind: 'object',
          name,
          parent: database,
          file,
          line: text.slice(0, m.index).split('\n').length,
          attrs: { fields, ...(table ? { table } : {}) },
        });
        models.set(name[0].toLowerCase() + name.slice(1), id);
      }
    }
    return { root, repository: ctx.repositoryFor(files[0]), models };
  });
}

function fieldsOf(ctx: PackContext, args: ts.Expression | undefined, op: AccessOp): { fields: string[]; where: string[]; dynamic: boolean } {
  const { ts } = ctx;
  const p = props(ctx, args);
  const data = p.get('data') ?? p.get('create');
  const rows = data && ts.isArrayLiteralExpression(data) ? data.elements : data ? [data] : [];
  const dynamic = rows.some((row) => !ts.isObjectLiteralExpression(row) || row.properties.some((x) => ts.isSpreadAssignment(x)));
  const update = op === 'upsert' ? props(ctx, p.get('update')) : new Map();
  return {
    fields: op === 'find' ? [...props(ctx, p.get('select')).keys()] : [...new Set([...rows.flatMap((row) => [...props(ctx, row).keys()]), ...update.keys()])],
    where: [...props(ctx, p.get('where')).keys()].filter((k) => !/^(AND|OR|NOT)$/.test(k)),
    dynamic,
  };
}

function code(ctx: PackContext, emit: PackEmitter, databases: readonly Database[], rel: string): void {
  const { ts } = ctx;
  const sf = ctx.ast(rel);
  if (!sf) return;
  const repository = ctx.repositoryFor(rel);
  const near = databases.filter((d) => d.repository === repository).sort((a, b) => Number(under(rel, b.root)) - Number(under(rel, a.root)) || b.root.length - a.root.length);
  const database = near[0];
  if (!database) return;
  ctx.walk(sf, (node) => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const op = OPS[node.expression.name.text];
    const model = node.expression.expression;
    if (!op || !ts.isPropertyAccessExpression(model) || !/prisma|(^|\.)db$|^tx$/i.test(model.expression.getText(sf))) return;
    const to = database.models.get(model.name.text);
    if (!to) return;
    const site = ctx.evidenceAt(sf, node.expression.name);
    const { fields, where, dynamic } = fieldsOf(ctx, node.arguments[0], op);
    const detail = encodeDetail({ file: site.file, line: site.line, op, fields, where, ...(dynamic ? { dynamic: true as const } : {}) });
    emit.linkFromSite({ kind: op === 'find' ? 'reads' : 'writes', to, site, evidence: [site], attrs: { detail: [detail] } });
  });
}

const pack: LayPack = {
  name: 'prisma',
  detect(ctx) {
    const file = schemaFiles(ctx)[0];
    return file ? { applies: true, reason: file } : { applies: false, reason: 'no .prisma schema' };
  },
  extract(ctx, emit) {
    emit.nodeStyle('object', { label: 'table', glyph: 'tbl', color: '#5a67d8' });
    const databases = emitDatabases(ctx, emit);
    for (const rel of filesWith(ctx, /\.(find\w*|count|aggregate|groupBy|create\w*|update\w*|upsert|delete\w*)\s*\(/)) code(ctx, emit, databases, rel);
  },
};

export default pack;
