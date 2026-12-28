// Built from library-src/prisma/ by "npm run build:library". Edit the source, not this file.
// src/system/access-detail.ts
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const sorted = (xs) => Array.from(new Set(xs)).sort(compare);
/** One site as a JSON string with a fixed key order and sorted lists, so equal sites merge. */
function encodeDetail(d) {
	const out = {
		file: d.file,
		line: d.line
	};
	if (d.op) out.op = d.op;
	if (d.fields?.length) out.fields = sorted(d.fields);
	if (d.where?.length) out.where = sorted(d.where);
	if (d.set && Object.keys(d.set).length) out.set = Object.fromEntries(Object.keys(d.set).sort(compare).map((k) => [k, d.set[k]]));
	if (d.dynamic) out.dynamic = true;
	if (d.why) out.why = d.why;
	if (d.via?.length) out.via = [...d.via];
	return JSON.stringify(out);
}

// library-src/shared/ast.ts
const baseName = (rel) => rel.slice(rel.lastIndexOf("/") + 1);
const dirName = (rel) => rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
const under = (rel, dir) => dir === "" || rel === dir || rel.startsWith(dir + "/");
const isTestFile = (rel) => /(^|\/)(__tests__|__mocks__|__fixtures__|fixtures|e2e)\//.test(rel) || /\.(test|spec|stories)\.[^/]+$/.test(rel);
function nameOf(ctx, name) {
	return name && (ctx.ts.isIdentifier(name) || ctx.ts.isStringLiteralLike(name)) ? name.text : void 0;
}
/** The properties of an object literal that have a name: shorthand ones give the name itself. */
function props(ctx, expr) {
	const out = /* @__PURE__ */ new Map();
	if (!expr || !ctx.ts.isObjectLiteralExpression(expr)) return out;
	for (const p of expr.properties) if (ctx.ts.isShorthandPropertyAssignment(p)) out.set(p.name.text, p.name);
	else if (ctx.ts.isPropertyAssignment(p)) {
		const name = nameOf(ctx, p.name);
		if (name !== void 0) out.set(name, p.initializer);
	} else if (ctx.ts.isMethodDeclaration(p)) {
		const name = nameOf(ctx, p.name);
		if (name !== void 0) out.set(name, p);
	}
	return out;
}
/** The files of the code model that are no tests and mention one of the words: the only ones worth parsing. */
function filesWith(ctx, words) {
	return ctx.sourceFiles.filter((rel) => !isTestFile(rel) && !rel.endsWith(".d.ts") && words.test(ctx.readText(rel) ?? ""));
}

// library-src/prisma/index.ts
const OPS = {
	findMany: "find",
	findUnique: "find",
	findUniqueOrThrow: "find",
	findFirst: "find",
	findFirstOrThrow: "find",
	count: "find",
	aggregate: "find",
	groupBy: "find",
	create: "create",
	createMany: "create",
	createManyAndReturn: "create",
	update: "update",
	updateMany: "update",
	updateManyAndReturn: "update",
	upsert: "upsert",
	delete: "delete",
	deleteMany: "delete"
};
const schemaFiles = (ctx) => ctx.glob("**/*.prisma");
/** "apps/api/prisma/schema.prisma" and "apps/api/prisma/schema/user.prisma" belong to apps/api. */
const rootOf = (rel) => /^(.*?)(?:^|\/)prisma(\/|$)/.exec(dirName(rel))?.[1] ?? dirName(rel);
function emitDatabases(ctx, emit) {
	const byRoot = /* @__PURE__ */ new Map();
	for (const file of schemaFiles(ctx)) byRoot.set(rootOf(file), [...byRoot.get(rootOf(file)) ?? [], file]);
	return [...byRoot].map(([root, files]) => {
		const provider = files.map((f) => /\bdatasource\s+\w+\s*\{[^}]*?\bprovider\s*=\s*"([^"]+)"/.exec(ctx.readText(f) ?? "")?.[1]).find(Boolean);
		const database = emit.node({
			id: `prisma:datastore:${root || "."}`,
			kind: "datastore",
			name: `Database ${root ? baseName(root) : ctx.rootName}${provider ? ` (${provider})` : ""}`,
			file: files[0],
			line: 1
		});
		const models = /* @__PURE__ */ new Map();
		for (const file of files) {
			const text = ctx.readText(file) ?? "";
			const re = /^[ \t]*(?:model|view)\s+(\w+)\s*\{([\s\S]*?)^[ \t]*\}/gm;
			for (let m = re.exec(text); m; m = re.exec(text)) {
				const [, name, body] = m;
				const fields = body.split("\n").flatMap((line) => /^\s*(\w+)\s+\w/.exec(line)?.[1] ?? []);
				const table = /@@map\(\s*"([^"]+)"/.exec(body)?.[1];
				const id = emit.node({
					id: `prisma:object:${root ? `${root}:` : ""}${name}`,
					kind: "object",
					name,
					parent: database,
					file,
					line: text.slice(0, m.index).split("\n").length,
					attrs: {
						fields,
						...table ? { table } : {}
					}
				});
				models.set(name[0].toLowerCase() + name.slice(1), id);
			}
		}
		return {
			root,
			repository: ctx.repositoryFor(files[0]),
			models
		};
	});
}
function fieldsOf(ctx, args, op) {
	const { ts } = ctx;
	const p = props(ctx, args);
	const data = p.get("data") ?? p.get("create");
	const rows = data && ts.isArrayLiteralExpression(data) ? data.elements : data ? [data] : [];
	const dynamic = rows.some((row) => !ts.isObjectLiteralExpression(row) || row.properties.some((x) => ts.isSpreadAssignment(x)));
	const update = op === "upsert" ? props(ctx, p.get("update")) : /* @__PURE__ */ new Map();
	return {
		fields: op === "find" ? [...props(ctx, p.get("select")).keys()] : [.../* @__PURE__ */ new Set([...rows.flatMap((row) => [...props(ctx, row).keys()]), ...update.keys()])],
		where: [...props(ctx, p.get("where")).keys()].filter((k) => !/^(AND|OR|NOT)$/.test(k)),
		dynamic
	};
}
function code(ctx, emit, databases, rel) {
	const { ts } = ctx;
	const sf = ctx.ast(rel);
	if (!sf) return;
	const repository = ctx.repositoryFor(rel);
	const database = databases.filter((d) => d.repository === repository).sort((a, b) => Number(under(rel, b.root)) - Number(under(rel, a.root)) || b.root.length - a.root.length)[0];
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
		const detail = encodeDetail({
			file: site.file,
			line: site.line,
			op,
			fields,
			where,
			...dynamic ? { dynamic: true } : {}
		});
		emit.linkFromSite({
			kind: op === "find" ? "reads" : "writes",
			to,
			site,
			evidence: [site],
			attrs: { detail: [detail] }
		});
	});
}
const pack = {
	name: "prisma",
	detect(ctx) {
		const file = schemaFiles(ctx)[0];
		return file ? {
			applies: true,
			reason: file
		} : {
			applies: false,
			reason: "no .prisma schema"
		};
	},
	extract(ctx, emit) {
		emit.nodeStyle("object", {
			label: "table",
			glyph: "tbl",
			color: "#5a67d8"
		});
		const databases = emitDatabases(ctx, emit);
		for (const rel of filesWith(ctx, /\.(find\w*|count|aggregate|groupBy|create\w*|update\w*|upsert|delete\w*)\s*\(/)) code(ctx, emit, databases, rel);
	}
};

export default {
  ...pack,
  name: "prisma",
  version: "1.0.0",
  description: "Prisma: the models of the schema and what the code reads and writes"
};
