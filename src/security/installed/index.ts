/**
 * What a project has installed, from its lockfiles alone: nothing is run, and nothing but lockfiles,
 * package.json, composer.json, lay.config.json and the registry lines of four settings files is read. What
 * lay cannot check is in the result as well: a missing line there would look like "nothing found".
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createScope } from '../../analyze/scope.js';
import { compareStrings } from '../../model/types.js';
import { gitRepoAround, isHomeWorkTree } from '../../store/outdir.js';
import { CONFIG_FILE, loadConfigDetailed } from '../../system/runtime/config.js';
import { type IgnoreRules, MAX_WALK_FILES, createIgnore, isRecord, parseJsonLenient, walkFiles } from '../../system/runtime/util.js';
import type { LayConfig } from '../../system/types.js';
import { whyNotSendable } from '../gate.js';
import type { Ecosystem, Installed, InstalledPackage, NotChecked } from '../types.js';
import { readBunLock } from './bun.js';
import { readComposerLock } from './composer.js';
import { type LockReader, type LockResult, LockError, isArchive, pairs } from './graph.js';
import { readNpmLock } from './npm-lock.js';
import { readPnpmLock } from './pnpm.js';
import { type Registries, type RegistryFile, otherRegistryOf, registriesOf } from './registries.js';
import { plainName, ruleOf } from './rule.js';
import { readYarnLock } from './yarn.js';

interface Kind {
  ecosystem: Ecosystem;
  /** As "packageManager" in package.json names it. */
  manager: string;
  /** Without one lay knows the file and cannot read it. */
  read?: LockReader;
  /** The file that counts instead when both are there. */
  before?: string;
}

const LOCKFILES = new Map<string, Kind>([
  ['npm-shrinkwrap.json', { ecosystem: 'npm', manager: 'npm', read: readNpmLock }],
  ['package-lock.json', { ecosystem: 'npm', manager: 'npm', read: readNpmLock, before: 'npm-shrinkwrap.json' }],
  ['pnpm-lock.yaml', { ecosystem: 'npm', manager: 'pnpm', read: readPnpmLock }],
  ['yarn.lock', { ecosystem: 'npm', manager: 'yarn', read: readYarnLock }],
  ['bun.lock', { ecosystem: 'npm', manager: 'bun', read: readBunLock }],
  ['bun.lockb', { ecosystem: 'npm', manager: 'bun', before: 'bun.lock' }],
  ['composer.lock', { ecosystem: 'php', manager: 'composer', read: readComposerLock }],
]);

const MANIFESTS = new Map<string, Ecosystem>([
  ['package.json', 'npm'],
  ['composer.json', 'php'],
]);

const OTHER_LANGUAGES = new Map([
  ['Cargo.lock', 'Rust'],
  ['go.sum', 'Go'],
  ['poetry.lock', 'Python'],
  ['uv.lock', 'Python'],
  ['Pipfile.lock', 'Python'],
  ['Gemfile.lock', 'Ruby'],
  ['packages.lock.json', '.NET'],
  ['mix.lock', 'Elixir'],
  ['pubspec.lock', 'Dart'],
  ['Podfile.lock', 'CocoaPods'],
  ['Package.resolved', 'Swift'],
  ['gradle.lockfile', 'Gradle'],
  ['deno.lock', 'Deno'],
]);

const REGISTRY_FILES = new Map<string, RegistryFile>([
  ['.npmrc', 'npmrc'],
  ['.yarnrc', 'yarnrc-1'],
  ['.yarnrc.yml', 'yarnrc'],
  ['pnpm-workspace.yaml', 'pnpm-workspace'],
]);

/** Folders lay never scans because their files are usually made by a build. A project can still live in one. */
const GENERATED = new Set(['dist', 'build', 'out', 'worktrees', '.worktrees']);

const MAX_BYTES = 64 * 1024 * 1024;
/** What Composer calls a requirement and no package: PHP itself, its extensions, Composer. */
const PLATFORM = /^(?:php(?:-.*)?|hhvm|ext-.*|lib-.*|composer(?:-.*)?)$/i;

