/**
 * `lay kit`: export, import, list, show, trust, untrust and remove kits of packs, and add the library's. Nothing here imports
 * pack code: only a scan does, and only for code that was allowed. With --json, stdout is exactly one
 * object (the desktop app reads it). Exit codes: 0 ok, 2 refused or could not run.
 */
import { existsSync, lstatSync, readFileSync, statSync, type Stats } from 'node:fs';
import * as path from 'node:path';
import { readArgs } from '../../args.js';
import { assertPlainFile, isSameOrInside, realPath } from '../../store/outdir.js';
import { loadConfigDetailed } from '../runtime/config.js';
import { discoverBuiltins, localPackFiles } from '../runtime/load.js';
import { toPosix } from '../runtime/util.js';
import type { DeclarativePack, LayConfig } from '../types.js';
import { KIT_USAGE } from '../usage.js';
import {
  KIT_FORMAT,
  type Kit,
  KitError,
  type KitErrorCode,
  type KitPack,
  type KitSettings,
  MAX_KIT_BYTES,
  type PackMeta,
  assertName,
  checkKit,
  checkSettings,
  packAbout,
  readCodeMeta,
  readDefinition,
  readImport,
  readInputFile,
  readPackFile,
  serializeKit,
  sha256,
} from './format.js';
import { writeFileAtomic } from '../persist.js';
import { libraryKit, libraryState, readLibrary } from './library.js';
import { type InstalledKit, installKit, kitExists, notInstalled, packsDir, readKit, readKits, readTrust, removeKit, setTrust } from './store.js';

export interface KitCliIO {
  stdout(text: string): void;
  stderr(text: string): void;
  cwd: string;
}

const OPTIONS = {
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  'dry-run': { type: 'boolean' },
  replace: { type: 'boolean' },
  sha256: { type: 'string' },
  from: { type: 'string' },
  config: { type: 'string' },
  settings: { type: 'boolean' },
  name: { type: 'string' },
  description: { type: 'string' },
  out: { type: 'string', short: 'o' },
} as const;

const parse = (args: string[]) => readArgs({ args, allowPositionals: true, strict: true, options: OPTIONS }, 'lay kit help');
type Values = ReturnType<typeof parse>['values'];

