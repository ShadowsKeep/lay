// Built from library-src/shopify/ by "npm run build:library". Edit the source, not this file.
// src/model/types.ts
/** Total order used for every sort of strings in lay (locale-independent). */
function compareStrings(a, b) {
	return a < b ? -1 : a > b ? 1 : 0;
}

// src/system/packs/expo-router/routes.ts
/**
* Route core shared by the UI-routing packs (expo-router, next, astro): file-system route segments,
* href classification and matching. Pure functions: no context, no I/O.
*/
/** Stands for one run-time substitution inside a template href. */
const HOLE = "\0";
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function parseSegment(raw, restOptional = false) {
	if (/^\[\[\.\.\.[^\]]+\]\]$/.test(raw)) return {
		kind: "rest",
		value: raw,
		optional: true
	};
	if (/^\[\.\.\.[^\]]+\]$/.test(raw)) return {
		kind: "rest",
		value: raw,
		optional: restOptional
	};
	if (/^\[[^\]]+\]$/.test(raw)) return {
		kind: "param",
		value: raw
	};
	if (/^\([^()]+\)$/.test(raw)) return {
		kind: "group",
		value: raw
	};
	if (/\[[^\]]+\]/.test(raw)) return {
		kind: "pattern",
		value: raw,
		re: new RegExp("^" + raw.split(/\[[^\]]+\]/).map(escapeRe).join(".+") + "$")
	};
	return {
		kind: "static",
		value: raw
	};
}
/** URL path of a route: groups dropped, parameters kept in bracket form ("/profile/[id]"). */
function routePath(segments) {
	return "/" + segments.filter((s) => s.kind !== "group").map((s) => s.value).join("/");
}
function groupsOf(segments) {
	return segments.filter((s) => s.kind === "group").map((s) => s.value);
}
/** Schemes (https:, mailto:, myapp:) and protocol-relative URLs leave the app. */
function isExternalHref(href) {
	return /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(href);
}
function decode(s) {
	try {
		return decodeURIComponent(s);
	} catch {
		return s;
	}
}
/** Path segments of an absolute href: query, hash, empty and "." segments removed, percent-decoded. */
function hrefSegments(href) {
	return href.split(/[?#]/)[0].split("/").filter((s) => s !== "" && s !== ".").map(decode);
}
const isGroupText = (s) => s.length > 2 && s.startsWith("(") && s.endsWith(")");
/** How well one href segment fits one route segment (0 = not at all). */
function weight(seg, part) {
	if (seg.kind === "group" || isGroupText(part)) return 0;
	const hole = part.indexOf("\0");
	if (part === "\0") return seg.kind === "param" ? 4 : seg.kind === "rest" ? 3 : seg.kind === "pattern" ? 2 : 1;
	if (hole >= 0) {
		if (seg.kind !== "static") return seg.kind === "param" ? 3 : 2;
		if (hole === part.length - 1 && seg.value === part.slice(0, hole)) return 4;
		return new RegExp("^" + part.split("\0").map(escapeRe).join(".*") + "$").test(seg.value) ? 1 : 0;
	}
	switch (seg.kind) {
		case "static": return part === seg.value ? 4 : 0;
		case "pattern": return part === seg.value ? 4 : seg.re.test(part) ? 3 : 0;
		case "param": return /^\[\.\.\./.test(part) ? 0 : /^\[[^\]]+\]$/.test(part) ? 4 : 2;
		case "rest": return /^\[\[?\.\.\./.test(part) ? 4 : 1;
	}
}
/** Higher is better: segment by segment (static > parameter > catch-all), then no catch-all. */
function compareFit(a, b) {
	for (let i = 0; i < Math.min(a.score.length, b.score.length); i++) if (a.score[i] !== b.score[i]) return a.score[i] - b.score[i];
	return Number(b.catchAll) - Number(a.catchAll);
}
function fit(route, parts) {
	let best;
	const take = (f) => {
		if (!best || compareFit(f, best) > 0) best = f;
	};
	const step = (r, p, score, catchAll) => {
		if (r === route.length) {
			if (p === parts.length) take({
				score,
				catchAll
			});
			return;
		}
		const seg = route[r];
		if (seg.kind === "group") {
			if (parts[p] === seg.value) step(r + 1, p + 1, [...score, 4], catchAll);
			step(r + 1, p, score, catchAll);
			return;
		}
		if (seg.kind === "rest") {
			if (seg.optional) step(r + 1, p, score, catchAll || !seg.value.startsWith("[["));
			const taken = [];
			let literal = false;
			for (let q = p; q < parts.length; q++) {
				const w = weight(seg, parts[q]);
				if (!w) break;
				taken.push(w);
				literal ||= !/^\[\[?\.\.\./.test(parts[q]);
				step(r + 1, q + 1, [...score, ...taken], catchAll || literal);
			}
			return;
		}
		if (p >= parts.length) return;
		const w = weight(seg, parts[p]);
		if (w) step(r + 1, p + 1, [...score, w], catchAll);
	};
	step(0, 0, [], false);
	return best;
}
/** True when a route could continue the given literal segments. */
function startsWith(route, prefix) {
	const step = (r, p) => {
		if (p === prefix.length) return true;
		if (r === route.length) return false;
		const seg = route[r];
		if (seg.kind === "group") return prefix[p] === seg.value && step(r + 1, p + 1) || step(r + 1, p);
		if (seg.kind === "rest") return true;
		return weight(seg, prefix[p]) > 0 && step(r + 1, p + 1);
	};
	return step(0, 0);
}
/** The routes of one app. */
var RouteTable = class {
	routes = [];
	fallbacks = [];
	known = [];
	knownPaths = /* @__PURE__ */ new Set();
	redirects = /* @__PURE__ */ new Map();
	tolerated = /* @__PURE__ */ new Set();
	add(segments, id, rank = 0) {
		this.routes.push({
			segments,
			id,
			rank
		});
	}
	/** Used only when no route matches (a directory that has a layout but no index). */
	addFallback(segments, id) {
		this.fallbacks.push({
			segments,
			id,
			rank: 0
		});
	}
	/** A path that works but has no node (redirect source, built-in route). */
	addKnown(segments) {
		this.known.push(segments);
	}
	/** An exact path that works (a file under public/). */
	addKnownPath(path) {
		this.knownPaths.add("/" + hrefSegments(path).join("/"));
	}
	/** A literal redirect the framework applies before it looks for a route. */
	addRedirect(source, destination) {
		this.redirects.set("/" + hrefSegments(source).join("/"), destination);
	}
	/** A path something else may handle: never reported, but a real route still takes it. */
	tolerate(path) {
		this.tolerated.add("/" + hrefSegments(path).join("/"));
	}
	best(entries, parts, fromGroups) {
		let top;
		let tied = [];
		for (const e of entries) {
			const f = fit(e.segments, parts);
			if (!f) continue;
			const order = top ? compareFit(f, top) : 1;
			if (order > 0) {
				top = f;
				tied = [e];
			} else if (order === 0) tied.push(e);
		}
		if (!top) return void 0;
		const rank = Math.min(...tied.map((e) => e.rank));
		tied = tied.filter((e) => e.rank === rank);
		const shared = (e) => groupsOf(e.segments).filter((g) => fromGroups.includes(g)).length;
		const most = Math.max(...tied.map(shared));
		return {
			ids: Array.from(new Set(tied.filter((e) => shared(e) === most).map((e) => e.id))).sort(compareStrings),
			catchAll: top.catchAll
		};
	}
	/** Resolve an absolute href. `template`: it contains HOLEs. `fromGroups`: route groups of the calling file. */
	resolve(href, template, fromGroups = [], hops = 0) {
		if (!href.startsWith("/") || isExternalHref(href)) return { kind: "skip" };
		const parts = hrefSegments(href);
		const path = "/" + parts.join("/");
		template &&= parts.some((p) => p.includes("\0"));
		const redirect = this.redirects.get(path);
		if (redirect !== void 0) {
			if (hops >= 3) return { kind: "skip" };
			const next = this.resolve(redirect, false, fromGroups, hops + 1);
			return next.kind === "match" ? {
				...next,
				inferred: true
			} : { kind: "skip" };
		}
		if (this.knownPaths.has(path)) return { kind: "skip" };
		let hit = this.best(this.routes, parts, fromGroups);
		if (!hit && parts[parts.length - 1] === "index") hit = this.best(this.routes, parts.slice(0, -1), fromGroups);
		if (hit && hit.catchAll && this.known.some((k) => fit(k, parts))) return { kind: "skip" };
		if (hit) {
			if (template) return hit.ids.length === 1 ? {
				kind: "match",
				ids: hit.ids,
				inferred: true
			} : { kind: "skip" };
			return {
				kind: "match",
				ids: hit.ids,
				inferred: hit.ids.length > 1 || hit.catchAll
			};
		}
		const dir = this.best(this.fallbacks, parts, fromGroups);
		if (dir) return {
			kind: "match",
			ids: dir.ids,
			inferred: true
		};
		if (this.tolerated.has(path) || this.known.some((k) => fit(k, parts))) return { kind: "skip" };
		if (template) {
			const firstHole = parts.findIndex((p) => p.includes("\0"));
			const prefix = firstHole < 0 ? parts : parts.slice(0, firstHole);
			if (!prefix.length || [...this.routes, ...this.fallbacks].some((e) => startsWith(e.segments, prefix)) || this.known.some((k) => startsWith(k, prefix))) return { kind: "skip" };
		}
		return {
			kind: "unknown",
			target: path.split("\0").join("*")
		};
	}
};

// library-src/shared/ast.ts
const join = (...parts) => parts.filter((p) => p !== "").join("/");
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
/** The files of the code model that are no tests and mention one of the words: the only ones worth parsing. */
function filesWith(ctx, words) {
	return ctx.sourceFiles.filter((rel) => !isTestFile(rel) && !rel.endsWith(".d.ts") && words.test(ctx.readText(rel) ?? ""));
}

// library-src/shared/react-router.ts
const CODE = /\.(tsx|ts|jsx|js)$/;
const LIBRARIES = [
	"react-router",
	"react-router-dom",
	"@remix-run/react",
	"@remix-run/node"
];
const depends = (pkg, name) => pkg.deps.includes(name);
const isRouterPackage = (pkg) => !/(^|\/)(__tests__|__fixtures__|fixtures)(\/|$)/.test(pkg.dir) && [
	"react-router",
	"react-router-dom",
	"@react-router/dev"
].some((name) => depends(pkg, name));
/** "$id" -> "[id]", ":id" -> "[id]", "*" -> a catch-all. */
function segment(written) {
	if (written === "*" || written === "$") return parseSegment("[[...splat]]");
	const optional = written.endsWith("?");
	const bare = optional ? written.slice(0, -1) : written;
	if (bare.startsWith(":") || bare.startsWith("$")) return parseSegment(optional ? `[[...${bare.slice(1)}]]` : `[${bare.slice(1)}]`);
	return optional ? {
		kind: "group",
		value: `(${bare})`
	} : {
		kind: "static",
		value: bare
	};
}
const segmentsOf = (path) => path.split("/").filter(Boolean).map(segment);
function exportsOf(ctx, file) {
	const { ts } = ctx;
	const sf = ctx.ast(file);
	const names = /* @__PURE__ */ new Set();
	let line = 1;
	for (const st of sf?.statements ?? []) {
		const modifiers = ts.canHaveModifiers(st) ? ts.getModifiers(st) : void 0;
		const exported = !!modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
		if (ts.isExportAssignment(st) || modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) {
			names.add("default");
			line = ctx.evidenceAt(sf, st).line;
		} else if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause)) for (const el of st.exportClause.elements) names.add(el.name.text);
		else if (exported && ts.isFunctionDeclaration(st) && st.name) names.add(st.name.text);
		else if (exported && ts.isVariableStatement(st)) {
			for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) names.add(d.name.text);
			else for (const el of d.name.elements) if (!ts.isOmittedExpression(el) && ts.isIdentifier(el.name)) names.add(el.name.text);
		}
	}
	const methods = [...names.has("loader") ? ["GET"] : [], ...names.has("action") ? ["POST"] : []];
	return {
		page: names.has("default") || !methods.length,
		methods,
		line
	};
}
function route(ctx, file, segments, parent) {
	return {
		file,
		own: true,
		segments,
		path: routePath(segments),
		parent,
		layout: false,
		...exportsOf(ctx, file)
	};
}
/** "app.products.$id" split at the dots that are not in "[.]". */
function nameParts(name) {
	return name.match(/(\[[^\]]*\]|[^.[\]])+/g) ?? [];
}
/** The file names of @react-router/fs-routes: dots nest, "$" is a parameter, "_x" is not in the URL. */
function flatRoutes(ctx, appDir, folder, out, parent, prefix) {
	const root = join(appDir, folder);
	const found = /* @__PURE__ */ new Map();
	for (const file of ctx.glob(`${root}/**/*`)) {
		const rel = file.slice(root.length + 1).split("/");
		if (!CODE.test(file) || file.endsWith(".d.ts") || isTestFile(file)) continue;
		if (rel.length === 1) found.set(rel[0].replace(CODE, ""), file);
		else if (rel.length === 2 && /^(route|index)\.(tsx|ts|jsx|js)$/.test(rel[1])) found.set(rel[0], file);
	}
	const names = [...found.keys()].sort((a, b) => nameParts(a).length - nameParts(b).length || (a < b ? -1 : 1));
	const made = /* @__PURE__ */ new Map();
	for (const name of names) {
		const parts = nameParts(name);
		let above;
		for (let i = parts.length - 1; i > 0 && above === void 0; i--) above = made.get(parts.slice(0, i).join("."));
		const segments = parts.flatMap((part) => {
			if (part.startsWith("_")) return [];
			const written = part.replace(/_$/, "");
			const escaped = /^\[(.*)\]$/.exec(written);
			if (escaped) return [{
				kind: "static",
				value: escaped[1]
			}];
			const optional = /^\((.*)\)$/.exec(written);
			return [segment(optional ? `${optional[1]}?` : written.replace(/\[(.*?)\]/g, "$1"))];
		});
		made.set(name, out.length);
		out.push(route(ctx, found.get(name), [...prefix, ...segments], above ?? parent));
	}
}
/** The calls of app/routes.ts: route(), index(), layout(), prefix(), flatRoutes(). */
function configRoutes(ctx, appDir, config, out) {
	const { ts } = ctx;
	const sf = ctx.ast(config);
	if (!sf) return;
	const bound = imports(ctx, sf);
	const consts = /* @__PURE__ */ new Map();
	for (const st of sf.statements) if (ts.isVariableStatement(st)) {
		for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) consts.set(d.name.text, d.initializer);
	}
	const seen = /* @__PURE__ */ new Set();
	const read = (expr, prefix, parent) => {
		if (ts.isAwaitExpression(expr) || ts.isParenthesizedExpression(expr) || ts.isSatisfiesExpression(expr) || ts.isAsExpression(expr)) return read(expr.expression, prefix, parent);
		if (ts.isSpreadElement(expr)) return read(expr.expression, prefix, parent);
		if (ts.isArrayLiteralExpression(expr)) return expr.elements.forEach((e) => read(e, prefix, parent));
		if (ts.isIdentifier(expr)) {
			const value = consts.get(expr.text);
			if (value && !seen.has(value)) {
				seen.add(value);
				read(value, prefix, parent);
			}
			return;
		}
		if (!ts.isCallExpression(expr) || !ts.isIdentifier(expr.expression)) return;
		const from = bound.get(expr.expression.text);
		const [a, b, c] = expr.arguments;
		if (from?.module === "@react-router/fs-routes") return flatRoutes(ctx, appDir, literal(ctx, props(ctx, a).get("rootDirectory")) ?? "routes", out, parent, prefix);
		if (from?.module !== "@react-router/dev/routes") return;
		const add = (spec, segments) => {
			const written = literal(ctx, spec);
			const file = written === void 0 ? void 0 : join(appDir, written.replace(/^\.\//, ""));
			if (!file || ctx.readText(file) === void 0) return void 0;
			out.push(route(ctx, file, segments, parent));
			return out.length - 1;
		};
		if (from.name === "index") add(a, prefix);
		else if (from.name === "prefix") {
			const path = literal(ctx, a);
			if (path !== void 0 && b) read(b, [...prefix, ...segmentsOf(path)], parent);
		} else if (from.name === "layout") {
			const made = add(a, prefix);
			const children = b && ts.isArrayLiteralExpression(b) ? b : c;
			if (children) read(children, prefix, made ?? parent);
		} else if (from.name === "route") {
			const path = literal(ctx, a);
			const segments = [...prefix, ...segmentsOf(path ?? "")];
			const made = add(b, segments);
			const children = expr.arguments.slice(2).find((x) => ts.isArrayLiteralExpression(x));
			if (children) read(children, segments, made ?? parent);
		}
	};
	for (const st of sf.statements) if (ts.isExportAssignment(st)) read(st.expression, [], void 0);
}
/** The file a component of this module lives in: imported, or loaded with lazy(). */
function componentFiles(ctx, sf, file) {
	const { ts } = ctx;
	const out = /* @__PURE__ */ new Map();
	for (const [local, binding] of imports(ctx, sf)) {
		const target = resolveFile(ctx, file, binding.module);
		if (target) out.set(local, target);
	}
	ctx.walk(sf, (node) => {
		if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer) return;
		const loaded = /\blazy\s*\([\s\S]*?\bimport\s*\(\s*['"]([^'"]+)['"]/.exec(node.initializer.getText(sf));
		const target = loaded && resolveFile(ctx, file, loaded[1]);
		if (target) out.set(node.name.text, target);
	});
	return out;
}
/** <Route path element> and route objects, in any file of the app. */
function libraryRoutes(ctx, file, out) {
	const { ts } = ctx;
	const sf = ctx.ast(file);
	if (!sf) return;
	const bound = imports(ctx, sf);
	const from = (local, name) => {
		const b = bound.get(local);
		return !!b && LIBRARIES.includes(b.module) && b.name === name;
	};
	const files = componentFiles(ctx, sf, file);
	/** The component drawn by element={…} or Component={…}: the innermost one that has a file. */
	const drawn = (expr) => {
		if (!expr) return void 0;
		if (ts.isIdentifier(expr)) return files.get(expr.text);
		const tags = [];
		const visit = (node) => {
			if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName)) tags.push(node.tagName.text);
			ts.forEachChild(node, visit);
		};
		visit(expr);
		return tags.reverse().map((t) => files.get(t)).find(Boolean);
	};
	const add = (at, component, path, prefix, parent, children) => {
		const segments = path === void 0 ? prefix : path.startsWith("/") ? segmentsOf(path) : [...prefix, ...segmentsOf(path)];
		const target = drawn(component);
		out.push({
			file: target ?? file,
			line: target ? 1 : ctx.evidenceAt(sf, at).line,
			own: !!target,
			segments,
			path: routePath(segments),
			parent,
			layout: children,
			page: true,
			methods: []
		});
		return {
			index: out.length - 1,
			segments
		};
	};
	const objects = (list, prefix, parent) => {
		if (!ts.isArrayLiteralExpression(list)) return;
		for (const item of list.elements) {
			const p = props(ctx, item);
			if (!p.size) continue;
			const nested = p.get("children");
			const made = add(item, p.get("element") ?? p.get("Component") ?? p.get("lazy"), literal(ctx, p.get("path")), prefix, parent, !!nested);
			if (nested) objects(nested, made.segments, made.index);
		}
	};
	const visit = (node, prefix, parent) => {
		const opening = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : void 0;
		if (opening && ts.isIdentifier(opening.tagName) && from(opening.tagName.text, "Route")) {
			const attrs = /* @__PURE__ */ new Map();
			for (const a of opening.attributes.properties) {
				if (!ts.isJsxAttribute(a)) continue;
				const value = a.initializer && ts.isJsxExpression(a.initializer) ? a.initializer.expression : a.initializer;
				attrs.set(a.name.getText(sf), value);
			}
			const children = ts.isJsxElement(node) && node.children.some((child) => ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child));
			const made = add(opening, attrs.get("element") ?? attrs.get("Component"), literal(ctx, attrs.get("path")), prefix, parent, children);
			ts.forEachChild(node, (child) => visit(child, made.segments, made.index));
			return;
		}
		if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && [
			"createBrowserRouter",
			"createHashRouter",
			"createMemoryRouter",
			"useRoutes"
		].some((n) => from(node.expression.text, n))) {
			const [first] = node.arguments;
			if (first && ts.isArrayLiteralExpression(first)) return objects(first, prefix, parent);
			const name = first && ts.isIdentifier(first) ? nameOf(ctx, first) : void 0;
			const declared = name ? sf.statements.flatMap((st) => ts.isVariableStatement(st) ? [...st.declarationList.declarations] : []).find((d) => d.name.getText(sf) === name) : void 0;
			if (declared?.initializer) return objects(declared.initializer, prefix, parent);
		}
		ts.forEachChild(node, (child) => visit(child, prefix, parent));
	};
	visit(sf, [], void 0);
}
function reactRouterApps(ctx) {
	const out = [];
	const packages = ctx.packages.filter(isRouterPackage);
	for (const pkg of packages) {
		const { dir } = pkg;
		const config = ctx.readText(join(dir, "react-router.config.ts")) ?? "";
		const appDir = join(dir, /\bappDirectory\s*:\s*['"]([^'"]+)['"]/.exec(config)?.[1].replace(/^\.\//, "") ?? "app");
		const routesFile = ["ts", "js"].map((x) => join(appDir, `routes.${x}`)).find((f) => ctx.readText(f) !== void 0);
		const routes = [];
		const framework = depends(pkg, "@react-router/dev") && !!routesFile;
		if (framework) configRoutes(ctx, appDir, routesFile, routes);
		else {
			const nested = packages.filter((p) => p !== pkg && under(p.dir, dir)).map((p) => p.dir);
			for (const file of filesWith(ctx, /<Route\b|create(Browser|Hash|Memory)Router|useRoutes/)) if (under(file, dir) && !nested.some((n) => under(file, n))) libraryRoutes(ctx, file, routes);
		}
		if (!routes.length) continue;
		routes.forEach((r) => {
			if (r.parent !== void 0) routes[r.parent].layout = true;
		});
		out.push({
			pkg,
			dir,
			keyPrefix: dir ? `${dir}:` : "",
			framework,
			routes
		});
	}
	return out;
}
/** The nodes of every route, in the order of the app's routes. An endpoint route can have two. */
function routeNodes(app) {
	const used = /* @__PURE__ */ new Set();
	const take = (id, file) => {
		const free = used.has(id) ? `${id} [${file.slice(app.dir ? app.dir.length + 1 : 0)}]` : id;
		used.add(free);
		return free;
	};
	return app.routes.map((r) => {
		const answers = (method) => method === "POST" ? [
			"POST",
			"PUT",
			"PATCH",
			"DELETE"
		] : ["GET"];
		if (!r.page) return r.methods.map((method) => ({
			id: take(`react-router:endpoint:${app.keyPrefix}${method} ${r.path}`, r.file),
			kind: "endpoint",
			name: `${method} ${r.path}`,
			methods: answers(method)
		}));
		const kind = r.layout ? "layout" : "screen";
		const name = r.layout ? `layout ${r.path === "/" && r.parent === void 0 ? baseName(dirName(r.file)) === "app" ? "/" : baseName(r.file) : r.path}` : r.path;
		return [{
			id: take(`react-router:${kind}:${app.keyPrefix}${r.path}`, r.file),
			kind,
			name,
			methods: r.methods.flatMap(answers)
		}];
	});
}

// library-src/shopify/toml.ts
function readToml(text) {
	const lines = text.split("\n");
	const out = [];
	let table = "";
	let block = 0;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].trim();
		const header = /^\[\[?\s*([\w.-]+)\s*\]\]?/.exec(line);
		if (header) {
			table = header[1];
			block++;
			continue;
		}
		const pair = /^([\w.-]+)\s*=\s*(.*)$/.exec(line);
		if (!pair) continue;
		const at = i + 1;
		let value = pair[2];
		while (value.startsWith("[") && !/\]\s*(#.*)?$/.test(value) && i + 1 < lines.length) value += ` ${lines[++i].replace(/^\s*#.*$/, "").trim()}`;
		const strings = [...value.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2]);
		out.push({
			table,
			block,
			key: pair[1],
			values: value.startsWith("[") ? strings : [strings[0] ?? value.replace(/\s*#.*$/, "")],
			line: at
		});
	}
	return out;
}

// library-src/shopify/index.ts
const isShopify = (pkg) => pkg.deps.some((d) => /^@shopify\/(shopify-app-|shopify-api|admin-api-client)/.test(d));
const configFiles = (ctx) => ctx.glob(["**/shopify.app.toml", "**/shopify.app.*.toml"]);
function hostOf(url) {
	try {
		const parsed = new URL(url);
		const host = parsed.hostname.toLowerCase();
		return /^https?:$/.test(parsed.protocol) && host.includes(".") && !/(^|\.)(example\.(com|org)|shopify\.dev)$|^127\.|^0\./.test(host) ? host : void 0;
	} catch {
		return;
	}
}
const first = (config, table, key) => config.entries.find((e) => e.table === table && e.key === key);
function emitApps(ctx, emit) {
	const byDir = /* @__PURE__ */ new Map();
	for (const file of configFiles(ctx)) {
		const list = byDir.get(dirName(file)) ?? [];
		list.push({
			file,
			entries: readToml(ctx.readText(file) ?? "")
		});
		byDir.set(dirName(file), list);
	}
	return [...byDir].map(([dir, configs]) => {
		configs.sort((a, b) => Number(baseName(b.file) === "shopify.app.toml") - Number(baseName(a.file) === "shopify.app.toml") || (a.file < b.file ? -1 : 1));
		const hosts = /* @__PURE__ */ new Map();
		for (const config of configs) {
			const url = first(config, "", "application_url");
			const host = url && hostOf(url.values[0]);
			if (host && !hosts.has(host)) hosts.set(host, ctx.evidenceAtLine(config.file, url.line));
		}
		const name = configs.map((c) => first(c, "", "name")?.values[0]).filter(Boolean)[0] ?? (dir ? baseName(dir) : ctx.rootName);
		return {
			dir,
			configs,
			system: emit.node({
				id: `shopify:system:${dir || "."}`,
				kind: "system",
				name: `Shopify app ${name}`,
				file: configs[0].file,
				line: 1,
				attrs: {
					configs: configs.length,
					...hosts.size ? { hosts: [...hosts.keys()].sort() } : {}
				}
			}),
			hosts
		};
	});
}
/** The routes of the app: their nodes (the same ids the react-router pack makes) and a table to look paths up in. */
function appRoutes(emit, app, routers) {
	const table = new RouteTable();
	let served = false;
	for (const router of routers.filter((r) => under(r.dir, app.dir))) {
		const nodes = routeNodes(router);
		router.routes.forEach((route, i) => {
			for (const node of nodes[i]) {
				served = true;
				emit.node({
					id: node.id,
					kind: node.kind,
					name: node.name,
					file: route.file,
					line: route.line,
					parent: app.system,
					attrs: node.kind === "endpoint" ? {
						method: node.name.split(" ")[0],
						path: route.path,
						servedPath: route.path
					} : { route: route.path }
				});
				if (node.kind !== "layout" && node.methods.includes("POST")) table.add(route.segments, node.id);
				for (const host of app.hosts.keys()) for (const method of node.methods) emit.endpoint({
					nodeId: node.id,
					method,
					path: route.path,
					host
				});
			}
		});
	}
	return {
		table,
		served
	};
}
function webhooks(ctx, emit, app, table, served) {
	const seen = /* @__PURE__ */ new Map();
	for (const config of app.configs) for (const uri of config.entries.filter((e) => e.table === "webhooks.subscriptions" && e.key === "uri")) {
		let path = uri.values[0];
		if (/^https?:\/\//.test(path)) {
			const host = hostOf(path);
			if (!host || !app.hosts.has(host)) continue;
			path = new URL(path).pathname;
		}
		if (!path.startsWith("/")) continue;
		const topics = config.entries.filter((e) => e.block === uri.block && /^(compliance_)?topics$/.test(e.key)).flatMap((e) => e.values);
		const known = seen.get(path) ?? {
			topics: /* @__PURE__ */ new Set(),
			site: ctx.evidenceAtLine(config.file, uri.line)
		};
		topics.forEach((t) => known.topics.add(t));
		seen.set(path, known);
	}
	if (!seen.size) return;
	const shopify = emit.node(ctx.service("@shopify/shopify-api"));
	for (const [path, hook] of seen) {
		const topics = [...hook.topics].sort();
		const found = table.resolve(path, false);
		if (found.kind === "match") for (const to of found.ids) emit.link({
			kind: "webhook",
			from: shopify,
			to,
			evidence: [hook.site],
			...topics.length ? { attrs: {
				topics,
				path
			} } : { attrs: { path } }
		});
		else if (found.kind === "unknown" && served) emit.issue({
			kind: "shopify/unknown-webhook",
			severity: "warn",
			message: `The webhook ${topics.join(", ") || path} is sent to ${path}, which no route answers`,
			target: path,
			node: app.system,
			...hook.site
		});
	}
}
function extensions(ctx, emit, app) {
	for (const file of ctx.glob(join(app.dir, "extensions/*/shopify*.toml"))) {
		const config = {
			file,
			entries: readToml(ctx.readText(file) ?? "")
		};
		const value = (key) => config.entries.find((e) => e.key === key && /^(extensions)?$/.test(e.table))?.values[0];
		const folder = dirName(file);
		emit.node({
			id: `shopify:extension:${folder}`,
			kind: "app",
			name: `extension ${value("handle") ?? value("name") ?? baseName(folder)}`,
			parent: app.system,
			file,
			line: 1,
			entity: folderEntity(ctx, folder),
			...value("type") ? { attrs: { type: value("type") } } : {}
		});
	}
}
/** "query Name($a: ID!) { products(first: 1) {…" -> reads products. */
function operation(text) {
	const source = text.replace(/#[^\n]*/g, "").trim();
	const head = /^(query|mutation)\b\s*([A-Za-z_]\w*)?\s*(\([^)]*\))?[^{]*\{|^\{/.exec(source);
	if (!head) return void 0;
	const field = /^\s*(?:[A-Za-z_]\w*\s*:\s*)?([A-Za-z_]\w*)/.exec(source.slice(head[0].length))?.[1];
	return field ? {
		write: head[1] === "mutation",
		field,
		...head[2] ? { name: head[2] } : {}
	} : void 0;
}
function graphql(ctx, emit, rel) {
	const { ts } = ctx;
	const sf = ctx.ast(rel);
	if (!sf) return;
	let shopify;
	ctx.walk(sf, (node) => {
		if (!ts.isStringLiteralLike(node) && !ts.isTemplateExpression(node)) return;
		const text = ts.isTemplateExpression(node) ? node.head.text + node.templateSpans.map((s) => s.literal.text).join(" ") : node.text;
		const call = node.parent && ts.isCallExpression(node.parent) && node.parent.arguments[0] === node ? node.parent : void 0;
		if (!(!!call && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "graphql") && !/^\s*#graphql\b/.test(text)) return;
		const found = operation(text);
		if (!found) return;
		shopify ??= emit.node(ctx.service("@shopify/shopify-api"));
		const object = emit.node({
			id: `shopify:object:${found.field}`,
			kind: "object",
			name: found.field,
			parent: shopify
		});
		const site = ctx.evidenceAt(sf, node);
		emit.linkFromSite({
			kind: found.write ? "writes" : "reads",
			to: object,
			site,
			evidence: [site],
			...found.name ? { attrs: { operation: found.name } } : {}
		});
	});
}
const found = /* @__PURE__ */ new WeakMap();
const pack = {
	name: "shopify",
	after: ["react-router"],
	detect(ctx) {
		const config = configFiles(ctx)[0];
		if (config) return {
			applies: true,
			reason: config
		};
		const pkg = ctx.packages.find(isShopify);
		return pkg ? {
			applies: true,
			reason: `a Shopify package in ${pkg.dir ? `${pkg.dir}/` : ""}package.json`
		} : {
			applies: false,
			reason: "no shopify.app.toml and no Shopify package"
		};
	},
	extract(ctx, emit) {
		const apps = emitApps(ctx, emit);
		const routers = apps.length ? reactRouterApps(ctx) : [];
		for (const app of apps) {
			const { table, served } = appRoutes(emit, app, routers);
			webhooks(ctx, emit, app, table, served);
			extensions(ctx, emit, app);
		}
		const dirs = [...apps.map((a) => a.dir), ...ctx.packages.filter(isShopify).map((p) => p.dir)];
		for (const rel of filesWith(ctx, /graphql/)) if (dirs.some((dir) => under(rel, dir))) graphql(ctx, emit, rel);
		found.set(ctx, apps);
	},
	finalize(ctx, emit, system) {
		for (const app of found.get(ctx) ?? []) for (const [host, site] of app.hosts) {
			const external = ctx.service(host).id;
			if (system.node(external)) emit.link({
				kind: "connects",
				from: external,
				to: app.system,
				evidence: [site]
			});
		}
		found.delete(ctx);
	}
};

export default {
  ...pack,
  name: "shopify",
  version: "1.0.0",
  description: "Shopify apps: public addresses, webhooks, extensions and Admin GraphQL reads and writes"
};