const folderOf = (file: string): string => file.slice(0, Math.max(0, file.lastIndexOf('/')));
const join = (folder: string, name: string): string => (folder === '' ? name : `${folder}/${name}`);
/** "apps/web", "apps", "". */
const upFrom = (folder: string): string[] => (folder === '' ? [''] : [folder, ...upFrom(folderOf(folder))]);

/** undefined: not a file, too large, or not to be read. */
function readFile(file: string): string | undefined {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_BYTES) return undefined;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

type Manifest = Record<string, unknown>;

/** Whether a package.json or composer.json asks for any package. */
function asksForPackages(manifest: Manifest, ecosystem: Ecosystem): boolean {
  const lists = ecosystem === 'npm' ? [manifest.dependencies, manifest.devDependencies, manifest.optionalDependencies] : [manifest.require, manifest['require-dev']];
  return lists.some((list) => pairs(list).some(([name]) => ecosystem === 'npm' || !PLATFORM.test(name)));
}

/** The packages that have to be in the lockfile: not what may be absent, and not the person's own folders. */
function mustHold(manifest: Manifest, ecosystem: Ecosystem, withDev: boolean): string[] {
  if (ecosystem === 'php') {
    return [...pairs(manifest.require), ...(withDev ? pairs(manifest['require-dev']) : [])].flatMap(([name]) => (PLATFORM.test(name) ? [] : [name.toLowerCase()]));
  }
  const optional = new Set(pairs(manifest.optionalDependencies).map(([name]) => name));
  const isOwn = (range: unknown): boolean => typeof range === 'string' && /^(?:link|portal|workspace|file):/i.test(range) && !isArchive(range);
  return [...pairs(manifest.dependencies), ...(withDev ? pairs(manifest.devDependencies) : [])].flatMap(([name, range]) => (optional.has(name) || isOwn(range) ? [] : [name]));
}

/** The folders from the scanned one up to its repository, without the scanned one. Empty without a repository. */
function foldersAbove(root: string): string[] {
  const repo = gitRepoAround(root);
  // a home folder kept in git is not the project's repository
  if (repo === undefined || isHomeWorkTree(repo) || path.relative(repo, root) === '') return [];
  const out: string[] = [];
  for (let folder = path.dirname(root); ; folder = path.dirname(folder)) {
    out.push(folder);
    if (path.relative(repo, folder) === '' || path.dirname(folder) === folder) return out;
  }
}

export interface Found {
  installed: Installed;
  /** Set when a lay.config.json cannot be read: it may name packages that must stay here, so nothing may be sent. */
  broken?: string;
  /** Every entry of "neverSend" that counts here, sorted. */
  neverSend: string[];
  /** Those that match no installed package, sorted. */
  unused: string[];
  /** Absolute paths of the files all of this comes from, and of those that would count if they were there. */
  files: string[];
}

const nameOf = (file: string): string => file.slice(file.lastIndexOf('/') + 1);

/** Another checkout of a repository or submodule, made by "git worktree": not a part of this project. A submodule itself is one. */
function isOtherCheckout(folder: string): boolean {
  const text = readFile(path.join(folder, '.git')) ?? '';
  if (!text.startsWith('gitdir:')) return false;
  const address = text.slice('gitdir:'.length).trim();
  // only what is written from here is looked up: any other address can lead to another computer
  const git = /^\.\.?[\\/]/.test(address) ? path.join(folder, address) : undefined;
  if (git !== undefined && fs.existsSync(path.join(git, 'HEAD'))) return fs.existsSync(path.join(git, 'commondir'));
  const parts = address.split(/[\\/]/);
  const [above, kind] = parts.slice(-3);
  // ".git/modules/worktrees/x" is the submodule in the folder "worktrees/x"
  return kind === 'worktrees' && !(above === 'modules' && parts.some((part) => part.endsWith('.git')));
}

interface Files {
  /** Of the project. */
  own: string[];
  /** Lockfiles, manifests and lay.config.json in folders for generated files. */
  generated: string[];
  /** Folders with more files than lay looks through. */
  tooMany: string[];
  /** Folders that cannot be listed. */
  unreadable: string[];
  /** Links to folders outside the project that have packages. */
  linked: string[];
}

