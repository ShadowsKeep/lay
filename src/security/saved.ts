/**
 * What the security check keeps in the project's output folder: the yes to asking online, the last check, and
 * the history of what it found. Three files, so that a check that is still running cannot undo a no.
 */
import { promises as fsp, readFileSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { compareStrings } from '../model/types.js';
import { OutputRefused, asBusy, assertOwnFile, assertPlainFile, isSameProject, patiently, prepareOutDir } from '../store/outdir.js';
import { withLock, writeFileAtomic } from '../system/persist.js';
import { isRecord } from '../system/runtime/util.js';
import { type History, NO_HISTORY, mergeHistory } from './history.js';
import { plainName, ruleOf } from './installed/rule.js';
import type { Answers, Installed, InstalledPackage, NotSentReason, SavedCheck, ServiceId } from './types.js';

export const CHECK_FILE = 'security.json';
export const SETTINGS_FILE = 'security-settings.json';
export const HISTORY_FILE = 'security-history.json';

export const SERVICES: readonly ServiceId[] = ['osv', 'packagist', 'packagist-malware', 'kev'];

/** A yes: which services may be asked, and since when. */
export interface Yes {
  at: string;
  services: ServiceId[];
  /** The entries of "neverSend" and the names ("npm/@acme/ui") that stayed here then, or later. One leaves these lists only with a yes to a question that names it. */
  neverSend?: string[];
  /** Missing in a yes of lay 0.6. */
  kept?: string[];
  /** What such a question named, and from where somebody looked at the project then: for another way of looking it stays released. */
  released?: Array<[what: string, view: string]>;
}

export interface Settings {
  /** 'off': nobody may be asked, and lay does not ask the person either. */
  online?: Yes | 'off';
  /** Whether lay checks again once a day while its page is open. Undefined: the person was never asked. */
  daily?: boolean;
  /**
   * Nobody can say any more which names had to stay here: what was agreed is lost, or it was agreed with lay 0.6.
   * Nothing counts as a yes then, until the question is answered or asking is switched off.
   */
  unsure?: 'lost' | 'old';
}

/** The services this project needs an answer of. Whatever is not sent needs only Packagist's list of malware. */
export function servicesFor(installed: Installed): ServiceId[] {
  const php = installed.packages.filter((p) => p.ecosystem === 'php');
  const need: Record<ServiceId, boolean> = {
    osv: installed.packages.some((p) => !p.notSent),
    packagist: php.some((p) => !p.notSent),
    'packagist-malware': php.length > 0,
    kev: installed.packages.some((p) => !p.notSent),
  };
  return SERVICES.filter((id) => need[id]);
}

/** Reasons that say nothing about whose package it is. */
const NOT_PRIVATE: readonly NotSentReason[] = ['version', 'name'];

/** "npm/@acme/ui": the names that a check would send, and those that stay on this computer, sorted. */
export function namesIn({ packages, own = [] }: Installed): { sent: ReadonlySet<string>; kept: string[] } {
  const nameOf = (p: InstalledPackage): string => `${p.ecosystem}/${p.name}`;
  const sent = new Set(packages.filter((p) => !p.notSent).map(nameOf));
  const kept = new Set([...packages.filter((p) => p.notSent && !NOT_PRIVATE.includes(p.notSent.reason)).map(nameOf), ...own]);
  const goesOut = new Set([...sent].map((name) => name.toLowerCase()));
  return { sent, kept: [...kept].filter((name) => !goesOut.has(name.toLowerCase())).sort(compareStrings) };
}

/** What a check would do now: who it asks, and what goes out and what does not. */
export interface Asked {
  needed: readonly ServiceId[];
  /** The entries of "neverSend" in force. */
  neverSend: readonly string[];
  sent: ReadonlySet<string>;
  kept: readonly string[];
  /** From where the project is looked at: the options that can change what stays here. */
  view: string;
}

const both = (...lists: Array<readonly string[] | undefined>): string[] => [...new Set(lists.flatMap((list) => list ?? []))].sort(compareStrings);
/** An entry among the released ones, where names look like "npm/x". */
const entryOf = (pattern: string): string => `neverSend ${pattern}`;
/** Whether a list has it, in whatever letters: "neverSend" and the registry files do not tell them apart either. */
const has = (list: readonly string[] | undefined, what: string): boolean => list?.some((x) => x.toLowerCase() === what.toLowerCase()) === true;

/** What the yes does not cover: the services nobody agreed to yet, the names that had to stay here until now, and the entries that kept them. */
export function openIn({ online, unsure }: Settings, { needed, sent }: Pick<Asked, 'needed' | 'sent'>): { services: ServiceId[]; entries: string[]; names: string[] } {
  const yes = typeof online === 'object' ? online : undefined;
  const kept = new Set(yes?.kept?.map((name) => name.toLowerCase()));
  const rules = (yes?.neverSend ?? []).map((pattern) => ({ pattern, rule: ruleOf(pattern) }));
  const names = both([...sent].filter((name) => kept.has(name.toLowerCase()) || rules.some(({ rule }) => rule(plainName(name)))));
  return {
    services: needed.filter((id) => unsure || !yes?.services.includes(id)),
    entries: rules.filter(({ rule }) => names.some((name) => rule(plainName(name)))).map(({ pattern }) => pattern),
    names,
  };
}

/** Whether the person said yes to all of this. */
export function agreed(settings: Settings, asked: Pick<Asked, 'needed' | 'sent'>): boolean {
  const { services, names } = openIn(settings, asked);
  return typeof settings.online === 'object' && !settings.unsure && services.length + names.length === 0;
}

/** The settings with everything in them that stays here now. The same ones when that is there already. */
export function withKept(settings: Settings, { neverSend, kept, view }: Pick<Asked, 'neverSend' | 'kept' | 'view'>): Settings {
  const { online, unsure } = settings;
  if (typeof online !== 'object' || unsure) return settings;
  const released = online.released ?? [];
  // somebody said yes to it who looks at the project in another way: here it stays as before, and that is no news
  const isNew = (what: string): boolean => !released.some(([w, from]) => has([w], what) && from !== view);
  const held = new Set(online.kept?.map((name) => name.toLowerCase()));
  const names = kept.filter((name) => !held.has(name.toLowerCase()) && isNew(name));
  const entries = neverSend.filter((pattern) => !has(online.neverSend, pattern) && isNew(entryOf(pattern)));
  if (names.length + entries.length === 0) return settings;
  const again = [...names, ...entries.map(entryOf)];
  return { ...settings, online: { ...online, neverSend: both(online.neverSend, entries), kept: both(online.kept, names), ...(online.released && { released: released.filter(([what]) => !has(again, what)) }) } };
}

/** What somebody saw, and the settings they had then. */
export type Seen = Pick<Asked, 'neverSend' | 'kept' | 'view'> & { settings: Settings };

/**
 * The settings on the disk with what was seen to stay here. When somebody said yes to something in between, it goes
 * into that yes, without what that one released. After a "no" there is nothing to add to.
 */
export function withSeen(saved: Settings, { settings, neverSend, kept, view }: Seen): Settings {
  if (isSameYes(saved, settings)) return withKept(saved, { neverSend, kept, view });
  if (typeof saved.online !== 'object' || typeof settings.online !== 'object' || saved.unsure || settings.unsure) return saved;
  const before = settings.online.released ?? [];
  const since = (saved.online.released ?? []).filter(([what, from]) => !before.some(([w, f]) => w === what && f === from)).map(([what]) => what);
  return withKept(saved, { neverSend: neverSend.filter((pattern) => !has(since, entryOf(pattern))), kept: kept.filter((name) => !has(since, name)), view });
}

/** The answer was to a question about other settings than those that are saved now. */
export class Outdated extends Error {
  override name = 'Outdated';
}

const isSameYes = (a: Settings, b: Settings): boolean => a.unsure === b.unsure && (typeof a.online === 'object' && typeof b.online === 'object' ? a.online.at === b.online.at : a.online === b.online);

/**
 * The settings after a yes to everyone this project needs. `asked` is what the question was made from, `saved` what
 * is on the disk now. Only what the question named is released; whatever else had to stay here still has to.
 */
export function afterYes(saved: Settings, { settings, needed, sent, neverSend, kept, view }: Asked & { settings: Settings }, now: Date): Settings {
  if (!isSameYes(saved, settings)) throw new Outdated('what was agreed has changed while the question was open');
  const { names, entries } = openIn(settings, { needed, sent });
  const gone = [...names, ...entries.map(entryOf)];
  const before = [saved, settings].flatMap(({ online }) => (typeof online === 'object' ? [online] : []));
  const services = saved.unsure ? [] : before.flatMap((yes) => yes.services);
  // without a question nobody read about the daily check
  const daily = saved.daily ?? (needed.length > 0 ? true : undefined);
  const stay = (lists: Array<readonly string[] | undefined>, without: readonly string[]): string[] => both(...lists).filter((x) => !has(without, x));
  const released = [...(before[0]?.released ?? []).filter(([what]) => !has(gone, what)), ...gone.map((what): [string, string] => [what, view])];
  return {
    online: {
      at: now.toISOString(),
      services: SERVICES.filter((id) => services.includes(id) || needed.includes(id)),
      neverSend: stay([...before.map((yes) => yes.neverSend), neverSend], entries),
      kept: stay([...before.map((yes) => yes.kept), kept], names),
      ...(released.length > 0 && { released }),
    },
    ...(daily !== undefined && { daily }),
  };
}

/** The value in a file of lay, undefined without a file, 'damaged' when it is not one. Throws `FileBusy` when nobody can say. */
function read(file: string, what: string): Record<string, unknown> | 'damaged' | undefined {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? '';
    if (['ENOENT', 'ENOTDIR'].includes(code)) return undefined;
    if (code === 'EISDIR') return 'damaged';
    throw asBusy(file, err);
  }
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) && value.v === 1 && value.security === what ? value : 'damaged';
  } catch {
    return 'damaged';
  }
}