interface Command {
  /** Options it takes besides --json. */
  options: ReadonlyArray<keyof typeof OPTIONS>;
  /** What the positional arguments are; a command with `any` takes as many as there are. */
  takes: string;
  any?: boolean;
  run(args: string[], values: Values, io: KitCliIO): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// output
// ---------------------------------------------------------------------------------------------

/**
 * What a terminal shows as nothing, as a plain space or in another order: whole Unicode classes, so that
 * no invisible letter or tag character is left out of a list.
 */
const UNSEEN = /(?![\t\n ])[\p{Cc}\p{Cf}\p{Cs}\p{Zs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

function spelled(c: string): string {
  const code = c.codePointAt(0)!;
  const hex = code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, '0')}`;
  // JavaScript ends a line at these, so what follows must not look like more of a "//" comment
  return c === '\r' || c === '\u2028' || c === '\u2029' ? `${hex}\n` : hex;
}

/**
 * Text from a kit file, made safe for a terminal: those characters are spelled out, so that nothing can
 * hide or reorder a line of code somebody is about to allow.
 */
const printable = (text: string): string => text.replace(/\r\n/g, '\n').replace(UNSEEN, spelled);

const oneLine = (text: string): string => printable(text).replace(/[\n\t]+/g, ' ');

const send = (io: KitCliIO, value: object): void => io.stdout(JSON.stringify(value, null, 2) + '\n');

const forward = (file: string): string => file.replace(/\\/g, '/');

interface PackView {
  name: string;
  type: KitPack['type'];
  sha256?: string;
  trusted?: boolean;
  active?: boolean;
  source?: string;
  definition?: DeclarativePack;
}

interface KitView {
  name: string;
  version: string;
  description: string;
  packs: PackView[];
  settings: KitSettings;
}

const viewOf = (kit: Kit, packs: PackView[]): KitView => ({ name: kit.name, version: kit.version, description: kit.description, packs, settings: kit.settings });

/** A kit that is not installed (yet). `full`: with the code and the rules. */
function incomingView(kit: Kit, full: boolean): KitView {
  return viewOf(
    kit,
    kit.packs.map((p): PackView => {
      if (p.type === 'code') return { name: p.name, type: p.type, sha256: sha256(p.source), ...(full ? { source: p.source } : {}) };
      return { name: p.name, type: p.type, ...(full ? { definition: p.definition } : {}) };
    }),
  );
}

/** An installed kit, with what a scan would do with each pack. Adds to `problems`. */
function installedView(installed: InstalledKit, trusted: ReadonlyMap<string, string>, reserved: ReadonlySet<string>, full: boolean, problems: string[]): KitView {
  const { kit } = installed;
  return viewOf(
    kit,
    kit.packs.map((p): PackView => {
      const blocked = reserved.has(p.name);
      if (blocked) problems.push(`kit ${kit.name}: ${p.name} has the name of a builtin pack, so it is not loaded`);
      if (p.type === 'declarative') return { name: p.name, type: p.type, active: !blocked, ...(full ? { definition: p.definition } : {}) };
      const code = installed.code.get(p.name);
      if (!code) problems.push(`kit ${kit.name}: the code file of ${p.name} is missing or unreadable`);
      const allowed = code !== undefined && trusted.get(`${kit.name}/${p.name}`) === code.sha256;
      return {
        name: p.name,
        type: p.type,
        ...(code ? { sha256: code.sha256 } : {}),
        trusted: allowed,
        active: allowed && !blocked,
        ...(full && code ? { source: code.source } : {}),
      };
    }),
  );
}

function headLine(kit: KitView): string {
  return [kit.name, oneLine(kit.version), oneLine(kit.description)].filter(Boolean).join('  ');
}

function settingsLines(settings: KitSettings): string[] {
  const parts: string[] = [];
  if (settings.disable) parts.push(`turns off ${settings.disable.map(oneLine).join(', ')}`);
  if (settings.packOptions) parts.push(`sets options of ${Object.keys(settings.packOptions).map(oneLine).join(', ')}`);
  return parts.length ? [`settings: ${parts.join('; ')}`] : [];
}

/** Everything a person should read before importing or allowing. */
function contents(kit: KitView): string {
  const lines = [headLine(kit)];
  for (const p of kit.packs) {
    const state = p.type === 'declarative' ? 'rules only' : `code, sha256 ${p.sha256 ?? 'unknown'}${p.trusted === undefined ? '' : p.trusted ? ', allowed' : ', not allowed'}`;
    lines.push('', `--- ${p.name} (${state})`);
    if (p.source !== undefined) lines.push(printable(p.source).replace(/\n$/, ''));
    if (p.definition !== undefined) lines.push(printable(JSON.stringify(p.definition, null, 2)));
  }
  if (Object.keys(kit.settings).length) lines.push('', '--- settings', printable(JSON.stringify(kit.settings, null, 2)));
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------------------------
// shared
// ---------------------------------------------------------------------------------------------

const builtinNames = async (): Promise<string[]> => (await discoverBuiltins()).packs.map((e) => e.pack.name);

async function assertNotBuiltin(packs: readonly KitPack[]): Promise<void> {
  const builtin = new Set(await builtinNames());
  const taken = packs.find((p) => builtin.has(p.name));
  if (taken) throw new KitError('reserved-name', `"${taken.name}" is a builtin pack, so a kit may not bring its own pack of that name`);
}

/** "<kit>" or "<kit>/<pack>". */
function parseRef(ref: string): { kit: string; pack?: string } {
  const parts = ref.split('/');
  if (parts.length > 2) throw new KitError('usage', `name a kit, or one of its packs as <kit>/<pack> (got ${JSON.stringify(ref)})`);
  const [kit, pack] = parts;
  assertName(kit, 'kit');
  if (pack === undefined) return { kit };
  assertName(pack, 'pack');
  return { kit, pack };
}

function packRef(ref: string): { kit: string; pack: string; id: string } {
  const { kit, pack } = parseRef(ref);
  if (pack === undefined) throw new KitError('usage', `name the pack as <kit>/<pack> (got ${JSON.stringify(ref)})`);
  return { kit, pack, id: `${kit}/${pack}` };
}

function packIn(kit: Kit, name: string): KitPack {
  const found = kit.packs.find((p) => p.name === name);
  if (!found) throw new KitError('not-found', `kit ${kit.name} has no pack named ${name}`);
  return found;
}

// ---------------------------------------------------------------------------------------------
// list, show
// ---------------------------------------------------------------------------------------------

async function list(_args: string[], values: Values, io: KitCliIO): Promise<void> {
  const home = packsDir();
  const builtin = await builtinNames();
  const reserved = new Set(builtin);
  const { kits, problems } = readKits(home);
  const { trusted, problem } = readTrust(home);
  if (problem) problems.push(problem);
  const views = kits.map((k) => installedView(k, trusted, reserved, false, problems));
  if (values.json) return send(io, { ok: true, home: forward(home), builtin, kits: views, problems });
  const lines = views.length ? [`kits in ${forward(home)}`] : ['no kits installed (lay kit import <file>)'];
  for (const kit of views) {
    lines.push('', headLine(kit));
    const width = Math.max(...kit.packs.map((p) => p.name.length));
    for (const p of kit.packs) {
      const state = p.type === 'declarative' ? (p.active ? 'rules only, on' : 'rules only, off') : p.active ? 'code, allowed' : `code, switched off (lay kit show ${kit.name})`;
      lines.push(`  ${p.name.padEnd(width)}  ${state}`);
    }
    lines.push(...settingsLines(kit.settings).map((l) => `  ${l}`));
  }
  lines.push('', `builtin packs: ${builtin.join(', ')}`, ...problems.map((p) => `problem: ${oneLine(p)}`));
  io.stdout(lines.join('\n') + '\n');
}

async function show([ref]: string[], values: Values, io: KitCliIO): Promise<void> {
  assertName(ref, 'kit');
  const home = packsDir();
  const problems: string[] = [];
  const { trusted, problem } = readTrust(home);
  if (problem) problems.push(problem);
  const kit = installedView(readKit(home, ref), trusted, new Set(await builtinNames()), true, problems);
  if (values.json) return send(io, { ok: true, kit, problems });
  const allow = kit.packs.filter((p) => p.type === 'code' && !p.trusted && p.sha256).map((p) => `  lay kit trust ${kit.name}/${p.name} --sha256 ${p.sha256}`);
  io.stdout(contents(kit));
  if (allow.length) io.stdout(`\nAllowed code has full access to your machine. Once you have read it:\n${allow.join('\n')}\n`);
  for (const p of problems) io.stdout(`problem: ${oneLine(p)}\n`);
}

// ---------------------------------------------------------------------------------------------
// import
// ---------------------------------------------------------------------------------------------

async function importKit([file]: string[], values: Values, io: KitCliIO): Promise<void> {
  await install(readImport(path.resolve(io.cwd, file)), values, io);
}

async function install({ kit, text }: { kit: Kit; text: string }, values: Values, io: KitCliIO): Promise<void> {
  if (Buffer.byteLength(text) > MAX_KIT_BYTES) throw new KitError('invalid', 'as a kit this pack would be larger than 2 MiB');
  await assertNotBuiltin(kit.packs);
  const home = packsDir();
  const replaced = kitExists(home, kit.name);
  /** The code packs that stay off after this import: all of a new kit, the changed ones of a replaced one. */
  const needsTrust = (): string[] => {
    const { trusted } = readTrust(home);
    return kit.packs.filter((p) => p.type === 'code' && (!replaced || trusted.get(`${kit.name}/${p.name}`) !== sha256(p.source))).map((p) => `${kit.name}/${p.name}`);
  };
  if (values['dry-run']) {
    const view = incomingView(kit, true);
    if (values.json) return send(io, { ok: true, dryRun: true, replaced, kit: view, needsTrust: needsTrust() });
    io.stdout(contents(view));
    io.stdout(`\nnothing was imported (--dry-run)${replaced ? `; a kit named ${kit.name} is installed, so importing needs --replace` : ''}\n`);
    return;
  }
  if (replaced && !values.replace) throw new KitError('exists', `kit ${kit.name} is installed; --replace overwrites it`);
  await installKit(home, kit, text);
  const off = needsTrust();
  if (values.json) return send(io, { ok: true, dryRun: false, replaced, kit: incomingView(kit, false), needsTrust: off });
  io.stdout(`imported ${kit.name} (${kit.packs.map((p) => p.name).join(', ')})${replaced ? ', replacing the one before' : ''}\n`);
  for (const line of settingsLines(kit.settings)) io.stdout(`${line}\n`);
  if (off.length) io.stdout(`switched off until you allow it: ${off.join(', ')}\nread the code first: lay kit show ${kit.name}\n`);
}

// ---------------------------------------------------------------------------------------------
// library
// ---------------------------------------------------------------------------------------------

async function library(_args: string[], values: Values, io: KitCliIO): Promise<void> {
  const home = packsDir();
  const { kits, problems } = readLibrary();
  const installed = new Map(readKits(home).kits.map((k) => [k.kit.name, k]));
  const entries = kits.map((entry) => ({ ...incomingView(entry.kit, false), state: libraryState(entry, installed.get(entry.kit.name)) }));
  if (values.json) return send(io, { ok: true, kits: entries, problems });
  const lines = entries.length ? ['packs lay ships, ready to add (lay kit add <name>)'] : ['the library is empty'];
  for (const entry of entries) {
    const state = entry.state === 'not-added' ? 'not added' : entry.state === 'added' ? 'added' : `added, and the library's copy differs (lay kit add ${entry.name} --replace)`;
    lines.push('', `${headLine(entry)}`, `  ${state}`);
  }
  lines.push('', ...problems.map((p) => `problem: ${oneLine(p)}`));
  io.stdout(lines.join('\n').trimEnd() + '\n');
}

