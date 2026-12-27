// Built from library-src/expo/ by "npm run build:library". Edit the source, not this file.
// src/system/runtime/expo-config.ts
const UNKNOWN = { t: "unknown" };
const MAX_DEPTH$1 = 12;
const CODE_NAMES = [
	"app.config.ts",
	"app.config.js",
	"app.config.mts",
	"app.config.cts",
	"app.config.mjs",
	"app.config.cjs"
];
const isRecord$1 = (v) => !!v && typeof v === "object" && !Array.isArray(v);
function fromJson(json, depth = 0) {
	if (typeof json === "string") return {
		t: "str",
		v: json
	};
	if (depth > MAX_DEPTH$1) return UNKNOWN;
	if (Array.isArray(json)) return {
		t: "arr",
		items: json.map((v) => fromJson(v, depth + 1)),
		open: false
	};
	if (isRecord$1(json)) return {
		t: "obj",
		entries: new Map(Object.entries(json).map(([k, v]) => [k, fromJson(v, depth + 1)])),
		open: false
	};
	return { t: "other" };
}
/** `value[key]`: undefined when it certainly is not there. */
function get(value, key) {
	if (!value) return void 0;
	if (value.t === "obj") return value.entries.get(key) ?? (value.open ? UNKNOWN : void 0);
	return value.t === "unknown" || value.t === "env" ? UNKNOWN : void 0;
}
/** Expo reads a top "expo" key instead of the whole object. */
const unwrapExpo = (value) => {
	const inner = value.t === "obj" ? value.entries.get("expo") : void 0;
	return inner?.t === "obj" ? inner : value;
};
const same = (a, b) => a === b || a?.t === "str" && b?.t === "str" && a.v === b.v;
/** What holds when it is not known which of the values applies. */
function either(values) {
	const [first, ...rest] = values;
	if (rest.every((v) => same(v, first))) return first;
	if (values.every((v) => v === void 0 || v.t === "obj")) {
		const objects = values.map((v) => v ?? {
			t: "obj",
			entries: /* @__PURE__ */ new Map(),
			open: false
		});
		const entries = /* @__PURE__ */ new Map();
		for (const key of new Set(objects.flatMap((o) => [...o.entries.keys()]))) entries.set(key, either(objects.map((o) => get(o, key))) ?? UNKNOWN);
		return {
			t: "obj",
			entries,
			open: objects.some((o) => o.open)
		};
	}
	return UNKNOWN;
}
/** Evaluates the expressions of one config module; `bound` holds the names the config function receives. */
var Module = class {
	ctx;
	sf;
	staticConfig;
	constructor(ctx, sf, staticConfig) {
		this.ctx = ctx;
		this.sf = sf;
		this.staticConfig = staticConfig;
	}
	/** The config the default export produces; undefined when the file does not show it. */
	result() {
		const exported = this.exported();
		if (!exported || this.mutates()) return void 0;
		const value = this.isFunction(exported) ? this.call(exported) : this.eval(exported, [], /* @__PURE__ */ new Map(), 0);
		return value && unwrapExpo(value).t === "obj" ? unwrapExpo(value) : void 0;
	}
	get ts() {
		return this.ctx.ts;
	}
	isFunction(node) {
		return this.ts.isArrowFunction(node) || this.ts.isFunctionExpression(node) || this.ts.isFunctionDeclaration(node);
	}
	unwrap(node) {
		const { ts } = this;
		let e = node;
		while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isTypeAssertionExpression(e) || ts.isAwaitExpression(e)) e = e.expression;
		return e;
	}
	/** `export default x`, `export = x`, `module.exports = x` or `exports.default = x`, followed to the value. */
	exported() {
		const { ts } = this;
		let found;
		for (const st of this.sf.statements) if (ts.isExportAssignment(st)) found = st.expression;
		else if (ts.isFunctionDeclaration(st) && ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) found = st;
		else if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
			if (["module.exports", "exports.default"].includes(st.expression.left.getText(this.sf))) found = st.expression.right;
		}
		if (!found || this.isFunction(found)) return found;
		const value = this.unwrap(found);
		if (this.isFunction(value)) return value;
		if (!ts.isIdentifier(value)) return value;
		const fn = this.sf.statements.find((st) => ts.isFunctionDeclaration(st) && st.name?.text === value.text);
		if (fn) return fn;
		const init = this.constant(value.text, []);
		return init && this.isFunction(this.unwrap(init)) ? this.unwrap(init) : value;
	}
	/** `config.x = …` or `delete config.x` anywhere: what the file returns is not what it first says. */
	mutates() {
		const { ts } = this;
		let found = false;
		const root = (e) => {
			let at = e;
			while (ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at)) at = at.expression;
			return ts.isIdentifier(at) ? at.text : void 0;
		};
		this.ctx.walk(this.sf, (node) => {
			const target = ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment ? node.left : ts.isDeleteExpression(node) ? node.expression : void 0;
			if (!target || !(ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target))) return;
			const name = root(target);
			if (name !== "module" && name !== "exports" && name !== "process") found = true;
		});
		return found;
	}
	/** The initializer of a `const` of this name in the enclosing blocks or the file. */
	constant(name, blocks) {
		const { ts } = this;
		for (const block of [...blocks, this.sf]) for (const st of block.statements) {
			if (!ts.isVariableStatement(st) || !(st.declarationList.flags & ts.NodeFlags.Const)) continue;
			const decl = st.declarationList.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === name);
			if (decl) return decl.initializer;
		}
	}
	/** The config function, called with `{ config }`. Several returns are all possible. */
	call(fn) {
		const { ts } = this;
		const bound = /* @__PURE__ */ new Map();
		const param = fn.parameters[0]?.name;
		if (param && ts.isIdentifier(param)) bound.set(param.text, {
			t: "obj",
			entries: /* @__PURE__ */ new Map([["config", this.staticConfig]]),
			open: true
		});
		else if (param && ts.isObjectBindingPattern(param)) for (const el of param.elements) {
			if (!ts.isIdentifier(el.name)) continue;
			const from = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text;
			bound.set(el.name.text, from === "config" ? this.staticConfig : UNKNOWN);
		}
		const body = fn.body;
		if (!body) return void 0;
		if (!ts.isBlock(body)) return this.eval(body, [], bound, 0);
		const returns = [];
		const visit = (node, blocks) => {
			if (ts.isFunctionLike(node)) return;
			const inner = ts.isBlock(node) ? [node, ...blocks] : blocks;
			if (ts.isReturnStatement(node) && node.expression) returns.push({
				expr: node.expression,
				blocks: inner
			});
			ts.forEachChild(node, (child) => visit(child, inner));
		};
		visit(body, []);
		if (!returns.length) return void 0;
		return either(returns.map((r) => this.eval(r.expr, r.blocks, bound, 0)));
	}
	eval(expr, blocks, bound, depth) {
		const { ts } = this;
		if (depth > MAX_DEPTH$1) return UNKNOWN;
		const e = this.unwrap(expr);
		const at = (x) => this.eval(x, blocks, bound, depth + 1);
		if (ts.isStringLiteralLike(e)) return {
			t: "str",
			v: e.text
		};
		const env = this.ctx.envVarName(e);
		if (env) return {
			t: "env",
			name: env
		};
		if (ts.isObjectLiteralExpression(e)) return this.object(e, blocks, bound, depth);
		if (ts.isArrayLiteralExpression(e)) {
			const items = [];
			let open = false;
			for (const element of e.elements) if (ts.isSpreadElement(element)) {
				const spread = at(element.expression);
				if (spread?.t === "arr") {
					items.push(...spread.items);
					open ||= spread.open;
				} else if (spread) open = true;
			} else items.push(at(element) ?? { t: "other" });
			return {
				t: "arr",
				items,
				open
			};
		}
		if (ts.isIdentifier(e)) {
			if (bound.has(e.text)) return bound.get(e.text);
			if (e.text === "undefined") return void 0;
			const init = this.constant(e.text, blocks);
			return init ? this.eval(init, blocks, bound, depth + 1) : UNKNOWN;
		}
		if (ts.isPropertyAccessExpression(e)) return get(at(e.expression), e.name.text);
		if (ts.isElementAccessExpression(e)) return ts.isStringLiteralLike(e.argumentExpression) ? get(at(e.expression), e.argumentExpression.text) : UNKNOWN;
		if (ts.isTemplateExpression(e)) {
			let out = e.head.text;
			for (const span of e.templateSpans) {
				const value = at(span.expression);
				if (value?.t !== "str") return UNKNOWN;
				out += value.v + span.literal.text;
			}
			return {
				t: "str",
				v: out
			};
		}
		if (ts.isConditionalExpression(e)) return either([at(e.whenTrue), at(e.whenFalse)]);
		if (ts.isBinaryExpression(e)) {
			const op = e.operatorToken.kind;
			if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
				const left = at(e.left);
				if (left === void 0) return at(e.right);
				if (left.t !== "env") return left;
				const right = at(e.right);
				const fallback = right?.t === "str" ? right.v : right?.t === "env" ? right.fallback : left.fallback;
				return fallback === void 0 ? left : {
					...left,
					fallback
				};
			}
			if (op === ts.SyntaxKind.AmpersandAmpersandToken) return either([at(e.right), void 0]);
			if (op === ts.SyntaxKind.PlusToken) {
				const left = at(e.left);
				const right = at(e.right);
				return left?.t === "str" && right?.t === "str" ? {
					t: "str",
					v: left.v + right.v
				} : UNKNOWN;
			}
			return UNKNOWN;
		}
		if (ts.isNumericLiteral(e) || e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword || e.kind === ts.SyntaxKind.NullKeyword) return { t: "other" };
		return UNKNOWN;
	}
	object(node, blocks, bound, depth) {
		const { ts } = this;
		const entries = /* @__PURE__ */ new Map();
		let open = false;
		const set = (key, value) => value ? entries.set(key, value) : entries.delete(key);
		for (const p of node.properties) {
			if (ts.isSpreadAssignment(p)) {
				const spread = this.eval(p.expression, blocks, bound, depth + 1);
				if (spread?.t === "obj") {
					if (spread.open) {
						for (const key of entries.keys()) if (!spread.entries.has(key)) entries.set(key, UNKNOWN);
					}
					for (const [key, value] of spread.entries) entries.set(key, value);
					open ||= spread.open;
				} else if (spread && spread.t !== "other") {
					for (const key of entries.keys()) entries.set(key, UNKNOWN);
					open = true;
				}
				continue;
			}
			const name = p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ? p.name.text : void 0;
			if (name === void 0) open = true;
			else if (ts.isPropertyAssignment(p)) set(name, this.eval(p.initializer, blocks, bound, depth + 1));
			else if (ts.isShorthandPropertyAssignment(p)) set(name, this.eval(p.name, blocks, bound, depth + 1));
			else set(name, UNKNOWN);
		}
		return {
			t: "obj",
			entries,
			open
		};
	}
};
function configValue(value) {
	if (!value || value.t === "other") return void 0;
	if (value.t === "str") return {
		kind: "written",
		value: value.v
	};
	if (value.t === "env") return {
		kind: "env",
		name: value.name,
		...value.fallback !== void 0 ? { fallback: value.fallback } : {}
	};
	return { kind: "unknown" };
}
/** A value that may be one string or a list of them. */
function list(value) {
	return (value?.t === "arr" ? value.open ? [...value.items, UNKNOWN] : value.items : [value]).map(configValue).filter((v) => !!v);
}
const text = (value) => value?.t === "str" ? value.v : void 0;
function intentHosts(filters) {
	const out = [];
	for (const filter of filters?.t === "arr" ? filters.items : []) {
		const data = get(filter, "data");
		for (const entry of data?.t === "arr" ? data.items : [data]) {
			const host = text(get(entry, "host"));
			if (!host || !/^https?$/.test(text(get(entry, "scheme")) ?? "")) continue;
			const pathPrefix = text(get(entry, "pathPrefix"));
			out.push(pathPrefix ? {
				host,
				pathPrefix
			} : { host });
		}
	}
	return out;
}
function flatten(value, prefix, out, depth) {
	if (value?.t !== "obj" || depth > 4) return;
	for (const [key, entry] of value.entries) {
		const name = prefix + key;
		if (entry.t === "obj") flatten(entry, `${name}.`, out, depth + 1);
		else if (entry.t !== "arr") {
			const v = configValue(entry);
			if (v) out[name] = v;
		}
	}
}
function router(root) {
	const out = {
		redirects: [],
		unreadable: false
	};
	let at = configValue(get(get(get(root, "extra"), "router"), "root"));
	const plugins = get(root, "plugins");
	if (plugins && plugins.t !== "arr") out.unreadable = true;
	if (plugins?.t === "arr") {
		if (plugins.open) out.unreadable = true;
		for (const plugin of plugins.items) {
			if (plugin.t !== "arr" || text(plugin.items[0]) !== "expo-router") continue;
			const options = plugin.items[1];
			if (!options || options.t === "other") continue;
			if (options.t !== "obj" || options.open) out.unreadable = true;
			at = configValue(get(options, "root")) ?? at;
			for (const key of ["redirects", "rewrites"]) {
				const entries = get(options, key);
				if (!entries || entries.t === "other") continue;
				if (entries.t !== "arr" || entries.open) out.unreadable = true;
				for (const entry of entries.t === "arr" ? entries.items : []) {
					const source = configValue(get(entry, "source"));
					if (!source) out.unreadable = true;
					else out.redirects.push({
						source,
						destination: configValue(get(entry, "destination")) ?? { kind: "unknown" }
					});
				}
			}
		}
	}
	if (at) out.root = at;
	return out;
}
function fields(root, files) {
	const ios = get(root, "ios");
	const android = get(root, "android");
	const extra = {};
	flatten(get(root, "extra"), "", extra, 0);
	const out = {
		files,
		schemes: list(get(root, "scheme")),
		associatedDomains: list(get(ios, "associatedDomains")),
		intentHosts: intentHosts(get(android, "intentFilters")),
		extra,
		router: router(root)
	};
	for (const [key, value] of [
		["name", get(root, "name")],
		["slug", get(root, "slug")],
		["bundleIdentifier", get(ios, "bundleIdentifier")],
		["androidPackage", get(android, "package")]
	]) {
		const v = configValue(value);
		if (v) out[key] = v;
	}
	return out;
}
const under$1 = (dir, name) => dir ? `${dir}/${name}` : name;
const configs$1 = /* @__PURE__ */ new WeakMap();
/** The configuration of the app in package folder `dir`. */
function readExpoConfig(ctx, dir) {
	let cached = configs$1.get(ctx);
	if (!cached) configs$1.set(ctx, cached = /* @__PURE__ */ new Map());
	let config = cached.get(dir);
	if (!config) cached.set(dir, config = readConfig(ctx, dir));
	return config;
}
function readConfig(ctx, dir) {
	const files = [];
	let staticConfig = {
		t: "obj",
		entries: /* @__PURE__ */ new Map(),
		open: false
	};
	for (const name of ["app.config.json", "app.json"]) {
		const json = ctx.readJson(under$1(dir, name));
		if (json === void 0) continue;
		files.push(under$1(dir, name));
		staticConfig = unwrapExpo(fromJson(json));
		break;
	}
	const code = CODE_NAMES.map((name) => under$1(dir, name)).find((file) => ctx.readText(file) !== void 0);
	if (!code) return fields(staticConfig, files);
	files.push(code);
	const sf = ctx.ast(code);
	const result = sf ? new Module(ctx, sf, staticConfig).result() : void 0;
	if (result) return fields(result, files);
	const known = fields(staticConfig, files);
	return {
		files,
		...known.name ? { name: known.name } : {},
		schemes: [],
		associatedDomains: [],
		intentHosts: [],
		extra: {},
		router: {
			...known.router.root ? { root: known.router.root } : {},
			redirects: known.router.redirects,
			unreadable: true
		}
	};
}
/** The build profiles of eas.json, each with what it `extends` merged in. */
function readEasProfiles(ctx, dir) {
	const file = under$1(dir, "eas.json");
	const build = ctx.readJson(file)?.build;
	if (!isRecord$1(build)) return [];
	const profile = (name, seen) => {
		const own = build[name];
		if (!isRecord$1(own) || seen.has(name)) return { env: {} };
		seen.add(name);
		const base = typeof own.extends === "string" ? profile(own.extends, seen) : { env: {} };
		const env = { ...base.env };
		for (const [key, value] of Object.entries(isRecord$1(own.env) ? own.env : {})) if (key.startsWith("EXPO_PUBLIC_") && typeof value === "string") env[key] = value;
		return {
			...base,
			env,
			...typeof own.channel === "string" ? { channel: own.channel } : {},
			...typeof own.environment === "string" ? { environment: own.environment } : {}
		};
	};
	return Object.keys(build).map((name) => ({
		name,
		file,
		...profile(name, /* @__PURE__ */ new Set())
	}));
}

