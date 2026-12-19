/**
 * The kit file (`<name>.laykit.json`): 1 or more packs plus optional settings, as one JSON document.
 * Everything here reads text only. Pack code is parsed, never run: a code pack's name, version and
 * description come from the literal object it exports.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import * as path from 'node:path';
import ts from 'typescript';
import { validateDeclarativePack } from '../declarative.js';
import { isRecord, parseJsonLenient } from '../runtime/util.js';
import { VERSION } from '../../version.js';
import type { DeclarativePack } from '../types.js';

export const KIT_FORMAT = 'lay-kit-1';
export const MAX_KIT_BYTES = 2 * 1024 * 1024;
export const MAX_PACKS = 50;
export const MAX_RULES = 500;
export const MAX_REGEX = 200;
const MAX_VERSION = 100;
const MAX_DESCRIPTION = 2000;
const MAX_DEPTH = 32;

/** What a pack may ask of lay with `requires`; grows as the pack API does. */
const LAY_FEATURES: readonly string[] = ['parsers'];

export type KitErrorCode = 'usage' | 'not-found' | 'exists' | 'invalid' | 'reserved-name' | 'not-portable' | 'hash-mismatch' | 'refused';

/** A refusal. The message is shown to the person as it is. */
export class KitError extends Error {
  override name = 'KitError';
  constructor(
    readonly code: KitErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface KitSettings {
  disable?: string[];
  packOptions?: Record<string, Record<string, unknown>>;
}

export type KitPack = { name: string; type: 'declarative'; definition: DeclarativePack } | { name: string; type: 'code'; source: string };

export interface Kit {
  name: string;
  version: string;
  description: string;
  packs: KitPack[];
  settings: KitSettings;
}

export interface PackMeta {
  name: string;
  version?: string;
  description?: string;
  /** Features of lay the pack cannot do without. */
  requires?: string[];
}

const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DEVICE_NAME = /^(con|nul|prn|aux|com\d|lpt\d)$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');

/** Kit and pack names become file and folder names. */
export function assertName(name: unknown, what: 'kit' | 'pack'): asserts name is string {
  if (typeof name !== 'string' || !NAME.test(name)) {
    const shown = JSON.stringify(typeof name === 'string' ? name.slice(0, 80) : (name ?? null));
    throw new KitError('invalid', `${shown} is not a ${what} name: use lower case letters, digits and "-", at most 64, starting with a letter or digit`);
  }
  if (DEVICE_NAME.test(name)) throw new KitError('reserved-name', `"${name}" is a device name on Windows, so it cannot be a ${what} name`);
}

/** The text of a kit or pack file: a plain UTF-8 file of at most 2 MiB. */
export function readInputFile(file: string): string {
  const label = path.basename(file);
  let size: number;
  try {
    const stat = statSync(file);
    if (!stat.isFile()) throw new KitError('not-found', `${label} is not a file`);
    size = stat.size;
  } catch (err) {
    if (err instanceof KitError) throw err;
    throw new KitError('not-found', `file not found: ${file}`);
  }
  if (size > MAX_KIT_BYTES) throw new KitError('invalid', `${label} is larger than 2 MiB`);
  const bytes = readFileSync(file);
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    throw new KitError('invalid', `${label} is UTF-16 text, which is what ">" writes in Windows PowerShell. Save it as UTF-8, or export with --out`);
  }
  try {
    // the decoder drops a UTF-8 byte order mark
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new KitError('invalid', `${label} is not UTF-8 text`);
  }
}

function parseJson(text: string, what: string): unknown {
  try {
    return parseJsonLenient(text);
  } catch (err) {
    throw new KitError('invalid', `${what} is not valid JSON (${(err as Error).message.slice(0, 200)})`);
  }
}

// ---------------------------------------------------------------------------------------------
// nesting
// ---------------------------------------------------------------------------------------------

/** A definition is a few levels deep; one far deeper would only break whatever prints or writes it. */
const tooDeep = (value: unknown, depth = 0): boolean =>
  !!value && typeof value === 'object' && (depth > MAX_DEPTH || Object.values(value).some((inner) => tooDeep(inner, depth + 1)));

// ---------------------------------------------------------------------------------------------
// declarative packs
// ---------------------------------------------------------------------------------------------

const REGEX_PATTERN = /^\/.+\/[dimsuvy]*$/s;

function patternsOf(definition: DeclarativePack): unknown[] {
  const detect = (definition.detect ?? {}) as Record<string, unknown>;
  const rules = (definition.rules ?? []).flatMap((r) => [r.call, r.jsx, r.import, r.files, r.chainArg?.call]);
  return [detect.dependency, detect.file, ...rules].flat();
}

export function checkDefinition(name: string, definition: unknown): DeclarativePack {
  const bad = (why: string): never => {
    throw new KitError('invalid', `pack ${name}: ${why}`);
  };
  if (!isRecord(definition)) return bad('"definition" must be an object');
  if (tooDeep(definition)) return bad('the definition is nested too deeply');
  let result: ReturnType<typeof validateDeclarativePack>;
  try {
    result = validateDeclarativePack(definition);
  } catch {
    return bad('the definition cannot be read');
  }
  if (!result.pack) return bad(result.errors.slice(0, 3).join('; '));
  if (definition.name !== name) return bad('the definition has another "name" than its entry in the kit');
  if (result.pack.rules.length > MAX_RULES) return bad(`more than ${MAX_RULES} rules`);
  if (patternsOf(result.pack).some((p) => typeof p === 'string' && p.length > MAX_REGEX && REGEX_PATTERN.test(p))) {
    return bad(`a regex is longer than ${MAX_REGEX} characters`);
  }
  return definition as unknown as DeclarativePack;
}

// ---------------------------------------------------------------------------------------------
// code packs
// ---------------------------------------------------------------------------------------------

function parseCode(label: string, source: string): ts.SourceFile {
  const sf = ts.createSourceFile('pack.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if ((sf as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics?.length) throw new KitError('invalid', `${label}: the code does not parse`);
  return sf;
}

/** Name, version and description from `export default { name: '...', ... }`, without running anything. */
export function readCodeMeta(label: string, source: string): PackMeta {
  const sf = parseCode(label, source);
  let exported: ts.Expression | undefined;
  for (const statement of sf.statements) {
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) exported = statement.expression;
  }
  while (exported && ts.isParenthesizedExpression(exported)) exported = exported.expression;
  const found: Partial<PackMeta> = {};
  if (exported && ts.isObjectLiteralExpression(exported)) {
    for (const property of exported.properties) {
      const key = property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : undefined;
      if (key === 'requires' && ts.isPropertyAssignment(property) && ts.isArrayLiteralExpression(property.initializer)) {
        found.requires = property.initializer.elements.filter(ts.isStringLiteralLike).map((e) => e.text);
        continue;
      }
      if (key !== 'name' && key !== 'version' && key !== 'description') continue;
      if (ts.isPropertyAssignment(property) && ts.isStringLiteralLike(property.initializer)) found[key] = property.initializer.text;
      else delete found[key];
    }
  }
  if (!found.name) {
    throw new KitError('not-portable', `${label}: a kit needs the pack written as export default { name: '...', ... } with a literal name`);
  }
  return found as PackMeta;
}

/** Module names a file imports or requires by a literal. */
function importsOf(sf: ts.SourceFile): string[] {
  const out: string[] = [];
  const add = (node: ts.Node | undefined) => {
    if (node && ts.isStringLiteralLike(node)) out.push(node.text);
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier);
    else if (ts.isCallExpression(node)) {
      const dynamic = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      if (dynamic || (ts.isIdentifier(node.expression) && node.expression.text === 'require')) add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/**
 * One file that needs nothing but Node, so that it loads on another machine. A portability check and
 * not a sandbox: an import of a computed name is not seen, and allowed code can do anything.
 */
export function assertPortable(label: string, source: string): void {
  const foreign = Array.from(new Set(importsOf(parseCode(label, source)).filter((spec) => !isBuiltin(spec))));
  if (foreign.length) {
    throw new KitError('not-portable', `${label}: imports ${foreign.slice(0, 3).join(', ')}; a code pack in a kit is one file that imports Node's own modules only`);
  }
}

export function checkCode(label: string, source: string): PackMeta {
  const meta = readCodeMeta(label, source);
  const missing = (meta.requires ?? []).filter((feature) => !LAY_FEATURES.includes(feature));
  if (missing.length) {
    const what = missing.map((feature) => feature.slice(0, 40)).slice(0, 3).join(', ');
    throw new KitError('invalid', `${label}: needs a newer lay, one with ${what}; this is lay ${VERSION}, so update lay and try again`);
  }
  assertPortable(label, source);
  return meta;
}

// ---------------------------------------------------------------------------------------------
// settings
// ---------------------------------------------------------------------------------------------

function assertSafeKeys(value: unknown, depth = 0): void {
  if (!value || typeof value !== 'object') return;
  if (depth > MAX_DEPTH) throw new KitError('invalid', 'settings are nested too deeply');
  for (const [key, inner] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) throw new KitError('invalid', `settings may not use the key "${key}"`);
    assertSafeKeys(inner, depth + 1);
  }
}

/** "disable" and "packOptions" only; empty ones are left out. */
export function checkSettings(raw: unknown): KitSettings {
  if (raw === undefined) return {};
  const bad = (why: string): never => {
    throw new KitError('invalid', why);
  };
  if (!isRecord(raw)) return bad('"settings" must be an object');
  const other = Object.keys(raw).find((k) => k !== 'disable' && k !== 'packOptions');
  if (other !== undefined) return bad(`a kit's settings may hold only "disable" and "packOptions", not ${JSON.stringify(other.slice(0, 80))}`);
  const settings: KitSettings = {};
  const { disable, packOptions } = raw;
  if (disable !== undefined) {
    if (!Array.isArray(disable) || !disable.every((d) => typeof d === 'string' && d !== '')) return bad('"settings.disable" must be a list of pack names');
    // without the map pack "lay test" has nothing to check with, so nobody else gets to turn it off
    if (disable.includes('map')) return bad('a kit may not disable the map pack');
    if (disable.length) settings.disable = disable as string[];
  }
  if (packOptions !== undefined) {
    if (!isRecord(packOptions) || !Object.values(packOptions).every(isRecord)) return bad('"settings.packOptions" must be an object of objects');
    assertSafeKeys(packOptions);
    if (Object.keys(packOptions).length) settings.packOptions = packOptions as Record<string, Record<string, unknown>>;
  }
  return settings;
}

// ---------------------------------------------------------------------------------------------
// the kit
// ---------------------------------------------------------------------------------------------

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], what: string): void {
  const other = Object.keys(value).find((k) => !allowed.includes(k));
  if (other !== undefined) throw new KitError('invalid', `${what} has the unknown key ${JSON.stringify(other.slice(0, 80))}`);
}