async function add([name]: string[], values: Values, io: KitCliIO): Promise<void> {
  assertName(name, 'kit');
  await install(libraryKit(name), values, io);
}

// ---------------------------------------------------------------------------------------------
// export
// ---------------------------------------------------------------------------------------------

interface Entry {
  pack: KitPack;
  meta: PackMeta;
}

interface Candidate {
  name?: string;
  entry?: Entry;
  error?: KitError;
}

/** The packs a project brings, read as text, in the order a scan would register them. */
function projectCandidates(root: string, config: LayConfig, warn: (line: string) => void): Candidate[] {
  const candidate = (read: () => Entry, nameAnyway: () => string | undefined): Candidate => {
    try {
      const entry = read();
      return { name: entry.pack.name, entry };
    } catch (err) {
      if (!(err instanceof KitError)) throw err;
      let name: string | undefined;
      try {
        name = nameAnyway();
      } catch {
        name = undefined;
      }
      return { ...(name !== undefined ? { name } : {}), error: err };
    }
  };
  const { files, missing } = localPackFiles(root, config);
  for (const file of missing) warn(`pack file not found: ${toPosix(path.relative(root, file))}`);
  const out = files.map((file) => {
    const label = toPosix(path.relative(root, file));
    return candidate(
      () => readPackFile(file, label),
      () => (/\.json$/i.test(file) ? (JSON.parse(readInputFile(file)) as { name?: string }).name : readCodeMeta(label, readInputFile(file)).name),
    );
  });
  (config.declarativePacks ?? []).forEach((raw, i) => {
    out.push(
      candidate(
        () => readDefinition(raw, `lay.config.json declarativePacks[${i}]`),
        () => raw.name,
      ),
    );
  });
  return out;
}

