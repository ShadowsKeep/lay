// Built from library-src/supabase/ by "npm run build:library". Edit the source, not this file.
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
const entities = /* @__PURE__ */ new WeakMap();
function hasEntity(ctx, id) {
	let set = entities.get(ctx.model);
	if (!set) entities.set(ctx.model, set = new Set(ctx.model.entities.map((e) => e.id)));
	return set.has(id);
}
const fileEntity = (ctx, rel) => hasEntity(ctx, `file:${rel}`) ? `file:${rel}` : void 0;
/** The entity of a folder, so that every file in it belongs to the node. */
const folderEntity = (ctx, dir) => [`chunk:${dir}`, `package:${dir}`].find((id) => hasEntity(ctx, id));
/** A string written in the code: a literal or a template without substitutions. */
function literal(ctx, expr) {
	return expr && ctx.ts.isStringLiteralLike(expr) ? expr.text : void 0;
}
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

// library-src/shared/supabase.ts
/** Names both the Supabase and the Hono pack use, so that what one finds hangs on what the other made. */
/** The variables that usually hold the address of a Supabase project. */
const SUPABASE_URL_ENV = [
	"SUPABASE_URL",
	"VITE_SUPABASE_URL",
	"NEXT_PUBLIC_SUPABASE_URL",
	"EXPO_PUBLIC_SUPABASE_URL",
	"PUBLIC_SUPABASE_URL"
];
/** The node of an edge function; `root` is the folder that holds "supabase/". */
const edgeFunctionId = (root, name) => `supabase:function:${root ? `${root}:` : ""}${name}`;
/** The edge function a file belongs to. */
function edgeFunctionOf(rel) {
	const found = /^((?:.*\/)?)supabase\/functions\/([^/]+)\//.exec(rel);
	if (!found || found[2].startsWith("_")) return void 0;
	return {
		root: found[1].replace(/\/$/, ""),
		name: found[2],
		dir: `${found[1]}supabase/functions/${found[2]}`
	};
}