function text(value: unknown, key: string, max: number): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > max) throw new KitError('invalid', `"${key}" must be a string of at most ${max} characters`);
  return value;
}

function checkPack(raw: unknown, index: number): KitPack {
  if (!isRecord(raw)) throw new KitError('invalid', `packs[${index}] must be an object`);
  const { name, type } = raw;
  assertName(name, 'pack');
  if (type === 'declarative') {
    onlyKeys(raw, ['name', 'type', 'definition'], `pack ${name}`);
    return { name, type, definition: checkDefinition(name, raw.definition) };
  }
  if (type === 'code') {
    onlyKeys(raw, ['name', 'type', 'source'], `pack ${name}`);
    const source = raw.source;
    if (typeof source !== 'string' || source === '') throw new KitError('invalid', `pack ${name}: "source" must be the code as a string`);
    const meta = checkCode(`pack ${name}`, source);
    if (meta.name !== name) throw new KitError('invalid', `pack ${name}: the code names itself "${meta.name.slice(0, 80)}"`);
    return { name, type, source };
  }
  throw new KitError('invalid', `pack ${name}: "type" must be "declarative" or "code"`);
}

/** A kit document, checked in full. */
export function checkKit(raw: unknown): Kit {
  if (!isRecord(raw)) throw new KitError('invalid', 'a kit is a JSON object');
  if (raw.format !== KIT_FORMAT) {
    throw new KitError('invalid', `not a kit this version of lay reads: "format" must be "${KIT_FORMAT}"`);
  }
  onlyKeys(raw, ['format', 'name', 'version', 'description', 'packs', 'settings'], 'the kit');
  const { name, packs } = raw;
  assertName(name, 'kit');
  if (!Array.isArray(packs) || packs.length === 0 || packs.length > MAX_PACKS) throw new KitError('invalid', `a kit holds 1 to ${MAX_PACKS} packs`);
  const checked = packs.map(checkPack);
  const seen = new Set<string>();
  for (const pack of checked) {
    if (seen.has(pack.name)) throw new KitError('invalid', `the kit has two packs named ${pack.name}`);
    seen.add(pack.name);
  }
  return {
    name,
    version: text(raw.version, 'version', MAX_VERSION),
    description: text(raw.description, 'description', MAX_DESCRIPTION),
    packs: checked,
    settings: checkSettings(raw.settings),
  };
}