/** The named packs (all without names). A later pack replaces an earlier one of its name, as in a scan. */
function choose(candidates: Candidate[], names: string[]): Entry[] {
  if (names.length) {
    return Array.from(new Set(names), (name) => {
      const found = candidates.filter((c) => c.name === name).pop();
      if (found?.entry) return found.entry;
      if (found?.error) throw found.error;
      const unread = candidates.find((c) => c.name === undefined)?.error;
      throw new KitError('not-found', `this project has no pack named ${name}${unread ? ` (${unread.message})` : ''}`);
    });
  }
  const broken = candidates.find((c) => c.error);
  if (broken?.error) throw new KitError(broken.error.code, `${broken.error.message}. To leave it out, name the packs to export`);
  return Array.from(new Map(candidates.map((c) => [c.entry!.pack.name, c.entry!])).values());
}

interface Draft {
  kit: Kit;
  /** The project the kit was read from; nothing is written into it. */
  from?: string;
}

/** The kit's name may be left out only when the kit is one pack and nothing else. */
function kitName(given: string | undefined, packs: KitPack[], settings: KitSettings): string {
  const name = given ?? (packs.length === 1 && !Object.keys(settings).length ? packs[0].name : undefined);
  if (name === undefined) throw new KitError('usage', '--name <kit> is needed for more than one pack or with settings');
  return name;
}