type Row = Record<string, unknown>;
/** What is kept in one file for every project that writes to the folder: the last one on top, as in lay 0.6, and the others under "others". */
interface Shelf {
  mine?: Row;
  others: Record<string, Row>;
  /** Since when something of a project may be missing here. Empty: lay 0.6 wrote it, which knew one project alone. */
  lost?: string;
}

function readShelf(file: string, what: string, project: string): Shelf | 'damaged' | undefined {
  const value = read(file, what);
  if (value === undefined || value === 'damaged') return value;
  const { v: _v, security: _what, others, lost, ...top } = value;
  const all = isRecord(others) ? Object.entries(others).filter((entry): entry is [string, Row] => isRecord(entry[1])) : [];
  if (isText(top.project)) all.unshift([top.project, top]);
  const mine = all.find(([name]) => isSameProject(name, project))?.[1];
  return { ...(mine && { mine }), others: Object.fromEntries(all.filter(([name]) => !isSameProject(name, project))), ...(isText(lost) ? { lost } : !isRecord(others) && { lost: '' }) };
}

const writeShelf = (outDir: string, name: string, what: string, project: string, before: Shelf | 'damaged' | undefined, mine: Row, last?: () => Promise<void>): Promise<void> => {
  const { others, lost } = before === 'damaged' ? { others: {}, lost: '' } : (before ?? { others: {} });
  return write(outDir, name, { v: 1, security: what, project, ...mine, ...(lost !== undefined && { lost: lost || new Date().toISOString() }), others }, last);
};