/** Whether a link leads out of the project to a folder that says which packages it needs. One inside it is read where it is. */
function leadsToPackages(top: string, link: string): boolean {
  try {
    const target = fs.realpathSync(path.join(top, link));
    const way = path.relative(fs.realpathSync(top), target);
    const outside = path.isAbsolute(way) || way.split(path.sep)[0] === '..';
    return outside && [...LOCKFILES.keys(), ...MANIFESTS.keys()].some((name) => fs.existsSync(path.join(target, name)));
  } catch {
    return false;
  }
}

function filesOf(top: string): Files {
  // the settings' own list is not used for finding: what it leaves out has to be said
  const rules = createIgnore(undefined, top);
  const isGenerated = (folder: string): boolean => GENERATED.has(nameOf(folder));
  const starts: string[] = [];
  const tooMany: string[] = [];
  const unreadable: string[] = [];
  const linked: string[] = [];
  const outside: IgnoreRules = {
    file: rules.file,
    dir: (folder) => {
      const skip = rules.dir(folder);
      if (skip && isGenerated(folder) && !isOtherCheckout(path.join(top, folder))) starts.push(folder);
      return skip;
    },
  };
  // judged by the last part: the parts above it are generated folders already
  const inside: IgnoreRules = { file: () => false, dir: (folder) => (!isGenerated(folder) && createIgnore(undefined).dir(nameOf(folder))) || isOtherCheckout(path.join(top, folder)) };
  const skipped = (isInstalled: (folder: string) => boolean) => (folder: string, why: 'link' | 'unreadable'): void => {
    if (why === 'link') {
      if (!isInstalled(folder) && leadsToPackages(top, folder)) linked.push(folder);
    } else if (folder !== '') unreadable.push(folder);
    else if (fs.existsSync(top)) unreadable.push('.');
  };
  const own = walkFiles(top, outside, () => tooMany.push('.'), '', skipped((folder) => rules.dir(folder) && !isGenerated(folder)));
  const generated = starts.flatMap((start) => walkFiles(top, inside, () => tooMany.push(start), start, skipped(inside.dir))).filter((file) => LOCKFILES.has(nameOf(file)) || MANIFESTS.has(nameOf(file)) || nameOf(file) === CONFIG_FILE);
  return { own, generated, tooMany, unreadable, linked };
}

/** Every lockfile lay would look at in this folder, those for generated files included. */
export function lockfilesIn(root: string): string[] {
  const { own, generated } = filesOf(path.resolve(root));
  return [...own, ...generated].filter((file) => LOCKFILES.has(nameOf(file)));
}