function draftFromProject(names: string[], values: Values, io: KitCliIO): Draft {
  const from = path.resolve(io.cwd, values.from!);
  if (!existsSync(from) || !statSync(from).isDirectory()) throw new KitError('not-found', `not a directory: ${from}`);
  let loaded: ReturnType<typeof loadConfigDetailed>;
  try {
    loaded = loadConfigDetailed(from, values.config !== undefined ? path.resolve(io.cwd, values.config) : undefined);
  } catch (err) {
    throw new KitError('invalid', (err as Error).message);
  }
  const warn = (line: string) => io.stderr(`lay: warning: ${oneLine(line)}\n`);
  loaded.warnings.forEach(warn);
  const { config } = loaded;
  const chosen = choose(projectCandidates(from, config, warn), names);
  if (!chosen.length) throw new KitError('not-found', 'this project has no packs of its own to export');
  let settings: KitSettings = {};
  if (values.settings) {
    if (config.disable?.includes('map')) {
      throw new KitError('refused', 'this project turns the map pack off, which a kit may not do: export without the settings, or take "map" out of "disable"');
    }
    settings = checkSettings({ ...(config.disable ? { disable: config.disable } : {}), ...(config.packOptions ? { packOptions: config.packOptions } : {}) });
  }
  const packs = chosen.map((e) => e.pack);
  const only = packAbout(chosen.length === 1 ? chosen[0].meta : undefined);
  const kit: Kit = {
    name: kitName(values.name, packs, settings),
    version: only.version || '1.0.0',
    description: values.description ?? only.description,
    packs,
    settings,
  };
  return { kit, from };
}

/** An installed pack as it is on disk now. */
function installedPack(installed: InstalledKit, pack: KitPack): KitPack {
  if (pack.type !== 'code') return pack;
  const code = installed.code.get(pack.name);
  if (!code) throw new KitError('not-found', `the code file of ${installed.kit.name}/${pack.name} is missing or unreadable`);
  return { name: pack.name, type: 'code', source: code.source };
}