async function write(outDir: string, name: string, value: object, last?: () => Promise<void>): Promise<void> {
  await prepareOutDir(outDir);
  const file = path.join(outDir, name);
  assertPlainFile(file);
  assertOwnFile(file);
  await writeFileAtomic(file, `${JSON.stringify(value)}\n`, last).catch((err: unknown) => {
    throw asBusy(file, err);
  });
}

const isText = (value: unknown): value is string => typeof value === 'string';
const listOf = (value: unknown, is: (item: unknown) => boolean): boolean => Array.isArray(value) && value.every(is);
const isDate = (value: unknown): boolean => isText(value) && !Number.isNaN(Date.parse(value));

const LOST: Settings = { unsure: 'lost' };
const isPairs = (value: unknown): boolean => listOf(value, (pair) => Array.isArray(pair) && pair.length === 2 && pair.every(isText));

function settingsOf(shelf: Shelf | 'damaged' | undefined): Settings {
  if (shelf === undefined) return {};
  if (shelf === 'damaged') return LOST;
  if (!shelf.mine) return shelf.lost === undefined ? {} : LOST;
  const { online, yes, daily: given, unsure } = shelf.mine;
  const daily = typeof given === 'boolean' ? { daily: given } : {};
  if (online === 'off') return { online, ...daily };
  if (online === undefined && yes === undefined) return unsure === undefined ? daily : { ...daily, ...LOST };
  const agreedTo = yes ?? online;
  if (!isRecord(agreedTo) || !isDate(agreedTo.at) || !listOf(agreedTo.services, (id) => SERVICES.includes(id as ServiceId))) return { ...daily, ...LOST };
  const { at, services, neverSend, kept, released } = agreedTo as unknown as Yes;
  if (yes === undefined) return { online: { at, services }, ...daily, unsure: 'old' };
  if (![neverSend, kept].every((list) => listOf(list, isText)) || !(released === undefined || isPairs(released))) return { ...daily, ...LOST };
  return { online: { at, services, neverSend, kept, ...(released && { released }) }, ...daily };
}

