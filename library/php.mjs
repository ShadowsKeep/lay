// Built from library-src/php/ by "npm run build:library". Edit the source, not this file.
// library-src/php/php.ts
const kids = (node) => node.namedChildren.filter((c) => c.type !== "comment");
const field = (node, name) => node.childForFieldName(name) ?? void 0;
const child = (node, type) => kids(node).find((c) => c.type === type);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const lower = (s) => s.toLowerCase();
/** "App\Models\Event" -> "Event". */
const shortName = (fqcn) => fqcn.slice(fqcn.lastIndexOf("\\") + 1);
const dirOf = (rel) => rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
/** "a/b/../c" -> "a/c"; undefined when it climbs out of the root. */
function joinPath(...parts) {
	const out = [];
	for (const segment of parts.join("/").split("/")) {
		if (segment === "" || segment === ".") continue;
		if (segment === "..") {
			if (!out.length) return void 0;
			out.pop();
		} else out.push(segment);
	}
	return out.join("/");
}
function argsOf(call) {
	const list = field(call, "arguments") ?? child(call, "arguments");
	if (!list) return [];
	return kids(list).filter((a) => a.type === "argument").flatMap((a) => {
		const parts = kids(a);
		const value = parts[parts.length - 1];
		if (!value) return [];
		const name = field(a, "name")?.text;
		return [name ? {
			name,
			value
		} : { value }];
	});
}
/** The argument of that name, or the one at that position. */
function arg(call, index, name) {
	const all = argsOf(call);
	const named = name ? all.find((a) => a.name === name) : void 0;
	if (named) return named.value;
	const at = all[index];
	return at && !at.name ? at.value : void 0;
}
const isCall = (node) => node.type === "member_call_expression" || node.type === "nullsafe_member_call_expression" || node.type === "scoped_call_expression" || node.type === "function_call_expression";
function chainOf(call) {
	const steps = [];
	let at = call;
	for (;;) if (at.type === "member_call_expression" || at.type === "nullsafe_member_call_expression") {
		steps.unshift({
			name: field(at, "name")?.text ?? "",
			node: at
		});
		at = field(at, "object");
	} else if (at.type === "parenthesized_expression" && kids(at)[0]) at = kids(at)[0];
	else if (at.type === "scoped_call_expression") {
		steps.unshift({
			name: field(at, "name")?.text ?? "",
			node: at
		});
		return {
			kind: "static",
			base: field(at, "scope"),
			steps
		};
	} else if (at.type === "function_call_expression") {
		const fn = field(at, "function");
		if (fn.type !== "name" && fn.type !== "qualified_name") return {
			kind: "value",
			base: at,
			steps
		};
		steps.unshift({
			name: fn.text.replace(/^\\/, ""),
			node: at
		});
		return {
			kind: "function",
			base: at,
			steps
		};
	} else return {
		kind: "value",
		base: at,
		steps
	};
}
const ESCAPES = {
	"\\n": "\n",
	"\\t": "	",
	"\\r": "\r",
	"\\\\": "\\",
	"\\'": "'",
	"\\\"": "\"",
	"\\$": "$"
};
/**
* The text of an expression when it is knowable: literals, concatenation, constants and what `lookup`
* settles. With `gaps`, an unknown part of a longer string is "*" instead of making all of it unknown.
*/
function stringOf(node, lookup = {}, gaps = false) {
	if (!node) return void 0;
	const part = (n) => stringOf(n, lookup, gaps) ?? (gaps ? "*" : void 0);
	switch (node.type) {
		case "string":
		case "encapsed_string":
		case "heredoc_body": {
			let out = "";
			for (const piece of kids(node)) if (piece.type === "string_content") out += piece.text;
			else if (piece.type === "escape_sequence") out += ESCAPES[piece.text] ?? piece.text;
			else {
				const value = part(piece);
				if (value === void 0) return void 0;
				out += value;
			}
			return out;
		}
		case "binary_expression": {
			if (field(node, "operator")?.text !== "." && !node.children.some((c) => c.type === ".")) return void 0;
			const left = field(node, "left");
			const right = field(node, "right");
			if (!left || !right) return void 0;
			const a = part(left);
			const b = part(right);
			return a === void 0 || b === void 0 || a === "*" && b === "*" ? void 0 : a + b;
		}
		case "parenthesized_expression": return stringOf(kids(node)[0], lookup, gaps);
		case "name": return node.text === "__DIR__" ? lookup.dir : void 0;
		case "class_constant_access_expression": {
			const [scope, name] = kids(node);
			return scope && name ? lookup.constant?.(scope, name.text) : void 0;
		}
		case "function_call_expression":
		case "scoped_call_expression":
		case "member_call_expression": return lookup.call?.(node);
		case "variable_name":
		case "member_access_expression": return lookup.variable?.(node);
		default: return;
	}
}
/** The elements of an array literal: [key, value] with the key missing for list entries. */
function arrayOf(node) {
	if (node?.type !== "array_creation_expression") return [];
	return kids(node).filter((e) => e.type === "array_element_initializer").flatMap((e) => {
		const parts = kids(e);
		if (parts.length === 2) return [{
			key: parts[0],
			value: parts[1]
		}];
		return parts[0] ? [{ value: parts[0] }] : [];
	});
}
/** The strings of 'a' or ['a', 'b']; entries that are not literals are left out. */
function stringsOf(node, lookup = {}) {
	if (!node) return [];
	return (node.type === "array_creation_expression" ? arrayOf(node).map((e) => e.value) : [node]).map((n) => stringOf(n, lookup)).filter((s) => s !== void 0);
}
/** "X::class" -> the written name "X". */
function classRef(node) {
	if (node?.type !== "class_constant_access_expression") return void 0;
	const [scope, name] = kids(node);
	return name?.text === "class" && scope && (scope.type === "name" || scope.type === "qualified_name") ? scope.text : void 0;
}
const variableName = (node) => node?.type === "variable_name" ? node.text.slice(1) : void 0;

// library-src/php/project.ts
const DECLARATIONS = {
	class_declaration: "class",
	trait_declaration: "trait",
	interface_declaration: "interface",
	enum_declaration: "enum"
};
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
/** The written class name of a type: "?Event" -> "Event". Unions and built-in types give nothing. */
function typeName(node) {
	if (!node) return void 0;
	if (node.type === "named_type") return kids(node)[0]?.text;
	if (node.type === "optional_type") return typeName(kids(node)[0]);
}
var Project = class {
	ctx;
	apps = [];
	files = [];
	byRel = /* @__PURE__ */ new Map();
	/** lower-cased fqcn -> the classes of that name (one per app, mostly). */
	classes = /* @__PURE__ */ new Map();
	constructor(ctx) {
		this.ctx = ctx;
		this.readApps();
		for (const rel of ctx.glob("**/*.php")) {
			if (rel.endsWith(".blade.php") || this.generated(rel)) continue;
			const tree = ctx.parse(rel, "php");
			if (!tree) continue;
			const file = {
				rel,
				root: tree.rootNode,
				namespace: "",
				uses: /* @__PURE__ */ new Map(),
				app: this.appOf(rel)
			};
			this.files.push(file);
			this.byRel.set(rel, file);
			this.index(file, tree.rootNode);
		}
	}
	readApps() {
		for (const manifest of this.ctx.glob("**/composer.json")) {
			const json = this.ctx.readJson(manifest);
			if (!isRecord(json)) continue;
			const dir = dirOf(manifest);
			const require = /* @__PURE__ */ new Set();
			for (const key of ["require", "require-dev"]) {
				const deps = json[key];
				if (isRecord(deps)) for (const name of Object.keys(deps)) require.add(lower(name));
			}
			const psr4 = [];
			const autoload = isRecord(json.autoload) && isRecord(json.autoload["psr-4"]) ? json.autoload["psr-4"] : {};
			for (const [prefix, folders] of Object.entries(autoload)) for (const folder of Array.isArray(folders) ? folders : [folders]) if (typeof folder === "string") psr4.push([prefix, joinPath(dir, folder) ?? ""]);
			const pkg = this.ctx.packages.find((p) => p.dir === dir);
			const own = typeof json.name === "string" && json.name !== "laravel/laravel" ? json.name : void 0;
			const name = pkg?.name ?? own ?? (dir ? shortName(dir.split("/").join("\\")) : this.ctx.rootName);
			this.apps.push({
				dir,
				id: `code:app:${dir || "."}`,
				name,
				require,
				psr4,
				hasPackageJson: !!pkg
			});
		}
		this.apps.sort((a, b) => b.dir.length - a.dir.length || compare(a.dir, b.dir));
	}
	/**
	* Files tools write: IDE helpers declare the project's classes and the framework's a second time, and
	* the framework's caches can hold the values of secret settings.
	*/
	generated(rel) {
		if (/(^|\/)(_ide_helper[\w]*|\.phpstorm\.meta)\.php$/.test(rel)) return true;
		const app = this.appOf(rel);
		const inside = app?.dir ? rel.slice(app.dir.length + 1) : rel;
		return /^(bootstrap\/cache|storage)\//.test(inside);
	}
	appOf(rel) {
		return this.apps.find((a) => a.dir === "" || rel.startsWith(`${a.dir}/`));
	}
	file(rel) {
		return rel === void 0 ? void 0 : this.byRel.get(rel);
	}
	/** A path inside an app, root-relative. */
	inApp(app, path) {
		return joinPath(app?.dir ?? "", path) ?? path;
	}
	index(file, node) {
		for (const statement of kids(node)) if (statement.type === "namespace_definition") {
			file.namespace = field(statement, "name")?.text ?? "";
			const body = field(statement, "body");
			if (body) this.index(file, body);
		} else if (statement.type === "namespace_use_declaration") this.addUses(file, statement);
		else if (DECLARATIONS[statement.type]) this.addClass(file, statement, DECLARATIONS[statement.type]);
		else if (statement.type === "if_statement" || statement.type === "compound_statement") this.index(file, statement);
	}
	addUses(file, declaration) {
		if (declaration.children.some((c) => c.type === "function" || c.type === "const")) return;
		const group = child(declaration, "namespace_use_group");
		const prefix = group ? `${child(declaration, "namespace_name")?.text ?? ""}\\` : "";
		for (const clause of kids(group ?? declaration).filter((c) => c.type === "namespace_use_clause")) {
			const [first] = kids(clause);
			if (!first) continue;
			const full = prefix + first.text.replace(/^\\/, "");
			file.uses.set(lower(field(clause, "alias")?.text ?? shortName(full)), full);
		}
	}
	/** The full name a written one means in that file. */
	resolve(written, file) {
		if (written.startsWith("\\")) return written.slice(1);
		const [head = "", ...rest] = written.split("\\");
		const used = file.uses.get(lower(head));
		if (used) return [used, ...rest].join("\\");
		return file.namespace ? `${file.namespace}\\${written}` : written;
	}
	addClass(file, node, kind) {
		const short = field(node, "name")?.text;
		if (!short) return;
		const names = (clause) => kids(child(node, clause) ?? node).filter(() => !!child(node, clause)).map((n) => this.resolve(n.text, file));
		const cls = {
			fqcn: file.namespace ? `${file.namespace}\\${short}` : short,
			kind,
			abstract: !!child(node, "abstract_modifier"),
			file,
			node,
			interfaces: names("class_interface_clause"),
			traits: [],
			methods: /* @__PURE__ */ new Map(),
			constants: /* @__PURE__ */ new Map(),
			properties: /* @__PURE__ */ new Map()
		};
		const [parent] = names("base_clause");
		if (parent && kind === "class") cls.parent = parent;
		for (const member of kids(field(node, "body") ?? node)) if (member.type === "method_declaration") {
			const name = field(member, "name")?.text;
			if (!name) continue;
			cls.methods.set(lower(name), member);
			if (lower(name) === "__construct") this.addPromoted(cls, member);
		} else if (member.type === "use_declaration") cls.traits.push(...kids(member).filter((n) => n.type === "name" || n.type === "qualified_name").map((n) => this.resolve(n.text, file)));
		else if (member.type === "const_declaration") for (const element of kids(member).filter((n) => n.type === "const_element")) {
			const [name, value] = kids(element);
			if (name && value) cls.constants.set(name.text, value);
		}
		else if (member.type === "property_declaration") {
			const type = typeName(field(member, "type"));
			for (const element of kids(member).filter((n) => n.type === "property_element")) {
				const name = field(element, "name")?.text.slice(1) ?? kids(element)[0]?.text.slice(1);
				if (name) cls.properties.set(name, {
					value: field(element, "default_value") ?? kids(element)[1],
					type: type ? this.resolve(type, file) : void 0
				});
			}
		}
		const key = lower(cls.fqcn);
		this.classes.set(key, [...this.classes.get(key) ?? [], cls]);
	}
	addPromoted(cls, constructor) {
		for (const param of kids(field(constructor, "parameters") ?? constructor)) {
			if (param.type !== "property_promotion_parameter") continue;
			const name = field(param, "name")?.text.slice(1);
			const type = typeName(field(param, "type"));
			if (name) cls.properties.set(name, { type: type ? this.resolve(type, cls.file) : void 0 });
		}
	}
	find(fqcn, app) {
		const found = this.classes.get(lower(fqcn));
		return found?.find((c) => c.file.app === app) ?? found?.[0];
	}
	all(app) {
		const out = [];
		for (const list of this.classes.values()) for (const c of list) if (c.file.app === app) out.push(c);
		return out.sort((a, b) => compare(a.fqcn, b.fqcn) || compare(a.file.rel, b.file.rel));
	}
	/** The class and what it extends, as far as the project has them. */
	lineage(cls) {
		const out = [cls];
		for (let at = cls; at.parent;) {
			const up = this.find(at.parent, cls.file.app);
			if (!up || out.includes(up)) break;
			out.push(at = up);
		}
		return out;
	}
	/** Every class name this one is, by inheritance: parents and interfaces, project or not. */
	ancestors(cls) {
		return this.lineage(cls).flatMap((c) => [...c.parent ? [c.parent] : [], ...c.interfaces]);
	}
	method(cls, name, seen = /* @__PURE__ */ new Set()) {
		const key = lower(name);
		for (const at of this.lineage(cls)) {
			if (seen.has(at)) continue;
			seen.add(at);
			const own = at.methods.get(key);
			if (own) return {
				cls: at,
				node: own
			};
			for (const trait of at.traits) {
				const from = this.find(trait, at.file.app);
				const hit = from && this.method(from, name, seen);
				if (hit) return hit;
			}
		}
	}
	/** Whether every parent and trait is in the project (or a base that adds no actions), so "not there" is certain. */
	isComplete(cls, seen = /* @__PURE__ */ new Set()) {
		const harmless = /^(Illuminate\\Routing\\Controller|Illuminate\\Foundation\\Bus\\DispatchesJobs|Illuminate\\Foundation\\Validation\\ValidatesRequests|Illuminate\\Foundation\\Auth\\Access\\AuthorizesRequests)$/;
		return this.lineage(cls).every((at) => {
			if (seen.has(at)) return true;
			seen.add(at);
			if (at.file.root.hasError || at.methods.has("__call")) return false;
			if (at.parent && !harmless.test(at.parent) && !this.find(at.parent, cls.file.app)) return false;
			return at.traits.every((name) => {
				if (harmless.test(name)) return true;
				const trait = this.find(name, at.file.app);
				return !!trait && this.isComplete(trait, seen);
			});
		});
	}
	/** Whether the app's autoload says a class of this name would be in the project. */
	isOwnName(fqcn, app) {
		return (app?.psr4 ?? []).some(([prefix]) => prefix !== "" && fqcn.startsWith(prefix));
	}
	/** A class constant's text, "self::X" and "Other::X" alike. */
	constant(scope, name, file, self, depth = 0) {
		const cls = scope.type === "relative_scope" ? self : this.find(this.resolve(scope.text, file), file.app);
		for (const at of cls ? this.lineage(cls) : []) {
			const value = at.constants.get(name);
			if (value) return stringOf(value, { constant: (s, n) => depth < 5 ? this.constant(s, n, at.file, at, depth + 1) : void 0 });
		}
	}
	evidence(file, node) {
		const at = node.startPosition;
		return this.ctx.evidenceAtLine(file.rel, at.row + 1, at.column + 1);
	}
	/** The file a path expression names: a literal, __DIR__ . '/x', base_path('x'). Root-relative. */
	pathOf(node, file, self) {
		const appDir = file.app?.dir ?? "";
		const absolute = "";
		const text = stringOf(node, {
			dir: `${absolute}${dirOf(file.rel)}`,
			constant: (s, n) => this.constant(s, n, file, self),
			call: (call) => {
				const name = field(call, "function")?.text.replace(/^\\/, "");
				const folder = name === "base_path" ? "" : name === "app_path" ? "app" : name === "resource_path" ? "resources" : void 0;
				if (folder === void 0) return void 0;
				const rest = arg(call, 0);
				const tail = rest ? stringOf(rest) : "";
				return tail === void 0 ? void 0 : `${absolute}${[
					appDir,
					folder,
					tail
				].filter(Boolean).join("/")}`;
			}
		});
		if (text === void 0) return void 0;
		return text.startsWith(absolute) ? joinPath(text.slice(1)) : joinPath(appDir, text);
	}
	/** The class "X::class" names in that file. */
	classOf(node, file) {
		const written = classRef(node);
		return written ? this.find(this.resolve(written, file), file.app) : void 0;
	}
};