// library-src/supabase/migrations.ts
/** Comments become spaces, so that every offset still gives the same line. */
function blankComments(sql) {
	return sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
}
/** As Postgres takes it: a quoted part keeps its letters, another is lower case; "public." goes. */
const objectName = (written) => (written.match(/"[^"]+"|[^."]+/g) ?? []).map((part) => part.startsWith("\"") ? part.slice(1, -1) : part.toLowerCase()).join(".").replace(/^public\./, "");
const NAME = "((?:\"[^\"]+\"|[A-Za-z_][\\w$]*)(?:\\.(?:\"[^\"]+\"|[A-Za-z_][\\w$]*))?)";
const each = (text, pattern) => {
	const re = new RegExp(pattern, "gi");
	const out = [];
	for (let m = re.exec(text); m; m = re.exec(text)) out.push(m);
	return out;
};
function lineAt(text) {
	const starts = [0];
	for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
	return (offset) => {
		let low = 0;
		let high = starts.length - 1;
		while (low < high) {
			const mid = low + high + 1 >> 1;
			if (starts[mid] <= offset) low = mid;
			else high = mid - 1;
		}
		return low + 1;
	};
}
/** Migrations in the order they run: a later file may drop or rename what an earlier one made. */
function readSchema(files) {
	const schema = {
		tables: /* @__PURE__ */ new Map(),
		functions: /* @__PURE__ */ new Map(),
		triggers: [],
		jobs: []
	};
	for (const { file, text } of files) {
		const sql = blankComments(text);
		const line = lineAt(sql);
		const at = (offset) => ({
			file,
			line: line(offset)
		});
		const changes = [];
		for (const m of each(sql, `\\bcreate\\s+(?:or\\s+replace\\s+)?(temp(?:orary)?\\s+)?(?:unlogged\\s+)?(table|view|materialized\\s+view)\\s+(?:if\\s+not\\s+exists\\s+)?${NAME}`)) {
			const name = objectName(m[3]);
			if (!m[1]) changes.push([m.index, () => void (schema.tables.has(name) || schema.tables.set(name, {
				...at(m.index),
				.../view/i.test(m[2]) ? { view: true } : {}
			}))]);
		}
		for (const m of each(sql, `\\bdrop\\s+(?:table|view|materialized\\s+view)\\s+(?:if\\s+exists\\s+)?${NAME}`)) changes.push([m.index, () => void schema.tables.delete(objectName(m[1]))]);
		for (const m of each(sql, `\\balter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?${NAME}\\s+rename\\s+to\\s+${NAME}`)) changes.push([m.index, () => {
			const from = objectName(m[1]);
			if (!schema.tables.delete(from)) return;
			const to = objectName(m[2]);
			schema.tables.set(to.includes(".") || !from.includes(".") ? to : `${from.split(".")[0]}.${to}`, at(m.index));
		}]);
		for (const [, change] of changes.sort((a, b) => a[0] - b[0])) change();
		for (const m of each(sql, `\\bcreate\\s+(?:or\\s+replace\\s+)?function\\s+${NAME}\\s*\\(`)) {
			const rest = sql.slice(m.index);
			const open = /\$([A-Za-z_]*)\$/.exec(rest);
			const touches = [];
			const next = /\bcreate\s+(?:or\s+replace\s+)?function\b/i.exec(rest.slice(m[0].length));
			if (open && (!next || open.index < next.index + m[0].length)) {
				const start = m.index + open.index + open[0].length;
				const end = sql.indexOf(open[0], start);
				const body = sql.slice(start, end < 0 ? sql.length : end);
				for (const t of each(body, `\\b(insert\\s+into|delete\\s+from|update|from|join)\\s+(?:only\\s+)?${NAME}`)) touches.push({
					...at(start + t.index),
					table: objectName(t[2]),
					write: !/^(from|join)$/i.test(t[1])
				});
			}
			schema.functions.set(objectName(m[1]), {
				...at(m.index),
				touches
			});
		}
		for (const m of each(sql, `\\bcreate\\s+(?:or\\s+replace\\s+)?(?:constraint\\s+)?trigger\\s+\\S+\\s+(?:before|after|instead\\s+of)\\s[^;]*?\\bon\\s+${NAME}[^;]*?\\bexecute\\s+(?:function|procedure)\\s+${NAME}`)) schema.triggers.push({
			...at(m.index),
			table: objectName(m[1]),
			fn: objectName(m[2])
		});
		for (const m of each(sql, `\\bcron\\.schedule\\s*\\(\\s*'([^']+)'\\s*,\\s*'([^']+)'\\s*,`)) {
			const command = sql.slice(m.index + m[0].length, m.index + m[0].length + 2e3).split(/\)\s*;/)[0];
			const edge = /functions\/v1\/([A-Za-z0-9_-]+)/.exec(command)?.[1];
			const fn = new RegExp(`\\bselect\\s+${NAME}\\s*\\(`, "i").exec(command)?.[1];
			schema.jobs.push({
				...at(m.index),
				name: m[1],
				schedule: m[2],
				...edge ? { edge } : {},
				...fn ? { fn: objectName(fn) } : {}
			});
		}
	}
	return schema;
}