// src/system/packs/http/aliases.ts
const NONE = {
	paths: [],
	from: ""
};
const dirOf$1 = (rel) => rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
function joinRel(dir, spec) {
	const out = dir ? dir.split("/") : [];
	for (const seg of spec.split("/")) {
		if (seg === "" || seg === ".") continue;
		if (seg === "..") {
			if (!out.length) return void 0;
			out.pop();
		} else out.push(seg);
	}
	return out.join("/");
}
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
/** `compilerOptions` of a tsconfig, with what it extends from a relative path underneath. */
function read(ctx, file, seen) {
	if (seen.has(file)) return void 0;
	seen.add(file);
	const json = ctx.readJson(file);
	if (!isRecord(json)) return void 0;
	const dir = dirOf$1(file);
	let out = {
		...NONE,
		from: dir
	};
	for (const parent of [json.extends].flat()) {
		if (typeof parent !== "string" || !parent.startsWith(".")) continue;
		const target = joinRel(dir, parent);
		if (target === void 0) continue;
		const found = read(ctx, ctx.readText(target) === void 0 ? `${target}.json` : target, seen);
		if (found) out = {
			...out,
			...found.base !== void 0 ? { base: found.base } : {},
			...found.paths.length ? {
				paths: found.paths,
				from: found.from
			} : {}
		};
	}
	const options = isRecord(json.compilerOptions) ? json.compilerOptions : {};
	const base = typeof options.baseUrl === "string" ? joinRel(dir, options.baseUrl) : void 0;
	if (base !== void 0) out.base = base;
	if (isRecord(options.paths)) {
		out.paths = Object.entries(options.paths).map(([pattern, targets]) => [pattern, Array.isArray(targets) ? targets.filter((t) => typeof t === "string") : []]);
		out.from = dir;
	}
	return out;
}
const configs = /* @__PURE__ */ new WeakMap();
function aliasesAt(ctx, dir) {
	let cache = configs.get(ctx);
	if (!cache) configs.set(ctx, cache = /* @__PURE__ */ new Map());
	let found = cache.get(dir);
	if (!found) {
		const file = dir ? `${dir}/tsconfig.json` : "tsconfig.json";
		found = ctx.readText(file) !== void 0 ? read(ctx, file, /* @__PURE__ */ new Set()) ?? NONE : dir ? aliasesAt(ctx, dirOf$1(dir)) : NONE;
		cache.set(dir, found);
	}
	return found;
}
/** What `paths` and `baseUrl` turn `spec` into; the pattern with the longest fixed start wins. */
function tsconfigCandidates(ctx, fromRel, spec) {
	const { base, paths, from } = aliasesAt(ctx, dirOf$1(fromRel));
	let best;
	for (const [pattern, targets] of paths) {
		const star = pattern.indexOf("*");
		const head = star < 0 ? pattern : pattern.slice(0, star);
		const tail = star < 0 ? "" : pattern.slice(star + 1);
		if (!(star < 0 ? spec === pattern : spec.length >= head.length + tail.length && spec.startsWith(head) && spec.endsWith(tail)) || best && best.fixed >= head.length) continue;
		const middle = star < 0 ? "" : spec.slice(head.length, spec.length - tail.length);
		best = {
			fixed: head.length,
			targets: targets.map((t) => t.replace("*", () => middle))
		};
	}
	const out = (best?.targets ?? []).map((t) => joinRel(base ?? from, t));
	if (base !== void 0) out.push(joinRel(base, spec));
	return out.filter((c) => c !== void 0);
}
/** The file paths an `exports` entry can mean: a string, or its import/default/types condition. */
function targetsOf(entry, depth = 0) {
	if (typeof entry === "string") return [entry];
	if (depth > 4) return [];
	if (Array.isArray(entry)) return entry.flatMap((e) => targetsOf(e, depth + 1));
	if (!isRecord(entry)) return [];
	return [
		"import",
		"default",
		"types"
	].flatMap((key) => targetsOf(entry[key], depth + 1));
}
/** The `exports` entry for "." or "./sub", patterns included. */
function exportsEntry(exports, sub) {
	if (!isRecord(exports) || !Object.keys(exports).some((k) => k.startsWith("."))) return sub === "." ? targetsOf(exports) : [];
	if (sub in exports) return targetsOf(exports[sub]);
	for (const [key, entry] of Object.entries(exports)) {
		const star = key.indexOf("*");
		if (star < 0) continue;
		const head = key.slice(0, star);
		const tail = key.slice(star + 1);
		if (!sub.startsWith(head) || !sub.endsWith(tail) || sub.length < head.length + tail.length) continue;
		const middle = sub.slice(head.length, sub.length - tail.length);
		return targetsOf(entry).map((t) => t.replace("*", () => middle));
	}
	return [];
}
/** `@scope/name` or `@scope/name/sub` of a package of this repo; of several with that name, the one in the importer's repository. */
function workspaceCandidates(ctx, fromRel, spec) {
	const named = ctx.packages.filter((p) => !!p.name && (spec === p.name || spec.startsWith(`${p.name}/`)));
	const own = named.length > 1 ? ctx.repositoryFor?.(fromRel) : void 0;
	const pkg = named.find((p) => own !== void 0 && ctx.repositoryFor(`${p.dir}/package.json`) === own) ?? named[0];
	if (!pkg?.name) return [];
	const rest = spec.slice(pkg.name.length + 1);
	let targets = exportsEntry(pkg.json.exports, rest ? `./${rest}` : ".");
	if (!targets.length) {
		if (rest) targets = [rest, `src/${rest}`];
		else targets = [
			...typeof pkg.json.main === "string" ? [pkg.json.main] : [],
			"index",
			"src/index"
		];
	}
	const out = [];
	for (const target of targets) {
		const file = joinRel(pkg.dir, target.replace(/\.d\.[cm]?ts$/, ""));
		if (file === void 0) continue;
		out.push(file, file.replace(/(^|\/)dist\//, "$1src/"));
	}
	return out;
}

// src/system/packs/http/sources.ts
const GENERATED = /(^|\/)(\.twenty|\.next|\.nuxt|\.output|\.svelte-kit|\.astro|\.expo|\.turbo|\.vercel|\.wrangler|\.yarn|\.lay|\.cache|\.angular|\.medusa|dist|coverage)\/|\.(min|bundle)\.[cm]?js$/i;
/** Build output and bundles: code nobody wrote, which would double every finding (and is slow to follow). */
function isGenerated(ctx, rel) {
	if (GENERATED.test(rel)) return true;
	return /\.[cm]?js$/i.test(rel) && (ctx.readText(rel)?.length ?? 0) > 3e5;
}
function isTestFile(rel) {
	const base = rel.slice(rel.lastIndexOf("/") + 1);
	return /\.(test|spec|e2e|stories)\.[cm]?[jt]sx?$/i.test(base) || /(^|\/)(__tests__|__mocks__|test|tests|e2e)\//.test(rel);
}
const dirOf = (rel) => rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
const EXTENSIONS = [
	".ts",
	".tsx",
	".mts",
	".cts",
	".js",
	".jsx",
	".mjs",
	".cjs"
];
var Sources = class {
	ctx;
	ts;
	known;
	kept;
	/** `keep`: for a pack that compares nodes. A file asked for twice has other nodes when the context let go of its tree. */
	constructor(ctx, keep = false) {
		this.ctx = ctx;
		this.kept = keep ? /* @__PURE__ */ new Map() : void 0;
		this.ts = ctx.ts;
		this.known = new Set(ctx.sourceFiles);
	}
	file(rel) {
		const before = this.kept?.get(rel);
		if (before) return before;
		const sf = this.ctx.ast(rel);
		const file = sf && {
			rel,
			sf
		};
		if (file) this.kept?.set(rel, file);
		return file;
	}
	/** Strip parentheses, casts, "!", "satisfies" and "await". */
	unwrap(expr) {
		const { ts } = this;
		let e = expr;
		for (;;) if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isTypeAssertionExpression(e) || ts.isAwaitExpression(e)) e = e.expression;
		else return e;
	}
	/** `require('x')` or `import('x')` -> "x". */
	requiredSpec(expr) {
		const { ts } = this;
		const e = this.unwrap(expr);
		if (!ts.isCallExpression(e) || e.arguments.length !== 1) return void 0;
		if (!(e.expression.kind === ts.SyntaxKind.ImportKeyword) && !(ts.isIdentifier(e.expression) && e.expression.text === "require")) return void 0;
		const a = e.arguments[0];
		return ts.isStringLiteralLike(a) ? a.text : void 0;
	}
	/** By folder and specifier: the same few imports are asked for again and again. */
	modules = /* @__PURE__ */ new Map();
	resolveModule(fromRel, spec) {
		const key = `${dirOf(fromRel)}\0${spec}`;
		let found = this.modules.get(key);
		if (found === void 0) this.modules.set(key, found = this.lookUp(fromRel, spec) ?? null);
		return found ?? void 0;
	}
	lookUp(fromRel, spec) {
		const candidates = [];
		if (spec.startsWith(".")) {
			const joined = joinRel(dirOf(fromRel), spec);
			if (joined !== void 0) candidates.push(joined);
		} else {
			candidates.push(...tsconfigCandidates(this.ctx, fromRel, spec));
			const alias = /^(?:@\/|~\/|src\/)(.*)$/.exec(spec);
			if (alias) {
				const dir = this.ctx.packageFor(fromRel)?.dir ?? "";
				const prefix = dir ? `${dir}/` : "";
				candidates.push(`${prefix}src/${alias[1]}`, `${prefix}${alias[1]}`);
			}
			candidates.push(...workspaceCandidates(this.ctx, fromRel, spec));
		}
		for (const c of candidates) {
			if (this.known.has(c)) return c;
			const stem = c.replace(/\.(js|jsx|mjs|cjs)$/, "");
			for (const ext of EXTENSIONS) if (this.known.has(stem + ext)) return stem + ext;
			for (const ext of EXTENSIONS) if (this.known.has(`${c}/index${ext}`)) return `${c}/index${ext}`;
		}
	}
	/** Declaration visible at `id`, following relative imports. undefined = a global. */
	resolve(file, id) {
		const decl = this.lexical(file, id);
		return decl && this.follow(decl, 0);
	}
	follow(decl, depth) {
		if (decl.kind !== "import" || depth > 6) return decl;
		const target = this.resolveModule(decl.file.rel, decl.spec);
		if (!target) return decl;
		if (decl.imported === "*") return decl;
		return this.exported(target, decl.imported, depth + 1) ?? { kind: "opaque" };
	}
	blocks = /* @__PURE__ */ new WeakMap();
	lexical(file, id) {
		const { ts } = this;
		const name = id.text;
		for (let n = id.parent; n; n = n.parent) {
			if (ts.isFunctionLike(n)) {
				for (const p of n.parameters) {
					const hit = this.bindingIn(p.name, name);
					if (hit) return {
						kind: "param",
						param: p,
						prop: hit.prop,
						file
					};
				}
				if (ts.isFunctionExpression(n) && n.name?.text === name) return {
					kind: "function",
					fn: n,
					file
				};
			}
			if (ts.isCatchClause(n) && n.variableDeclaration && this.bindingIn(n.variableDeclaration.name, name)) return { kind: "opaque" };
			if ((ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n)) && n.initializer && ts.isVariableDeclarationList(n.initializer)) {
				for (const d of n.initializer.declarations) if (this.bindingIn(d.name, name)) return { kind: "opaque" };
			}
			let statements;
			if (ts.isSourceFile(n) || ts.isBlock(n) || ts.isModuleBlock(n)) statements = n.statements;
			else if (ts.isCaseBlock(n)) statements = n.clauses.flatMap((c) => Array.from(c.statements));
			if (!statements) continue;
			let cache = this.blocks.get(n);
			if (!cache) this.blocks.set(n, cache = /* @__PURE__ */ new Map());
			let hit = cache.get(name);
			if (hit === void 0) cache.set(name, hit = this.inStatements(file, statements, name) ?? null);
			if (hit) return hit;
		}
	}
	bindingIn(binding, name) {
		const { ts } = this;
		if (ts.isIdentifier(binding)) return binding.text === name ? {} : void 0;
		for (const el of binding.elements) {
			if (ts.isOmittedExpression(el)) continue;
			if (ts.isIdentifier(el.name)) {
				if (el.name.text !== name) continue;
				const prop = el.propertyName && (ts.isIdentifier(el.propertyName) || ts.isStringLiteral(el.propertyName)) ? el.propertyName.text : name;
				return { prop: ts.isObjectBindingPattern(binding) ? prop : void 0 };
			}
			if (this.bindingIn(el.name, name)) return {};
		}
	}
	fromVariable(file, list, name) {
		const { ts } = this;
		for (const d of list.declarations) {
			const hit = this.bindingIn(d.name, name);
			if (!hit) continue;
			if (!(list.flags & ts.NodeFlags.Const) || !d.initializer) return { kind: "opaque" };
			const spec = this.requiredSpec(d.initializer);
			if (spec !== void 0) return {
				kind: "import",
				spec,
				imported: hit.prop ?? "*",
				file
			};
			const init = this.unwrap(d.initializer);
			if (ts.isPropertyAccessExpression(init)) {
				const from = this.requiredSpec(init.expression);
				if (from !== void 0) return {
					kind: "import",
					spec: from,
					imported: init.name.text,
					file
				};
			}
			if (ts.isIdentifier(d.name)) {
				if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return {
					kind: "function",
					fn: init,
					file
				};
				return {
					kind: "const",
					init: d.initializer,
					file
				};
			}
			return hit.prop !== void 0 ? {
				kind: "prop",
				init: d.initializer,
				prop: hit.prop,
				file
			} : { kind: "opaque" };
		}
	}
	inStatements(file, statements, name) {
		const { ts } = this;
		for (const st of statements) if (ts.isVariableStatement(st)) {
			const hit = this.fromVariable(file, st.declarationList, name);
			if (hit) return hit;
		} else if (ts.isFunctionDeclaration(st)) {
			if (st.name?.text === name && st.body) return {
				kind: "function",
				fn: st,
				file
			};
		} else if (ts.isClassDeclaration(st)) {
			if (st.name?.text === name) return {
				kind: "class",
				node: st,
				file
			};
		} else if (ts.isImportDeclaration(st) && st.importClause && ts.isStringLiteralLike(st.moduleSpecifier)) {
			const spec = st.moduleSpecifier.text;
			const clause = st.importClause;
			if (clause.name?.text === name) return {
				kind: "import",
				spec,
				imported: "default",
				file
			};
			const named = clause.namedBindings;
			if (named && ts.isNamespaceImport(named) && named.name.text === name) return {
				kind: "import",
				spec,
				imported: "*",
				file
			};
			if (named && ts.isNamedImports(named)) {
				for (const el of named.elements) if (el.name.text === name) return {
					kind: "import",
					spec,
					imported: el.propertyName?.text ?? name,
					file
				};
			}
		} else if (ts.isImportEqualsDeclaration(st) && st.name.text === name) {
			const ref = st.moduleReference;
			if (ts.isExternalModuleReference(ref) && ts.isStringLiteralLike(ref.expression)) return {
				kind: "import",
				spec: ref.expression.text,
				imported: "*",
				file
			};
			return { kind: "opaque" };
		}
	}
	exports = /* @__PURE__ */ new WeakMap();
	/** The statements of a file that export something: it is asked once for every name that others import from it. */
	exporting(sf) {
		const { ts } = this;
		let found = this.exports.get(sf);
		if (!found) {
			found = [];
			for (const st of sf.statements) {
				const kinds = ts.canHaveModifiers(st) ? ts.getModifiers(st)?.map((m) => m.kind) : void 0;
				if (!ts.isExportAssignment(st) && !ts.isExportDeclaration(st) && !kinds?.includes(ts.SyntaxKind.ExportKeyword)) continue;
				found.push({
					st,
					isDefault: !!kinds?.includes(ts.SyntaxKind.DefaultKeyword)
				});
			}
			this.exports.set(sf, found);
		}
		return found;
	}
	/** The declaration behind `export ... name` of a repo file. */
	exported(rel, name, depth = 0) {
		const { ts } = this;
		const file = depth > 6 ? void 0 : this.file(rel);
		if (!file) return void 0;
		const local = (localName) => {
			const hit = this.inStatements(file, file.sf.statements, localName);
			return hit && this.follow(hit, depth + 1);
		};
		const stars = [];
		for (const { st, isDefault } of this.exporting(file.sf)) {
			if (ts.isExportAssignment(st)) {
				if (name !== "default") continue;
				const e = this.unwrap(st.expression);
				if (ts.isIdentifier(e)) return local(e.text);
				if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return {
					kind: "function",
					fn: e,
					file
				};
				return {
					kind: "const",
					init: st.expression,
					file
				};
			}
			if (ts.isExportDeclaration(st)) {
				const from = st.moduleSpecifier && ts.isStringLiteralLike(st.moduleSpecifier) ? st.moduleSpecifier.text : void 0;
				if (!st.exportClause) {
					if (from !== void 0) stars.push(from);
					continue;
				}
				if (!ts.isNamedExports(st.exportClause)) continue;
				for (const el of st.exportClause.elements) {
					if (el.name.text !== name) continue;
					const source = el.propertyName?.text ?? name;
					if (from === void 0) return local(source);
					const target = this.resolveModule(rel, from);
					return target ? this.exported(target, source, depth + 1) : {
						kind: "import",
						spec: from,
						imported: source,
						file
					};
				}
				continue;
			}
			if (name === "default") {
				if (!isDefault) continue;
				if (ts.isFunctionDeclaration(st)) return {
					kind: "function",
					fn: st,
					file
				};
				if (ts.isClassDeclaration(st)) return {
					kind: "class",
					node: st,
					file
				};
			} else if (ts.isVariableStatement(st) || ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) {
				const hit = this.inStatements(file, [st], name);
				if (hit) return this.follow(hit, depth + 1);
			}
		}
		for (const spec of stars) {
			const target = this.resolveModule(rel, spec);
			const hit = target ? this.exported(target, name, depth + 1) : void 0;
			if (hit) return hit;
		}
	}
};