/** Whether a server was asked about this project, or nobody can say that it was not. Then somebody had agreed to it. */
function wasAsked(outDir: string, project: string): boolean {
  const check = readCheck(outDir);
  if (check === 'damaged' || (isOwn(outDir, project, check) && Object.keys({ ...check.answers, ...check.failed }).length > 0)) return true;
  const history = readHistory(outDir, project);
  // when its last check is not there any more, nobody can say who was asked in it
  return history === 'damaged' || (history !== undefined && !isOwn(outDir, project, check));
}

function settingsIn(outDir: string, project: string): Shelf | 'damaged' | undefined {
  const shelf = readShelf(path.join(outDir, SETTINGS_FILE), 'settings', project);
  // without the file: somebody has deleted it, maybe because it was damaged
  return shelf === undefined && wasAsked(outDir, project) ? { others: {}, lost: '' } : shelf;
}

/** What was agreed for this project (its `projectKey`). Another one that writes to the same folder has its own. */
export const readSettings = (outDir: string, project: string): Settings => settingsOf(settingsIn(outDir, project));

/** A yes has a name that lay 0.6 does not look for: it would send the names in it that have to stay here. A "no" is one for both. */
export function writeSettings(outDir: string, project: string, { online, ...rest }: Settings, before = settingsIn(outDir, project), last?: () => Promise<void>): Promise<void> {
  const answered = online === undefined ? {} : online === 'off' || online.kept === undefined ? { online } : { yes: online };
  return writeShelf(outDir, SETTINGS_FILE, 'settings', project, before, { ...answered, ...rest }, last);
}

/** Changes the settings of a project, and gives the new ones back. Nobody else can write a "no" in between. */
export const changeSettings = (outDir: string, project: string, change: (s: Settings) => Settings): Promise<Settings> =>
  alone(outDir, SETTINGS_FILE, async (isStillMine) => {
    const shelf = settingsIn(outDir, project);
    const saved = settingsOf(shelf);
    const next = change(saved);
    if (next !== saved) await writeSettings(outDir, project, next, shelf, isStillMine);
    return next;
  });