// library-src/supabase/index.ts
const SDK = ["@supabase/supabase-js", "@supabase/ssr"];
const usesSdk = (pkg) => !!pkg && SDK.some((name) => pkg.deps.includes(name));
const migrations = (ctx) => ctx.glob("**/supabase/migrations/*.sql");
const functionEntries = (ctx) => ctx.glob("**/supabase/functions/*/index.{ts,tsx,js,mjs}").filter((f) => edgeFunctionOf(f));
const rootOfMigration = (rel) => rel.replace(/(^|\/)supabase\/migrations\/[^/]+$/, "");
const key = (root) => root || ".";
function at(ctx, where) {
	return ctx.evidenceAtLine(where.file, where.line);
}
function emitProject(ctx, emit, root, files, entries) {
	const schema = readSchema(files.map((file) => ({
		file,
		text: ctx.readText(file) ?? ""
	})));
	const label = root ? baseName(root) : ctx.rootName;
	const first = files[0] ?? entries[0];
	const system = emit.node({
		id: `supabase:system:${key(root)}`,
		kind: "system",
		name: `Supabase ${label}`,
		file: first,
		line: 1
	});
	const database = emit.node({
		id: `supabase:datastore:${key(root)}`,
		kind: "datastore",
		name: `Database ${label}`,
		parent: system,
		file: first,
		line: 1
	});
	const project = {
		root,
		repository: ctx.repositoryFor(first),
		system,
		database,
		schema,
		functions: /* @__PURE__ */ new Set()
	};
	const prefix = root ? `${root}:` : "";
	const tableId = (name) => `supabase:object:${prefix}${name}`;
	const rpcId = (name) => `supabase:rpc:${prefix}${name}`;
	for (const [name, table] of schema.tables) emit.node({
		id: tableId(name),
		kind: "object",
		name,
		parent: database,
		file: table.file,
		line: table.line,
		...table.view ? { attrs: { view: true } } : {}
	});
	for (const [name, fn] of schema.functions) {
		const id = emit.node({
			id: rpcId(name),
			kind: "function",
			name: `${name}()`,
			parent: database,
			file: fn.file,
			line: fn.line,
			tags: ["database"]
		});
		for (const touch of fn.touches) {
			if (!schema.tables.has(touch.table)) continue;
			emit.link({
				kind: touch.write ? "writes" : "reads",
				from: id,
				to: tableId(touch.table),
				evidence: [at(ctx, touch)],
				confidence: "inferred"
			});
		}
	}
	for (const trigger of schema.triggers) if (schema.tables.has(trigger.table) && schema.functions.has(trigger.fn)) emit.link({
		kind: "triggers",
		from: tableId(trigger.table),
		to: rpcId(trigger.fn),
		evidence: [at(ctx, trigger)]
	});
	for (const entry of entries) {
		const found = edgeFunctionOf(entry);
		const text = ctx.readText(entry) ?? "";
		const served = /\b(Deno\.serve|serve)\s*\(/.exec(text);
		const id = emit.node({
			id: edgeFunctionId(root, found.name),
			kind: "function",
			name: found.name,
			parent: system,
			file: entry,
			line: served ? text.slice(0, served.index).split("\n").length : 1,
			entity: folderEntity(ctx, found.dir) ?? fileEntity(ctx, entry),
			attrs: {
				runtime: "edge",
				path: `/functions/v1/${found.name}`
			}
		});
		project.functions.add(found.name);
		for (const path of [`/functions/v1/${found.name}`, `/functions/v1/${found.name}/[...path]`]) emit.endpoint({
			nodeId: id,
			method: "*",
			path,
			baseEnv: SUPABASE_URL_ENV
		});
	}
	for (const job of schema.jobs) {
		const clock = emit.node({
			id: `supabase:scheduler:${prefix}${job.name}`,
			kind: "scheduler",
			name: `${job.name} (${job.schedule})`,
			parent: database,
			file: job.file,
			line: job.line,
			attrs: { schedule: job.schedule }
		});
		const to = job.edge && project.functions.has(job.edge) ? edgeFunctionId(root, job.edge) : job.fn && schema.functions.has(job.fn) ? rpcId(job.fn) : void 0;
		if (to) emit.link({
			kind: "triggers",
			from: clock,
			to,
			evidence: [at(ctx, job)]
		});
	}
	return project;
}
/**
* A variable that an example file gives the address of one edge function ("…/functions/v1/api"): code
* that calls through it calls that function.
*/
function bindAddresses(ctx, emit, projects) {
	const found = /* @__PURE__ */ new Map();
	const other = /* @__PURE__ */ new Set();
	for (const file of ctx.glob(["**/.env.{example,sample,template}", "**/.env.*.example"])) for (const text of (ctx.readText(file) ?? "").split("\n")) {
		const line = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*["']?([^"'\s#]*)/.exec(text);
		if (!line || !line[2]) continue;
		const name = /\/functions\/v1\/([A-Za-z0-9_-]+)\/?$/.exec(line[2])?.[1];
		if (!name) other.add(line[1]);
		else found.set(line[1], (found.get(line[1]) ?? /* @__PURE__ */ new Set()).add(name));
	}
	for (const [variable, names] of found) {
		if (names.size !== 1 || other.has(variable)) continue;
		const [name] = names;
		const owners = projects.filter((p) => p.functions.has(name));
		if (owners.length === 1) emit.bindEnv(variable, edgeFunctionId(owners[0].root, name));
	}
}
const READ = /* @__PURE__ */ new Set(["select"]);
const WRITE = {
	insert: "create",
	update: "update",
	upsert: "upsert",
	delete: "delete"
};
const FILTERS = /^(eq|neq|gt|gte|lt|lte|like|ilike|is|in|contains|containedBy|overlaps|order)$/;
const NOT_TABLES = /^(Array|Buffer|Object|Set|Map|Uint8Array|Int8Array|Float32Array)$/;
/** What a chain after `.from('x')` does: ".update({a}).eq('id', …)" writes "a" where "id". */
function chain(ctx, from) {
	const { ts } = ctx;
	let op;
	let selected = [];
	const written = [];
	const where = [];
	let dynamic = false;
	for (let at = from; ts.isPropertyAccessExpression(at.parent) && ts.isCallExpression(at.parent.parent); at = at.parent.parent) {
		const method = at.parent.name.text;
		const [first] = at.parent.parent.arguments;
		if (method in WRITE) {
			op = WRITE[method];
			for (const row of first && ts.isArrayLiteralExpression(first) ? first.elements : first ? [first] : []) if (!ts.isObjectLiteralExpression(row)) dynamic = true;
			else {
				if (row.properties.some((p) => ts.isSpreadAssignment(p))) dynamic = true;
				written.push(...props(ctx, row).keys());
			}
		} else if (READ.has(method)) {
			const columns = literal(ctx, first);
			if (columns && columns !== "*") selected = columns.split(/,(?![^(]*\))/).map((c) => c.trim()).filter((c) => c && !c.includes("(") && c !== "*");
			op ??= "find";
		} else if (FILTERS.test(method) && method !== "order") {
			const column = literal(ctx, first);
			if (column) where.push(column);
		} else if (method === "match") where.push(...props(ctx, first).keys());
	}
	if (!op) return void 0;
	const write = op !== "find";
	return {
		op,
		write,
		fields: write ? written : selected,
		where,
		dynamic
	};
}
/** "db.schema('billing').from('x')" means billing.x. */
function schemaOf(ctx, receiver) {
	const { ts } = ctx;
	if (ts.isCallExpression(receiver) && ts.isPropertyAccessExpression(receiver.expression) && receiver.expression.name.text === "schema") {
		const name = literal(ctx, receiver.arguments[0]);
		if (name && name !== "public") return `${name}.`;
	}
	return "";
}
/** The declared table a name means: itself, or the only one of that name in another schema. */
function tableOf(schema, name) {
	if (schema.tables.has(name)) return name;
	if (name.includes(".")) return void 0;
	const others = [...schema.tables.keys()].filter((key) => key.endsWith(`.${name}`));
	return others.length === 1 ? others[0] : void 0;
}
var Code = class {
	ctx;
	emit;
	projects;
	made = /* @__PURE__ */ new Set();
	constructor(ctx, emit, projects) {
		this.ctx = ctx;
		this.emit = emit;
		this.projects = projects;
	}
	own(file) {
		const repository = this.ctx.repositoryFor(file);
		const near = this.projects.filter((p) => p.repository === repository);
		return near.filter((p) => under(file, p.root)).sort((a, b) => b.root.length - a.root.length)[0] ?? (near.length === 1 ? near[0] : void 0);
	}
	/** The project a name of the database means, and whether that is a guess. */
	project(file, declares) {
		const own = this.own(file);
		if (own) return {
			project: own,
			inferred: false
		};
		const [only] = this.projects;
		return this.projects.length === 1 && declares(only.schema) ? {
			project: only,
			inferred: true
		} : { inferred: false };
	}
	/** A repository that uses a database whose migrations are not in the scan. */
	elsewhere(file) {
		const repository = this.ctx.repositoryFor(file);
		const prefix = repository ? `${repository}:` : "";
		const database = `supabase:datastore:repo:${key(repository)}`;
		if (!this.made.has(database)) {
			this.made.add(database);
			this.emit.node({
				id: database,
				kind: "datastore",
				name: `Database of ${repository ? baseName(repository) : this.ctx.rootName}`,
				attrs: { migrations: "not in this folder" }
			});
		}
		return {
			database,
			prefix
		};
	}
	object(file, kind, name) {
		const found = this.project(file, (schema) => kind === "rpc" ? schema.functions.has(name) : kind === "table" && !!tableOf(schema, name));
		const { project } = found;
		let { inferred } = found;
		const declaredAs = project && kind === "table" ? tableOf(project.schema, name) : void 0;
		if (declaredAs && declaredAs !== name) {
			name = declaredAs;
			inferred = true;
		}
		const home = project ? {
			database: project.database,
			prefix: project.root ? `${project.root}:` : ""
		} : this.elsewhere(file);
		const id = `supabase:${kind === "table" ? "object" : kind}:${home.prefix}${name}`;
		if (!(project && (kind === "rpc" ? project.schema.functions.has(name) : kind === "table" && project.schema.tables.has(name))) && !this.made.has(id)) {
			this.made.add(id);
			this.emit.node({
				id,
				kind: kind === "rpc" ? "function" : "object",
				name: kind === "rpc" ? `${name}()` : kind === "bucket" ? `${name} (bucket)` : name,
				parent: home.database,
				...kind === "bucket" ? {} : { tags: ["not-in-migrations"] }
			});
		}
		return {
			id,
			inferred
		};
	}
	file(rel) {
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
			if (name === void 0) return;
			const site = ctx.evidenceAt(sf, node.expression.name);
			if (method === "invoke" && /\.functions$/.test(receiver.getText(sf))) this.invoke(rel, name.split(/[/?]/)[0], site);
			else if (!sdk) return;
			else if (method === "rpc") this.link("uses", this.object(rel, "rpc", name), site);
			else if (method !== "from" || ts.isIdentifier(receiver) && NOT_TABLES.test(receiver.text)) return;
			else if (/\.storage$/.test(receiver.getText(sf))) this.bucket(rel, name, node, site);
			else this.table(rel, (schemaOf(ctx, receiver) + name).replace(/^public\./, ""), node, receiver, site);
		});
	}
	link(kind, to, site, attrs) {
		this.emit.linkFromSite({
			kind,
			to: to.id,
			site,
			evidence: [site],
			confidence: to.inferred ? "inferred" : "declared",
			...attrs ? { attrs } : {}
		});
	}
	table(rel, name, from, receiver, site) {
		const known = this.projects.some((p) => p.schema.tables.has(name));
		let use = chain(this.ctx, from);
		if (!use) {
			if (!known || !/supabase|client|admin|\bdb\b|sb/i.test(receiver.getText())) return;
			use = {
				op: "find",
				write: false,
				fields: [],
				where: [],
				dynamic: true
			};
		}
		const detail = encodeDetail({
			file: site.file,
			line: site.line,
			op: use.op,
			fields: use.fields,
			where: use.where,
			...use.dynamic ? { dynamic: true } : {}
		});
		this.link(use.write ? "writes" : "reads", this.object(rel, "table", name), site, { detail: [detail] });
	}
	bucket(rel, name, from, site) {
		const next = this.ctx.ts.isPropertyAccessExpression(from.parent) ? from.parent.name.text : "";
		this.link(/^(upload|update|remove|move|copy|uploadToSignedUrl|createSignedUploadUrl)$/.test(next) ? "writes" : "reads", this.object(rel, "bucket", name), site);
	}
	invoke(rel, name, site) {
		const own = this.own(rel);
		const owners = own?.functions.has(name) ? [own] : this.projects.filter((p) => p.functions.has(name));
		if (owners.length === 1) this.emit.linkFromSite({
			kind: "http",
			to: edgeFunctionId(owners[0].root, name),
			site,
			evidence: [site],
			attrs: { path: `/functions/v1/${name}` }
		});
		else if (!owners.length && own) this.emit.issue({
			kind: "supabase/unknown-function",
			severity: "warn",
			message: `No edge function named "${name}" in ${own.root ? `${own.root}/` : ""}supabase/functions`,
			target: name,
			...site
		});
	}
};
const pack = {
	name: "supabase",
	detect(ctx) {
		const pkg = ctx.packages.find(usesSdk);
		if (pkg) return {
			applies: true,
			reason: `supabase-js in ${pkg.dir ? `${pkg.dir}/` : ""}package.json`
		};
		const file = migrations(ctx)[0] ?? functionEntries(ctx)[0];
		return file ? {
			applies: true,
			reason: `${dirName(file)}/`
		} : {
			applies: false,
			reason: "no supabase-js dependency and no supabase/ folder"
		};
	},
	extract(ctx, emit) {
		emit.nodeStyle("object", {
			label: "table",
			glyph: "tbl",
			color: "#3ecf8e"
		});
		const sql = migrations(ctx);
		const entries = functionEntries(ctx);
		ctx.readSoon?.(sql);
		const projects = [.../* @__PURE__ */ new Set([...sql.map(rootOfMigration), ...entries.map((f) => edgeFunctionOf(f).root)])].sort().map((root) => emitProject(ctx, emit, root, sql.filter((f) => rootOfMigration(f) === root).sort(), entries.filter((f) => edgeFunctionOf(f).root === root)));
		bindAddresses(ctx, emit, projects);
		const code = new Code(ctx, emit, projects);
		for (const rel of filesWith(ctx, /\.(from|rpc)\s*\(|functions\s*\.\s*invoke/)) code.file(rel);
	}
};

export default {
  ...pack,
  name: "supabase",
  version: "1.0.0",
  description: "Supabase: tables, database functions, edge functions, buckets, and what the code reads and writes"
};