// library-src/expo/imports.ts
function refs(ctx, sf) {
	const { ts } = ctx;
	const bound = /* @__PURE__ */ new Map();
	for (const st of sf.statements) {
		if (!ts.isImportDeclaration(st) || !st.importClause || !ts.isStringLiteralLike(st.moduleSpecifier)) continue;
		const module = st.moduleSpecifier.text;
		if (st.importClause.name) bound.set(st.importClause.name.text, {
			module,
			name: "default"
		});
		const named = st.importClause.namedBindings;
		if (named && ts.isNamespaceImport(named)) bound.set(named.name.text, {
			module,
			name: "*"
		});
		else if (named) for (const el of named.elements) bound.set(el.name.text, {
			module,
			name: (el.propertyName ?? el.name).text
		});
	}
	return (expr) => {
		if (ts.isIdentifier(expr)) return bound.get(expr.text);
		if (!ts.isPropertyAccessExpression(expr) || !ts.isIdentifier(expr.expression)) return void 0;
		const base = bound.get(expr.expression.text);
		if (!base) return void 0;
		if (base.name === "*" || base.name === "default") return {
			module: base.module,
			name: expr.name.text
		};
		return {
			module: base.module,
			name: `${base.name}.${expr.name.text}`
		};
	};
}

// src/system/packs/http/match.ts
const segments = (path) => path.split(/[?#]/)[0].split("/").filter(Boolean);
function pattern(segment) {
	if (/^\[\[\.\.\..*\]\]$/.test(segment)) return {
		t: "rest",
		min: 0
	};
	if (/^\[\.\.\..*\]$/.test(segment) || segment === "*" || segment === "**" || /^:.*\+$/.test(segment)) return {
		t: "rest",
		min: 1
	};
	if (/^:.*\*$/.test(segment)) return {
		t: "rest",
		min: 0
	};
	if (/^\[.*\]$|^\{.*\}$|^:/.test(segment)) return { t: "param" };
	return {
		t: "lit",
		v: segment
	};
}
/** A call segment that is only known at run time. */
const dynamic = (segment) => segment.includes("*") || segment.includes("${");
/**
* Which declared segment each call segment is matched by. A catch-all takes what the segments after
* it leave over, so "/[...slug]/index.md" still needs "index.md" at the end. undefined = no match.
*/
function align(call, declared) {
	const rest = declared.findIndex((p) => p.t === "rest");
	const head = rest < 0 ? declared : declared.slice(0, rest);
	const tail = rest < 0 ? [] : declared.slice(rest + 1);
	const left = call.length - head.length - tail.length;
	if (rest < 0 ? left !== 0 : left < declared[rest].min) return void 0;
	return [...head.map((p, i) => [p, call[i]]), ...tail.map((p, i) => [p, call[call.length - tail.length + i]])];
}
/** Higher is more specific; undefined = no match. */
function score(call, declared, open) {
	const patterns = declared.map(pattern);
	const aligned = align(call, patterns);
	if (!aligned) return void 0;
	let points = 0;
	let exact = !patterns.some((p) => p.t === "rest");
	for (const [p, part] of aligned) if (p.t === "lit") {
		if (part !== p.v) return void 0;
		points += 2;
	} else {
		if (open && dynamic(part)) return void 0;
		points += 1;
		exact = false;
	}
	return {
		score: points,
		literal: exact
	};
}
/**
* The most specific endpoints serving `path` (several = ambiguous). Catch-alls with nothing fixed in
* front of them ("*", "/[...slug]") are never matched: they would swallow every call. `open`: a
* parameter nobody bound supplies part of the path.
*/
function matchEndpoints(endpoints, path, method, open = false) {
	const call = segments(path);
	if (!call.length || call.every(dynamic)) return {
		matches: [],
		wrongMethod: false
	};
	const word = /^([^*$]+)\*$/.exec(call[call.length - 1])?.[1];
	if (word !== void 0) {
		if (open) return {
			matches: [],
			wrongMethod: false
		};
		const written = best(endpoints.filter((e) => segments(e.path).at(-1) === word), [...call.slice(0, -1), word], method, false);
		if (written.matches.length) return {
			matches: written.matches.map((m) => ({
				...m,
				literal: false
			})),
			wrongMethod: false
		};
	}
	return best(endpoints, call, method, open);
}
function best(endpoints, call, method, open) {
	let wrongMethod = false;
	let top = -1;
	let matches = [];
	for (const endpoint of endpoints) {
		const declared = segments(endpoint.path);
		if (declared.length && !declared.some((s) => pattern(s).t === "lit")) continue;
		const hit = score(call, declared, open);
		if (!hit) continue;
		if (!(endpoint.method === "*" || method === void 0 || endpoint.method === method || method === "HEAD" && endpoint.method === "GET")) {
			wrongMethod = true;
			continue;
		}
		const points = hit.score * 2 + (endpoint.method === method ? 1 : 0);
		if (points > top) {
			top = points;
			matches = [];
		}
		if (points === top && !matches.some((m) => m.endpoint.nodeId === endpoint.nodeId)) matches.push({
			endpoint,
			literal: hit.literal
		});
	}
	return {
		matches,
		wrongMethod: wrongMethod && !matches.length
	};
}

// library-src/expo/links.ts
const PHP_DEFAULT = /* @__PURE__ */ new Set(["config", "env"]);
/** PHP: quoted strings and "." chains, where an expression that falls back to the scheme stands for it. */
function phpStrings(ctx, rel, schemes) {
	const tree = ctx.parse(rel, "php");
	if (!tree) return [];
	const out = [];
	const kids = (node) => node.namedChildren.filter((c) => c.type !== "comment");
	const literal = (node) => {
		if (node.type !== "string" && node.type !== "encapsed_string") return void 0;
		return kids(node).map((part) => part.type === "string_content" || part.type === "escape_sequence" ? part.text : "*").join("");
	};
	/**
	* An expression whose written fallback is a scheme of the app: `config('k', 'x')`, `env('K', 'x')`,
	* `$v ?: 'x'`, `$ok ? $v : 'x'`, `$v ?? 'x'`.
	*/
	const scheme = (node) => {
		const written = literal(node);
		if (written !== void 0) return schemes.has(written) ? written : void 0;
		const either = (...names) => {
			for (const name of names) {
				const part = node.childForFieldName(name);
				const found = part && scheme(part);
				if (found) return found;
			}
		};
		if (node.type === "parenthesized_expression") return kids(node)[0] && scheme(kids(node)[0]);
		if (node.type === "conditional_expression") return either("body", "alternative");
		if (node.type === "binary_expression") return node.childForFieldName("operator")?.text === "??" ? either("right") : void 0;
		if (node.type !== "function_call_expression" || !PHP_DEFAULT.has(node.childForFieldName("function")?.text ?? "")) return void 0;
		const args = node.childForFieldName("arguments");
		const fallback = args ? kids(args)[1] : void 0;
		return fallback ? scheme(kids(fallback)[0] ?? fallback) : void 0;
	};
	const dot = (node) => node.type === "binary_expression" && node.childForFieldName("operator")?.text === ".";
	const text = (node) => {
		if (dot(node)) return text(node.childForFieldName("left")) + text(node.childForFieldName("right"));
		return literal(node) ?? scheme(node) ?? "*";
	};
	const visit = (node) => {
		if (dot(node) || node.type === "string" || node.type === "encapsed_string") {
			out.push({
				file: rel,
				line: node.startPosition.row + 1,
				col: node.startPosition.column + 1,
				text: text(node)
			});
			return;
		}
		for (const c of node.namedChildren) visit(c);
	};
	visit(tree.rootNode);
	return out;
}
/** JS and TS: strings, templates and "+" chains. */
function jsStrings(ctx, rel) {
	const api = ctx.ts;
	const sf = ctx.ast(rel);
	if (!sf) return [];
	const out = [];
	const plus = (node) => api.isBinaryExpression(node) && node.operatorToken.kind === api.SyntaxKind.PlusToken;
	const text = (node) => {
		if (plus(node)) return text(node.left) + text(node.right);
		if (api.isStringLiteralLike(node)) return node.text;
		if (api.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => `*${span.literal.text}`).join("");
		return "*";
	};
	const visit = (node) => {
		if (plus(node) || api.isStringLiteralLike(node) || api.isTemplateExpression(node)) {
			const { line, col } = ctx.evidenceAt(sf, node);
			out.push({
				file: rel,
				line,
				col,
				text: text(node)
			});
			return;
		}
		api.forEachChild(node, visit);
	};
	visit(sf);
	return out;
}
const under = (file, dir) => dir === "" || file.startsWith(`${dir}/`);
/** The screen with this path, else the app. */
function destination(system, app, path) {
	if (path === "/") return app.id;
	const inApp = (node) => {
		const seen = /* @__PURE__ */ new Set();
		for (let at = node; at && !seen.has(at.id); at = at.parent ? system.node(at.parent) : void 0) {
			if (at.id === app.id) return true;
			seen.add(at.id);
		}
		return false;
	};
	const screens = system.nodes.flatMap((n) => {
		const route = n.kind === "screen" && inApp(n) ? n.attrs?.route : void 0;
		return typeof route === "string" ? [{
			nodeId: n.id,
			method: "*",
			path: route
		}] : [];
	});
	const { matches } = matchEndpoints(screens, path, void 0);
	return matches.length === 1 ? matches[0].endpoint.nodeId : app.id;
}
/** `scheme://path` written outside the app. A scheme two apps claim names neither. */
function schemeLinks(ctx, emit, system, apps) {
	const owners = /* @__PURE__ */ new Map();
	for (const app of apps) for (const scheme of app.schemes) {
		if (/^(https?|wss?|file|mailto|tel)$/i.test(scheme)) continue;
		owners.set(scheme, owners.has(scheme) && owners.get(scheme) !== app ? null : app);
	}
	const schemes = [...owners].flatMap(([scheme, app]) => app ? [scheme] : []);
	if (!schemes.length) return;
	const known = new Set(schemes);
	const mentions = (rel) => {
		const source = ctx.readText(rel) ?? "";
		return source.includes("://") && schemes.some((scheme) => source.includes(scheme));
	};
	const php = ctx.glob("**/*.php").filter((rel) => !/(^|\/)vendor\//.test(rel) && mentions(rel));
	const js = ctx.sourceFiles.filter((rel) => !isGenerated(ctx, rel) && !isTestFile(rel) && mentions(rel));
	const strings = [...php.flatMap((rel) => phpStrings(ctx, rel, known)), ...js.flatMap((rel) => jsStrings(ctx, rel))];
	for (const found of strings) for (const scheme of schemes) {
		if (!found.text.startsWith(`${scheme}://`)) continue;
		const app = owners.get(scheme);
		if (!found.file.endsWith(".php") && (ctx.packageFor(found.file)?.dir ?? "") === app.dir) continue;
		link(ctx, emit, system, found, destination(system, app, `/${found.text.slice(scheme.length + 3).split(/[?#\s]/)[0]}`.replace(/\/{2,}/g, "/").replace(/(.)\/$/, "$1")));
	}
}
function link(ctx, emit, system, at, to, attrs) {
	const site = ctx.evidenceAtLine(at.file, at.line, at.col);
	const from = system.nodes.find((n) => n.pack === "php" && n.file === at.file && n.kind !== "endpoint")?.id;
	const rest = {
		kind: "navigates",
		to,
		confidence: "inferred",
		evidence: [site],
		...attrs ? { attrs } : {}
	};
	if (from) emit.link({
		...rest,
		from
	});
	else emit.linkFromSite({
		...rest,
		site
	});
}
/** The first line naming `text`. */
function written$2(ctx, rel, text) {
	const at = (ctx.readText(rel) ?? "").split("\n").findIndex((line) => line.includes(text));
	return {
		file: rel,
		line: Math.max(at, 0) + 1,
		col: 1,
		text
	};
}
const strings = (value) => Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];
/** apple-app-site-association and assetlinks.json that name this app. */
function domainLinks(ctx, emit, system, apps) {
	for (const app of apps) {
		const own = app.dir ? `${app.dir}/public/` : "public/";
		const files = (name) => ctx.glob(`**/${name}`).filter((rel) => !(under(rel, app.dir) && rel.startsWith(own)));
		const bundle = app.bundleIdentifier;
		for (const rel of bundle ? files("apple-app-site-association") : []) {
			const details = ctx.readJson(rel)?.applinks?.details;
			const names = (id) => typeof id === "string" && id.replace(/^[A-Z0-9]+\./, "") === bundle;
			const mine = (Array.isArray(details) ? details : []).filter((d) => names(d?.appID) || strings(d?.appIDs).some(names));
			if (!mine.length) continue;
			const paths = mine.flatMap((d) => [...strings(d.paths), ...(Array.isArray(d.components) ? d.components : []).flatMap((c) => typeof c?.["/"] === "string" && !c.exclude ? [c["/"]] : [])]);
			link(ctx, emit, system, written$2(ctx, rel, bundle), app.id, paths.length ? { paths: [...new Set(paths)] } : void 0);
		}
		const pkg = app.androidPackage;
		for (const rel of pkg ? files("assetlinks.json") : []) {
			const statements = ctx.readJson(rel);
			if (Array.isArray(statements) && statements.some((s) => s?.target?.package_name === pkg)) link(ctx, emit, system, written$2(ctx, rel, pkg), app.id);
		}
	}
}
function linkIntoApps(ctx, emit, system, apps) {
	schemeLinks(ctx, emit, system, apps);
	domainLinks(ctx, emit, system, apps);
}

// src/system/packs/http/values.ts
const MAX_DEPTH = 10;
const MAX_ALTS = 4;
/** Expressions one URL may take to work out, so branching code cannot blow up. */
const MAX_STEPS = 2e3;
const scopeOf = (file) => ({
	file,
	args: /* @__PURE__ */ new Map()
});
const unknown = () => [{ parts: [{ t: "any" }] }];
const literal = (v) => [{ parts: v ? [{
	t: "lit",
	v
}] : [] }];
const isUnknown = (a) => a.parts.length > 0 && a.parts.every((p) => p.t === "any");
const parameter = (of) => [{ parts: [{
	t: "any",
	param: true,
	of
}] }];
function normalize(parts) {
	const out = [];
	for (const p of parts) {
		const last = out[out.length - 1];
		if (p.t === "lit") {
			if (p.v === "") continue;
			if (last?.t === "lit") out[out.length - 1] = {
				t: "lit",
				v: last.v + p.v
			};
			else out.push(p);
		} else if (p.t === "any" && last?.t === "any") {
			if (p.param) out[out.length - 1] = p;
		} else out.push(p);
	}
	return out;
}
const keyOf = (parts) => parts.map((p) => p.t === "lit" ? p.v : p.t === "env" ? "${" + p.name + "}" : "*").join("");
function dedupe(alts) {
	const seen = /* @__PURE__ */ new Map();
	for (const a of alts) {
		const k = `${keyOf(a.parts)}\u0000${a.fallback ? keyOf(a.fallback) : ""}`;
		const first = seen.get(k);
		if (!first) seen.set(k, a);
		else if (a.maybe && !first.maybe || a.open && !first.open) seen.set(k, {
			...first,
			...a.maybe ? { maybe: true } : {},
			...a.open ? { open: true } : {}
		});
	}
	return Array.from(seen.values()).slice(0, MAX_ALTS);
}
/** Alternatives of several possible values: unknown branches are dropped (and the rest marked inferred). */
function union(lists) {
	const all = lists.flat();
	const known = all.filter((a) => !isUnknown(a));
	if (!known.length) return unknown();
	if (known.length === all.length) return dedupe(known);
	return dedupe(known.map((a) => ({
		...a,
		inferred: true,
		...a.parts.length ? {} : { maybe: true }
	})));
}
function concat(a, b) {
	const out = [];
	for (const x of a) for (const y of b) {
		const alt = { parts: normalize([...x.parts, ...y.parts]) };
		if (x.inferred || y.inferred) alt.inferred = true;
		if (!alt.parts.length && (x.maybe || y.maybe)) alt.maybe = true;
		if (x.open || y.open) alt.open = true;
		if (x.fallback || y.fallback) alt.fallback = normalize([...x.fallback ?? x.parts, ...y.fallback ?? y.parts]);
		out.push(alt);
	}
	return dedupe(out);
}
/**
* `piece` put after `prefix` where `next` is the text that follows ('' at the end, undefined when
* unknown). An empty value that would leave a whole path segment empty is not one of its values.
*/
function inSegment(prefix, piece, next) {
	if (!(next !== void 0 && (next === "" || /^[/?#]/.test(next)) && prefix.every((a) => {
		const last = a.parts[a.parts.length - 1];
		return last?.t === "lit" && last.v.endsWith("/");
	}))) return piece;
	const filled = piece.filter((a) => a.parts.length > 0);
	if (!piece.some((a) => a.maybe)) return filled.length ? filled : piece;
	return filled.length ? [...filled, ...unknown()] : unknown();
}
var Evaluator = class {
	sources;
	steps = 0;
	constructor(sources) {
		this.sources = sources;
	}
	get ts() {
		return this.sources.ts;
	}
	eval(scope, expr, depth = 0) {
		const { ts, sources } = this;
		if (depth === 0) this.steps = 0;
		if (depth > MAX_DEPTH || ++this.steps > MAX_STEPS) return unknown();
		const e = sources.unwrap(expr);
		if (ts.isStringLiteralLike(e) || ts.isNumericLiteral(e)) return literal(e.text);
		const env = this.envName(scope, e, depth);
		if (env !== void 0) return [{ parts: [{
			t: "env",
			name: env
		}] }];
		const configured = this.fromAppConfig(scope, e);
		if (configured) return configured;
		if (ts.isTemplateExpression(e)) {
			let out = literal(e.head.text);
			e.templateSpans.forEach((span, i) => {
				const text = span.literal.text;
				const next = text !== "" || i === e.templateSpans.length - 1 ? text : void 0;
				out = concat(concat(out, inSegment(out, this.eval(scope, span.expression, depth + 1), next)), literal(text));
			});
			return out;
		}
		if (ts.isBinaryExpression(e)) {
			const op = e.operatorToken.kind;
			if (op === ts.SyntaxKind.PlusToken) return this.sum(scope, e, depth);
			if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) return this.withFallback(this.eval(scope, e.left, depth + 1), this.eval(scope, e.right, depth + 1));
			return unknown();
		}
		if (ts.isConditionalExpression(e)) {
			const yes = this.eval(scope, e.whenTrue, depth + 1);
			const no = this.eval(scope, e.whenFalse, depth + 1);
			return this.ensuredSuffix(e.condition, yes, no) ?? union([yes, no]);
		}
		if (ts.isIdentifier(e)) return this.identifier(scope, e, depth);
		if (ts.isPropertyAccessExpression(e)) {
			if (e.expression.kind === ts.SyntaxKind.ThisKeyword && scope.self) return this.thisMember(scope, scope.self, e.name.text, depth);
			if (e.name.text === "href") return this.eval(scope, e.expression, depth + 1);
			return this.property(scope, e.expression, e.name.text, depth);
		}
		if (ts.isElementAccessExpression(e) && ts.isStringLiteralLike(e.argumentExpression)) return this.property(scope, e.expression, e.argumentExpression.text, depth);
		if (ts.isNewExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "URL") return this.url(scope, e.arguments ?? [], depth);
		if (ts.isCallExpression(e)) return this.call(scope, e, depth);
		return unknown();
	}
	/** process.env / import.meta.env, also through `const env = process.env`. */
	isEnvObject(scope, expr, depth = 0) {
		const { ts, sources } = this;
		const e = sources.unwrap(expr);
		if (ts.isPropertyAccessExpression(e) && e.name.text === "env") {
			const base = sources.unwrap(e.expression);
			if (ts.isIdentifier(base)) return base.text === "process" || base.text === "Bun";
			return ts.isMetaProperty(base) && base.name.text === "meta";
		}
		if (ts.isIdentifier(e) && depth < 4) {
			const decl = sources.resolve(scope.file, e);
			if (decl?.kind === "const") return this.isEnvObject(scopeOf(decl.file), decl.init, depth + 1);
			if (decl?.kind === "param" && decl.prop === void 0 && decl.param.initializer) return this.isEnvObject(scope, decl.param.initializer, depth + 1);
		}
		return false;
	}
	/** Env var read by the expression, including `env[name]` where `name` is statically known. */
	envName(scope, expr, depth = 0) {
		const { ts } = this;
		const direct = this.sources.ctx.envVarName(expr);
		if (direct !== void 0) return direct;
		if (depth > MAX_DEPTH) return void 0;
		if (ts.isPropertyAccessExpression(expr)) return this.isEnvObject(scope, expr.expression) ? expr.name.text : void 0;
		if (ts.isElementAccessExpression(expr) && this.isEnvObject(scope, expr.expression)) {
			const alts = this.eval(scope, expr.argumentExpression, depth + 1);
			if (alts.length === 1 && alts[0].parts.length === 1 && alts[0].parts[0].t === "lit") return alts[0].parts[0].v;
		}
	}
	/** `Constants.expoConfig.extra.<key>`: what app.config says that value is. */
	fromAppConfig(scope, expr) {
		const { ts } = this;
		if (ts.isPropertyAccessExpression(expr)) return this.isExtra(scope, expr.expression) ? this.extraValue(scope, expr.name.text) : void 0;
		if (!ts.isElementAccessExpression(expr) || !ts.isStringLiteralLike(expr.argumentExpression)) return void 0;
		return this.isExtra(scope, expr.expression) ? this.extraValue(scope, expr.argumentExpression.text) : void 0;
	}
	extraValue(scope, key) {
		const dir = this.sources.ctx.packageFor(scope.file.rel)?.dir ?? "";
		const value = readExpoConfig(this.sources.ctx, dir).extra[key];
		const fallback = (text) => text ? { fallback: [{
			t: "lit",
			v: text
		}] } : {};
		if (value?.kind === "env") return [{
			parts: [{
				t: "env",
				name: value.name
			}],
			...fallback(value.fallback)
		}];
		return [{
			parts: [{
				t: "env",
				name: `extra.${key}`
			}],
			...fallback(value?.kind === "written" ? value.value : void 0)
		}];
	}
	/** `Constants.expoConfig.extra`, directly, through a const, or with a `?? {}` behind it. */
	isExtra(scope, expr, depth = 0) {
		const { ts, sources } = this;
		if (depth > 4) return false;
		const e = sources.unwrap(expr);
		if (ts.isBinaryExpression(e)) {
			const op = e.operatorToken.kind;
			return (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) && this.isExtra(scope, e.left, depth + 1);
		}
		if (ts.isPropertyAccessExpression(e)) return e.name.text === "extra" && this.isExpoConfig(scope, e.expression, depth + 1);
		if (!ts.isIdentifier(e)) return false;
		const decl = sources.resolve(scope.file, e);
		if (decl?.kind === "const") return this.isExtra(scopeOf(decl.file), decl.init, depth + 1);
		return decl?.kind === "prop" && decl.prop === "extra" && this.isExpoConfig(scopeOf(decl.file), decl.init, depth + 1);
	}
	isExpoConfig(scope, expr, depth) {
		const { ts, sources } = this;
		if (depth > 4) return false;
		const e = sources.unwrap(expr);
		if (ts.isPropertyAccessExpression(e)) {
			const base = sources.unwrap(e.expression);
			if (e.name.text !== "expoConfig" || !ts.isIdentifier(base)) return false;
			const decl = sources.resolve(scope.file, base);
			return decl?.kind === "import" && decl.spec === "expo-constants";
		}
		if (!ts.isIdentifier(e)) return false;
		const decl = sources.resolve(scope.file, e);
		return decl?.kind === "const" && this.isExpoConfig(scopeOf(decl.file), decl.init, depth + 1);
	}
	withFallback(left, right) {
		const out = [];
		for (const l of left) if (l.parts[0]?.t === "env") {
			const value = right.find((r) => r.parts.length > 0 && r.parts[0].t === "lit");
			out.push(!l.fallback && value ? {
				...l,
				fallback: value.parts
			} : l);
		} else if (isUnknown(l) || l.parts.length === 0) out.push(...right.map((r) => isUnknown(l) ? {
			...r,
			inferred: true,
			...r.parts.length ? {} : { maybe: true }
		} : r));
		else out.push(l);
		return dedupe(out);
	}
	/** `a + b + c`, term by term, so each term sees what follows it. */
	sum(scope, expr, depth) {
		const { ts, sources } = this;
		const terms = [];
		const collect = (x) => {
			const e = sources.unwrap(x);
			if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
				collect(e.left);
				collect(e.right);
			} else terms.push(e);
		};
		collect(expr);
		let out = this.eval(scope, terms[0], depth + 1);
		for (let i = 1; i < terms.length; i++) {
			const after = terms[i + 1];
			const next = !after ? "" : ts.isStringLiteralLike(after) ? after.text : void 0;
			out = concat(out, inSegment(out, this.eval(scope, terms[i], depth + 1), next));
		}
		return out;
	}
	/** `x.endsWith(s) ? x : x + s` is always x + s. */
	ensuredSuffix(condition, yes, no) {
		const { ts } = this;
		const c = this.sources.unwrap(condition);
		if (!ts.isCallExpression(c) || !ts.isPropertyAccessExpression(c.expression) || c.expression.name.text !== "endsWith") return void 0;
		const suffix = c.arguments[0];
		if (!suffix || !ts.isStringLiteralLike(suffix) || yes.length !== 1 || no.length !== 1) return void 0;
		return keyOf(no[0].parts) === keyOf(yes[0].parts) + suffix.text ? no : void 0;
	}
	identifier(scope, id, depth) {
		const decl = this.sources.resolve(scope.file, id);
		if (!decl) return unknown();
		if (decl.kind === "const") return this.eval(decl.file.rel === scope.file.rel ? scope : scopeOf(decl.file), decl.init, depth + 1);
		if (decl.kind === "prop") {
			const from = decl.file.rel === scope.file.rel ? scope : scopeOf(decl.file);
			return this.isExtra(from, decl.init) ? this.extraValue(from, decl.prop) : this.property(from, decl.init, decl.prop, depth);
		}
		if (decl.kind === "param") {
			const bound = scope.args.get(decl.param);
			if (bound) return decl.prop === void 0 ? this.eval(bound.scope, bound.expr, depth + 1) : this.property(bound.scope, bound.expr, decl.prop, depth);
			if (decl.prop === void 0 && decl.param.initializer) return this.eval(scope, decl.param.initializer, depth + 1).map((a) => ({
				...a,
				inferred: true
			}));
			return parameter(decl.param);
		}
		return unknown();
	}
	/** The object literals an expression can stand for. */
	objects(scope, expr, depth = 0) {
		const { ts, sources } = this;
		if (depth > MAX_DEPTH) return [];
		const e = sources.unwrap(expr);
		if (ts.isObjectLiteralExpression(e)) return [{
			node: e,
			scope
		}];
		if (ts.isConditionalExpression(e)) return [...this.objects(scope, e.whenTrue, depth + 1), ...this.objects(scope, e.whenFalse, depth + 1)];
		if (ts.isIdentifier(e)) {
			const decl = sources.resolve(scope.file, e);
			if (decl?.kind === "const") return this.objects(decl.file.rel === scope.file.rel ? scope : scopeOf(decl.file), decl.init, depth + 1);
			if (decl?.kind === "param" && decl.prop === void 0) {
				const bound = scope.args.get(decl.param);
				if (bound) return this.objects(bound.scope, bound.expr, depth + 1);
			}
			return [];
		}
		if (ts.isCallExpression(e)) return this.inline(scope, e, depth).flatMap((r) => this.objects(r.scope, r.expr, depth + 1));
		return [];
	}
	/** `obj.name` where obj is a known object literal. */
	property(scope, object, name, depth) {
		const found = this.objects(scope, object, depth + 1).flatMap((o) => {
			const value = this.member(o.node, name);
			return value ? [this.eval(o.scope, value, depth + 1)] : [];
		});
		if (found.length) return union(found);
		const param = this.fromParameter(scope, object);
		return param ? parameter(param) : unknown();
	}
	/** `options.path` where `options` is a parameter no call has given a value. */
	fromParameter(scope, expr) {
		const { ts, sources } = this;
		let e = sources.unwrap(expr);
		while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) e = sources.unwrap(e.expression);
		if (!ts.isIdentifier(e)) return void 0;
		const decl = sources.resolve(scope.file, e);
		return decl?.kind === "param" && !scope.args.has(decl.param) ? decl.param : void 0;
	}
	/** `this.x` of a followed instance: its initializer, parameter property or constructor assignment. */
	thisMember(scope, self, name, depth) {
		const { ts } = this;
		const at = {
			file: scope.file,
			args: self.args,
			self
		};
		let found;
		for (const m of self.cls.members) {
			if (ts.isPropertyDeclaration(m) && ts.isIdentifier(m.name) && m.name.text === name && m.initializer) found = this.eval(at, m.initializer, depth + 1);
			if (!ts.isConstructorDeclaration(m)) continue;
			for (const p of m.parameters) {
				if (!p.modifiers || !ts.isIdentifier(p.name) || p.name.text !== name) continue;
				const bound = self.args.get(p);
				if (bound) return this.eval(bound.scope, bound.expr, depth + 1);
				return p.initializer ? this.eval(at, p.initializer, depth + 1) : unknown();
			}
			for (const st of m.body?.statements ?? []) {
				if (!ts.isExpressionStatement(st) || !ts.isBinaryExpression(st.expression) || st.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
				const { left, right } = st.expression;
				if (ts.isPropertyAccessExpression(left) && left.expression.kind === ts.SyntaxKind.ThisKeyword && left.name.text === name) found = this.eval(at, right, depth + 1);
			}
		}
		return found ?? unknown();
	}
	member(object, name) {
		const { ts } = this;
		let out;
		for (const p of object.properties) {
			if ((p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ? p.name.text : void 0) !== name) continue;
			if (ts.isPropertyAssignment(p)) out = p.initializer;
			else if (ts.isShorthandPropertyAssignment(p)) out = p.name;
		}
		return out;
	}
	url(scope, args, depth) {
		if (!args.length) return unknown();
		const first = this.eval(scope, args[0], depth + 1);
		if (args.length === 1) return first;
		const base = this.eval(scope, args[1], depth + 1);
		const out = [];
		for (const a of first) {
			const head = a.parts[0];
			if (head?.t === "env" || head?.t === "lit" && /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(head.v)) out.push(a);
			else if (head?.t === "lit" && head.v.startsWith("/")) for (const b of base) {
				const lead = b.parts[0];
				if (lead?.t === "env") out.push(...concat([b], [a]));
				else if (lead?.t === "lit") {
					const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]+/i.exec(lead.v)?.[0];
					if (origin) out.push(...concat(literal(origin), [a]));
				}
			}
		}
		return out.length ? dedupe(out) : unknown();
	}
	/** The return expressions of a repo function called here, with its parameters bound. */
	inline(scope, call, depth) {
		const { ts, sources } = this;
		const callee = sources.unwrap(call.expression);
		if (depth > MAX_DEPTH || !ts.isIdentifier(callee)) return [];
		const decl = sources.resolve(scope.file, callee);
		if (decl?.kind !== "function" || scope.within?.has(decl.fn)) return [];
		const inner = this.bind(scope, decl.fn, decl.file, call.arguments);
		return this.returns(decl.fn).map((expr) => ({
			expr,
			scope: inner
		}));
	}
	/** The scope inside `fn` when `args` are what a caller in `scope` passes. */
	bind(scope, fn, file, args) {
		const bound = new Map(scope.args);
		const absent = new Set(scope.absent);
		fn.parameters.forEach((p, i) => {
			if (args[i]) {
				bound.set(p, {
					expr: args[i],
					scope
				});
				absent.delete(p);
			} else {
				bound.delete(p);
				absent.add(p);
			}
		});
		return {
			file,
			args: bound,
			within: /* @__PURE__ */ new Set([...scope.within ?? [], fn]),
			absent
		};
	}
	returns(fn) {
		const { ts } = this;
		if (!fn.body) return [];
		if (!ts.isBlock(fn.body)) return [fn.body];
		const out = [];
		const visit = (n) => {
			if (ts.isFunctionLike(n)) return;
			if (ts.isReturnStatement(n)) {
				if (n.expression && n.expression.kind !== ts.SyntaxKind.NullKeyword) out.push(n.expression);
				return;
			}
			ts.forEachChild(n, visit);
		};
		ts.forEachChild(fn.body, visit);
		return out;
	}
	call(scope, call, depth) {
		const { ts, sources } = this;
		const callee = sources.unwrap(call.expression);
		if (ts.isIdentifier(callee) && callee.text === "String" && call.arguments[0] && !sources.resolve(scope.file, callee)) return this.eval(scope, call.arguments[0], depth + 1);
		if (ts.isPropertyAccessExpression(callee)) {
			const method = callee.name.text;
			if (method === "trim" || method === "trimEnd" || method === "trimStart" || method === "toString") return this.eval(scope, callee.expression, depth + 1);
			if (method === "concat") return call.arguments.reduce((acc, a) => concat(acc, this.eval(scope, a, depth + 1)), this.eval(scope, callee.expression, depth + 1));
			if (method === "replace") return this.replace(scope, callee.expression, call.arguments, depth);
			return unknown();
		}
		const results = this.inline(scope, call, depth).map((r) => this.eval(r.scope, r.expr, depth + 1));
		return results.length ? union(results) : unknown();
	}
	/** Only replacements that trim the end of a value: `.replace(/\/+$/, '')`, `.replace(/\/api\/3$/, '')`. */
	replace(scope, target, args, depth) {
		const { ts } = this;
		const [pattern, replacement] = args;
		if (!pattern || !replacement || !ts.isRegularExpressionLiteral(pattern) || !ts.isStringLiteralLike(replacement) || replacement.text !== "") return unknown();
		const m = /^\/(.*)\$\/[a-z]*$/.exec(pattern.text);
		if (!m) return unknown();
		const trimsSlash = /^(\\\/)[+*?]?$/.test(m[1]);
		return this.eval(scope, target, depth + 1).map((a) => {
			const trim = (parts) => {
				const last = parts[parts.length - 1];
				if (!trimsSlash || last?.t !== "lit") return parts;
				return normalize([...parts.slice(0, -1), {
					t: "lit",
					v: last.v.replace(/\/+$/, "")
				}]);
			};
			return {
				...a,
				parts: trim(a.parts),
				...a.fallback ? { fallback: trim(a.fallback) } : {}
			};
		});
	}
};