function draftFromInstalled(refs: string[], values: Values): Draft {
  if (!refs.length) throw new KitError('usage', 'name an installed <kit> or <kit>/<pack>, or a project with --from <dir>');
  if (values.settings || values.config !== undefined) throw new KitError('usage', '--settings and --config go with --from <dir>');
  const home = packsDir();
  const parsed = refs.map(parseRef);
  const picked = parsed.flatMap(({ kit, pack }) => {
    const installed = readKit(home, kit);
    return (pack === undefined ? installed.kit.packs : [packIn(installed.kit, pack)]).map((p) => ({ installed, pack: installedPack(installed, p) }));
  });
  // one whole kit goes out as it came in, settings included
  const whole = parsed.length === 1 && parsed[0].pack === undefined ? picked[0].installed.kit : undefined;
  const packs = picked.map((p) => p.pack);
  const settings = whole?.settings ?? {};
  const kit: Kit = {
    name: values.name ?? whole?.name ?? kitName(undefined, packs, settings),
    version: whole?.version || '1.0.0',
    description: values.description ?? whole?.description ?? '',
    packs,
    settings,
  };
  return { kit };
}

/** --out: outside the project the kit was made from, no link, and nothing but a kit file is overwritten. */
function assertExportTarget(file: string, from: string | undefined): void {
  let stat: Stats | undefined;
  try {
    stat = lstatSync(file);
  } catch {
    stat = undefined;
  }
  if (stat?.isSymbolicLink()) throw new KitError('refused', `${file} is a link, and lay does not write through links`);
  if (from !== undefined && isSameOrInside(realPath(file), realPath(from))) {
    throw new KitError('refused', `${file} is inside the project the kit is made from, and lay never writes into it; choose a file outside it`);
  }
  if (!existsSync(path.dirname(file))) throw new KitError('not-found', `the folder ${path.dirname(file)} does not exist`);
  if (!stat) return;
  if (!stat.isFile()) throw new KitError('refused', `${file} is a folder`);
  assertPlainFile(file);
  let format: unknown;
  try {
    if (stat.size <= MAX_KIT_BYTES) format = (JSON.parse(readFileSync(file, 'utf8')) as { format?: unknown }).format;
  } catch {
    format = undefined;
  }
  if (format !== KIT_FORMAT) throw new KitError('refused', `${file} exists and is not a kit file, so lay does not overwrite it`);
}

async function exportKit(refs: string[], values: Values, io: KitCliIO): Promise<void> {
  const { kit, from } = values.from !== undefined ? draftFromProject(refs, values, io) : draftFromInstalled(refs, values);
  const text = serializeKit(kit);
  if (Buffer.byteLength(text) > MAX_KIT_BYTES) throw new KitError('invalid', 'the kit would be larger than 2 MiB');
  // what goes out has to pass what coming in does
  checkKit(JSON.parse(text));
  await assertNotBuiltin(kit.packs);
  const names = { name: kit.name, packs: kit.packs.map((p) => p.name), code: kit.packs.filter((p) => p.type === 'code').map((p) => p.name) };
  if (values.out === undefined) return values.json ? send(io, { ok: true, ...names, kit: JSON.parse(text) as object }) : io.stdout(text);
  const file = path.resolve(io.cwd, values.out);
  assertExportTarget(file, from);
  await writeFileAtomic(file, text);
  if (values.json) return send(io, { ok: true, file: forward(file), ...names });
  io.stdout(`wrote ${forward(file)} (${kit.packs.map((p) => p.name).join(', ')})\n`);
  io.stdout('read it before you share it: it holds your pack files as they are\n');
}

// ---------------------------------------------------------------------------------------------
// trust, untrust, remove
// ---------------------------------------------------------------------------------------------

async function trust([ref]: string[], values: Values, io: KitCliIO): Promise<void> {
  const { kit, pack, id } = packRef(ref);
  const hash = values.sha256?.toLowerCase();
  if (hash === undefined || !/^[0-9a-f]{64}$/.test(hash)) {
    throw new KitError('usage', `--sha256 <hex> is needed, the whole hash of the code you read: lay kit show ${kit} prints it`);
  }
  const home = packsDir();
  const installed = readKit(home, kit);
  const entry = packIn(installed.kit, pack);
  if (entry.type !== 'code') throw new KitError('refused', `${id} is rules only: it has no code to allow`);
  const code = installed.code.get(pack);
  if (!code) throw new KitError('not-found', `the code file of ${id} is missing or unreadable`);
  if (code.sha256 !== hash) {
    throw new KitError('hash-mismatch', `the code of ${id} does not have that hash, so it stays switched off; read it again with: lay kit show ${kit}`);
  }
  await setTrust(home, id, hash);
  if (values.json) return send(io, { ok: true, kit, pack, sha256: hash, trusted: true });
  io.stdout(`${id} is allowed to run, with full access to your machine, until its code changes (lay kit untrust ${id} stops it)\n`);
}

