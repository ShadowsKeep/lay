// Built from library-src/hono/ by "npm run build:library". Edit the source, not this file.
// library-src/shared/ast.ts
const join = (...parts) => parts.filter((p) => p !== "").join("/");
const dirName = (rel) => rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
const isTestFile = (rel) => /(^|\/)(__tests__|__mocks__|__fixtures__|fixtures|e2e)\//.test(rel) || /\.(test|spec|stories)\.[^/]+$/.test(rel);
const entities = /* @__PURE__ */ new WeakMap();
function hasEntity(ctx, id) {
	let set = entities.get(ctx.model);
	if (!set) entities.set(ctx.model, set = new Set(ctx.model.entities.map((e) => e.id)));
	return set.has(id);
}
/** The entity of a folder, so that every file in it belongs to the node. */
const folderEntity = (ctx, dir) => [`chunk:${dir}`, `package:${dir}`].find((id) => hasEntity(ctx, id));
const symbolEntity = (ctx, rel, name) => hasEntity(ctx, `sym:${rel}#${name}`) ? `sym:${rel}#${name}` : void 0;
/** A string written in the code: a literal or a template without substitutions. */
function literal(ctx, expr) {
	return expr && ctx.ts.isStringLiteralLike(expr) ? expr.text : void 0;
}
/** Local name -> what it was imported as. */
function imports(ctx, sf) {
	const { ts } = ctx;
	const out = /* @__PURE__ */ new Map();
	for (const st of sf.statements) {
		if (!ts.isImportDeclaration(st) || !st.importClause || !ts.isStringLiteralLike(st.moduleSpecifier)) continue;
		const module = st.moduleSpecifier.text;
		if (st.importClause.name) out.set(st.importClause.name.text, {
			module,
			name: "default"
		});
		const named = st.importClause.namedBindings;
		if (named && ts.isNamespaceImport(named)) out.set(named.name.text, {
			module,
			name: "*"
		});
		else if (named) for (const el of named.elements) out.set(el.name.text, {
			module,
			name: (el.propertyName ?? el.name).text
		});
	}
	return out;
}
/** The file a relative (or "~/", "@/") specifier of `from` means. */
function resolveFile(ctx, from, spec) {
	let base;
	if (spec.startsWith(".")) {
		const parts = dirName(from).split("/").filter(Boolean);
		for (const seg of spec.split("/")) if (seg === "..") parts.pop();
		else if (seg !== ".") parts.push(seg);
		base = parts.join("/");
	} else if (/^[~@]\//.test(spec)) {
		const pkg = ctx.packageFor(from)?.dir ?? "";
		return [
			"src",
			"app",
			""
		].map((root) => resolveBase(ctx, join(pkg, root, spec.slice(2)))).find(Boolean);
	} else return void 0;
	return resolveBase(ctx, base);
}
function resolveBase(ctx, base) {
	const bare = base.replace(/\.(js|mjs|cjs|jsx)$/, "");
	return [
		base,
		...[
			".ts",
			".tsx",
			".js",
			".jsx",
			".mjs"
		].map((x) => bare + x),
		...[
			".ts",
			".tsx",
			".js"
		].map((x) => `${bare}/index${x}`)
	].find((c) => /\.(tsx?|jsx?|mjs|cjs|mts)$/.test(c) && ctx.readText(c) !== void 0);
}
/** The name of the top-level function or variable a node is written in. */
function topName(ctx, node) {
	const { ts } = ctx;
	let found;
	for (let at = node; at.parent; at = at.parent) if (ts.isSourceFile(at.parent)) {
		if ((ts.isFunctionDeclaration(at) || ts.isClassDeclaration(at)) && at.name) found = at.name.text;
		else if (ts.isVariableStatement(at)) {
			const decl = at.declarationList.declarations.find((d) => node.pos >= d.pos && node.end <= d.end);
			if (decl && ts.isIdentifier(decl.name)) found = decl.name.text;
		}
	}
	return found;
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

// library-src/hono/index.ts
const MODULE = /^(hono(\/.*)?|@hono\/zod-openapi|npm:(hono|@hono\/zod-openapi)(@[^/]*)?(\/.*)?|jsr:@hono\/hono(@[^/]*)?(\/.*)?|https:\/\/(deno\.land\/x|esm\.sh)\/hono.*)$/;
const CLASSES = /* @__PURE__ */ new Set(["Hono", "OpenAPIHono"]);
const METHODS = /* @__PURE__ */ new Set([
	"get",
	"post",
	"put",
	"patch",
	"delete",
	"options",
	"all"
]);
/** A host no address has: a route under it is reached only through a variable that names its edge function. */
const BEHIND = "edge.supabase.internal";
const joinPath = (...parts) => `/${parts.join("/").split("/").filter(Boolean).join("/")}`;
/** ":id{[0-9]+}" and ":id?" are one parameter. */
const plain = (path) => path.replace(/\{[^}]*\}/g, "").replace(/\?(?=\/|$)/g, "");
var Reader = class {
	ctx;
	/** "file#name" of every router, and "file#default" for the exported one. */
	routers = /* @__PURE__ */ new Map();
	mounts = [];
	constructor(ctx) {
		this.ctx = ctx;
	}
	router(key, file) {
		let found = this.routers.get(key);
		if (!found) this.routers.set(key, found = {
			file,
			base: "",
			routes: [],
			mounted: []
		});
		return found;
	}
	/** The entity of the function a handler names, here or where it is imported from. */
	handler(file, bound, expr) {
		if (!expr || !this.ctx.ts.isIdentifier(expr)) return void 0;
		const from = bound.get(expr.text);
		if (!from) return symbolEntity(this.ctx, file, expr.text);
		const target = resolveFile(this.ctx, file, from.module);
		return target ? symbolEntity(this.ctx, target, from.name === "default" ? expr.text : from.name) : void 0;
	}
	file(rel) {
		const { ctx } = this;
		const { ts } = ctx;
		const sf = ctx.ast(rel);
		if (!sf) return;
		const bound = imports(ctx, sf);
		const isClass = (name) => {
			if (!ts.isIdentifier(name)) return false;
			const from = bound.get(name.text);
			return !!from && MODULE.test(from.module) && CLASSES.has(from.name);
		};
		const isNew = (node) => ts.isNewExpression(node) && isClass(node.expression);
		/** The start of a chain "new Hono().basePath('/a').get(…)". */
		const startOf = (expr) => {
			let at = expr;
			while (ts.isCallExpression(at) && ts.isPropertyAccessExpression(at.expression)) at = at.expression.expression;
			return at;
		};
		const local = /* @__PURE__ */ new Map();
		const anonymous = /* @__PURE__ */ new Map();
		ctx.walk(sf, (node) => {
			if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && isNew(startOf(node.initializer))) {
				const router = this.router(`${rel}#${node.name.text}`, rel);
				local.set(node.name.text, router);
				anonymous.set(startOf(node.initializer), router);
			} else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)) {
				const call = node.initializer;
				if (!ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== "basePath" || !ts.isIdentifier(call.expression.expression)) return;
				const by = local.get(call.expression.expression.text);
				const base = literal(ctx, call.arguments[0]);
				if (!by || base === void 0) return;
				const key = `${rel}#${node.name.text}`;
				const router = this.router(key, rel);
				router.base = joinPath(base);
				local.set(node.name.text, router);
				this.mounts.push({
					by,
					path: "",
					child: key
				});
			} else if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.type && ts.isTypeReferenceNode(node.type) && isClass(node.type.typeName)) local.set(node.name.text, this.router(`${rel}#${node.name.text}`, rel));
		});
		for (const st of sf.statements) {
			if (!ts.isExportAssignment(st)) continue;
			const start = startOf(st.expression);
			if (ts.isIdentifier(start) && local.has(start.text)) this.routers.set(`${rel}#default`, local.get(start.text));
			else if (isNew(start)) {
				const router = this.router(`${rel}#default`, rel);
				anonymous.set(start, router);
			}
		}
		const routerOf = (expr) => {
			const start = startOf(expr);
			if (ts.isIdentifier(start)) return local.get(start.text);
			if (!isNew(start)) return void 0;
			let router = anonymous.get(start);
			if (!router) anonymous.set(start, router = this.router(`${rel}#${topName(ctx, start) ?? `@${anonymous.size}`}`, rel));
			return router;
		};
		ctx.walk(sf, (node) => {
			if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
			const method = node.expression.name.text;
			if (!METHODS.has(method) && method !== "on" && method !== "route" && method !== "basePath" && method !== "openapi") return;
			const router = routerOf(node.expression.expression);
			if (!router) return;
			const [first, second] = node.arguments;
			const line = ctx.evidenceAt(sf, node.expression.name).line;
			const add = (methods, path, handler) => {
				for (const m of methods) router.routes.push({
					method: m === "all" ? "*" : m.toUpperCase(),
					path,
					file: rel,
					line,
					entity: this.handler(rel, bound, handler)
				});
			};
			const path = literal(ctx, first);
			if (method === "basePath") {
				if (path !== void 0 && isNew(startOf(node.expression.expression))) router.base = joinPath(router.base, path);
			} else if (method === "route") {
				if (path === void 0 || !second || !ts.isIdentifier(second)) return;
				const from = bound.get(second.text);
				const target = from && resolveFile(ctx, rel, from.module);
				const child = from ? target && `${target}#${from.name}` : `${rel}#${second.text}`;
				if (child) this.mounts.push({
					by: router,
					path,
					child
				});
			} else if (method === "openapi") {
				const def = first && ts.isCallExpression(first) ? first.arguments[0] : void 0;
				if (!def || !ts.isObjectLiteralExpression(def)) return;
				const read = (name) => def.properties.flatMap((p) => ts.isPropertyAssignment(p) && p.name.getText(sf) === name ? [literal(ctx, p.initializer)] : [])[0];
				const m = read("method");
				const p = read("path");
				if (m && p) add([m], p.replace(/\{(\w+)\}/g, ":$1"), second);
			} else if (method === "on") {
				const list = first && ts.isArrayLiteralExpression(first) ? first.elements.map((e) => literal(ctx, e)) : [path];
				const on = literal(ctx, second);
				if (on !== void 0) add(list.filter((m) => !!m).map((m) => m.toLowerCase()), on, node.arguments[node.arguments.length - 1]);
			} else if (path !== void 0 && node.arguments.length > 1) add([method], path, node.arguments[node.arguments.length - 1]);
		});
	}
	/** Where a router is served: what mounts it in front of its own base. */
	prefixes(router, seen = /* @__PURE__ */ new Set()) {
		if (!router.mounted.length || seen.has(router)) return [router.base];
		seen.add(router);
		const out = router.mounted.flatMap((m) => this.prefixes(m.by, seen).map((p) => joinPath(p, m.path, router.base)));
		seen.delete(router);
		return out;
	}
	link() {
		for (const mount of this.mounts) this.routers.get(mount.child)?.mounted.push({
			by: mount.by,
			path: mount.path
		});
	}
};
function emitRoutes(ctx, emit, reader) {
	const done = /* @__PURE__ */ new Set();
	for (const key of [...reader.routers.keys()].sort()) {
		const router = reader.routers.get(key);
		if (done.has(router) || !router.routes.length) continue;
		done.add(router);
		const prefixes = reader.prefixes(router);
		for (const route of router.routes) for (const prefix of prefixes) {
			const path = plain(joinPath(prefix, route.path));
			const edge = edgeFunctionOf(route.file);
			const dir = edge ? edge.dir : ctx.packageFor(route.file)?.dir ?? "";
			if (edge) emit.node({
				id: edgeFunctionId(edge.root, edge.name),
				kind: "function",
				name: edge.name,
				file: route.file,
				line: 1,
				entity: folderEntity(ctx, edge.dir)
			});
			const system = emit.node({
				id: `hono:system:${dir || "."}`,
				kind: "system",
				name: `Hono server ${edge ? edge.name : ctx.packageFor(route.file)?.name ?? ctx.rootName}`,
				file: edge ? route.file : join(dir, "package.json"),
				line: 1,
				...edge ? { parent: edgeFunctionId(edge.root, edge.name) } : {}
			});
			const id = emit.node({
				id: `hono:endpoint:${dir ? `${dir}:` : ""}${route.method} ${path}`,
				kind: "endpoint",
				name: `${route.method} ${path}`,
				parent: system,
				file: route.file,
				line: route.line,
				entity: route.entity,
				attrs: {
					method: route.method,
					path,
					servedPath: edge ? `/functions/v1${path}` : path
				}
			});
			if (!edge) emit.endpoint({
				nodeId: id,
				method: route.method,
				path
			});
			else {
				emit.endpoint({
					nodeId: id,
					method: route.method,
					path: `/functions/v1${path}`,
					baseEnv: SUPABASE_URL_ENV
				});
				const inner = path === `/${edge.name}` || path.startsWith(`/${edge.name}/`) ? path.slice(edge.name.length + 1) || "/" : path;
				emit.endpoint({
					nodeId: id,
					method: route.method,
					path: inner,
					host: BEHIND
				});
			}
		}
	}
}
const uses = (text) => /['"](hono|npm:hono|npm:@hono|jsr:@hono|@hono\/zod-openapi|https:\/\/(deno\.land\/x|esm\.sh)\/hono)/.test(text);
const pack = {
	name: "hono",
	after: ["supabase"],
	detect(ctx) {
		const pkg = ctx.packages.find((p) => p.deps.includes("hono") || p.deps.includes("@hono/zod-openapi"));
		if (pkg) return {
			applies: true,
			reason: `hono in ${pkg.dir ? `${pkg.dir}/` : ""}package.json`
		};
		const file = ctx.sourceFiles.find((rel) => edgeFunctionOf(rel) && uses(ctx.readText(rel) ?? ""));
		return file ? {
			applies: true,
			reason: `${file} imports hono`
		} : {
			applies: false,
			reason: "nothing depends on hono"
		};
	},
	extract(ctx, emit) {
		const reader = new Reader(ctx);
		for (const rel of filesWith(ctx, /Hono\b/)) reader.file(rel);
		reader.link();
		emitRoutes(ctx, emit, reader);
	}
};

export default {
  ...pack,
  name: "hono",
  version: "1.0.0",
  description: "Hono servers: their routes, also mounted ones and those inside Supabase edge functions"
};