// library-src/php/background.ts
const isTestPath = (rel) => /(^|\/)tests?\//i.test(rel);
/** The class in "X::class" or "new X(..)". */
function classNamed(project, node, file) {
	if (node?.type === "object_creation_expression") {
		const name = kids(node).find((c) => c.type === "name" || c.type === "qualified_name");
		return name ? project.find(project.resolve(name.text, file), file.app) : void 0;
	}
	return project.classOf(node, file);
}
const extendsOne = (project, cls, pattern) => project.ancestors(cls).some((a) => pattern.test(a));
function readBackground(project, app) {
	const out = {
		roles: /* @__PURE__ */ new Map(),
		listeners: /* @__PURE__ */ new Map(),
		commands: /* @__PURE__ */ new Map()
	};
	const classes = project.all(app).filter((c) => !isTestPath(c.file.rel));
	const listen = (event, listener) => {
		if (!event || !listener) return;
		const key = lower(event);
		const list = out.listeners.get(key) ?? [];
		if (!list.includes(listener)) out.listeners.set(key, [...list, listener]);
	};
	const eventOf = (node, file) => {
		const written = classRef(node);
		return written ? project.resolve(written, file) : void 0;
	};
	for (const cls of classes) for (const { key, value } of arrayOf(cls.properties.get("listen")?.value)) {
		const event = eventOf(key, cls.file);
		for (const entry of arrayOf(value)) listen(event, classNamed(project, arrayOf(entry.value)[0]?.value ?? entry.value, cls.file));
	}
	for (const file of project.files) {
		if (file.app !== app || isTestPath(file.rel)) continue;
		for (const call of file.root.descendantsOfType("scoped_call_expression")) {
			if (field(call, "name")?.text !== "listen" || !/(^|\\)Event$/.test(field(call, "scope")?.text ?? "")) continue;
			const second = arg(call, 1);
			listen(eventOf(arg(call, 0), file), classNamed(project, arrayOf(second)[0]?.value ?? second, file));
		}
	}
	for (const cls of classes) {
		if (!/\\Listeners\\/.test(cls.fqcn) || cls.abstract) continue;
		const handle = cls.methods.get("handle") ?? cls.methods.get("__invoke");
		const first = handle && kids(field(handle, "parameters") ?? handle)[0];
		const written = first && typeName(field(first, "type"));
		if (written) listen(project.resolve(written, cls.file), cls);
	}
	const listening = new Set([...out.listeners.values()].flat());
	for (const cls of classes) {
		if (cls.abstract || cls.kind !== "class") continue;
		const runs = !!project.method(cls, "handle") || !!project.method(cls, "__invoke");
		let role;
		if (extendsOne(project, cls, /(^|\\)Mailable$/)) role = "mail";
		else if (extendsOne(project, cls, /^Illuminate\\Notifications\\Notification$/)) role = "notification";
		else if (extendsOne(project, cls, /^Illuminate\\Console\\Command$/)) role = "command";
		else if (listening.has(cls) || /\\Listeners\\/.test(cls.fqcn) && runs) role = "listener";
		else if (runs && (/\\Jobs\\/.test(cls.fqcn) || extendsOne(project, cls, /(^|\\)ShouldQueue$/))) role = "job";
		if (!role) continue;
		out.roles.set(cls, role);
		if (role === "command") {
			const name = (stringOf(cls.properties.get("signature")?.value) ?? stringOf(cls.properties.get("name")?.value))?.trim().split(/\s/)[0];
			if (name) out.commands.set(name, cls);
		}
	}
	return out;
}
/** The methods the framework itself calls on a class of that role. */
function entryMethods(cls, role) {
	if (role === "mail") return [
		"build",
		"envelope",
		"content",
		"attachments"
	];
	if (role === "notification") return [...cls.methods.keys()].filter((name) => name.startsWith("to") || name === "via").sort(compare);
	return ["handle", "__invoke"];
}
function closureCommands(project, app) {
	const file = project.file(project.inApp(app, "routes/console.php"));
	if (!file) return [];
	const out = [];
	for (const call of file.root.descendantsOfType("scoped_call_expression")) {
		if (field(call, "name")?.text !== "command" || !/(^|\\)Artisan$/.test(field(call, "scope")?.text ?? "")) continue;
		const name = stringOf(arg(call, 0))?.trim().split(/\s/)[0];
		const closure = arg(call, 1);
		if (name && closure) out.push({
			name,
			closure,
			file,
			site: project.evidence(file, field(call, "name"))
		});
	}
	return out;
}
const DAYS = [
	"sunday",
	"monday",
	"tuesday",
	"wednesday",
	"thursday",
	"friday",
	"saturday"
];
const EVERY_MINUTES = {
	everyminute: "*",
	everytwominutes: "*/2",
	everythreeminutes: "*/3",
	everyfourminutes: "*/4",
	everyfiveminutes: "*/5",
	everytenminutes: "*/10",
	everyfifteenminutes: "*/15",
	everythirtyminutes: "*/30"
};
const EVERY_HOURS = {
	everytwohours: "*/2",
	everythreehours: "*/3",
	everyfourhours: "*/4",
	everysixhours: "*/6",
	everyoddhour: "1-23/2"
};
/** The cron pattern the frequency methods of a schedule chain build, mirroring Laravel's. */
function cronOf(steps) {
	let parts = [
		"*",
		"*",
		"*",
		"*",
		"*"
	];
	let unknown = false;
	const value = (node) => {
		if (!node) return void 0;
		if (node.type === "integer") return node.text;
		if (node.type === "class_constant_access_expression") {
			const day = DAYS.indexOf(lower(kids(node)[1]?.text ?? ""));
			return day >= 0 ? String(day) : void 0;
		}
		if (node.type === "array_creation_expression") {
			const items = arrayOf(node).map((e) => value(e.value));
			return items.every((i) => i !== void 0) ? items.join(",") : void 0;
		}
		return stringOf(node);
	};
	for (const step of steps) {
		const method = lower(step.name);
		const written = (index, fallback) => {
			const node = arg(step.node, index);
			if (!node) return fallback;
			const text = value(node);
			if (text === void 0) unknown = true;
			return text ?? fallback;
		};
		const at = (time) => {
			const [hour = "0", minute = "0"] = time.split(":");
			parts[0] = String(Number(minute));
			parts[1] = String(Number(hour));
		};
		const day = DAYS.indexOf(method.replace(/s$/, ""));
		if (EVERY_MINUTES[method]) parts[0] = EVERY_MINUTES[method];
		else if (EVERY_HOURS[method]) parts.splice(0, 2, written(0, "0"), EVERY_HOURS[method]);
		else if (day >= 0 && method.endsWith("s")) parts[4] = String(day);
		else if (method === "hourly") parts[0] = "0";
		else if (method === "hourlyat") parts[0] = written(0, "0");
		else if (method === "daily") parts.splice(0, 2, "0", "0");
		else if (method === "at" || method === "dailyat") at(written(0, "0:0"));
		else if (method === "twicedaily") parts.splice(0, 2, "0", `${written(0, "1")},${written(1, "13")}`);
		else if (method === "weekly") parts.splice(0, 5, "0", "0", "*", "*", "0");
		else if (method === "weeklyon") {
			parts[4] = written(0, "1");
			at(written(1, "0:0"));
		} else if (method === "monthly") parts.splice(0, 3, "0", "0", "1");
		else if (method === "monthlyon") {
			parts[2] = written(0, "1");
			at(written(1, "0:0"));
		} else if (method === "twicemonthly") parts.splice(0, 3, "0", "0", `${written(0, "1")},${written(1, "16")}`);
		else if (method === "lastdayofmonth") {
			parts[2] = "L";
			at(written(0, "0:0"));
		} else if (method === "quarterly") parts.splice(0, 4, "0", "0", "1", "1-12/3");
		else if (method === "yearly") parts.splice(0, 4, "0", "0", "1", "1");
		else if (method === "yearlyon") {
			parts[3] = written(0, "1");
			parts[2] = written(1, "1");
			at(written(2, "0:0"));
		} else if (method === "weekdays") parts[4] = "1-5";
		else if (method === "weekends") parts[4] = "6,0";
		else if (method === "days") parts[4] = argsOf(step.node).length > 1 ? argsOf(step.node).map((a) => value(a.value) ?? "*").join(",") : written(0, "*");
		else if (method === "cron") {
			const text = written(0, "").trim();
			if (text) parts = text.split(/\s+/);
		} else if (method === "everysecond" || /^every\w+seconds$/.test(method)) unknown = true;
	}
	return unknown ? void 0 : parts.join(" ");
}
/** The frequency steps of every `Schedule::daily()->group(..)` a call is written in. */
function groupSteps(call) {
	const out = [];
	for (let at = call.parent; at; at = at.parent) {
		if (at.type !== "anonymous_function" && at.type !== "arrow_function") continue;
		const owner = at.parent?.parent?.parent;
		if (owner && /_call_expression$/.test(owner.type) && field(owner, "name")?.text === "group") out.unshift(...chainOf(owner).steps.slice(0, -1));
	}
	return out;
}
function readSchedule(project, app) {
	const files = /* @__PURE__ */ new Set();
	for (const path of [
		"routes/console.php",
		"bootstrap/app.php",
		"app/Console/Kernel.php"
	]) {
		const file = project.file(project.inApp(app, path));
		if (file) files.add(file);
	}
	for (const cls of project.all(app)) if (/ServiceProvider$/.test(cls.parent ?? "") && /\bSchedule\b/.test(cls.node.text)) files.add(cls.file);
	const out = [];
	for (const file of [...files].sort((a, b) => compare(a.rel, b.rel))) for (const call of file.root.descendantsOfType(["scoped_call_expression", "member_call_expression"])) {
		const scope = field(call, "scope")?.text ?? "";
		if (!(call.type === "scoped_call_expression" ? /(^|\\)(Schedule|Artisan)$/.test(scope) : variableName(field(call, "object")) === "schedule")) continue;
		let outer = call;
		while (outer.parent && /member_call_expression$/.test(outer.parent.type) && field(outer.parent, "object")?.startIndex === outer.startIndex) outer = outer.parent;
		const [first, ...rest] = chainOf(outer).steps;
		if (!first) continue;
		const target = targetOf(project, file, scope, first, rest);
		if (!target) continue;
		const often = [...groupSteps(outer), ...rest];
		if (/(^|\\)Artisan$/.test(scope) && !often.some((s) => /^(every|hourly|daily|weekly|monthly|quarterly|yearly|twice|cron|at$)/i.test(s.name))) continue;
		const cron = cronOf(often);
		out.push({
			target,
			...cron ? { cron } : {},
			file,
			site: project.evidence(file, field(first.node, "name") ?? first.node)
		});
	}
	return out;
}
function targetOf(project, file, scope, first, rest) {
	const method = lower(first.name);
	const value = arg(first.node, 0);
	const text = () => stringOf(value)?.trim().split(/\s/)[0];
	if (/(^|\\)Artisan$/.test(scope)) {
		const name = method === "command" ? text() : void 0;
		return name ? {
			kind: "command",
			name
		} : void 0;
	}
	if (!value) return void 0;
	if (method === "command") {
		const cls = classNamed(project, value, file);
		if (cls) return {
			kind: "class",
			cls
		};
		const name = text();
		return name ? {
			kind: "command",
			name
		} : void 0;
	}
	if (method === "job") {
		const cls = classNamed(project, value, file);
		return cls ? {
			kind: "class",
			cls
		} : void 0;
	}
	if (method !== "call") return void 0;
	if (value.type === "anonymous_function" || value.type === "arrow_function") {
		const named = rest.find((s) => /^(name|description)$/.test(s.name));
		const name = named && stringOf(arg(named.node, 0));
		return {
			kind: "closure",
			node: value,
			...name ? { name } : {}
		};
	}
	if (value.type === "array_creation_expression") {
		const [target, action] = arrayOf(value).map((e) => e.value);
		const cls = classNamed(project, target, file);
		const name = stringOf(action);
		return cls && name ? {
			kind: "class",
			cls,
			method: name
		} : void 0;
	}
	const cls = classNamed(project, value, file);
	return cls ? {
		kind: "class",
		cls,
		method: "__invoke"
	} : void 0;
}