export const parseKit = (source: string): Kit => checkKit(parseJson(source, 'the kit'));

export function serializeKit(kit: Kit): string {
  const { name, version, description, packs, settings } = kit;
  return JSON.stringify({ format: KIT_FORMAT, name, version, description, packs, ...(Object.keys(settings).length ? { settings } : {}) }, null, 2) + '\n';
}

/** A pack's version and description as a kit takes them: a project's JSON pack may hold anything there. */
export function packAbout(meta: PackMeta | undefined): { version: string; description: string } {
  const clip = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
  return { version: clip(meta?.version, MAX_VERSION), description: clip(meta?.description, MAX_DESCRIPTION) };
}

/** A declarative or code pack on its own, as a kit of one. */
function wrap(pack: KitPack, meta: PackMeta): Kit {
  return { name: pack.name, ...packAbout(meta), packs: [pack], settings: {} };
}

/** A pack file as a kit entry: .json is a declarative pack, .mjs and .js are code. */
export function readPackFile(file: string, label = path.basename(file)): { pack: KitPack; meta: PackMeta } {
  if (/\.(mjs|js)$/i.test(file)) {
    const source = readInputFile(file);
    const meta = checkCode(label, source);
    assertName(meta.name, 'pack');
    return { pack: { name: meta.name, type: 'code', source }, meta };
  }
  if (/\.json$/i.test(file)) return readDefinition(parseJson(readInputFile(file), label), label);
  throw new KitError('not-portable', `${label}: a kit takes .mjs, .js or .json packs only`);
}

