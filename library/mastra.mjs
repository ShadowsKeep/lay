// Built from library-src/mastra/ by "npm run build:library". Edit the source, not this file.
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
const fileEntity = (ctx, rel) => hasEntity(ctx, `file:${rel}`) ? `file:${rel}` : void 0;
const symbolEntity = (ctx, rel, name) => hasEntity(ctx, `sym:${rel}#${name}`) ? `sym:${rel}#${name}` : void 0;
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

// library-src/mastra/index.ts
const MAKERS = {
	Agent: "agent",
	createTool: "tool",
	createVectorQueryTool: "tool",
	createWorkflow: "workflow",
	createStep: "step"
};
const PROVIDERS = {
	openai: "openai",
	anthropic: "anthropic",
	google: "google-apis",
	groq: "api.groq.com",
	cerebras: "api.cerebras.ai",
	mistral: "api.mistral.ai",
	openrouter: "openrouter.ai"
};
const KINDS = {
	agent: "agent",
	tool: "tool",
	workflow: "workflow",
	step: "step"
};
function declare(ctx, emit, source, index, all) {
	const { ts } = ctx;
	const { rel, sf, bound } = source;
	const count = /* @__PURE__ */ new Map();
	ctx.walk(sf, (node) => {
		const callee = ts.isNewExpression(node) || ts.isCallExpression(node) ? node.expression : void 0;
		if (!callee || !ts.isIdentifier(callee)) return;
		const from = bound.get(callee.text);
		const kind = from && /^@mastra\//.test(from.module) ? MAKERS[from.name] : void 0;
		if (!kind) return;
		const config = node.arguments?.[0];
		const given = props(ctx, config);
		const owner = topName(ctx, node);
		let key = literal(ctx, given.get("id")) ?? literal(ctx, given.get("name")) ?? owner ?? kind;
		const seen = count.get(`${kind}:${key}`) ?? 0;
		count.set(`${kind}:${key}`, seen + 1);
		if (seen) key = `${key} ${seen + 1}`;
		const pkg = ctx.packageFor(rel)?.dir ?? "";
		const line = ctx.evidenceAt(sf, node).line;
		const made = {
			id: emit.node({
				id: `mastra:${kind}:${pkg ? `${pkg}:` : ""}${key}`,
				kind: KINDS[kind],
				name: key,
				file: rel,
				line,
				entity: owner ? symbolEntity(ctx, rel, owner) ?? fileEntity(ctx, rel) : fileEntity(ctx, rel)
			}),
			kind,
			file: rel,
			config,
			call: node
		};
		all.push(made);
		if (owner) index.set(`${rel}#${owner}`, [...index.get(`${rel}#${owner}`) ?? [], made]);
	});
}
/** What a name in a file stands for: made here, imported, or re-exported by the file it is imported from. */
function lookup(ctx, index, source, name) {
	const from = source.bound.get(name);
	if (!from) return index.get(`${source.rel}#${name}`) ?? [];
	let file = resolveFile(ctx, source.rel, from.module);
	const wanted = from.name === "default" ? name : from.name;
	for (let hop = 0; file && hop < 3; hop++) {
		const found = index.get(`${file}#${wanted}`);
		if (found) return found;
		const sf = ctx.ast(file);
		let next;
		for (const st of sf?.statements ?? []) {
			if (!ctx.ts.isExportDeclaration(st) || !st.moduleSpecifier || !ctx.ts.isStringLiteralLike(st.moduleSpecifier)) continue;
			const clause = st.exportClause;
			if (clause && ctx.ts.isNamedExports(clause) && !clause.elements.some((e) => e.name.text === wanted)) continue;
			const target = resolveFile(ctx, file, st.moduleSpecifier.text);
			if (target && (index.has(`${target}#${wanted}`) || clause)) next = target;
			else next ??= target;
		}
		file = next;
	}
	return [];
}
/** The names an expression mentions, following the consts of the same file. */
function mentioned(ctx, source, expr) {
	const { ts } = ctx;
	const consts = /* @__PURE__ */ new Map();
	ctx.walk(source.sf, (node) => {
		if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && !consts.has(node.name.text)) consts.set(node.name.text, node.initializer);
	});
	const out = [];
	const seen = /* @__PURE__ */ new Set();
	const visit = (node) => {
		if (ts.isIdentifier(node)) {
			const parent = node.parent;
			if (ts.isPropertyAccessExpression(parent) && parent.name === node || ts.isPropertyAssignment(parent) && parent.name === node) return;
			if (seen.has(node.text)) return;
			seen.add(node.text);
			out.push({
				name: node.text,
				node
			});
			const value = consts.get(node.text);
			if (value) visit(value);
		}
		ts.forEachChild(node, visit);
	};
	visit(expr);
	return out;
}
/** The function a name stands for, with the file it is written in; re-exports are followed. */
function functionNamed(ctx, source, name) {
	const { ts } = ctx;
	const from = source.bound.get(name);
	let file = from ? resolveFile(ctx, source.rel, from.module) : source.rel;
	const wanted = from && from.name !== "default" ? from.name : name;
	for (let hop = 0; file && hop < 3; hop++) {
		const sf = ctx.ast(file);
		let next;
		for (const st of sf?.statements ?? []) {
			let body;
			if (ts.isFunctionDeclaration(st) && st.name?.text === wanted) body = st.body;
			else if (ts.isVariableStatement(st)) {
				const value = st.declarationList.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === wanted)?.initializer;
				if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) body = value.body;
			} else if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteralLike(st.moduleSpecifier)) {
				const clause = st.exportClause;
				if (!clause || ts.isNamedExports(clause) && clause.elements.some((e) => e.name.text === wanted)) next ??= resolveFile(ctx, file, st.moduleSpecifier.text);
			}
			if (body) return {
				source: {
					rel: file,
					sf,
					bound: imports(ctx, sf)
				},
				body
			};
		}
		file = next;
	}
}
/**
* Everything made that an expression reaches: named in it, or in a function it calls, such as a
* createTools() of another file. "at" is the place in the first file.
*/
function reached(ctx, index, source, expr, seen = /* @__PURE__ */ new Set(), depth = 0) {
	return mentioned(ctx, source, expr).flatMap(({ name, node }) => {
		const found = lookup(ctx, index, source, name);
		if (found.length) return found.map((made) => ({
			made,
			at: node,
			direct: depth === 0
		}));
		const fn = depth < 3 ? functionNamed(ctx, source, name) : void 0;
		const key = fn && `${fn.source.rel}#${name}`;
		if (!fn || seen.has(key)) return [];
		seen.add(key);
		return reached(ctx, index, fn.source, fn.body, seen, depth + 1).map((r) => ({
			...r,
			at: node
		}));
	});
}
function wire(ctx, emit, source, index, made) {
	const { ts } = ctx;
	const given = props(ctx, made.config);
	const link = (kind, to, at, direct = true) => {
		const site = ctx.evidenceAt(source.sf, at);
		if (to !== made.id) emit.link({
			kind,
			from: made.id,
			to,
			evidence: [site],
			confidence: direct ? "declared" : "inferred"
		});
	};
	const uses = (expr) => {
		for (const r of reached(ctx, index, source, expr)) link("uses", r.made.id, r.at, r.direct);
	};
	if (made.kind === "agent") {
		for (const property of [
			"tools",
			"agents",
			"workflows"
		]) {
			const value = given.get(property);
			if (value) uses(value);
		}
		const model = given.get("model");
		if (model) {
			const written = literal(ctx, model);
			const called = ts.isCallExpression(model) && ts.isIdentifier(model.expression) ? model.expression.text : void 0;
			const provider = written?.includes("/") ? written.split("/")[0] : called && /^@ai-sdk\//.test(source.bound.get(called)?.module ?? "") ? called : void 0;
			if (provider && PROVIDERS[provider]) link("uses", emit.node(ctx.service(PROVIDERS[provider])), model);
		}
	}
	if (made.kind === "workflow") for (let at = made.call; ts.isPropertyAccessExpression(at.parent) && ts.isCallExpression(at.parent.parent); at = at.parent.parent) {
		const call = at.parent.parent;
		for (const arg of call.arguments) uses(arg);
	}
}
function apiRoutes(ctx, emit, source) {
	const { ts } = ctx;
	ctx.walk(source.sf, (node) => {
		if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || source.bound.get(node.expression.text)?.name !== "registerApiRoute") return;
		const path = literal(ctx, node.arguments[0]);
		if (path === void 0) return;
		const method = (literal(ctx, props(ctx, node.arguments[1]).get("method")) ?? "ALL").toUpperCase();
		const any = method === "ALL" ? "*" : method;
		const pkg = ctx.packageFor(source.rel)?.dir ?? "";
		const id = emit.node({
			id: `mastra:endpoint:${pkg ? `${pkg}:` : ""}${any} ${path}`,
			kind: "endpoint",
			name: `${any} ${path}`,
			file: source.rel,
			line: ctx.evidenceAt(source.sf, node).line,
			attrs: {
				method: any,
				path,
				servedPath: path
			}
		});
		emit.endpoint({
			nodeId: id,
			method: any,
			path
		});
	});
}
const dependsOnMastra = (deps) => deps.some((d) => d === "mastra" || d.startsWith("@mastra/"));
const pack = {
	name: "mastra",
	detect(ctx) {
		const pkg = ctx.packages.find((p) => dependsOnMastra(p.deps));
		return pkg ? {
			applies: true,
			reason: `Mastra in ${pkg.dir ? `${pkg.dir}/` : ""}package.json`
		} : {
			applies: false,
			reason: "no package depends on Mastra"
		};
	},
	extract(ctx, emit) {
		emit.nodeStyle("agent", {
			label: "agent",
			glyph: "agt",
			color: "#8b5cf6"
		});
		emit.nodeStyle("tool", {
			label: "tool",
			glyph: "tool",
			color: "#0ea5e9"
		});
		emit.nodeStyle("workflow", {
			label: "workflow",
			glyph: "flow",
			color: "#f59e0b"
		});
		emit.nodeStyle("step", {
			label: "step",
			glyph: "step",
			color: "#f59e0b"
		});
		const sources = [];
		for (const rel of filesWith(ctx, /@mastra\//)) {
			const sf = ctx.ast(rel);
			if (sf) sources.push({
				rel,
				sf,
				bound: imports(ctx, sf)
			});
		}
		const index = /* @__PURE__ */ new Map();
		const made = [];
		for (const source of sources) declare(ctx, emit, source, index, made);
		for (const source of sources) {
			for (const thing of made.filter((m) => m.file === source.rel)) wire(ctx, emit, source, index, thing);
			apiRoutes(ctx, emit, source);
		}
	}
};

export default {
  ...pack,
  name: "mastra",
  version: "1.0.0",
  description: "Mastra: agents, the tools and workflows they use, model providers and custom API routes"
};