function readManifest(file: string): Manifest | undefined {
  try {
    const value = parseJsonLenient((readFile(file) ?? '').replace(/^\ufeff/, ''));
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

const COUNTING = [...LOCKFILES.keys(), ...MANIFESTS.keys(), ...REGISTRY_FILES.keys(), CONFIG_FILE];

const locksOf = (ecosystem: Ecosystem): string[] => [...LOCKFILES].flatMap(([name, kind]) => (kind.ecosystem === ecosystem ? [name] : []));
/** What can count in a folder of the project with a manifest or a lockfile of this kind. */
const BESIDE: Record<Ecosystem, string[]> = {
  npm: ['package.json', ...locksOf('npm'), ...REGISTRY_FILES.keys(), CONFIG_FILE],
  php: ['composer.json', ...locksOf('php'), CONFIG_FILE],
};

/** Whether a change to this file can change what `readInstalled` finds. */
export const isCounting = (file: string): boolean => COUNTING.includes(nameOf(file)) || OTHER_LANGUAGES.has(nameOf(file));

/** Reads the lockfiles below `root`. Never throws: what cannot be read is in `notChecked`. */
export function readInstalled(root: string, config: LayConfig): Found {
  const top = path.resolve(root);
  const notChecked: NotChecked[] = [];
  const files = filesOf(top);
  for (const what of files.tooMany) notChecked.push({ what, reason: 'too-many-files', detail: String(MAX_WALK_FILES) });
  const ignored = createIgnore(config.exclude, top);
  const scope = createScope(config.include);
  const inScope = (folder: string): boolean => !ignored.dir(folder) && (!scope || scope.dir(folder));

  for (const [reason, folders] of [['unreadable', files.unreadable], ['linked-folder', files.linked]] as const) {
    for (const what of folders) notChecked.push({ what, reason: inScope(what) || what.split('/').some((part) => GENERATED.has(part)) ? reason : 'left-out' });
  }

  const locks = new Map<Ecosystem, Map<string, string[]>>([['npm', new Map()], ['php', new Map()]]);
  const manifests = new Map<Ecosystem, Map<string, Manifest | undefined>>([['npm', new Map()], ['php', new Map()]]);
  for (const file of files.own) {
    const name = nameOf(file);
    const folder = folderOf(file);
    const kind = LOCKFILES.get(name);
    const language = OTHER_LANGUAGES.get(name);
    const ecosystem = MANIFESTS.get(name);
    if (kind) {
      const list = locks.get(kind.ecosystem)!;
      list.set(folder, [...(list.get(folder) ?? []), name]);
    } else if (language !== undefined) {
      notChecked.push({ what: file, file, ...(inScope(folder) ? { reason: 'other-language', detail: language } : { reason: 'left-out' }) });
    } else if (ecosystem) manifests.get(ecosystem)!.set(folder, readManifest(path.join(top, file)));
  }
  // a project can live in such a folder, and a package it needs is not "development only"
  const generated = new Map<string, Manifest>();
  for (const file of files.generated) {
    if (LOCKFILES.has(nameOf(file))) notChecked.push({ what: file, file, reason: 'generated-folder' });
    else if (nameOf(file) === 'package.json') generated.set(folderOf(file), readManifest(path.join(top, file)) ?? {});
  }

  const above = foldersAbove(top);
  const settings = new Map<string, Registries | undefined>();
  /** The registries a folder's own files name. */
  const registriesIn = (folder: string): Registries[] =>
    [...REGISTRY_FILES].flatMap(([name, kind]) => {
      const file = path.join(folder, name);
      if (!settings.has(file)) {
        const text = readFile(file);
        // there, and not to be read: it may name any registry
        settings.set(file, text !== undefined ? registriesOf(text, kind) : fs.existsSync(file) ? { all: '', scopes: new Map() } : undefined);
      }
      return settings.get(file) ?? [];
    });

  // one list keeps a name here for the whole project, wherever it stands: a yes covers all of it
  /** Pattern -> whether it is from a folder the settings do not leave out. */
  const patterns = new Map((config.security?.neverSend ?? []).map((pattern): [string, boolean] => [pattern, true]));
  let broken: string | undefined;
  /** Folders that are left out -> what is wrong with their file. It matters when a lockfile that is read holds the folder. */
  const brokenBeside = new Map<string, string>();
  const configsIn = (list: string[]): string[] => list.filter((file) => nameOf(file) === CONFIG_FILE).map(folderOf);
  const beside = new Set([...configsIn(files.own).filter((folder) => !inScope(folder)), ...configsIn(files.generated)]);
  for (const folder of new Set(['', ...above.map((f) => path.relative(top, f).replaceAll('\\', '/')), ...configsIn(files.own), ...beside])) {
    const found = loadConfigDetailed(path.join(top, folder));
    if (found.broken !== undefined) {
      const why = join(folder, found.broken);
      if (beside.has(folder)) brokenBeside.set(folder, why);
      else broken ??= why;
    }
    for (const pattern of found.config.security?.neverSend ?? []) patterns.set(pattern, patterns.get(pattern) === true || !beside.has(folder));
  }
  const rules = [...patterns.keys()].map((pattern) => ({ pattern, rule: ruleOf(pattern) }));
  const isPrivate = (name: string): boolean => rules.some(({ rule }) => rule(name));
  const lockfiles: Installed['lockfiles'] = [];
  const packages: InstalledPackage[] = [];
  const unheld: string[] = [];
  const own = new Set<string>();

  for (const [ecosystem, folders] of locks) {
    const asking = manifests.get(ecosystem)!;
    const nearest = (folder: string): string | undefined => upFrom(folder).find((f) => folders.has(f));
    /** Folders whose package.json a lockfile holds, wherever the lockfile is. */
    const held = new Set<string>();
    /** Those of them that are not the lockfile's own folder. */
    const members = new Set<string>();
    const unread = new Set<string>();
    /** Folder -> the lockfiles that say what it has, each with its own name for it. */
    const holders = new Map<string, Array<(name: string) => boolean>>();
    /** Gives back the folders it holds beside its own. */
    const hold = ({ covers, holds }: LockResult, folder: string): string[] => {
      const others = new Set<string>();
      for (const covered of covers) {
        const key = path.posix.normalize(join(folder, covered)).replace(/^\.$|\/$/, '');
        held.add(key);
        if (key !== folder) others.add(key);
        holders.set(key, [...(holders.get(key) ?? []), (name) => holds(covered, name)]);
      }
      others.forEach((key) => members.add(key));
      return [...others].sort(compareStrings);
    };

    for (const [folder, all] of folders) {
      const names = all.filter((name) => !ignored.file(join(folder, name)));
      for (const name of all) if (!names.includes(name) && inScope(folder)) notChecked.push({ what: join(folder, name), file: join(folder, name), reason: 'left-out' });
      if (names.length === 0 && inScope(folder)) {
        unread.add(folder);
        continue;
      }
      const below = [...asking.keys()].filter((f) => nearest(f) === folder);
      const manager = /^(\w+)@/.exec(String(asking.get(folder)?.packageManager ?? ''))?.[1];
      let chosen = (inScope(folder) ? names : all).filter((name) => !names.includes(LOCKFILES.get(name)!.before ?? ''));
      if (chosen.some((name) => LOCKFILES.get(name)!.manager === manager)) chosen = chosen.filter((name) => LOCKFILES.get(name)!.manager === manager);
      const wanted = (below.length > 0 ? below : [folder]).some(inScope);
      const inFolder = (f: string): string => (f === folder ? '' : f.slice(folder === '' ? 0 : folder.length + 1));
      const relative = new Map(below.map((f): [string, Manifest] => [inFolder(f), asking.get(f) ?? {}]));
      if (ecosystem === 'npm') for (const [f, manifest] of generated) if (nearest(f) === folder) relative.set(inFolder(f), manifest);
      const registries = ecosystem === 'npm' ? [...new Set([...upFrom(folder), ...below])].map((f) => path.join(top, f)).concat(above).flatMap(registriesIn) : [];

      for (const name of chosen) {
        const file = join(folder, name);
        const { read } = LOCKFILES.get(name)!;
        if (!wanted) {
          notChecked.push({ what: file, file, reason: 'left-out' });
          unread.add(folder);
          continue;
        }
        try {
          if (!read) throw new LockError('unknown-format');
          const text = readFile(path.join(top, file));
          if (text === undefined) throw new LockError('unreadable');
          const result = read({ file, text, manifests: relative });
          const others = hold(result, folder);
          for (const name of [...result.own, ...others.map((f) => asking.get(f)?.name)]) {
            if (typeof name === 'string' && !whyNotSendable({ ecosystem, name, version: '1.0.0' })) own.add(`${ecosystem}/${name}`);
          }
          lockfiles.push({ file, ecosystem, format: result.format, ...(others.length > 0 && { members: others }) });
          for (const p of result.packages) {
            const other = p.notSent || ecosystem === 'php' ? undefined : otherRegistryOf(p.name, registries);
            const gate = whyNotSendable(p);
            if (other !== undefined) p.notSent = { reason: 'other-registry', ...(other !== '' && { detail: other }) };
            // a branch cannot be looked up today, and may be a release tomorrow
            else if ((!p.notSent || p.notSent.reason === 'version') && isPrivate(p.name)) p.notSent = { reason: 'never-send' };
            else if (!p.notSent && gate) p.notSent = { reason: gate };
            packages.push(p);
          }
        } catch (err) {
          const { reason, detail, line } = err instanceof LockError ? err : new LockError('unreadable');
          notChecked.push({ what: file, file, reason, ...(detail !== undefined && { detail }), ...(line !== undefined && { line }) });
          unread.add(folder);
        }
      }
    }

    for (const [folder, why] of brokenBeside) if (upFrom(folder).some((f) => members.has(f))) broken ??= why;

    const [manifestName] = [...MANIFESTS].find(([, e]) => e === ecosystem)!;
    const lockAbove = above.some((folder) => [...LOCKFILES].some(([name, kind]) => kind.ecosystem === ecosystem && fs.existsSync(path.join(folder, name))));
    for (const [folder, manifest] of asking) {
      const file = join(folder, manifestName);
      const from = nearest(folder);
      const say = (reason: NotChecked['reason']): void => void notChecked.push({ what: file, file, reason });
      if (!manifest) {
        if (!inScope(folder)) say('left-out');
        else say('unreadable');
      } else if (held.has(folder)) {
        if (!inScope(folder)) continue;
        // npm installs what development needs for its own workspaces, not for every folder it links to
        const withDev = folder === '' || folders.has(folder) || (ecosystem === 'npm' && (asking.get(from ?? '')?.workspaces !== undefined || !folders.get(from ?? '')?.some((n) => LOCKFILES.get(n)!.manager === 'npm')));
        for (const name of new Set(mustHold(manifest, ecosystem, withDev))) {
          if (!holders.get(folder)!.some((holds) => holds(name))) notChecked.push({ what: name, file, reason: 'not-locked', detail: file });
        }
      } else if (!asksForPackages(manifest, ecosystem)) continue;
      else if (from !== undefined && unread.has(from)) {
        if (from !== folder) unheld.push(file);
      } else if (!inScope(folder)) say('left-out');
      else say(from !== undefined ? 'not-in-lockfile' : lockAbove ? 'lockfile-above' : 'no-lockfile');
    }
  }

  /** Beside what is there: a project's first lockfile, a new "neverSend" or registry. All are looked at often, so only names that can count. */
  const filesThatCount = (): string[] => {
    const out = new Set([...files.own, ...files.generated].filter(isCounting).map((file) => path.join(top, file)));
    const add = (folder: string, names: Iterable<string>): void => {
      for (const name of names) out.add(path.join(folder, name));
    };
    add(top, COUNTING);
    for (const folder of above) add(folder, [...LOCKFILES.keys(), ...REGISTRY_FILES.keys(), CONFIG_FILE]);
    for (const ecosystem of ['npm', 'php'] as const) for (const folder of [...locks.get(ecosystem)!.keys(), ...manifests.get(ecosystem)!.keys()]) add(path.join(top, folder), BESIDE[ecosystem]);
    for (const folder of new Set([...locks.get('npm')!.keys()].flatMap(upFrom))) add(path.join(top, folder), REGISTRY_FILES.keys());
    for (const file of files.generated) {
      const ecosystem = MANIFESTS.get(nameOf(file));
      if (!ecosystem) continue;
      // most builds write a package.json that asks for nothing
      const asks = ecosystem === 'php' || asksForPackages(generated.get(folderOf(file)) ?? {}, ecosystem);
      add(path.join(top, folderOf(file)), asks ? [...locksOf(ecosystem), CONFIG_FILE] : [CONFIG_FILE]);
    }
    return [...out];
  };

  const by = compareStrings;
  packages.sort((a, b) => by(a.ecosystem, b.ecosystem) || by(a.name, b.name) || by(a.version, b.version) || by(a.lockfile, b.lockfile) || a.line - b.line);
  return {
    installed: { lockfiles: lockfiles.sort((a, b) => by(a.file, b.file)), packages, notChecked: notChecked.sort((a, b) => by(a.what, b.what)), ...(unheld.length > 0 && { unheld: unheld.sort(by) }), ...(own.size > 0 && { own: [...own].sort(by) }) },
    ...(broken !== undefined && { broken }),
    neverSend: [...patterns.keys()].sort(by),
    files: filesThatCount(),
    unused: rules.filter(({ pattern, rule }) => patterns.get(pattern) && !packages.some((p) => rule(p.name)) && ![...own].some((name) => rule(plainName(name)))).map(({ pattern }) => pattern).sort(by),
  };
}