/** Writes down what stays here now. */
export const rememberKept = (outDir: string, project: string, settings: Settings, { neverSend, kept, view }: Pick<Asked, 'neverSend' | 'kept' | 'view'>): Promise<Settings> =>
  changeSettings(outDir, project, (saved) => withSeen(saved, { settings, neverSend, kept, view }));

const isPackage = (p: unknown): boolean => isRecord(p) && (p.ecosystem === 'npm' || p.ecosystem === 'php') && isText(p.name) && isText(p.version) && isText(p.lockfile) && typeof p.line === 'number' && listOf(p.parents, isText);
const isAdvisory = (a: unknown): boolean => isRecord(a) && isText(a.id) && isText(a.name) && isText(a.title) && isText(a.url) && isText(a.severity) && listOf(a.aliases, isText) && isRecord(a.affected);
const isPair = (value: unknown, is: (second: unknown) => boolean): boolean => Array.isArray(value) && value.length === 2 && isText(value[0]) && is(value[1]);

const ANSWERS: { [id in ServiceId]: (a: Record<string, unknown>) => boolean } = {
  osv: (a) =>
    listOf(a.asked, (q) => Array.isArray(q) && q.length === 4 && q.slice(0, 3).every(isText) && listOf(q[3], isText)) &&
    listOf(a.records, (r) => isPair(r, (record) => isRecord(record) && isText(record.modified) && listOf(record.advisories, isAdvisory))),
  packagist: (a) => listOf(a.asked, isText) && listOf(a.advisories, isAdvisory) && listOf(a.unreadable, isText),
  'packagist-malware': (a) => listOf(a.advisories, isAdvisory) && listOf(a.unreadable, isText),
  kev: (a) => isText(a.date) && listOf(a.cves, isText),
};

const isScope = (x: unknown): boolean => isRecord(x) && (x.config === undefined || isText(x.config)) && (x.exclude === undefined || listOf(x.exclude, isText));

/** The last check. 'damaged' is not "no check": what it said is lost, and that has to be said. */
export function readCheck(outDir: string): SavedCheck | 'damaged' | undefined {
  const value = read(path.join(outDir, CHECK_FILE), 'check');
  if (value === undefined || value === 'damaged') return value;
  const { at, installed, answers, failed, project, scope } = value;
  const whole =
    isDate(at) &&
    isRecord(installed) &&
    listOf(installed.lockfiles, (l) => isRecord(l) && isText(l.file)) &&
    listOf(installed.packages, isPackage) &&
    listOf(installed.notChecked, (n) => isRecord(n) && isText(n.what) && isText(n.reason)) &&
    (installed.own === undefined || listOf(installed.own, isText)) &&
    isRecord(answers) &&
    Object.entries(answers).every(([id, a]) => id in ANSWERS && isRecord(a) && isDate(a.at) && ANSWERS[id as ServiceId](a)) &&
    isRecord(failed) &&
    Object.values(failed).every((f) => isRecord(f) && isText(f.at) && isText(f.why));
  if (!whole) return 'damaged';
  return { v: 1, ...(isText(project) && { project }), ...(isScope(scope) && { scope: scope as SavedCheck['scope'] }), at: at as string, installed: installed as unknown as Installed, answers: answers as Answers, failed: failed as SavedCheck['failed'] };
}

export const writeCheck = (outDir: string, { v, project, scope, at, installed, answers, failed }: SavedCheck, last?: () => Promise<void>): Promise<void> => write(outDir, CHECK_FILE, { v, security: 'check', project, scope, at, installed, answers, failed }, last);