// src/system/packs/http/base.ts
/**
* The base address is part of the path: `${API}/widgets` with API ending "/api" reaches /api/widgets.
* It is read from what the repo writes down (the `??` default, eas.json build profiles, extra of the
* app config) and, for a phone app that writes nothing, guessed as "" or "/api".
*
* No TypeScript value import: the "expo" library pack bundles this.
*/
/** The path of a written base address: "https://host/api/" -> "/api". undefined when it is none. */
function basePath(value) {
	const text = value.trim();
	const found = /^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/?#]*(.*)$/i.exec(text) ?? /^(\/.*)$/.exec(text);
	return found ? found[1].split(/[?#]/)[0].replace(/\/{2,}/g, "/").replace(/\/+$/, "") : void 0;
}
/** Every path the written values of `env` put before `callPath`. */
function written$1(ctx, packageDir, env, alt, callPath) {
	const out = /* @__PURE__ */ new Set();
	const add = (value) => {
		const path = value === void 0 ? void 0 : basePath(value);
		if (path !== void 0) out.add(path);
	};
	const whole = alt.fallback ? basePath(keyOf(alt.fallback)) : void 0;
	const call = callPath.replace(/\/+$/, "");
	if (whole !== void 0 && whole.endsWith(call)) out.add(whole.slice(0, whole.length - call.length));
	for (const profile of readEasProfiles(ctx, packageDir)) add(profile.env[env]);
	if (env.startsWith("extra.")) {
		const extra = readExpoConfig(ctx, packageDir).extra[env.slice(6)];
		if (extra?.kind === "written") add(extra.value);
	}
	return out;
}
/** The path written values of `env` put before a call path: "" or "/api"; undefined when nothing is written or they disagree. */
function basePrefix(ctx, packageDir, env, alt, callPath) {
	const all = written$1(ctx, packageDir, env, alt, callPath);
	return all.size === 1 ? [...all][0] : void 0;
}
/** Endpoints a call through `env` can mean, with the base rules applied. */
function matchThroughBase(ctx, packageDir, env, alt, callPath, method, endpoints, guessApi) {
	if (written$1(ctx, packageDir, env, alt, callPath).size > 1) return { path: callPath };
	const prefix = basePrefix(ctx, packageDir, env, alt, callPath);
	const found = (prefix !== void 0 ? [prefix + callPath] : guessApi && !callPath.startsWith("/api/") ? [callPath, `/api${callPath}`] : [callPath]).flatMap((path) => matchEndpoints(endpoints, path, method, alt.open).matches.map((match) => ({
		match,
		path
	})));
	if (found.length === 1) return found[0];
	if (found.length > 1) ctx.log(`${callPath} matches ${found.length} endpoints; not linked`);
	return { path: callPath };
}

// src/system/packs/http/target.ts
/** Where a URL value points: a public host, a local/compose host, an env var or a path on the same origin. */
/** "/a/*" from the parts after the host; undefined when nothing of the path is known. */
function pathOf(parts) {
	if (!parts.length) return void 0;
	if (parts[0].t !== "lit") return void 0;
	const text = keyOf(parts).split(/[?#]/)[0];
	if (!text.startsWith("/")) return void 0;
	return text.replace(/\/{2,}/g, "/");
}
const LOCAL = /^(localhost|.*\.localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1?\]|host\.docker\.internal)$/;
const isLocalHost = (host) => LOCAL.test(host);
/** Split `host[:port]` + rest, where dynamic parts may sit inside the host. */
function authority(parts) {
	const host = [];
	for (let i = 0; i < parts.length; i++) {
		const p = parts[i];
		if (p.t === "lit") {
			const end = p.v.search(/[/?#]/);
			if (end < 0) host.push(p);
			else {
				host.push({
					t: "lit",
					v: p.v.slice(0, end)
				});
				return {
					host: normalize(host),
					rest: normalize([{
						t: "lit",
						v: p.v.slice(end)
					}, ...parts.slice(i + 1)])
				};
			}
			continue;
		}
		const before = keyOf(normalize(host));
		const next = parts[i + 1];
		const continues = next?.t === "lit" && /^[a-z0-9.:-]/i.test(next.v);
		if (before === "" || /[.:-]$/.test(before) || continues) host.push(p);
		else return {
			host: normalize(host),
			rest: parts.slice(i)
		};
	}
	return {
		host: normalize(host),
		rest: []
	};
}
function targetOf(value) {
	const parts = normalize(value);
	const [head] = parts;
	if (!head) return void 0;
	if (head.t === "env") {
		const path = pathOf(parts.slice(1));
		return {
			kind: "env",
			env: head.name,
			...path ? { path } : {}
		};
	}
	if (head.t !== "lit") return void 0;
	const scheme = /^(?:(?:https?|wss?):)?\/\//i.exec(head.v);
	if (!scheme) {
		if (/^[a-z][a-z0-9+.-]*:/i.test(head.v)) return void 0;
		const rooted = head.v.startsWith("/") ? parts : head.v.startsWith("api/") ? [{
			t: "lit",
			v: `/${head.v}`
		}, ...parts.slice(1)] : void 0;
		const path = rooted && pathOf(rooted);
		return path ? {
			kind: "relative",
			path
		} : void 0;
	}
	const { host, rest } = authority([{
		t: "lit",
		v: head.v.slice(scheme[0].length)
	}, ...parts.slice(1)]);
	const path = rest.length ? pathOf(rest) : "/";
	const withPath = path ? { path } : {};
	if (host.length === 1 && host[0].t === "env") return {
		kind: "env",
		env: host[0].name,
		...withPath
	};
	const text = keyOf(host).replace(/^.*@/, "");
	const port = /:(\d+|\*|\$\{[^}]*\})$/.exec(text)?.[1];
	let name = text.replace(/:(\d+|\*|\$\{[^}]*\})$/, "").toLowerCase();
	if (host.some((p) => p.t !== "lit") && /[*$]/.test(name)) {
		const suffix = /(?:\*|\$\{[^}]*\})(\.(?:[a-z0-9-]+\.)*[a-z0-9-]+\.[a-z]{2,})$/.exec(name)?.[1];
		if (!suffix) return void 0;
		name = `*${suffix}`;
	}
	if (!name || !/^(\*\.)?[a-z0-9_.-]+$|^\[[0-9a-f:]+\]$/.test(name)) return void 0;
	if (isLocalHost(name) || !name.includes(".")) return {
		kind: "internal",
		host: name,
		...port && /^\d+$/.test(port) ? { port } : {},
		...withPath
	};
	return {
		kind: "public",
		host: name,
		...withPath
	};
}

// library-src/expo/web.ts
const OPENERS = /* @__PURE__ */ new Set([
	"expo-web-browser openBrowserAsync",
	"expo-web-browser openAuthSessionAsync",
	"expo-linking openURL",
	"react-native Linking.openURL"
]);
/** `<WebView source={{ uri }}>`: the address expression. */
function sourceUri(api, node) {
	for (const attr of node.attributes.properties) {
		if (!api.isJsxAttribute(attr) || attr.name.getText() !== "source") continue;
		const value = attr.initializer && api.isJsxExpression(attr.initializer) ? attr.initializer.expression : void 0;
		if (!value || !api.isObjectLiteralExpression(value)) return void 0;
		for (const p of value.properties) {
			if (p.name?.getText() !== "uri") continue;
			if (api.isPropertyAssignment(p)) return p.initializer;
			if (api.isShorthandPropertyAssignment(p)) return p.name;
		}
	}
}
function openedPages(ctx, sources, rel, sf, ref) {
	const { ts } = ctx;
	const evaluator = new Evaluator(sources);
	const out = [];
	const add = (at, url) => out.push({
		url: evaluator.eval(scopeOf({
			rel,
			sf
		}), url),
		site: ctx.evidenceAt(sf, at)
	});
	ctx.walk(sf, (node) => {
		if (ts.isCallExpression(node) && node.arguments.length) {
			const callee = ref(node.expression);
			if (callee && OPENERS.has(`${callee.module} ${callee.name}`)) add(node, node.arguments[0]);
		} else if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
			const tag = ref(node.tagName);
			const uri = tag?.module === "react-native-webview" && (tag.name === "WebView" || tag.name === "default") ? sourceUri(ts, node) : void 0;
			if (uri) add(node, uri);
		}
	});
	return out;
}
function linkPages(ctx, emit, system, pages) {
	const apiEnv = ctx.options().apiEnv ?? [];
	const isUnder = (nodeId, ancestor) => {
		const seen = /* @__PURE__ */ new Set();
		for (let id = nodeId; id !== void 0 && !seen.has(id); id = system.node(id)?.parent) {
			if (id === ancestor) return true;
			seen.add(id);
		}
		return false;
	};
	for (const { url, site } of pages) for (const alt of url) {
		const target = targetOf(alt.parts);
		if (!target || target.kind === "relative") continue;
		const link = (to, inferred, path = target.path) => emit.linkFromSite({
			kind: "http",
			to,
			site,
			confidence: inferred || alt.inferred ? "inferred" : "declared",
			attrs: {
				method: "GET",
				...path ? { path } : {}
			}
		});
		/** The one endpoint of `among` that serves the path, if there is exactly one. */
		const route = (among, inferred) => {
			if (!target.path) return false;
			const { matches } = matchEndpoints(among, target.path, "GET", alt.open);
			if (matches.length !== 1) return false;
			link(matches[0].endpoint.nodeId, inferred || !matches[0].literal);
			return true;
		};
		if (target.kind === "public") {
			if (route(system.endpoints.filter((e) => e.host?.toLowerCase() === target.host), false)) continue;
			link(emit.node(ctx.service(target.host)), false);
		} else if (target.kind === "internal") route(system.endpoints.filter((e) => !e.host || e.host.toLowerCase() === target.host), true);
		else {
			const bound = system.envBindings.get(target.env)?.nodeId;
			if (!bound && !apiEnv.includes(target.env)) continue;
			if (route(system.endpoints.filter((e) => e.baseEnv?.includes(target.env)), false)) continue;
			const reachable = system.endpoints.filter((e) => !e.baseEnv && (bound ? isUnder(e.nodeId, bound) : !e.host));
			const found = target.path ? matchThroughBase(ctx, ctx.packageFor(site.file)?.dir ?? "", target.env, alt, target.path, "GET", reachable, false) : void 0;
			if (found?.match) link(found.match.endpoint.nodeId, !bound || !found.match.literal, found.path);
			else if (bound) link(bound, false);
		}
	}
}

// library-src/expo/index.ts
const depends = (pkg, name, fields = ["dependencies", "devDependencies"]) => fields.some((field) => {
	const deps = pkg.json[field];
	return !!deps && typeof deps === "object" && name in deps;
});
/** A shared package that only builds against expo is no app: an app ships with it, or has its config. */
const isApp = (ctx, pkg) => depends(pkg, "expo") && (depends(pkg, "expo", ["dependencies"]) || readExpoConfig(ctx, pkg.dir).files.length > 0);
const written = (values) => [...new Set(values.flatMap((v) => v?.kind === "written" ? [v.value] : []))];
const oneOrAll = (values) => values.length === 1 ? values[0] : values;
function hostname(url) {
	try {
		const parsed = new URL(url);
		return /^https?:$/.test(parsed.protocol) ? parsed.hostname : void 0;
	} catch {
		return;
	}
}
/** "production: channel main, environment production, api.example.com": nothing else of eas.json. */
function buildProfiles(ctx, dir) {
	return readEasProfiles(ctx, dir).map((profile) => {
		const hosts = Object.entries(profile.env).flatMap(([name, value]) => name.endsWith("_URL") ? hostname(value) ?? [] : []);
		const facts = [
			...profile.channel ? [`channel ${profile.channel}`] : [],
			...profile.environment ? [`environment ${profile.environment}`] : [],
			...new Set(hosts)
		];
		return facts.length ? `${profile.name}: ${facts.join(", ")}` : profile.name;
	});
}
function emitApp(ctx, emit, pkg) {
	const { dir } = pkg;
	const config = readExpoConfig(ctx, dir);
	const name = written([config.name])[0] ?? pkg.name ?? (dir ? dir.split("/").pop() : ctx.rootName);
	const domains = [...written(config.associatedDomains).flatMap((d) => d.startsWith("applinks:") ? [d.slice(9).split("?")[0]] : []), ...config.intentHosts.map((h) => h.host)];
	const attrs = {};
	const set = (key, values) => {
		if (values.length) attrs[key] = oneOrAll(values);
	};
	set("appName", written([config.name]));
	set("scheme", written(config.schemes));
	set("bundleId", written([config.bundleIdentifier]));
	set("androidPackage", written([config.androidPackage]));
	set("linkDomains", [...new Set(domains)]);
	const profiles = buildProfiles(ctx, dir);
	if (profiles.length) attrs.buildProfiles = profiles;
	const entities = new Set(ctx.model.entities.map((e) => e.id));
	const entity = (dir ? [`package:${dir}`, `chunk:${dir}`] : ["project:."]).find((id) => entities.has(id));
	return {
		id: emit.node({
			id: `${depends(pkg, "expo-router") ? "expo-router" : "expo"}:system:${dir || "."}`,
			kind: "system",
			name: `Expo app ${name}`,
			file: dir ? `${dir}/package.json` : "package.json",
			line: 1,
			entity,
			attrs
		}),
		dir,
		schemes: written(config.schemes),
		bundleIdentifier: written([config.bundleIdentifier])[0],
		androidPackage: written([config.androidPackage])[0]
	};
}
const host = (url) => {
	const name = hostname(url);
	return name && name.includes(".") && !/^(127\.|0\.0\.0\.0)|\.localhost$/.test(name) ? name : void 0;
};
const USES = /['"](expo-notifications|expo-auth-session|expo-web-browser|expo-linking|react-native-webview|react-native)['"]/;
/** Push registration and third-party sign-in: what the app uses, seen from one file. */
function uses(ctx, emit, rel, ref) {
	const { ts: api } = ctx;
	const sf = ctx.ast(rel);
	const signsIn = sf.statements.some((st) => api.isImportDeclaration(st) && api.isStringLiteralLike(st.moduleSpecifier) && st.moduleSpecifier.text === "expo-auth-session");
	const use = (hostOrPackage, site) => emit.linkFromSite({
		kind: "uses",
		to: emit.node(ctx.service(hostOrPackage)),
		site,
		evidence: [site]
	});
	const signIn = (literal) => {
		const at = api.isStringLiteralLike(literal) ? host(literal.text) : void 0;
		if (at) use(at, ctx.evidenceAt(sf, literal));
	};
	ctx.walk(sf, (node) => {
		if (api.isCallExpression(node)) {
			const callee = ref(node.expression);
			if (callee?.module === "expo-notifications" && callee.name === "getExpoPushTokenAsync") use("exp.host", ctx.evidenceAt(sf, node));
			else if (callee?.module === "expo-auth-session" && /^(useAutoDiscovery|fetchDiscoveryAsync)$/.test(callee.name) && node.arguments.length) signIn(node.arguments[0]);
		} else if (signsIn && api.isPropertyAssignment(node) && node.name.getText(sf) === "issuer") signIn(node.initializer);
	});
}
const found = /* @__PURE__ */ new WeakMap();
const pack = {
	name: "expo",
	after: ["expo-router"],
	detect(ctx) {
		const app = ctx.packages.find((p) => depends(p, "expo"));
		return app ? {
			applies: true,
			reason: `expo in ${app.dir ? `${app.dir}/` : ""}package.json`
		} : {
			applies: false,
			reason: "no package depends on expo"
		};
	},
	extract(ctx, emit) {
		const apps = ctx.packages.filter((pkg) => isApp(ctx, pkg)).map((pkg) => emitApp(ctx, emit, pkg));
		const sources = new Sources(ctx);
		const opened = [];
		for (const rel of ctx.sourceFiles) {
			if (isGenerated(ctx, rel) || isTestFile(rel) || !USES.test(ctx.readText(rel) ?? "")) continue;
			const sf = ctx.ast(rel);
			if (!sf) continue;
			const ref = refs(ctx, sf);
			uses(ctx, emit, rel, ref);
			opened.push(...openedPages(ctx, sources, rel, sf, ref));
		}
		found.set(ctx, {
			apps,
			pages: opened
		});
	},
	finalize(ctx, emit, system) {
		const state = found.get(ctx);
		if (!state) return;
		linkPages(ctx, emit, system, state.pages);
		linkIntoApps(ctx, emit, system, state.apps);
		found.delete(ctx);
	}
};

export default {
  ...pack,
  name: "expo",
  version: "1.0.0",
  description: "Expo apps: settings, build profiles, push, web pages, sign-in and links into the app",
  requires: ["parsers"]
};