// library-src/php/services.ts
/** composer package -> the service it is for. */
const PACKAGES = [
	[/^(laravel\/cashier|stripe\/stripe-php)$/, "stripe"],
	[/^resend\/resend-(php|laravel)$/, "resend"],
	[/^(sentry\/sentry(-laravel)?)$/, "sentry"],
	[/^(aws\/aws-sdk-php(-laravel)?|league\/flysystem-aws-s3-v3)$/, "aws"],
	[/^(symfony\/postmark-mailer|wildbit\/postmark-php)$/, "postmark"],
	[/^(symfony\/mailgun-mailer|mailgun\/mailgun-php)$/, "mailgun"],
	[/^(sendgrid\/sendgrid|s-ichikawa\/laravel-sendgrid-driver)$/, "sendgrid"],
	[/^twilio\/sdk$/, "twilio"],
	[/^openai-php\/(client|laravel)$/, "openai"],
	[/^anthropic-ai\/sdk$/, "anthropic"],
	[/^pusher\/pusher-php-server$/, "pusher"],
	[/^algolia\/algoliasearch-client-php$/, "algolia"],
	[/^google\/(apiclient|cloud-.+)$/, "google-apis"],
	[/^kreait\/(laravel-)?firebase(-php)?$/, "firebase"],
	[/^(yabacon\/paystack-php|unicodeveloper\/laravel-paystack)$/, "paystack"],
	[/^(paypal\/.+|srmklive\/paypal)$/, "paypal"],
	[/^(payfast\/.+)$/, "payfast"],
	[/^(ctwillie\/expo-server-sdk-php|alymosul\/exponent-server-sdk-php|yieldstudio\/laravel-expo-notifier|symfony\/expo-notifier|laravel-notification-channels\/expo)$/, "expo-push"],
	[/^(jolicode\/slack-php-api|laravel\/slack-notification-channel)$/, "slack"]
];
/** Namespace prefix of an SDK -> its service. */
const NAMESPACES = [
	["Stripe\\", "stripe"],
	["Laravel\\Cashier\\", "stripe"],
	["Resend\\", "resend"],
	["Resend", "resend"],
	["Twilio\\", "twilio"],
	["OpenAI\\", "openai"],
	["OpenAI", "openai"],
	["Anthropic\\", "anthropic"],
	["Aws\\", "aws"],
	["Pusher\\", "pusher"],
	["Sentry\\", "sentry"],
	["Postmark\\", "postmark"],
	["Mailgun\\", "mailgun"],
	["SendGrid", "sendgrid"],
	["Kreait\\", "firebase"],
	["Yabacon\\Paystack", "paystack"]
];
const MAILERS = /* @__PURE__ */ new Set([
	"resend",
	"postmark",
	"mailgun",
	"sendgrid"
]);
const packageServices = (require) => [...require].sort().flatMap((name) => PACKAGES.filter(([pattern]) => pattern.test(name)).map(([, service]) => ({
	package: name,
	service
})));
const namespaceService = (fqcn) => NAMESPACES.find(([prefix]) => prefix.endsWith("\\") ? fqcn.startsWith(prefix) : fqcn === prefix)?.[1];
/** The one service mail goes through, when the app's packages name exactly one. */
function mailService(require) {
	const found = new Set(packageServices(require).map((p) => p.service).filter((s) => MAILERS.has(s)));
	return found.size === 1 ? [...found][0] : void 0;
}
/** The host of a public address; nothing for local ones, relative ones and unknown ones. */
function hostOf(url) {
	const host = /^https?:\/\/([^/?#:@\s]+)/i.exec(url ?? "")?.[1]?.toLowerCase();
	if (!host || host.includes("*") || !host.includes(".") || /^(127\.|0\.0\.0\.0)|\.(test|local|localhost|example)$|(^|\.)example\.(com|org|net)$/.test(host)) return void 0;
	return host;
}
/** config('a.b.c') and env('X', 'default') in one app, as far as the files say. */
var Settings = class {
	project;
	constructor(project) {
		this.project = project;
	}
	/** The value node behind a config key, with the file it is written in. */
	entry(key, app) {
		const [name, ...path] = key.split(".");
		const rel = joinPath(app?.dir ?? "", `config/${name}.php`);
		const file = this.project.file(rel);
		if (!file) return void 0;
		const returned = child(file.root, "return_statement");
		let value = returned && kids(returned)[0];
		for (const part of path) value = arrayOf(value).find((e) => stringOf(e.key) === part)?.value;
		return value ? {
			value,
			file
		} : void 0;
	}
	/** Text of an expression in `file`, following env() defaults, config() and class constants. */
	text(node, file, self, extra = {}, depth = 0) {
		const lookup = {
			constant: (scope, name) => this.project.constant(scope, name, file, self),
			variable: extra.variable,
			call: (call) => {
				const name = lower(field(call, "function")?.text.replace(/^\\/, "") ?? "");
				if (name === "env") return this.text(arg(call, 1), file, self, extra, depth + 1);
				if (name === "rtrim" || name === "trim") return this.text(arg(call, 0), file, self, extra, depth + 1)?.replace(/\/+$/, "");
				if (name === "config" && depth < 4) {
					const key = stringOf(arg(call, 0));
					const found = key ? this.entry(key, file.app) : void 0;
					return (found && this.text(found.value, found.file, void 0, {}, depth + 1)) ?? this.text(arg(call, 1), file, self, extra, depth + 1);
				}
			}
		};
		return stringOf(node, lookup, true);
	}
	/** The service a config key is about, "services.stripe.url" -> "stripe". */
	serviceKey(node) {
		const call = node?.type === "function_call_expression" ? node : node?.descendantsOfType("function_call_expression")[0];
		if (!call || field(call, "function")?.text !== "config") return void 0;
		return /^services\.([a-z0-9_-]+)\./i.exec(stringOf(arg(call, 0)) ?? "")?.[1];
	}
};

// library-src/php/flow.ts
const MAX_DEPTH = 4;
/** Methods followed for one handler at most, so a tangle of services cannot run away. */
const MAX_FOLLOWS = 400;
const set = (words) => new Set(words.split(" "));
const WRITES = set("create forcecreate createquietly createmany insert insertgetid insertorignore update updatequietly updateorcreate firstorcreate createorfirst updateorinsert upsert delete deletequietly forcedelete destroy truncate increment decrement incrementeach save savequietly savemany push restore touch attach detach sync syncwithoutdetaching toggle updateexistingpivot");
const PIVOT_WRITES = set("attach detach sync syncwithoutdetaching toggle updateexistingpivot");
const ONE = set("find findorfail first firstorfail firstwhere create forcecreate createquietly firstornew firstorcreate updateorcreate createorfirst sole make findornew save");
const MANY = set("get all paginate simplepaginate cursorpaginate cursor lazy findmany");
const SCALAR = set("count exists doesntexist sum max min avg average value pluck implode");
const RELATION_READS = set("with load loadmissing loadcount loadsum loadexists withcount withsum withexists has wherehas orwherehas withwherehas doesnthave wheredoesnthave whererelation");
const JOINS = set("join leftjoin rightjoin crossjoin");
const DISPATCHES = set("dispatch dispatchsync dispatchif dispatchunless dispatchafterresponse dispatchaftercommit dispatchnow");
const EACH = set("each map filter transform flatmap reject every contains sortby groupby keyby sum chunk chunkbyid eachbyid mapwithkeys");
const HTTP_VERBS = set("get post put patch delete head");
/** The effects of one handler. */
var Walk = class {
	flow;
	reading;
	effects = [];
	visited = /* @__PURE__ */ new Set();
	results = /* @__PURE__ */ new Map();
	follows = 0;
	/** `reading`: the properties whose type is being looked up, so that one is not asked for itself. */
	constructor(flow, reading = /* @__PURE__ */ new Set()) {
		this.flow = flow;
		this.reading = reading;
	}
	/** A controller action, a job's handle(), a mailable's build(): `entry` counts typed models as read. */
	method(cls, name, entry) {
		const found = this.flow.project.method(cls, name);
		if (found) this.follow(found.cls, found.node, cls, 0, entry);
	}
	/** A closure written in a route or schedule file, or the statements of one. */
	closure(node, file, self, entry) {
		const frame = new Frame(this, file, self, 0);
		frame.params(node, entry);
		frame.visit(field(node, "body"));
	}
	/** The code of a file outside any class. */
	script(file) {
		new Frame(this, file, void 0, 0).visit(file.root);
	}
	follow(declaring, method, self, depth, entry) {
		const key = `${self.fqcn}::${declaring.fqcn}::${field(method, "name")?.text}`;
		if (depth > MAX_DEPTH || this.visited.has(key) || this.follows >= MAX_FOLLOWS) return this.returned(declaring, method, self) ?? this.results.get(key);
		this.visited.add(key);
		this.follows++;
		const frame = new Frame(this, declaring.file, self, depth);
		frame.params(method, entry);
		frame.visit(field(method, "body"));
		this.results.set(key, frame.result);
		return this.returned(declaring, method, self) ?? frame.result;
	}
	/** What the declared return type says comes back. */
	returned(declaring, method, self) {
		const written = typeName(field(method, "return_type"));
		if (!written) return void 0;
		if (written === "self" || written === "static") return this.valueOf(self);
		const cls = this.flow.project.find(this.flow.project.resolve(written, declaring.file), declaring.file.app);
		return cls ? this.valueOf(cls) : void 0;
	}
	valueOf(cls) {
		return this.flow.models.is(cls) ? {
			t: "model",
			cls
		} : {
			t: "object",
			cls
		};
	}
};
/** One method or closure body: its variables. */
var Frame = class Frame {
	walk;
	file;
	self;
	depth;
	env = /* @__PURE__ */ new Map();
	result;
	constructor(walk, file, self, depth) {
		this.walk = walk;
		this.file = file;
		this.self = self;
		this.depth = depth;
	}
	get project() {
		return this.walk.flow.project;
	}
	get models() {
		return this.walk.flow.models;
	}
	site(node) {
		return this.project.evidence(this.file, field(node, "name") ?? field(node, "function") ?? node);
	}
	add(effect) {
		this.walk.effects.push(effect);
	}
	table(kind, query, node) {
		this.add({
			kind,
			table: query.table,
			...query.cls ? { model: query.cls } : {},
			site: this.site(node)
		});
	}
	queryOf(cls) {
		return {
			t: "query",
			table: this.models.table(cls),
			cls
		};
	}
	classNamed(written) {
		return this.project.find(this.project.resolve(written, this.file), this.file.app);
	}
	user() {
		const user = this.project.find("App\\Models\\User", this.file.app);
		return user ? {
			t: "model",
			cls: user
		} : void 0;
	}
	typed(written) {
		if (!written) return void 0;
		const full = this.project.resolve(written, this.file);
		const cls = this.project.find(full, this.file.app);
		if (full.endsWith("\\Request") || full === "Request" || cls && this.project.ancestors(cls).some((a) => /\\(Form)?Request$/.test(a))) return { t: "request" };
		return cls ? this.walk.valueOf(cls) : void 0;
	}
	params(callable, entry, hint) {
		for (const [index, param] of kids(field(callable, "parameters") ?? child(callable, "formal_parameters") ?? callable).entries()) {
			if (!/(simple|property_promotion|variadic)_parameter/.test(param.type)) continue;
			const name = variableName(field(param, "name"));
			if (!name) continue;
			const value = this.typed(typeName(field(param, "type"))) ?? (index === 0 ? hint : void 0);
			if (!value) continue;
			this.env.set(name, value);
			if (entry && value.t === "model") this.add({
				kind: "reads",
				table: this.models.table(value.cls),
				model: value.cls,
				site: this.project.evidence(this.file, param)
			});
		}
	}
	visit(node) {
		if (!node) return void 0;
		if (isCall(node)) return this.call(node);
		switch (node.type) {
			case "object_creation_expression": return this.create(node);
			case "assignment_expression": {
				const value = this.visit(field(node, "right"));
				const left = field(node, "left");
				const name = variableName(left);
				if (!name) this.visit(left);
				else if (value) this.env.set(name, value);
				else {
					const text = this.textValue(field(node, "right"));
					if (text) this.env.set(name, text);
					else this.env.delete(name);
				}
				return value;
			}
			case "variable_name": {
				const name = variableName(node);
				if (name === "this") return this.self ? this.walk.valueOf(this.self) : void 0;
				return this.env.get(name);
			}
			case "member_access_expression":
			case "nullsafe_member_access_expression": return this.property(node);
			case "anonymous_function":
			case "arrow_function":
				this.params(node, false);
				this.visit(field(node, "body"));
				return;
			case "foreach_statement":
				this.foreach(node);
				return;
			case "return_statement": {
				const value = this.visit(kids(node)[0]);
				this.result ??= value;
				return;
			}
			case "parenthesized_expression":
			case "clone_expression": return this.visit(kids(node)[0]);
			case "conditional_expression":
			case "binary_expression": return kids(node).map((c) => this.visit(c)).find((v) => v !== void 0);
			case "class_declaration": return;
			default:
				for (const c of kids(node)) this.visit(c);
				return;
		}
	}
	foreach(node) {
		const [source, binding] = kids(node);
		const value = this.visit(source);
		const target = binding?.type === "pair" ? kids(binding)[1] : binding;
		const name = variableName(target?.type === "by_ref" ? kids(target)[0] : target);
		if (name && value?.t === "query" && value.cls) this.env.set(name, {
			t: "model",
			cls: value.cls
		});
		const body = field(node, "body");
		if (body) this.visit(body);
		else for (const c of kids(node).slice(2)) this.visit(c);
	}
	property(node) {
		const object = this.visit(field(node, "object"));
		const name = field(node, "name")?.text ?? "";
		if (object?.t === "model") {
			const relation = this.models.relations(object.cls).get(lower(name));
			if (relation) {
				const query = {
					...this.queryOf(relation.target),
					fetched: true
				};
				this.table("reads", query, node);
				return /s$/i.test(name) ? query : {
					t: "model",
					cls: relation.target
				};
			}
		}
		if (object?.t === "object" || object?.t === "model") return this.member(object.cls, name);
		if (object?.t === "request" && name === "user") return this.user();
	}
	/** `$this->payments`: by its declared type, else by what the constructor puts there. */
	member(cls, name) {
		for (const at of this.project.lineage(cls)) {
			const property = at.properties.get(name);
			if (property?.type) {
				const found = this.project.find(property.type, at.file.app);
				if (found) return this.walk.valueOf(found);
			}
		}
		const built = this.builtFrom(cls, name);
		if (built !== void 0) return built.value;
		for (const at of this.project.lineage(cls)) {
			const value = at.properties.get(name)?.value;
			const text = value && this.walk.flow.settings.text(value, at.file, at);
			if (text) return {
				t: "text",
				text
			};
		}
	}
	/** What the constructor writes into a property, when it does. */
	builtFrom(cls, name) {
		const key = `${cls.fqcn}::${name}`;
		if (this.walk.reading.has(key)) return { value: void 0 };
		const constructor = this.project.method(cls, "__construct");
		for (const assignment of constructor ? field(constructor.node, "body")?.descendantsOfType("assignment_expression") ?? [] : []) {
			const left = field(assignment, "left");
			if (left?.type !== "member_access_expression" || variableName(field(left, "object")) !== "this" || field(left, "name")?.text !== name) continue;
			const quiet = new Frame(new Walk(this.walk.flow, this.walk.reading), constructor.cls.file, cls, MAX_DEPTH);
			quiet.params(constructor.node, false);
			const right = field(assignment, "right");
			this.walk.reading.add(key);
			try {
				return { value: quiet.visit(right) ?? quiet.textValue(right) };
			} finally {
				this.walk.reading.delete(key);
			}
		}
	}
	/** `$this->url()` or `self::url()` whose body has one `return`: the string it gives. */
	returnedText(node) {
		if (!(node.type === "member_call_expression" && variableName(field(node, "object")) === "this" || node.type === "scoped_call_expression" && /^(self|static)$/i.test(field(node, "scope")?.text ?? "")) || !this.self || this.depth >= MAX_DEPTH) return void 0;
		const found = this.project.method(this.self, field(node, "name")?.text ?? "");
		const returns = found && field(found.node, "body")?.descendantsOfType("return_statement");
		if (!found || returns?.length !== 1) return void 0;
		return new Frame(this.walk, found.cls.file, this.self, this.depth + 1).textValue(kids(returns[0])[0]);
	}
	/** A string the code builds, with the config key it comes from. */
	textValue(node) {
		if (!node) return void 0;
		const returned = this.returnedText(node);
		if (returned) return returned;
		const settings = this.walk.flow.settings;
		const text = settings.text(node, this.file, this.self, { variable: (n) => {
			const value = n.type === "variable_name" ? this.env.get(variableName(n)) : variableName(field(n, "object")) === "this" && this.self ? this.member(this.self, field(n, "name")?.text ?? "") : void 0;
			return value?.t === "text" ? value.text : void 0;
		} });
		let key = settings.serviceKey(node);
		if (!key) {
			const inner = node.type === "variable_name" || node.type === "member_access_expression" ? [node] : node.descendantsOfType(["variable_name", "member_access_expression"]);
			for (const n of inner) {
				const name = variableName(n);
				if (name === "this") continue;
				const value = name ? this.env.get(name) : variableName(field(n, "object")) === "this" && this.self ? this.member(this.self, field(n, "name")?.text ?? "") : void 0;
				if (value?.t === "text" && value.key) key = value.key;
			}
		}
		return text !== void 0 || key ? {
			t: "text",
			...text !== void 0 ? { text } : {},
			...key ? { key } : {}
		} : void 0;
	}
	request(url, node, base) {
		const value = this.textValue(url);
		const text = value?.t === "text" ? value.text : void 0;
		const full = text && !/^https?:/i.test(text) && base?.base ? `${base.base.replace(/\/+$/, "")}/${text.replace(/^\/+/, "")}` : text ?? base?.base;
		const host = hostOf(full);
		if (host) return this.add({
			kind: "http",
			service: host,
			site: this.site(node)
		});
		const key = (value?.t === "text" ? value.key : void 0) ?? base?.key;
		if (key) this.add({
			kind: "http",
			service: key,
			inferred: true,
			site: this.site(node)
		});
	}
	create(node) {
		for (const a of argsOf(node)) this.visit(a.value);
		const name = kids(node).find((c) => c.type === "name" || c.type === "qualified_name" || c.type === "relative_scope");
		if (!name) return void 0;
		if (name.type === "relative_scope") return this.self ? this.walk.valueOf(this.self) : void 0;
		const full = this.project.resolve(name.text, this.file);
		const cls = this.project.find(full, this.file.app);
		if (cls) return this.walk.valueOf(cls);
		if (/^GuzzleHttp\\Client$/.test(full)) {
			const uri = arrayOf(arg(node, 0)).find((e) => stringOf(e.key) === "base_uri")?.value;
			const value = this.textValue(uri);
			return {
				t: "http",
				...value?.t === "text" ? {
					base: value.text,
					key: value.key
				} : {}
			};
		}
		const service = namespaceService(full);
		if (service) this.add({
			kind: "http",
			service,
			site: this.site(node)
		});
	}
	/** The class of `new X` or a variable holding an object, for dispatch(), send() and notify(). */
	classes(node) {
		if (!node) return [];
		if (node.type === "array_creation_expression") return arrayOf(node).flatMap((e) => this.classes(e.value));
		let at = node;
		while (isCall(at)) {
			const chain = chainOf(at);
			if (chain.kind === "static") return chain.base.type === "name" || chain.base.type === "qualified_name" ? [this.classNamed(chain.base.text)].filter((c) => !!c) : [];
			if (chain.kind !== "value") return [];
			at = chain.base;
		}
		if (at.type === "parenthesized_expression") return this.classes(kids(at)[0]);
		if (at.type === "object_creation_expression") {
			const name = kids(at).find((c) => c.type === "name" || c.type === "qualified_name");
			return name ? [this.classNamed(name.text)].filter((c) => !!c) : [];
		}
		const value = this.env.get(variableName(at) ?? "");
		return value?.t === "object" ? [value.cls] : [];
	}
	sent(kind, node, at) {
		for (const cls of this.classes(node)) this.add({
			kind,
			cls,
			site: this.site(at)
		});
		if (kind !== "mail") return;
		const service = this.file.app && mailService(this.file.app.require);
		if (service) this.add({
			kind: "http",
			service,
			inferred: true,
			site: this.site(at)
		});
	}
	route(node, at) {
		const name = stringOf(node);
		if (name) this.add({
			kind: "route",
			name,
			site: this.site(at)
		});
	}
	page(kind, node, at) {
		const name = stringOf(node);
		if (name) this.add({
			kind,
			name,
			site: this.site(at)
		});
	}
	call(call) {
		const chain = chainOf(call);
		let value;
		let steps = chain.steps;
		if (chain.kind === "static") {
			this.args(steps[0].node);
			value = this.staticCall(chain.base, steps[0]);
			steps = steps.slice(1);
		} else if (chain.kind === "function") {
			this.args(steps[0].node);
			value = this.functionCall(steps[0]);
			steps = steps.slice(1);
		} else value = chain.base === call ? this.invoked(call) : this.visit(chain.base);
		let open = value?.t === "query" && !value.fetched ? {
			query: value,
			node: chain.steps[0].node
		} : void 0;
		for (const step of steps) {
			this.args(step.node, value);
			const next = this.memberCall(value, step);
			const method = lower(step.name);
			if (value?.t === "query" && (WRITES.has(method) || ONE.has(method) || MANY.has(method) || SCALAR.has(method))) open = void 0;
			if (next?.t === "query" && !next.fetched && next.table !== open?.query.table) {
				if (open) this.table("reads", open.query, open.node);
				open = {
					query: next,
					node: step.node
				};
			}
			value = next;
		}
		if (open) this.table("reads", open.query, open.node);
		return value;
	}
	args(call, on) {
		const method = lower(field(call, "name")?.text ?? "");
		const hint = on?.t === "query" && on.cls && EACH.has(method) ? {
			t: "model",
			cls: on.cls
		} : void 0;
		for (const a of argsOf(call)) if (hint && (a.value.type === "anonymous_function" || a.value.type === "arrow_function")) {
			this.params(a.value, false, hint);
			this.visit(field(a.value, "body"));
		} else this.visit(a.value);
	}
	/** `$action($x)`. */
	invoked(call) {
		const value = this.visit(field(call, "function"));
		for (const a of argsOf(call)) this.visit(a.value);
		return value?.t === "object" ? this.enter(value.cls, "__invoke") : void 0;
	}
	enter(cls, method) {
		const found = this.project.method(cls, method);
		return found ? this.walk.follow(found.cls, found.node, cls, this.depth + 1, false) : void 0;
	}
	functionCall(step) {
		const node = step.node;
		const first = arg(node, 0);
		switch (lower(step.name)) {
			case "dispatch":
			case "dispatch_sync":
			case "dispatch_now":
			case "event":
			case "broadcast":
				this.sent("dispatch", first, node);
				return;
			case "view":
				this.page("view", first, node);
				return;
			case "inertia":
				this.page("inertia", first, node);
				return;
			case "route":
			case "to_route":
				this.route(first, node);
				return;
			case "redirect": return { t: "redirect" };
			case "response": return { t: "response" };
			case "auth": return { t: "auth" };
			case "request": return first ? void 0 : { t: "request" };
			case "app":
			case "resolve": {
				const cls = this.project.classOf(first, this.file);
				return cls ? this.walk.valueOf(cls) : void 0;
			}
			case "tap":
			case "optional": return this.visit(first);
			case "curl_init":
				if (first) this.request(first, node);
				return;
			case "curl_setopt":
				if (arg(node, 1)?.text === "CURLOPT_URL") this.request(arg(node, 2), node);
				return;
			case "file_get_contents": {
				const value = this.textValue(first);
				if (value?.t === "text" && /^https?:/i.test(value.text ?? "")) this.request(first, node);
				return;
			}
			default: return;
		}
	}
	staticCall(scope, step) {
		const node = step.node;
		const method = lower(step.name);
		const first = arg(node, 0);
		if (scope.type === "relative_scope") {
			const cls = lower(scope.text) === "parent" ? this.self?.parent ? this.project.find(this.self.parent, this.file.app) : void 0 : this.self;
			return cls ? this.onClass(cls, step) : void 0;
		}
		if (scope.type !== "name" && scope.type !== "qualified_name") {
			const value = this.visit(scope);
			return value?.t === "object" || value?.t === "model" ? this.onClass(value.cls, step) : void 0;
		}
		const full = this.project.resolve(scope.text, this.file);
		const cls = this.project.find(full, this.file.app);
		if (cls) return this.onClass(cls, step);
		switch (/^(?:Illuminate\\Support\\Facades\\)?(\w+)$/.exec(full)?.[1] ?? (full === "Inertia\\Inertia" ? "Inertia" : /^(DB|Http|Mail|Notification|Bus|Queue|Event|Artisan|Auth|View|Redirect|URL|Inertia)$/.exec(scope.text)?.[1])) {
			case "DB": return this.memberCall({ t: "db" }, step);
			case "Http": return this.memberCall({ t: "http" }, step);
			case "Inertia":
				if (method === "render" || method === "modal") this.page("inertia", first, node);
				return;
			case "View":
				if (method === "make") this.page("view", first, node);
				return;
			case "Mail": return this.memberCall({ t: "mail" }, step);
			case "Notification":
				if (method === "send" || method === "sendnow") this.sent("notification", arg(node, 1), node);
				return;
			case "Bus":
			case "Queue":
			case "Event":
				for (const a of argsOf(node)) this.sent("dispatch", a.value, node);
				return;
			case "Artisan": {
				const signature = stringOf(first);
				if ((method === "call" || method === "queue") && signature) this.add({
					kind: "command",
					signature: signature.split(" ")[0],
					site: this.site(node)
				});
				return;
			}
			case "Auth": return method === "user" ? this.user() : { t: "auth" };
			case "Redirect": return this.memberCall({ t: "redirect" }, step);
			case "URL":
				if (method.endsWith("route")) this.route(first, node);
				return;
			default: {
				const service = namespaceService(full);
				if (service) this.add({
					kind: "http",
					service,
					site: this.site(node)
				});
				return;
			}
		}
	}
	/** `Ticket::where(..)`, `SendReceipt::dispatch(..)`, `Prices::total(..)`. */
	onClass(cls, step) {
		const method = lower(step.name);
		const node = step.node;
		if (DISPATCHES.has(method) && !this.project.method(cls, method)) {
			this.add({
				kind: "dispatch",
				cls,
				site: this.site(node)
			});
			return;
		}
		if (!this.models.is(cls)) return this.enter(cls, step.name);
		const query = this.queryOf(cls);
		if (this.project.method(cls, `scope${step.name}`)) return query;
		if (this.project.method(cls, step.name)) return this.enter(cls, step.name);
		if (method === "factory") return void 0;
		if (WRITES.has(method)) {
			this.table("writes", query, node);
			return ONE.has(method) ? {
				t: "model",
				cls
			} : void 0;
		}
		if (ONE.has(method) || SCALAR.has(method) || MANY.has(method)) {
			this.table("reads", query, node);
			return ONE.has(method) ? {
				t: "model",
				cls
			} : MANY.has(method) ? {
				...query,
				fetched: true
			} : void 0;
		}
		if (RELATION_READS.has(method)) this.relationReads(cls, node);
		return query;
	}
	relationReads(cls, node) {
		const names = argsOf(node).flatMap((a) => a.value.type === "array_creation_expression" ? arrayOf(a.value).flatMap((e) => stringsOf(e.key ?? e.value)) : stringsOf(a.value));
		for (const path of names) {
			let at = cls;
			for (const part of path.split(".")) {
				const relation = at && this.models.relations(at).get(lower(part.split(/[: ]/)[0]));
				if (!relation) break;
				this.table("reads", this.queryOf(relation.target), node);
				at = relation.target;
			}
		}
	}
	memberCall(on, step) {
		const method = lower(step.name);
		const node = step.node;
		const first = arg(node, 0);
		if (method === "notify" || method === "notifynow") {
			this.sent("notification", first, node);
			return;
		}
		switch (on?.t) {
			case "model": {
				const relation = this.models.relations(on.cls).get(method);
				if (relation) return {
					...this.queryOf(relation.target),
					...relation.pivot ? { pivot: relation.pivot } : {}
				};
				if (this.project.method(on.cls, step.name)) return this.enter(on.cls, step.name);
				if (WRITES.has(method)) this.table("writes", this.queryOf(on.cls), node);
				else if (RELATION_READS.has(method)) this.relationReads(on.cls, node);
				else if (method === "fresh" || method === "refresh") this.table("reads", this.queryOf(on.cls), node);
				return method === "load" || method === "loadmissing" || method === "fresh" || method === "refresh" ? on : void 0;
			}
			case "query":
				if (on.fetched && !WRITES.has(method)) {
					if (ONE.has(method)) return on.cls ? {
						t: "model",
						cls: on.cls
					} : void 0;
					if (RELATION_READS.has(method) && on.cls) this.relationReads(on.cls, node);
					return SCALAR.has(method) ? void 0 : on;
				}
				if (WRITES.has(method)) {
					if (PIVOT_WRITES.has(method) && on.pivot) this.table("writes", { table: on.pivot }, node);
					else this.table("writes", on, node);
					return ONE.has(method) && on.cls ? {
						t: "model",
						cls: on.cls
					} : void 0;
				}
				if (JOINS.has(method)) {
					const table = stringOf(first)?.split(" ")[0];
					if (table) this.table("reads", { table }, node);
					return on;
				}
				if (RELATION_READS.has(method) && on.cls) this.relationReads(on.cls, node);
				if (ONE.has(method) || MANY.has(method) || SCALAR.has(method)) {
					this.table("reads", on, node);
					if (SCALAR.has(method)) return {
						...on,
						fetched: true
					};
					return ONE.has(method) ? on.cls ? {
						t: "model",
						cls: on.cls
					} : void 0 : {
						...on,
						fetched: true
					};
				}
				return on;
			case "object": return this.enter(on.cls, step.name);
			case "db":
				if (method === "table") {
					const table = stringOf(first)?.split(" ")[0];
					return table ? {
						t: "query",
						table
					} : void 0;
				}
				return method === "connection" ? on : void 0;
			case "http":
				if (method === "baseurl") {
					const value = this.textValue(first);
					return {
						t: "http",
						...value?.t === "text" ? {
							base: value.text,
							key: value.key
						} : {}
					};
				}
				if (HTTP_VERBS.has(method)) {
					this.request(first, node, on);
					return;
				}
				if (method === "send" || method === "request") {
					this.request(arg(node, 1), node, on);
					return;
				}
				return on;
			case "mail":
				if (method === "send" || method === "queue" || method === "later" || method === "sendnow") {
					this.sent("mail", method === "later" ? arg(node, 1) : first, node);
					return;
				}
				return on;
			case "redirect":
				if (method === "route" || method === "signedroute") this.route(first, node);
				return on;
			case "response":
				if (method === "view") this.page("view", first, node);
				return on;
			case "request": return method === "user" ? this.user() : void 0;
			case "auth": return method === "user" ? this.user() : on;
			default: return;
		}
	}
};

// library-src/php/frontend.ts
const SENDERS = /(^|\.)(fetch|axios|post|put|patch|delete|submit|request)$/;
const usesZiggy = (ctx, app) => app.require.has("tightenco/ziggy") || ctx.packages.some((p) => p.dir === app.dir && p.deps.includes("ziggy-js"));
/** Every route('...') written in the app's scripts, in file order. */
function frontRoutes(ctx, app, ownedBy) {
	const prefix = app.dir ? `${app.dir}/` : "";
	const out = [];
	const inModel = new Set(ctx.sourceFiles);
	for (const rel of ctx.glob(`${prefix}resources/**/*.{ts,tsx,js,jsx,mjs,vue,svelte}`)) {
		if (!ownedBy(rel)) continue;
		const text = ctx.readText(rel);
		if (!text || !text.includes("route(")) continue;
		if (/\.(vue|svelte)$/.test(rel)) scanText(ctx, rel, text, out);
		else if (inModel.has(rel) || /\.[cm]?[jt]sx?$/.test(rel)) scanSyntax(ctx, rel, out);
	}
	return out;
}
function scanText(ctx, rel, text, out) {
	text.split("\n").forEach((line, index) => {
		for (const match of line.matchAll(/(?<![\w.$])route\(\s*(['"])([\w.:-]+)\1/g)) {
			const before = line.slice(0, match.index);
			out.push({
				rel,
				name: match[2],
				site: ctx.evidenceAtLine(rel, index + 1, match.index + 1),
				sends: /(fetch|axios[.\w]*|\.(post|put|patch|delete|submit))\s*\(\s*$/.test(before)
			});
		}
	});
}
function scanSyntax(ctx, rel, out) {
	const sf = ctx.ast(rel);
	if (!sf) return;
	const ts = ctx.ts;
	ctx.walk(sf, (node) => {
		if (!ts.isCallExpression(node) || ctx.calleeText(node) !== "route") return;
		const first = node.arguments[0];
		const name = first && ctx.staticString(sf, first);
		if (!name || name.includes("*") || name.includes("${")) return;
		let sends = false;
		for (let at = node.parent; at && !ts.isBlock(at) && !ts.isSourceFile(at); at = at.parent) {
			if (ts.isCallExpression(at) && SENDERS.test(ctx.calleeText(at))) sends = true;
			if (ts.isFunctionLike(at)) break;
		}
		out.push({
			rel,
			name,
			site: ctx.evidenceAt(sf, node),
			sends
		});
	});
}

// library-src/php/models.ts
const MODEL_BASES = new Set([
	"Illuminate\\Database\\Eloquent\\Model",
	"Illuminate\\Foundation\\Auth\\User",
	"Illuminate\\Database\\Eloquent\\Relations\\Pivot",
	"Illuminate\\Database\\Eloquent\\Relations\\MorphPivot",
	"MongoDB\\Laravel\\Eloquent\\Model",
	"Laravel\\Jetstream\\Team",
	"Laravel\\Jetstream\\Membership",
	"Laravel\\Jetstream\\TeamInvitation",
	"Laravel\\Sanctum\\PersonalAccessToken",
	"Laravel\\Cashier\\Subscription",
	"Spatie\\Permission\\Models\\Role",
	"Spatie\\Permission\\Models\\Permission",
	"Spatie\\MediaLibrary\\MediaCollections\\Models\\Media"
].map(lower));
/** Package models whose table is not their class name's. */
const BASE_TABLES = { "laravel\\jetstream\\membership": "team_user" };
const RELATIONS = /* @__PURE__ */ new Set([
	"hasone",
	"hasmany",
	"belongsto",
	"belongstomany",
	"morphone",
	"morphmany",
	"morphto",
	"morphtomany",
	"morphedbymany",
	"hasonethrough",
	"hasmanythrough"
]);
const IRREGULAR = {
	person: "people",
	man: "men",
	woman: "women",
	child: "children",
	tooth: "teeth",
	foot: "feet",
	mouse: "mice",
	goose: "geese",
	leaf: "leaves",
	life: "lives",
	half: "halves",
	knife: "knives",
	wife: "wives",
	shelf: "shelves",
	self: "selves",
	quiz: "quizzes",
	criterion: "criteria",
	index: "indices",
	matrix: "matrices",
	vertex: "vertices",
	analysis: "analyses",
	axis: "axes",
	basis: "bases",
	crisis: "crises",
	hero: "heroes",
	potato: "potatoes",
	tomato: "tomatoes",
	echo: "echoes"
};
const UNCOUNTABLE = /* @__PURE__ */ new Set([
	"audio",
	"chassis",
	"compensation",
	"data",
	"deer",
	"equipment",
	"evidence",
	"feedback",
	"firmware",
	"fish",
	"furniture",
	"gold",
	"hardware",
	"information",
	"jeans",
	"knowledge",
	"media",
	"metadata",
	"money",
	"moose",
	"news",
	"nutrition",
	"police",
	"rice",
	"series",
	"sheep",
	"software",
	"species",
	"staff",
	"traffic",
	"weather"
]);
function plural(word) {
	const w = lower(word);
	if (UNCOUNTABLE.has(w) || Object.values(IRREGULAR).includes(w)) return w;
	if (Object.hasOwn(IRREGULAR, w)) return IRREGULAR[w];
	if (w.endsWith("s") && !/(ss|status|alias|bus|campus|gas|iris|atlas|canvas|bonus|virus|lens)$/.test(w)) return w;
	if (/[^aeiou]y$/.test(w)) return `${w.slice(0, -1)}ies`;
	if (/(s|x|z|ch|sh)$/.test(w)) return `${w}es`;
	return `${w}s`;
}
function singular(word) {
	const w = lower(word);
	if (UNCOUNTABLE.has(w)) return w;
	const irregular = Object.keys(IRREGULAR).find((one) => IRREGULAR[one] === w);
	if (irregular) return irregular;
	if (/[^aeiou]ies$/.test(w)) return `${w.slice(0, -3)}y`;
	if (/(ss|us|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
	if (/(ss|us|is)$/.test(w)) return w;
	return w.endsWith("s") ? w.slice(0, -1) : w;
}
/** Str::snake. */
const snake = (name) => name.replace(/(.)(?=[A-Z])/g, "$1_").toLowerCase();
/** "OrderItem" -> "order_items". */
function tableFor(name) {
	const [, head = "", last = name] = /^(.*?)([A-Z]?[a-z0-9]+|[A-Z]+)$/.exec(name) ?? [];
	const many = plural(last);
	return snake(head + many.charAt(0).toUpperCase() + many.slice(1));
}
var Models = class {
	project;
	known = /* @__PURE__ */ new Map();
	relationCache = /* @__PURE__ */ new Map();
	constructor(project) {
		this.project = project;
	}
	is(cls) {
		let found = this.known.get(cls);
		if (found === void 0) {
			const lineage = this.project.lineage(cls);
			const top = lineage[lineage.length - 1].parent;
			found = cls.kind === "class" && !!top && (MODEL_BASES.has(lower(top)) || /\\Models\\/.test(cls.fqcn) && !this.project.isOwnName(top, cls.file.app));
			this.known.set(cls, found);
		}
		return found;
	}
	table(cls) {
		for (const at of this.project.lineage(cls)) {
			const value = stringOf(at.properties.get("table")?.value);
			if (value) return value;
		}
		const inherited = this.project.ancestors(cls).map((a) => BASE_TABLES[lower(a)]).find((t) => t !== void 0);
		if (inherited) return inherited;
		const name = shortName(cls.fqcn);
		return this.project.ancestors(cls).some((a) => /\\(Morph)?Pivot$/.test(a)) ? snake(name) : tableFor(name);
	}
	relations(cls) {
		let out = this.relationCache.get(cls);
		if (out) return out;
		this.relationCache.set(cls, out = /* @__PURE__ */ new Map());
		const traits = this.project.lineage(cls).flatMap((c) => [c, ...c.traits.flatMap((t) => this.project.find(t, c.file.app) ?? [])]);
		for (const at of traits) for (const [name, method] of at.methods) {
			if (out.has(name)) continue;
			const body = field(method, "body");
			if (!body) continue;
			for (const call of body.descendantsOfType("member_call_expression")) {
				const kind = lower(field(call, "name")?.text ?? "");
				if (!RELATIONS.has(kind) || variableName(field(call, "object")) !== "this") continue;
				const written = classRef(arg(call, 0, "related"));
				const target = written ? this.project.find(this.project.resolve(written, at.file), at.file.app) : void 0;
				if (!target) continue;
				const relation = { target };
				if (kind === "belongstomany") relation.pivot = this.pivotOf(cls, target, arg(call, 1, "table"), at);
				if (kind === "morphtomany" || kind === "morphedbymany") {
					const morph = stringOf(arg(call, 1, "name"));
					const table = stringOf(arg(call, 2, "table")) ?? (morph ? plural(morph) : void 0);
					if (table) relation.pivot = table;
				}
				out.set(name, relation);
				break;
			}
		}
		return out;
	}
	pivotOf(owner, target, given, at) {
		const named = stringOf(given);
		if (named) return named;
		const model = this.project.classOf(given, at.file);
		if (model) return this.table(model);
		return [snake(shortName(owner.fqcn)), snake(shortName(target.fqcn))].sort().join("_");
	}
	/** Every model of one app. */
	of(app) {
		return this.project.all(app).filter((c) => !c.abstract && this.is(c));
	}
};

// library-src/php/routes.ts
const EMPTY = {
	prefix: "",
	name: "",
	middleware: []
};
const VERBS = {
	get: ["GET"],
	post: ["POST"],
	put: ["PUT"],
	patch: ["PATCH"],
	delete: ["DELETE"],
	options: ["OPTIONS"],
	any: ["*"]
};
const RESOURCE_ACTIONS = [
	[
		"index",
		["GET"],
		"",
		false
	],
	[
		"create",
		["GET"],
		"create",
		false
	],
	[
		"store",
		["POST"],
		"",
		false
	],
	[
		"show",
		["GET"],
		"",
		true
	],
	[
		"edit",
		["GET"],
		"edit",
		true
	],
	[
		"update",
		["PUT", "PATCH"],
		"",
		true
	],
	[
		"destroy",
		["DELETE"],
		"",
		true
	]
];
const uriPath = (...parts) => `/${parts.map((p) => p.replace(/^\/+|\/+$/g, "")).filter(Boolean).join("/")}`;
var RouteReader = class {
	project;
	app;
	out = {
		routes: [],
		unsure: /* @__PURE__ */ new Set(),
		auth: false
	};
	loaded = /* @__PURE__ */ new Set();
	depth = 0;
	constructor(project, app) {
		this.project = project;
		this.app = app;
	}
	read() {
		this.fromBootstrap();
		this.fromProviders();
		const web = this.project.file(this.project.inApp(this.app, "routes/web.php"));
		const api = this.project.file(this.project.inApp(this.app, "routes/api.php"));
		if (web && !this.loaded.has(web.rel)) this.load(web, {
			...EMPTY,
			middleware: ["web"]
		});
		if (api && !this.loaded.has(api.rel)) this.load(api, {
			...EMPTY,
			prefix: "api",
			middleware: ["api"]
		});
		return this.out;
	}
	fromBootstrap() {
		const file = this.project.file(this.project.inApp(this.app, "bootstrap/app.php"));
		if (!file) return;
		for (const call of file.root.descendantsOfType("member_call_expression")) {
			if (field(call, "name")?.text !== "withRouting") continue;
			const files = (name) => {
				const value = arg(call, -1, name);
				return (value?.type === "array_creation_expression" ? arrayOf(value).map((e) => e.value) : value ? [value] : []).flatMap((n) => this.project.pathOf(n, file) ?? []);
			};
			const prefix = stringOf(arg(call, -1, "apiPrefix")) ?? "api";
			for (const rel of files("web")) this.loadPath(rel, {
				...EMPTY,
				middleware: ["web"]
			});
			for (const rel of files("api")) this.loadPath(rel, {
				...EMPTY,
				prefix,
				middleware: ["api"]
			});
			for (const name of ["then", "using"]) {
				const closure = arg(call, -1, name);
				if (closure && field(closure, "body")) this.statements(field(closure, "body"), file, EMPTY);
			}
		}
	}
	fromProviders() {
		for (const cls of this.project.all(this.app)) {
			if (!this.project.ancestors(cls).some((a) => a.endsWith("ServiceProvider"))) continue;
			for (const method of cls.methods.values()) {
				const body = field(method, "body");
				if (body) this.statements(body, cls.file, EMPTY);
			}
		}
	}
	loadPath(rel, group) {
		const file = this.project.file(rel);
		if (file) this.load(file, group);
		else if (rel) this.out.unsure.add(group.name);
	}
	load(file, group) {
		if (this.depth > 10) return;
		this.loaded.add(file.rel);
		this.depth++;
		this.statements(file.root, file, group);
		this.depth--;
	}
	statements(block, file, group) {
		if (block.type !== "compound_statement" && block.type !== "program") return this.expression(block, file, group);
		for (const statement of kids(block)) this.statement(statement, file, group);
	}
	statement(statement, file, group) {
		switch (statement.type) {
			case "expression_statement":
			case "return_statement": {
				const expression = kids(statement)[0];
				if (expression) this.expression(expression, file, group);
				return;
			}
			case "foreach_statement": return this.loop(statement, file, group);
			case "if_statement":
			case "else_clause":
			case "else_if_clause":
			case "compound_statement":
			case "try_statement":
			case "colon_block":
				for (const c of kids(statement)) if (c.type !== "parenthesized_expression") this.statement(c, file, group);
				return;
		}
	}
	/** `foreach (glob(__DIR__.'/api/*.php') as $file) { require $file; }`. */
	loop(statement, file, group) {
		const [source] = kids(statement);
		const body = field(statement, "body") ?? kids(statement)[kids(statement).length - 1];
		if (!source || !body) return;
		const isGlob = (n) => field(n, "function")?.text.replace(/^\\/, "") === "glob";
		const globs = [source, ...source.descendantsOfType("function_call_expression")].filter(isGlob);
		if (globs.length === 1) {
			const pattern = this.project.pathOf(arg(globs[0], 0), file);
			if (!pattern) return void this.out.unsure.add("");
			for (const rel of this.project.ctx.glob(pattern)) this.loadPath(rel, group);
			return;
		}
		if (/\bRoute::|\$router->|\b(require|include)(_once)?\b/.test(body.text)) this.out.unsure.add(group.name);
	}
	expression(expression, file, group) {
		if (/^(require|include)(_once)?_expression$/.test(expression.type)) {
			const target = kids(expression)[0];
			if (target && target.type !== "variable_name") this.loadPath(this.project.pathOf(target, file), group);
			return;
		}
		if (!isCall(expression)) return;
		const chain = chainOf(expression);
		if (chain.kind === "static") {
			const scope = this.project.resolve(chain.base.text, file);
			if (scope === "Route" || scope === "Illuminate\\Support\\Facades\\Route" || chain.base.text === "Route") return this.route(chain.steps, file, group);
			if (chain.base.text === "Auth" && chain.steps[0]?.name === "routes") this.out.auth = true;
			if (/(^|\\)Volt$/.test(scope) && chain.steps[0]?.name === "route") return this.route([{
				...chain.steps[0],
				name: "livewire"
			}, ...chain.steps.slice(1)], file, group);
			for (const step of chain.steps) {
				const name = lower(step.name) === "name" ? stringOf(arg(step.node, 0)) : void 0;
				if (name) this.out.unsure.add(group.name + name);
			}
			return;
		}
		if (chain.kind === "value") {
			if (variableName(chain.base) === "router") return this.route(chain.steps, file, group);
			for (const step of chain.steps) {
				if (step.name === "loadRoutesFrom") this.loadPath(this.project.pathOf(arg(step.node, 0), file), group);
				for (const a of argsOf(step.node)) if (a.value.type === "anonymous_function" || a.value.type === "arrow_function") this.statements(field(a.value, "body"), file, group);
			}
		}
	}
	route(steps, file, outer) {
		let group = outer;
		for (let i = 0; i < steps.length; i++) {
			const step = steps[i];
			const method = lower(step.name);
			const rest = steps.slice(i + 1);
			const first = arg(step.node, 0);
			if (Object.hasOwn(VERBS, method)) return this.verb(VERBS[method], arg(step.node, 0, "uri"), arg(step.node, 1, "action"), step, rest, file, group);
			switch (method) {
				case "group": {
					const [a, b] = argsOf(step.node).map((x) => x.value);
					const inner = a?.type === "array_creation_expression" && b ? this.attributes(group, a, file) : group;
					const body = b ?? a;
					if (!body) return;
					if (body.type === "anonymous_function" || body.type === "arrow_function") return this.statements(field(body, "body"), file, inner);
					return this.loadPath(this.project.pathOf(body, file), inner);
				}
				case "match": return this.verb(stringsOf(first).map((m) => m.toUpperCase()), arg(step.node, 1), arg(step.node, 2), step, rest, file, group);
				case "resource":
				case "apiresource": return this.resource(stringOf(first), arg(step.node, 1), method === "apiresource", step, rest, file, group);
				case "resources":
				case "apiresources":
					for (const entry of arrayOf(first)) this.resource(stringOf(entry.key), entry.value, method === "apiresources", step, rest, file, group);
					return;
				case "singleton":
				case "apisingleton": return this.singleton(stringOf(first), arg(step.node, 1), method === "apisingleton", step, rest, file, group);
				case "view": return this.verb(["GET"], first, void 0, step, rest, file, group, this.named("view", arg(step.node, 1)));
				case "inertia": return this.verb(["GET"], first, void 0, step, rest, file, group, this.named("inertia", arg(step.node, 1)));
				case "redirect":
				case "permanentredirect": return this.verb(["GET"], first, void 0, step, rest, file, group);
				case "livewire": return this.verb(["GET"], first, void 0, step, rest, file, group);
				case "fallback": return;
				case "prefix":
					group = {
						...group,
						prefix: uriPath(group.prefix, stringOf(first) ?? "*")
					};
					break;
				case "name":
				case "as":
					group = this.withName(group, first);
					break;
				case "middleware":
					group = {
						...group,
						middleware: [...group.middleware, ...this.middlewareOf(step.node, file)]
					};
					break;
				case "can":
					group = {
						...group,
						middleware: [...group.middleware, `can:${stringOf(first) ?? "*"}`]
					};
					break;
				case "controller": {
					const written = classRef(first);
					group = {
						...group,
						controller: written ? this.project.resolve(written, file) : stringOf(first)
					};
					break;
				}
				case "namespace":
					group = {
						...group,
						namespace: stringOf(first)
					};
					break;
				case "domain": group = {
					...group,
					domain: stringOf(first)
				};
			}
		}
		if (group.name !== outer.name) this.out.unsure.add(group.name);
	}
	withName(group, node) {
		const part = stringOf(node);
		if (part !== void 0) return {
			...group,
			name: group.name + part
		};
		this.out.unsure.add(group.name);
		return {
			...group,
			name: `${group.name}\u0000`
		};
	}
	middlewareOf(call, file) {
		return argsOf(call).flatMap((a) => {
			return (a.value.type === "array_creation_expression" ? arrayOf(a.value).map((e) => e.value) : [a.value]).flatMap((n) => {
				const written = classRef(n);
				return written ? [this.project.resolve(written, file)] : stringOf(n) ?? [];
			});
		});
	}
	/** The old array form: ['prefix' => .., 'middleware' => .., 'as' => .., 'namespace' => ..]. */
	attributes(group, array, file) {
		let out = group;
		for (const { key, value } of arrayOf(array)) switch (stringOf(key)) {
			case "prefix":
				out = {
					...out,
					prefix: uriPath(out.prefix, stringOf(value) ?? "*")
				};
				break;
			case "as":
				out = this.withName(out, value);
				break;
			case "middleware":
				out = {
					...out,
					middleware: [
						...out.middleware,
						...stringsOf(value),
						...arrayOf(value).flatMap((e) => classRef(e.value) ? [this.project.resolve(classRef(e.value), file)] : [])
					]
				};
				break;
			case "namespace":
				out = {
					...out,
					namespace: stringOf(value)
				};
				break;
			case "domain": out = {
				...out,
				domain: stringOf(value)
			};
		}
		return out;
	}
	named(type, node) {
		const name = stringOf(node);
		return name ? {
			type,
			name
		} : { type: "none" };
	}
	controllerName(written, file, group) {
		const cls = written.replace(/^\\/, "");
		if (this.project.find(cls, this.app)) return cls;
		const namespace = group.namespace ?? (cls.includes("\\") ? "" : "App\\Http\\Controllers");
		const full = namespace ? `${namespace}\\${cls}` : cls;
		return this.project.find(full, this.app) || !file.namespace ? full : this.project.resolve(written, file);
	}
	action(node, file, group) {
		if (!node) return { type: "none" };
		if (node.type === "anonymous_function" || node.type === "arrow_function") return {
			type: "closure",
			node,
			file
		};
		const written = classRef(node);
		if (written) return {
			type: "controller",
			cls: this.project.resolve(written, file),
			method: "__invoke"
		};
		if (node.type === "array_creation_expression") {
			const uses = arrayOf(node).find((e) => stringOf(e.key) === "uses");
			if (uses) return this.action(uses.value, file, group);
			const [target, method] = arrayOf(node).map((e) => e.value);
			const cls = classRef(target) ? this.project.resolve(classRef(target), file) : stringOf(target);
			const name = stringOf(method);
			return cls && name ? {
				type: "controller",
				cls,
				method: name
			} : { type: "none" };
		}
		const text = stringOf(node);
		if (!text) return { type: "none" };
		const [left = "", right] = text.split("@");
		if (right) return {
			type: "controller",
			cls: this.controllerName(left, file, group),
			method: right
		};
		if (group.controller) return {
			type: "controller",
			cls: group.controller,
			method: left
		};
		return {
			type: "controller",
			cls: this.controllerName(left, file, group),
			method: "__invoke"
		};
	}
	verb(methods, uri, action, step, rest, file, outer, made) {
		const text = stringOf(uri);
		let group = outer;
		let name;
		for (const next of rest) {
			const method = lower(next.name);
			const first = arg(next.node, 0);
			if (method === "name" || method === "as") {
				const part = stringOf(first);
				if (part === void 0) this.out.unsure.add(group.name);
				else name = (name ?? "") + part;
			} else if (method === "middleware") group = {
				...group,
				middleware: [...group.middleware, ...this.middlewareOf(next.node, file)]
			};
			else if (method === "can") group = {
				...group,
				middleware: [...group.middleware, `can:${stringOf(first) ?? "*"}`]
			};
			else if (method === "domain") group = {
				...group,
				domain: stringOf(first)
			};
		}
		const array = action?.type === "array_creation_expression" ? arrayOf(action) : [];
		const as = stringOf(array.find((e) => stringOf(e.key) === "as")?.value);
		name ??= as;
		const full = name === void 0 ? void 0 : outer.name + name;
		if (text === void 0 || methods.length === 0) {
			this.out.unsure.add(full ?? outer.name);
			return;
		}
		const route = {
			methods,
			path: uriPath(group.prefix, text),
			middleware: group.middleware,
			site: this.project.evidence(file, field(step.node, "name") ?? step.node),
			file,
			action: made ?? this.action(action, file, group)
		};
		if (full !== void 0 && !full.includes("\0")) route.name = full;
		if (group.domain) route.domain = group.domain;
		this.out.routes.push(route);
	}
	resource(name, controller, api, step, rest, file, group) {
		if (!name) return void this.out.unsure.add(group.name);
		const written = classRef(controller);
		const cls = written ? this.project.resolve(written, file) : stringOf(controller);
		if (!cls) return void this.out.unsure.add(group.name);
		let only;
		let except = [];
		let shallow = false;
		let middleware = group.middleware;
		const names = {};
		const params = {};
		let base = name;
		for (const next of rest) {
			const method = lower(next.name);
			const first = arg(next.node, 0);
			if (method === "only") only = argsOf(next.node).flatMap((a) => stringsOf(a.value));
			else if (method === "except") except = argsOf(next.node).flatMap((a) => stringsOf(a.value));
			else if (method === "shallow") shallow = true;
			else if (method === "middleware") middleware = [...middleware, ...this.middlewareOf(next.node, file)];
			else if (method === "parameters" || method === "names") {
				if (method === "names" && first?.type !== "array_creation_expression") base = stringOf(first) ?? base;
				for (const { key, value } of arrayOf(first)) {
					const k = stringOf(key);
					const v = stringOf(value);
					if (k && v) (method === "names" ? names : params)[k] = v;
				}
			} else if (method === "name" || method === "parameter") {
				const v = stringOf(arg(next.node, 1));
				const k = stringOf(first);
				if (k && v) (method === "name" ? names : params)[k] = v;
			}
		}
		const slash = name.lastIndexOf("/");
		const prefix = slash >= 0 ? name.slice(0, slash) : "";
		const parts = name.slice(slash + 1).split(".");
		const param = (segment) => `{${params[segment] ?? singular(segment).replace(/-/g, "_")}}`;
		const parents = parts.slice(0, -1).map((p) => `${p}/${param(p)}`);
		const last = parts[parts.length - 1];
		const nameBase = slash >= 0 && base === name ? parts.join(".") : base;
		for (const [action, methods, suffix, onMember] of RESOURCE_ACTIONS) {
			if (api && (action === "create" || action === "edit")) continue;
			if (only && !only.includes(action) || except.includes(action)) continue;
			const head = shallow && onMember ? [] : parents;
			this.out.routes.push({
				methods,
				path: uriPath(group.prefix, prefix, ...head, last, onMember ? param(last) : "", suffix),
				name: names[action] ?? `${group.name}${shallow && onMember ? last : nameBase}.${action}`,
				middleware,
				...group.domain ? { domain: group.domain } : {},
				site: this.project.evidence(file, field(step.node, "name") ?? step.node),
				file,
				action: {
					type: "controller",
					cls,
					method: action
				}
			});
		}
	}
	singleton(name, controller, api, step, rest, file, group) {
		const written = classRef(controller);
		if (!name || !written) return void this.out.unsure.add(group.name);
		const creatable = rest.some((s) => lower(s.name) === "creatable");
		const cls = this.project.resolve(written, file);
		const actions = [
			[
				"show",
				["GET"],
				""
			],
			[
				"update",
				["PUT", "PATCH"],
				""
			],
			...api ? [] : [[
				"edit",
				["GET"],
				"edit"
			]],
			...creatable ? [[
				"store",
				["POST"],
				""
			], [
				"destroy",
				["DELETE"],
				""
			]] : []
		];
		for (const [action, methods, suffix] of actions) this.out.routes.push({
			methods,
			path: uriPath(group.prefix, name, suffix),
			name: `${group.name}${name.replace(/\//g, ".")}.${action}`,
			middleware: group.middleware,
			site: this.project.evidence(file, field(step.node, "name") ?? step.node),
			file,
			action: {
				type: "controller",
				cls,
				method: action
			}
		});
	}
};
const readRoutes = (project, app) => new RouteReader(project, app).read();

// library-src/php/index.ts
const key = (app) => app?.dir ? `${app.dir}:` : "";
const isLaravel = (app) => [...app.require].some((name) => name === "laravel/framework" || name.startsWith("illuminate/"));
/** Route names that packages register, which no file of the project declares. */
const AUTH_NAMES = /^(login|logout|register|home|password\.|verification\.|two-factor\.|passkey\.|user-profile-information\.|user-password\.|profile\.show$|api-tokens\.|teams\.|current-team\.|team-invitations\.|team-members\.|terms\.show$|policy\.show$|other-browser-sessions\.|current-user(-photo)?\.|confirmed-(password|two-factor))/;
const AUTH_PACKAGES = [
	"laravel/fortify",
	"laravel/jetstream",
	"laravel/ui"
];
const FRAMEWORK_NAMES = /^(storage\.|sanctum\.|livewire\.|ignition\.)/;
/** Text that says a file may call something outside. */
const CALLS_OUT = /\bHttp\b|curl_init|curl_setopt|file_get_contents|GuzzleHttp|\b(Stripe|Resend|OpenAI|Anthropic|Twilio|Aws|Pusher|Postmark|Mailgun|SendGrid|Kreait|Yabacon)\b/;
var Scan = class {
	ctx;
	emit;
	project;
	flow;
	emitted = /* @__PURE__ */ new Set();
	/** Sites a handler already accounted for, so the sweep over the rest does not repeat them. */
	linked = /* @__PURE__ */ new Set();
	constructor(ctx, emit) {
		this.ctx = ctx;
		this.emit = emit;
		this.project = new Project(ctx);
		this.flow = {
			project: this.project,
			models: new Models(this.project),
			settings: new Settings(this.project)
		};
	}
	run() {
		for (const app of this.project.apps) {
			if (!app.hasPackageJson) this.emit.node({
				id: app.id,
				kind: "app",
				name: app.name,
				file: `${app.dir ? `${app.dir}/` : ""}composer.json`,
				line: 1
			});
			this.packages(app);
			if (!isLaravel(app)) continue;
			try {
				new LaravelApp(this, app).run();
			} catch (error) {
				this.ctx.log(`could not read the Laravel app in ${app.dir || "."}: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		this.sweep();
		this.settings();
	}
	get context() {
		return this.ctx;
	}
	get emitter() {
		return this.emit;
	}
	get reader() {
		return this.project;
	}
	get handlers() {
		return this.flow;
	}
	has(id) {
		return this.emitted.has(id);
	}
	once(id, make) {
		if (!this.emitted.has(id)) {
			this.emitted.add(id);
			make();
		}
		return id;
	}
	table(app, table, model) {
		const id = `php:object:${key(app)}${table}`;
		const found = model ?? (app ? this.flow.models.of(app).find((c) => this.flow.models.table(c) === table) : void 0);
		return this.once(id, () => {
			this.emit.node({
				id,
				kind: "object",
				name: table,
				...app ? { parent: app.id } : {},
				...found ? {
					file: found.file.rel,
					line: found.node.startPosition.row + 1,
					attrs: { model: shortName(found.fqcn) }
				} : {}
			});
		});
	}
	service(name) {
		const node = this.ctx.service(name);
		return this.once(node.id, () => void this.emit.node(node));
	}
	attributed(site) {
		this.linked.add(`${site.file}:${site.line}:${site.col}`);
	}
	packages(app) {
		const manifest = `${app.dir ? `${app.dir}/` : ""}composer.json`;
		const lines = (this.ctx.readText(manifest) ?? "").split("\n");
		for (const { package: name, service } of packageServices(app.require)) {
			const at = lines.findIndex((line) => line.toLowerCase().includes(`"${name}"`));
			this.emit.link({
				kind: "uses",
				from: app.id,
				to: this.service(service),
				evidence: [this.ctx.evidenceAtLine(manifest, Math.max(at, 0) + 1)]
			});
		}
	}
	/** What `run` finds in one place. A failure there drops only what it had not found yet. */
	walked(rel, run) {
		const walk = new Walk(this.flow);
		try {
			run(walk);
		} catch (error) {
			this.ctx.log(`could not read part of ${rel}: ${error instanceof Error ? error.message : String(error)}`);
		}
		return walk.effects;
	}
	/** Calls to outside that no route or job was followed to. */
	sweep() {
		for (const file of this.project.files) {
			if (isTestPath(file.rel) || !CALLS_OUT.test(file.root.text)) continue;
			for (const effect of this.walked(file.rel, (walk) => walk.script(file))) this.outside(effect);
		}
		for (const app of [...this.project.apps, void 0]) for (const cls of this.project.all(app)) {
			if (isTestPath(cls.file.rel) || !CALLS_OUT.test(cls.file.root.text)) continue;
			for (const name of [...cls.methods.keys()].sort(compare)) for (const effect of this.walked(cls.file.rel, (walk) => walk.method(cls, name, false))) this.outside(effect);
		}
	}
	outside(effect) {
		if (effect.kind !== "http" || this.linked.has(`${effect.site.file}:${effect.site.line}:${effect.site.col}`)) return;
		this.emit.linkFromSite({
			kind: "http",
			to: this.service(effect.service),
			site: effect.site,
			evidence: [effect.site],
			confidence: effect.inferred ? "inferred" : "declared"
		});
	}
	/** env('X'), getenv('X'), $_ENV['X'], Env::get('X'). */
	settings() {
		for (const file of this.project.files) {
			const read = (name, node, hasDefault) => {
				if (name && /^[A-Za-z_]\w*$/.test(name)) this.emit.envRead({
					name,
					site: this.project.evidence(file, node),
					...hasDefault ? { hasDefault } : {}
				});
			};
			for (const node of file.root.descendantsOfType([
				"function_call_expression",
				"scoped_call_expression",
				"subscript_expression"
			])) {
				if (node.type === "subscript_expression") {
					const [base, index] = node.namedChildren;
					if (variableName(base) === "_ENV" || variableName(base) === "_SERVER") {
						const name = stringOf(index);
						if (variableName(base) === "_ENV" || /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(name ?? "")) {
							if (!/^(HTTP_|REQUEST_|SERVER_|REMOTE_|SCRIPT_|DOCUMENT_|PATH_|QUERY_|PHP_|CONTENT_|GATEWAY_)/.test(name ?? "")) read(name, node, node.parent?.type === "binary_expression");
						}
					}
					continue;
				}
				const fn = node.type === "function_call_expression" ? field(node, "function")?.text.replace(/^\\/, "") : `${shortName(field(node, "scope")?.text ?? "")}::${field(node, "name")?.text}`;
				if (fn !== "env" && fn !== "getenv" && fn !== "Env::get") continue;
				const fallback = arg(node, 1);
				read(stringOf(arg(node, 0)), node, fn !== "getenv" && !!fallback && lower(fallback.text) !== "null");
			}
		}
	}
};
/** One Laravel app: its routes, pages, models, background work, schedule and front end. */
var LaravelApp = class {
	scan;
	app;
	routes;
	background;
	pages = /* @__PURE__ */ new Map();
	views = /* @__PURE__ */ new Map();
	/** Route name -> the endpoint it leads to. */
	named = /* @__PURE__ */ new Map();
	cache = /* @__PURE__ */ new Map();
	prefix;
	constructor(scan, app) {
		this.scan = scan;
		this.app = app;
		this.prefix = app.dir ? `${app.dir}/` : "";
		this.routes = readRoutes(scan.reader, app);
		this.background = readBackground(scan.reader, app);
		this.readFiles();
	}
	readFiles() {
		const ctx = this.scan.context;
		for (const rel of ctx.glob(`${this.prefix}resources/js/{Pages,pages}/**/*.{tsx,jsx,ts,js,vue,svelte}`)) {
			const name = rel.slice(this.prefix.length).replace(/^resources\/js\/[Pp]ages\//, "").replace(/\.\w+$/, "");
			if (!this.pages.has(name)) this.pages.set(name, rel);
		}
		for (const rel of ctx.glob(`${this.prefix}resources/views/**/*.php`)) {
			const name = rel.slice(this.prefix.length + 16).replace(/(\.blade)?\.php$/, "").replace(/\//g, ".");
			if (!this.views.has(name)) this.views.set(name, rel);
		}
	}
	run() {
		const models = this.scan.handlers.models;
		for (const model of models.of(this.app)) this.scan.table(this.app, models.table(model), model);
		this.endpoints();
		this.classes();
		this.closures();
		this.schedule();
		this.front();
	}
	endpoints() {
		const emit = this.scan.emitter;
		const routes = [...this.routes.routes].sort((a, b) => compare(a.path, b.path) || compare(a.methods.join(), b.methods.join()));
		for (const route of routes) if (route.name && !this.named.has(route.name)) this.named.set(route.name, {
			id: this.endpointId(shownMethods(route)[0], route.path),
			methods: route.methods
		});
		for (const route of routes) for (const method of shownMethods(route)) {
			const id = this.endpointId(method, route.path);
			emit.node({
				id,
				kind: "endpoint",
				name: `${method === "*" ? "ANY" : method} ${route.path}`,
				parent: this.app.id,
				file: route.site.file,
				line: route.site.line,
				attrs: this.attrs(method, route)
			});
			const verbs = method === "PUT" && route.methods.includes("PATCH") ? ["PUT", "PATCH"] : [method];
			for (const path of paths(route.path)) for (const verb of verbs) emit.endpoint({
				nodeId: id,
				method: verb,
				path
			});
			this.handler(id, route);
		}
	}
	endpointId(method, path) {
		return `php:endpoint:${key(this.app)}${method} ${path}`;
	}
	attrs(method, route) {
		const action = route.action;
		return {
			method,
			path: route.path,
			...route.name ? { route: route.name } : {},
			...route.middleware.length ? { middleware: [...new Set(route.middleware)].map((m) => m.includes("\\") ? shortName(m) : m) } : {},
			...route.domain ? { domain: route.domain } : {},
			...action.type === "controller" ? { handler: `${shortName(action.cls)}@${action.method}` } : {}
		};
	}
	handler(id, route) {
		const action = route.action;
		const project = this.scan.reader;
		if (action.type === "view" || action.type === "inertia") return this.page(id, action.type, action.name, route.site);
		if (action.type === "closure") return this.link(id, this.scan.walked(action.file.rel, (walk) => walk.closure(action.node, action.file, void 0, true)), true);
		if (action.type !== "controller") return;
		const cls = project.find(action.cls, this.app);
		if (!cls) {
			if (project.isOwnName(action.cls, this.app)) this.missing(id, route, action.cls, `${shortName(action.cls)} is not in the project`);
			return;
		}
		if (!project.method(cls, action.method)) {
			if (project.isComplete(cls)) this.missing(id, route, `${action.cls}@${action.method}`, `${shortName(action.cls)} has no method ${action.method}()`);
			return;
		}
		this.link(id, this.effects(cls, [action.method], true), true);
	}
	missing(id, route, target, why) {
		this.scan.emitter.issue({
			kind: "php/missing-handler",
			severity: "error",
			message: `${route.methods[0]} ${route.path}: ${why}`,
			target,
			file: route.site.file,
			line: route.site.line,
			col: route.site.col,
			text: route.site.text,
			node: id
		});
	}
	effects(cls, methods, entry) {
		const cacheKey = `${cls.fqcn}::${methods.join()}`;
		let found = this.cache.get(cacheKey);
		if (!found) {
			found = this.scan.walked(cls.file.rel, (walk) => {
				for (const method of methods) walk.method(cls, method, entry);
			});
			this.cache.set(cacheKey, found);
		}
		return found;
	}
	link(from, effects, pages) {
		const emit = this.scan.emitter;
		for (const effect of effects) {
			this.scan.attributed(effect.site);
			const evidence = [effect.site];
			switch (effect.kind) {
				case "reads":
				case "writes":
					emit.link({
						kind: effect.kind,
						from,
						to: this.scan.table(this.app, effect.table, effect.model),
						evidence
					});
					break;
				case "http":
					emit.link({
						kind: "http",
						from,
						to: this.scan.service(effect.service),
						evidence,
						confidence: effect.inferred ? "inferred" : "declared"
					});
					break;
				case "dispatch":
					this.dispatch(from, effect.cls, effect.site);
					break;
				case "mail":
				case "notification": {
					const to = this.worker(effect.cls, effect.kind);
					if (to !== from) emit.link({
						kind: "emits",
						from,
						to,
						evidence
					});
					break;
				}
				case "command": {
					const cls = this.background.commands.get(effect.signature);
					if (cls) emit.link({
						kind: "emits",
						from,
						to: this.worker(cls, "command"),
						evidence
					});
					break;
				}
				case "view":
				case "inertia":
					if (pages) this.page(from, effect.kind, effect.name, effect.site);
					break;
				case "route": this.checkName(effect.name, effect.site, from);
			}
		}
	}
	dispatch(from, cls, site) {
		const emit = this.scan.emitter;
		const listeners = this.background.listeners.get(lower(cls.fqcn));
		if (listeners) {
			for (const listener of listeners) {
				const to = this.worker(listener, "listener");
				if (to !== from) emit.link({
					kind: "emits",
					from,
					to,
					evidence: [site],
					attrs: { event: shortName(cls.fqcn) }
				});
			}
			return;
		}
		const project = this.scan.reader;
		const role = this.background.roles.get(cls);
		const runs = !!project.method(cls, "handle") || !!project.method(cls, "__invoke");
		const broadcast = project.ancestors(cls).some((a) => /ShouldBroadcast(Now)?$/.test(a));
		if (!role && !runs && !broadcast) return;
		const to = this.worker(cls, role ?? (runs ? "job" : "event"));
		if (to !== from) emit.link({
			kind: "emits",
			from,
			to,
			evidence: [site]
		});
	}
	workerId(cls) {
		return `php:function:${key(this.app)}${cls.fqcn}`;
	}
	/** The node of a job, listener, mail, notification or command; its own effects hang off it. */
	worker(cls, role) {
		const id = this.workerId(cls);
		return this.scan.once(id, () => {
			const actual = this.background.roles.get(cls) ?? role;
			const signature = actual === "command" ? [...this.background.commands].find(([, c]) => c === cls)?.[0] : void 0;
			this.scan.emitter.node({
				id,
				kind: "function",
				name: signature ?? shortName(cls.fqcn),
				parent: this.app.id,
				file: cls.file.rel,
				line: cls.node.startPosition.row + 1,
				attrs: {
					role: actual,
					class: cls.fqcn
				}
			});
			if (actual !== "event") this.link(id, this.effects(cls, entryMethods(cls, actual), false), false);
		});
	}
	classes() {
		const classes = [...this.background.roles].sort((a, b) => compare(a[0].fqcn, b[0].fqcn));
		for (const [cls, role] of classes) this.worker(cls, role);
	}
	closureId(name) {
		return `php:function:${key(this.app)}command:${name}`;
	}
	closures() {
		for (const command of closureCommands(this.scan.reader, this.app)) {
			const id = this.closureId(command.name);
			this.scan.emitter.node({
				id,
				kind: "function",
				name: command.name,
				parent: this.app.id,
				file: command.site.file,
				line: command.site.line,
				attrs: { role: "command" }
			});
			this.link(id, this.scan.walked(command.file.rel, (walk) => walk.closure(command.closure, command.file, void 0, true)), false);
		}
	}
	page(from, type, name, site) {
		if (name.includes("::")) return;
		const found = type === "inertia" ? this.pages.get(name) : this.views.get(name.replace(/\//g, "."));
		if (!found) {
			if (type === "inertia" ? !this.pages.size : !this.views.size) return;
			this.scan.emitter.issue({
				kind: "php/unknown-page",
				severity: "error",
				message: `No ${type === "inertia" ? "page" : "view"} file for "${name}"`,
				target: name,
				file: site.file,
				line: site.line,
				col: site.col,
				text: site.text,
				node: from
			});
			return;
		}
		const component = type === "inertia" ? name : `view:${name.replace(/\//g, ".")}`;
		const id = `php:screen:${key(this.app)}${component}`;
		this.scan.once(id, () => {
			this.scan.emitter.node({
				id,
				kind: "screen",
				name: type === "inertia" ? name : name.replace(/\//g, "."),
				parent: this.app.id,
				file: found,
				line: 1,
				...this.scan.context.sourceFiles.includes(found) ? { entity: `file:${found}` } : {}
			});
		});
		this.scan.emitter.link({
			kind: "renders",
			from,
			to: id,
			evidence: [site]
		});
	}
	schedule() {
		const emit = this.scan.emitter;
		const targets = /* @__PURE__ */ new Map();
		const counts = /* @__PURE__ */ new Map();
		const commands = closureCommands(this.scan.reader, this.app);
		for (const entry of readSchedule(this.scan.reader, this.app)) {
			const target = entry.target;
			let id;
			if (target.kind === "command") {
				const cls = this.background.commands.get(target.name);
				if (cls) id = this.worker(cls, "command");
				else if (commands.some((c) => c.name === target.name)) id = this.closureId(target.name);
			} else if (target.kind === "class") {
				const role = this.background.roles.get(target.cls);
				id = this.worker(target.cls, role ?? "job");
				if (!role && target.method) this.link(id, this.effects(target.cls, [target.method], false), false);
			} else {
				const n = (counts.get(entry.file.rel) ?? 0) + 1;
				counts.set(entry.file.rel, n);
				id = `php:function:${key(this.app)}schedule:${target.name ?? `${entry.file.rel}:${n}`}`;
				emit.node({
					id,
					kind: "function",
					name: target.name ?? `scheduled closure ${n}`,
					parent: this.app.id,
					file: entry.site.file,
					line: entry.site.line,
					attrs: { role: "closure" }
				});
				this.link(id, this.scan.walked(entry.file.rel, (walk) => walk.closure(target.node, entry.file, void 0, false)), false);
			}
			if (!id) continue;
			const found = targets.get(id) ?? {
				sites: [],
				crons: /* @__PURE__ */ new Set()
			};
			found.sites.push(entry.site);
			if (entry.cron) found.crons.add(entry.cron);
			targets.set(id, found);
		}
		if (!targets.size) return;
		const scheduler = `php:scheduler:${key(this.app) || "."}`;
		emit.node({
			id: scheduler,
			kind: "scheduler",
			name: "schedule",
			parent: this.app.id
		});
		for (const [to, { sites, crons }] of targets) {
			const all = [...crons].sort(compare);
			emit.link({
				kind: "triggers",
				from: scheduler,
				to,
				evidence: sites,
				...all.length ? { attrs: { schedule: all.length === 1 ? all[0] : all } } : {}
			});
		}
	}
	known(name) {
		if (this.named.has(name) || !this.routes.routes.length || name.includes("::") || name.includes("*") || FRAMEWORK_NAMES.test(name)) return true;
		for (const prefix of this.routes.unsure) if (name.startsWith(prefix.split("\0")[0])) return true;
		const first = name.split(".")[0];
		for (const required of this.app.require) if (required.slice(required.indexOf("/") + 1) === first) return true;
		return AUTH_NAMES.test(name) && (this.routes.auth || AUTH_PACKAGES.some((p) => this.app.require.has(p)));
	}
	checkName(name, site, from) {
		if (this.known(name)) return;
		this.scan.emitter.issue({
			kind: "php/unknown-route",
			severity: "warn",
			message: `No route is named "${name}"`,
			target: name,
			file: site.file,
			line: site.line,
			col: site.col,
			text: site.text,
			...from ? { node: from } : {}
		});
	}
	front() {
		const ctx = this.scan.context;
		if (!usesZiggy(ctx, this.app)) return;
		const emit = this.scan.emitter;
		const screens = new Map([...this.pages].map(([name, rel]) => [rel, `php:screen:${key(this.app)}${name}`]));
		const uses = frontRoutes(ctx, this.app, (rel) => this.scan.reader.appOf(rel) === this.app);
		for (const use of uses) {
			const route = this.named.get(use.name);
			if (!route) {
				this.checkName(use.name, use.site);
				continue;
			}
			const kind = use.sends || !route.methods.includes("GET") ? "http" : "navigates";
			const screen = screens.get(use.rel);
			if (screen && this.scan.has(screen) && !ctx.sourceFiles.includes(use.rel)) emit.link({
				kind,
				from: screen,
				to: route.id,
				evidence: [use.site]
			});
			else emit.linkFromSite({
				kind,
				to: route.id,
				site: use.site,
				evidence: [use.site]
			});
		}
	}
};
/** PUT and PATCH are one handler under two verbs, shown once. */
const shownMethods = (route) => route.methods.includes("PUT") && route.methods.includes("PATCH") ? route.methods.filter((m) => m !== "PATCH") : route.methods;
/** "/events/{event?}" is served with and without its last part; "{a:slug}" binds by another column. */
function paths(path) {
	const plain = path.replace(/\{(\w+):\w+(\??)\}/g, "{$1$2}");
	if (!plain.includes("?}")) return [plain];
	return [plain.replace(/\?\}/g, "}"), plain.replace(/\/\{\w+\?\}/g, "") || "/"];
}
const pack = {
	name: "php",
	detect(ctx) {
		if (typeof ctx.parse !== "function") return {
			applies: false,
			reason: "needs a lay that ships the PHP parser; update lay"
		};
		const manifest = ctx.glob("**/composer.json")[0];
		if (manifest) return {
			applies: true,
			reason: manifest
		};
		const first = ctx.glob("**/*.php")[0];
		return first ? {
			applies: true,
			reason: first
		} : {
			applies: false,
			reason: "no composer.json or .php file"
		};
	},
	extract(ctx, emit) {
		new Scan(ctx, emit).run();
	},
	finalize(ctx, emit) {
		for (const manifest of ctx.glob("**/composer.json")) {
			const dir = dirOf(manifest);
			const own = ctx.packages.find((p) => p.dir === dir);
			if (own) emit.node({
				id: `code:app:${dir || "."}`,
				kind: "app",
				name: own.name ?? (dir.split("/").pop() || ctx.rootName),
				file: manifest,
				line: 1
			});
		}
	}
};

export default {
  ...pack,
  name: "php",
  version: "1.0.0",
  description: "PHP and Laravel: routes, pages, models, jobs, schedules, outside services and settings",
  requires: ["parsers"]
};