const isNumbers = (value: unknown): boolean => listOf(value, isText);
const isNamed = (x: unknown): x is Record<string, unknown> => isRecord(x) && (x.ecosystem === 'npm' || x.ecosystem === 'php') && isText(x.package);
const isServices = (value: unknown): boolean => listOf(value, (id) => SERVICES.includes(id as ServiceId));
const isFinding = (x: unknown): x is Record<string, unknown> => isNamed(x) && isText(x.id) && isNumbers(x.ids) && isNumbers(x.versions);
const isSeen = (x: unknown): boolean => isFinding(x) && isText(x.severity) && isNumbers(x.osv) && isNumbers(x.lockfiles) && isServices(x.services) && isDate(x.first) && ['start', 'advisory', 'package'].includes(x.why as string);
const isGone = (x: unknown): boolean => isFinding(x) && isDate(x.at) && ['version', 'removed', 'withdrawn', 'not-covered'].includes(x.why as string);
const isSnooze = (x: unknown): boolean =>
  isNamed(x) && isText(x.version) && (x.not === undefined || isNumbers(x.not)) && listOf(x.findings, (f) => isRecord(f) && isNumbers(f.ids) && isText(f.severity) && typeof f.exploited === 'boolean') && isText(x.until) && /^\d{4}-\d\d-\d\d$/.test(x.until) && isText(x.reason) && isDate(x.at);

type Saved<T> = T | 'damaged' | undefined;

function historyOf(shelf: Saved<Shelf>, project: string): Saved<History> {
  if (shelf === undefined || shelf === 'damaged') return shelf;
  // with another project's damaged one this project's went as well, if there was any
  if (!shelf.mine) return shelf.lost ? { ...NO_HISTORY, project, damaged: shelf.lost, isUnheard: true } : undefined;
  const { check, damaged, places, members, packages, waiting, seen, gone, snoozes } = shelf.mine;
  const whole =
    (check === '' || isDate(check)) && (damaged === undefined || isDate(damaged)) && isNumbers(places) && listOf(members, (m) => isPair(m, isNumbers)) && isNumbers(packages) && listOf(waiting, (w) => Array.isArray(w) && isText(w[0]) && isServices(w[1]) && typeof w[2] === 'boolean') && listOf(seen, isSeen) && listOf(gone, isGone) && listOf(snoozes, isSnooze);
  return whole ? ({ v: 1, ...shelf.mine } as unknown as History) : 'damaged';
}

const historyIn = (outDir: string, project: string): Saved<Shelf> => readShelf(path.join(outDir, HISTORY_FILE), 'history', project);

/** What is known of this project (its `projectKey`). 'damaged': there was something, and it cannot be read. */
export const readHistory = (outDir: string, project: string): Saved<History> => historyOf(historyIn(outDir, project), project);

/** Whether a check is of this project. lay 0.6 did not write which one, but only one has the folder with its own name. */
const isOwn = (outDir: string, project: string, check: Saved<SavedCheck>): check is SavedCheck =>
  check !== undefined && check !== 'damaged' && isSameProject(check.project ?? path.basename(outDir), project);

/** The last check in the folder, as far as it says something of this project: that of another one says nothing. */
export function readCheckOf(outDir: string, project: string): Saved<SavedCheck> {
  const check = readCheck(outDir);
  return typeof check === 'object' && check.project !== undefined && !isSameProject(check.project, project) ? undefined : check;
}

function follow(outDir: string, project: string, history: History | undefined, check = readCheck(outDir)): History {
  const before = history ?? { ...NO_HISTORY, project };
  return isOwn(outDir, project, check) ? mergeHistory(before, check) : before;
}

/** The settings, and beside a yes of lay 0.6 the names that stayed here at the last check, as far as anybody knows: the question names them. */
export function readAgreed(outDir: string, project: string, check: Saved<SavedCheck>): Settings {
  const settings = readSettings(outDir, project);
  if (settings.unsure !== 'old' || typeof settings.online !== 'object' || !isOwn(outDir, project, check)) return settings;
  return { ...settings, online: { ...settings.online, kept: namesIn(check.installed).kept } };
}

/** The history with the last check in it, whoever made that check. Writes nothing. */
export function readFollowed(outDir: string, project: string, check = readCheck(outDir)): History {
  const saved = readHistory(outDir, project);
  if (saved !== 'damaged') return follow(outDir, project, saved, check);
  return { ...follow(outDir, project, undefined, check), unread: isReplaceable(path.join(outDir, HISTORY_FILE)) ? 'aside' : 'left' };
}