/** A declarative pack definition as a kit entry. */
export function readDefinition(raw: unknown, label: string): { pack: KitPack; meta: PackMeta } {
  if (!isRecord(raw) || typeof raw.name !== 'string') throw new KitError('invalid', `${label}: a declarative pack is an object with a "name"`);
  const { name } = raw;
  assertName(name, 'pack');
  const definition = checkDefinition(name, raw);
  return { pack: { name, type: 'declarative', definition }, meta: { name, version: definition.version, description: definition.description } };
}

/** What `lay kit import` takes: a kit, or a single pack file (.json, .mjs, .js). `text` is what gets stored. */
export function readImport(file: string): { kit: Kit; text: string } {
  if (/\.json$/i.test(file)) {
    const source = readInputFile(file);
    const raw = parseJson(source, path.basename(file));
    if (isRecord(raw) && raw.format !== undefined) return { kit: checkKit(raw), text: source };
    if (isRecord(raw) && (Array.isArray(raw.packs) || (raw.rules === undefined && raw.nodes === undefined))) {
      throw new KitError('invalid', `${path.basename(file)} is not a kit ("format": "${KIT_FORMAT}") or a declarative pack ("name" and "rules")`);
    }
  } else if (!/\.(mjs|js)$/i.test(file)) {
    throw new KitError('invalid', 'import takes a .laykit.json kit, or one .json, .mjs or .js pack file');
  }
  const { pack, meta } = readPackFile(file);
  const kit = wrap(pack, meta);
  return { kit, text: serializeKit(kit) };
}