async function untrust([ref]: string[], values: Values, io: KitCliIO): Promise<void> {
  const { kit, pack, id } = packRef(ref);
  const home = packsDir();
  if (!kitExists(home, kit)) throw notInstalled(kit);
  // a pack that is allowed can always be switched off, also when the kit no longer has it
  if (!readTrust(home).trusted.has(id)) packIn(readKit(home, kit).kit, pack);
  await setTrust(home, id, undefined);
  if (values.json) return send(io, { ok: true, kit, pack, trusted: false });
  io.stdout(`${id} is switched off\n`);
}

async function remove([name]: string[], values: Values, io: KitCliIO): Promise<void> {
  assertName(name, 'kit');
  await removeKit(packsDir(), name);
  if (values.json) return send(io, { ok: true, kit: name, removed: true });
  io.stdout(`removed ${name}\n`);
}

// ---------------------------------------------------------------------------------------------

const COMMANDS: Record<string, Command> = {
  list: { options: [], takes: '', run: list },
  show: { options: [], takes: '<kit>', run: show },
  import: { options: ['dry-run', 'replace'], takes: '<file>', run: importKit },
  library: { options: [], takes: '', run: library },
  add: { options: ['dry-run', 'replace'], takes: '<name>', run: add },
  export: { options: ['from', 'config', 'settings', 'name', 'description', 'out'], takes: '[<pack>...]', any: true, run: exportKit },
  trust: { options: ['sha256'], takes: '<kit>/<pack>', run: trust },
  untrust: { options: [], takes: '<kit>/<pack>', run: untrust },
  remove: { options: [], takes: '<kit>', run: remove },
};

async function run(argv: string[], io: KitCliIO): Promise<void> {
  const { values, positionals } = parse(argv);
  const [name, ...args] = positionals;
  if (values.help || name === undefined || name === 'help') return io.stdout(KIT_USAGE);
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) throw new KitError('usage', `unknown command: kit ${name} (run "lay kit help")`);
  const extra = (Object.keys(values) as Array<keyof typeof OPTIONS>).find((o) => o !== 'json' && !command.options.includes(o));
  if (extra !== undefined) throw new KitError('usage', `lay kit ${name} does not take --${extra}`);
  if (!command.any && args.length !== (command.takes ? 1 : 0)) throw new KitError('usage', `usage: lay kit ${name} ${command.takes}`.trimEnd());
  await command.run(args, values, io);
}

function refusal(err: unknown): { code: KitErrorCode; message: string } {
  if (err instanceof KitError) return { code: err.code, message: err.message };
  const message = err instanceof Error ? err.message.split(/\r?\n/)[0] || err.name : String(err);
  const code = (err as { cause?: { code?: unknown } } | null)?.cause?.code;
  return { code: typeof code === 'string' && code.startsWith('ERR_PARSE_ARGS') ? 'usage' : 'refused', message };
}

/** argv excludes the command word "kit". Never throws. */
export async function runKitCommand(argv: string[], io: KitCliIO): Promise<number> {
  try {
    await run(argv, io);
    return 0;
  } catch (err) {
    const error = refusal(err);
    if (argv.includes('--json')) send(io, { ok: false, error });
    else io.stderr(`lay: ${oneLine(error.message)}\n`);
    if (process.env.LAY_DEBUG && err instanceof Error && err.stack) io.stderr(err.stack + '\n');
    return 2;
  }
}