/** Whether lay would put its own in the place of this file. */
function isReplaceable(file: string): boolean {
  try {
    assertPlainFile(file);
    assertOwnFile(file);
    return statSync(file).isFile();
  } catch (err) {
    if (err instanceof OutputRefused) return false;
    throw err;
  }
}

/** Copies a damaged file to the end of the one beside it. It stays in its place until the new one takes it: whatever goes wrong on the way, it is still known to be damaged. */
async function putAside(file: string): Promise<void> {
  const bad = `${file}.bad`;
  assertPlainFile(bad);
  assertOwnFile(file);
  try {
    const text = await fsp.readFile(file);
    const before = await fsp.readFile(bad).catch((err: NodeJS.ErrnoException) => (err.code === 'ENOENT' ? Buffer.alloc(0) : Promise.reject(err)));
    // the last try may have come this far
    if (!before.includes(text)) await fsp.appendFile(bad, before.length > 0 ? Buffer.concat([Buffer.from('\n'), text]) : text);
  } catch (err) {
    throw asBusy(file, err);
  }
}

async function writeHistory(outDir: string, project: string, shelf: Saved<Shelf>, { v: _v, project: _project, ...history }: History, last: () => Promise<void>): Promise<void> {
  if (historyOf(shelf, project) === 'damaged') {
    await last();
    await putAside(path.join(outDir, HISTORY_FILE));
  }
  await writeShelf(outDir, HISTORY_FILE, 'history', project, shelf, history, last);
}

/** One lay after the other: each reads what the one before it wrote. When another program holds a file, all of it is done again. */
const alone = <T>(outDir: string, name: string, work: (isStillMine: () => Promise<void>) => Promise<T>): Promise<T> =>
  patiently(async () => {
    await prepareOutDir(outDir);
    return withLock(path.join(outDir, name), work);
  });

/** A damaged one is put aside when the next is written, and that one says since when: for each project from its own first one. */
const toChange = (saved: Saved<History>, project: string, now: Date): History | undefined => (saved === 'damaged' || saved?.isUnheard ? { ...NO_HISTORY, project, damaged: now.toISOString() } : saved);

/** Changes the history of a project, and gives the new one back. */
export const changeHistory = (outDir: string, project: string, now: Date, change: (h: History) => History): Promise<History> =>
  alone(outDir, HISTORY_FILE, async (isStillMine) => {
    const shelf = historyIn(outDir, project);
    const saved = historyOf(shelf, project);
    const next = change(follow(outDir, project, toChange(saved, project, now)));
    if (next !== saved) await writeHistory(outDir, project, shelf, next, isStillMine);
    return next;
  });

/**
 * Keeps a check and what it changes, after those that could not be saved before. When another lay has kept a later
 * one meanwhile, that one stays: the result says which it is.
 */
export const saveCheck = (outDir: string, project: string, given: SavedCheck, now: Date, unsaved: readonly SavedCheck[] = []): Promise<{ check: SavedCheck; history: History }> =>
  alone(outDir, HISTORY_FILE, async (isStillMine) => {
    const shelf = historyIn(outDir, project);
    const saved = historyOf(shelf, project);
    const last = readCheck(outDir);
    const own = isOwn(outDir, project, last) ? last : undefined;
    // the check that is there first: a lay that was cut off, or an older one, may not have put it in the history
    let history = follow(outDir, project, toChange(saved, project, now), last);
    let check = own;
    for (const next of [...unsaved, given]) {
      // the history knows of a later one also when another project's took its place. One of the future comes from a clock that was wrong
      const isLate = [check?.at, history.check].some((at) => at && Date.parse(at) > Date.parse(next.at) && Date.parse(at) <= now.getTime());
      if (isLate) continue;
      check = { ...next, project };
      history = mergeHistory(history, check);
    }
    if (check !== undefined && check !== own) await writeCheck(outDir, check, isStillMine);
    if (history !== saved) await writeHistory(outDir, project, shelf, history, isStillMine);
    return { check: check ?? { ...given, project }, history };
  });
