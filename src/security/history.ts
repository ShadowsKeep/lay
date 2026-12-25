/**
 * What is new, what is gone and why, and what a person put off. Pure: it changes with a check and with nothing
 * else, so a lockfile that is half written, or another branch for an hour, makes nothing new or gone. What lay
 * cannot tell is kept as it was: it is never called gone.
 */
import { compareStrings } from '../model/types.js';
import { type Joined, type Match, type Matches, type Open, bySeverity, keyOf, matchInstalled } from './match.js';
import { MALWARE_ID } from './records.js';
import type { Ecosystem, Installed, NotChecked, NotCheckedReason, SavedCheck, ServiceId, Severity } from './types.js';

const DAY_MS = 86_400_000;
export const NEW_DAYS = 7;
export const GONE_DAYS = 30;

/** One vulnerability of one package, as long as lay knows of it. */
export interface Seen {
  ecosystem: Ecosystem;
  package: string;
  /** The number it is shown with. */
  id: string;
  /** Every number it ever had. */
  ids: string[];
  severity: Severity;
  /** OSV's own: the records to read again when OSV stops naming it. */
  osv: string[];
  /** The installed versions that have it, and where. */
  versions: string[];
  lockfiles: string[];
  /** Who names it. */
  services: ServiceId[];
  first: string;
  /** 'start': lay had not looked there before, so it is not new. */
  why: 'start' | 'advisory' | 'package';
}

export type GoneWhy = 'version' | 'removed' | 'withdrawn' | 'not-covered';

export interface Gone {
  ecosystem: Ecosystem;
  package: string;
  id: string;
  ids: string[];
  /** Those that had it. */
  versions: string[];
  at: string;
  why: GoneWhy;
}

export interface Snooze {
  ecosystem: Ecosystem;
  package: string;
  /** For which version somebody said it. Another one with the same findings is hidden with it, but for those in `not`: there somebody took it back. */
  version: string;
  not?: string[];
  /** What was found then. Only that is hidden. */
  findings: Array<{ ids: string[]; severity: Severity; exploited: boolean }>;
  /** The day on which it is shown again: "2027-01-31", in the time of this computer. */
  until: string;
  reason: string;
  at: string;
}

/** An installed version ("npm/name@1.0.0") that these services never said anything about, and whether it came into a place lay knew. */
type Waiting = [key: string, silent: ServiceId[], isAdded: boolean];

/** security-history.json in the project's output folder. */
export interface History {
  v: 1;
  /** Its `projectKey`: two projects can share an output folder. */
  project?: string;
  /** The date of the last check that is in it. */
  check: string;
  /** When a history that could not be read was left behind. */
  damaged?: string;
  /** Never saved: that was for another project in the same folder, and nobody has said it for this one yet. */
  isUnheard?: true;
  /** Never saved: the file cannot be read, and is still in its place. The next check puts it aside, or lay has to leave it: it does not look like one of its own. */
  unread?: 'aside' | 'left';
  /** "npm:web": where a lockfile was read. */
  places: string[];
  /** The other folders whose packages the lockfile of such a place held. */
  members: Array<[place: string, folders: string[]]>;
  /** The installed versions every service has answered about, and the others. */
  packages: string[];
  waiting: Waiting[];
  seen: Seen[];
  gone: Gone[];
  snoozes: Snooze[];
}

export const NO_HISTORY: History = { v: 1, check: '', places: [], members: [], packages: [], waiting: [], seen: [], gone: [], snoozes: [] };

interface Named {
  ecosystem: Ecosystem;
  package: string;
}
const isOf = (a: Named, ecosystem: Ecosystem, name: string): boolean => a.ecosystem === ecosystem && a.package === name;
const share = (a: readonly string[], b: readonly string[]): boolean => a.some((id) => b.includes(id));
const sorted = <T extends string>(all: Iterable<T>): T[] => [...new Set(all)].sort(compareStrings);
const keysOf = (s: Named & { versions: string[] }): string[] => s.versions.map((version) => keyOf({ ecosystem: s.ecosystem, name: s.package, version }));

/** "2027-01-31", in the time of this computer. */
export function dayOf(date: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** Packagist's list of malware has no numbers: whoever else calls the package malware means the same. */
const numbersIn = (ecosystem: Ecosystem, j: Joined): string[] => (j.malware && ecosystem === 'php' ? [...j.ids, MALWARE_ID] : j.ids);

type Found = Omit<Seen, 'first' | 'why'>;

/** Every finding of the rows once, whatever number of versions has it. */
function findingsOf(rows: readonly Match[]): Found[] {
  let all: Found[] = [];
  for (const row of rows) {
    for (const j of row.advisories) {
      const ids = numbersIn(row.ecosystem, j);
      const same = all.filter((f) => isOf(f, row.ecosystem, row.name) && share(f.ids, ids));
      const list = <T extends string>(of: (f: Found) => T[], own: T[]): T[] => sorted([...same.flatMap(of), ...own]);
      all = all.filter((f) => !same.includes(f));
      all.push({
        ecosystem: row.ecosystem,
        package: row.name,
        id: same[0]?.id ?? j.best.id,
        ids: list((f) => f.ids, ids),
        severity: [...same.map((f) => f.severity), j.severity].sort(bySeverity)[0],
        osv: list((f) => f.osv, j.said.flatMap((s) => (s.service === 'osv' ? [s.id] : []))),
        versions: list((f) => f.versions, [row.version]),
        lockfiles: list((f) => f.lockfiles, row.packages.map((p) => p.lockfile)),
        services: list((f) => f.services, j.said.map((s) => s.service)),
      });
    }
  }
  return all;
}

const folderOf = (file: string): string => file.slice(0, Math.max(0, file.lastIndexOf('/')));
const placeOf = (ecosystem: Ecosystem, file: string): string => `${ecosystem}:${folderOf(file)}`;
const isInside = (file: string, folder: string): boolean => folder === '' || folder === '.' || file === folder || file.startsWith(`${folder}/`);

/** Reasons for which packages may be installed there without lay knowing which. */
const BLIND = new Set<NotCheckedReason>(['unreadable', 'linked-folder', 'left-out', 'too-many-files', 'generated-folder', 'unknown-format', 'no-lockfile', 'not-in-lockfile', 'lockfile-above']);
const isAbout = (n: Pick<NotChecked, 'file'>, ecosystem: Ecosystem): boolean => n.file === undefined || (n.file.slice(n.file.lastIndexOf('/') + 1).startsWith('composer.') ? 'php' : 'npm') === ecosystem;

/** Whether packages may still be installed where this lockfile was, and lay does not know which. */
function isHidden(file: string, ecosystem: Ecosystem, { lockfiles, notChecked, unheld = [] }: Installed): boolean {
  if (lockfiles.some((l) => l.file === file)) return false;
  const blind = [...notChecked.filter((n) => BLIND.has(n.reason) && isAbout(n, ecosystem)).map((n) => n.what), ...unheld.filter((manifest) => isAbout({ file: manifest }, ecosystem))];
  if (blind.includes(file)) return true;
  // another one took its place
  if (lockfiles.some((l) => l.ecosystem === ecosystem && folderOf(l.file) === folderOf(file))) return false;
  return blind.some((what) => isInside(what, folderOf(file)) || isInside(folderOf(file), what));
}

const splitPlace = (place: string): [Ecosystem, string] => [place.slice(0, 3) as Ecosystem, place.slice(4)];
/** The file that says what a place asks for: it stands for its lockfile while nobody knows that one. */
function manifestOf(place: string): string {
  const [ecosystem, folder] = splitPlace(place);
  return `${folder === '' ? '' : `${folder}/`}${ecosystem === 'php' ? 'composer' : 'package'}.json`;
}

/** Folders that a lockfile held at the last check, and none does now, while lay cannot see what they have instead: each with the place that held it. */
function moved(h: History, installed: Installed): Array<[folder: string, from: string]> {
  const held = new Set(installed.lockfiles.flatMap((l) => [placeOf(l.ecosystem, l.file), ...(l.members ?? []).map((folder) => `${l.ecosystem}:${folder}`)]));
  return h.members.flatMap(([from, folders]) =>
    // a lockfile that cannot be read hides them all
    held.has(from) ? folders.map((folder) => `${splitPlace(from)[0]}:${folder}`).filter((place) => !held.has(place) && isHidden(manifestOf(place), splitPlace(place)[0], installed)).map((place): [string, string] => [place, from]) : [],
  );
}

/** The findings, each with the places it may have moved to. */
function followed(h: History, installed: Installed): Seen[] {
  const all = moved(h, installed);
  if (all.length === 0) return h.seen;
  return h.seen.map((s) => {
    const from = s.lockfiles.map((file) => placeOf(s.ecosystem, file));
    const to = all.filter(([, place]) => from.includes(place)).map(([place]) => manifestOf(place));
    return to.length === 0 ? s : { ...s, lockfiles: sorted([...s.lockfiles, ...to]) };
  });
}

/**
 * What became of the package of a finding that no row shows. 'same': it is there in a version that had it.
 * Undefined: lay cannot tell, because something is not read or a service was not asked.
 */
function fateOf(s: Seen, installed: Installed, open: ReadonlyMap<string, Open>): 'removed' | 'version' | 'same' | undefined {
  if (s.lockfiles.some((file) => isHidden(file, s.ecosystem, installed))) return undefined;
  if (installed.notChecked.some((n) => n.reason === 'not-locked' && n.what === s.package && isAbout(n, s.ecosystem))) return undefined;
  const versions = sorted(installed.packages.filter((p) => isOf(s, p.ecosystem, p.name)).map((p) => p.version));
  if (versions.length === 0) return 'removed';
  const same = versions.filter((version) => s.versions.includes(version));
  for (const key of keysOf({ ...s, versions: same.length > 0 ? same : versions })) {
    const unknown = open.get(key);
    if (!unknown) continue;
    if (share(unknown.silent, s.services)) return undefined;
    if (s.services.some((id) => id !== 'osv') && (unknown.unnamed || unknown.rules.some((rule) => share(rule, s.ids)))) return undefined;
  }
  return same.length > 0 ? 'same' : 'version';
}

/** Why a finding that no row shows is gone. Undefined: that cannot be told, so it is not. */
function whyGone(s: Seen, { at, installed, answers }: SavedCheck, open: ReadonlyMap<string, Open>): GoneWhy | undefined {
  const fate = fateOf(s, installed, open);
  if (fate === undefined || fate === 'removed') return fate;
  // an answer from before says nothing about what changed since
  if (s.services.some((id) => answers[id]?.at !== at)) return undefined;
  if (fate === 'version') return fate;

  // the same version, and nobody names it any more: did they take it back, or change what it is about?
  const takenBack: boolean[] = [];
  for (const id of s.services) {
    if (id === 'osv') {
      const records = answers.osv!.records.filter(([number]) => s.osv.includes(number)).map(([, record]) => record);
      const isBack = records.map((record) => record.withdrawn === true || record.missing === true);
      // it could not be read again
      if (records.length === 0 || records.some((record, i) => record.unreadable && !isBack[i])) return undefined;
      takenBack.push(isBack.every(Boolean));
    } else {
      const list = (id === 'packagist' ? answers.packagist : answers['packagist-malware'])!.advisories;
      takenBack.push(!list.some((a) => a.name === s.package && share([a.id, ...a.aliases], s.ids)));
    }
  }
  return takenBack.every(Boolean) ? 'withdrawn' : 'not-covered';
}

/** Why a finding is there that lay did not know: the packages remember who had answered about them. */
function reasonOf(h: History, f: Pick<Found, 'ecosystem' | 'package' | 'versions' | 'lockfiles' | 'services'>): Seen['why'] {
  const keys = keysOf(f);
  const waiting = h.waiting.filter(([key]) => keys.includes(key));
  if (share(h.packages, keys) || waiting.some(([, silent]) => f.services.some((id) => !silent.includes(id)))) return 'advisory';
  if (waiting.length > 0) return waiting.some(([, , isAdded]) => isAdded) ? 'package' : 'start';
  return f.lockfiles.some((file) => h.places.includes(placeOf(f.ecosystem, file))) ? 'package' : 'start';
}

/** Places where lay has read a lockfile, and cannot now. */
function hiddenPlaces(h: History, installed: Installed): string[] {
  const places = new Set(installed.lockfiles.map((l) => placeOf(l.ecosystem, l.file)));
  return sorted([...h.places, ...moved(h, installed).map(([place]) => place)]).filter((place) => !places.has(place) && isHidden(manifestOf(place), splitPlace(place)[0], installed));
}

/** What is installed after a check, and who has answered about it. */
function remember(h: History, { installed }: SavedCheck, open: ReadonlyMap<string, Open>): Pick<History, 'places' | 'members' | 'packages' | 'waiting'> {
  const asked = new Set(h.packages);
  const before = new Map(h.waiting.map((w) => [w[0], w]));
  const packages: string[] = [];
  const waiting = new Map<string, Waiting>();
  for (const p of installed.packages) {
    const key = keyOf(p);
    const [, old, wasAdded] = before.get(key) ?? [];
    const silent = (open.get(key)?.silent ?? []).filter((id) => !old || old.includes(id));
    if (silent.length === 0 || asked.has(key)) packages.push(key);
    else waiting.set(key, [key, silent, waiting.get(key)?.[2] || (wasAdded ?? h.places.includes(placeOf(p.ecosystem, p.lockfile)))]);
  }
  const places = installed.lockfiles.map((l) => placeOf(l.ecosystem, l.file));
  // what cannot be read now is still there, as far as lay knows
  const hidden = hiddenPlaces(h, installed);
  const now = new Set([...packages, ...waiting.keys()]);
  return {
    places: sorted([...places, ...hidden]),
    members: [...installed.lockfiles.flatMap((l): History['members'] => (l.members ? [[placeOf(l.ecosystem, l.file), l.members]] : [])), ...h.members.filter(([place]) => hidden.includes(place))],
    packages: sorted([...packages, ...(hidden.length > 0 ? h.packages.filter((key) => !now.has(key)) : [])]),
    waiting: [...waiting.values(), ...(hidden.length > 0 ? h.waiting.filter(([key]) => !now.has(key)) : [])].sort((a, b) => compareStrings(a[0], b[0])),
  };
}

/** The history after a check. The same one when that check is in it already. */
export function mergeHistory(before: History | undefined, check: SavedCheck): History {
  if (before?.check === check.at) return before;
  const h = before ?? NO_HISTORY;
  // a date after this check comes from a clock that was wrong
  const past = (at: string): string => (Date.parse(at) > Date.parse(check.at) ? check.at : at);
  const { rows, open } = matchInstalled(check);
  const known = followed(h, check.installed);
  const unread = hiddenPlaces(h, check.installed);
  const seen: Seen[] = [];
  const again = new Set<Seen>();

  for (const found of findingsOf(rows)) {
    const old = known.filter((s) => isOf(s, found.ecosystem, found.package) && share(s.ids, found.ids)).sort((a, b) => compareStrings(a.first, b.first));
    old.forEach((s) => again.add(s));
    // where it may still be, and who was not asked about it as it is now: until both are known it is not gone
    const hidden = old.flatMap((s) => s.lockfiles).filter((file) => isHidden(file, found.ecosystem, check.installed));
    // it was installed before this was known of it: maybe also where lay cannot look now
    if (old.length === 0 && share(h.packages, keysOf(found))) hidden.push(...unread.filter((place) => splitPlace(place)[0] === found.ecosystem).map(manifestOf));
    const silent = keysOf(found).flatMap((key) => open.get(key)?.silent ?? []);
    const services = sorted([...found.services, ...old.flatMap((s) => s.services).filter((id) => silent.includes(id))]);
    seen.push({
      ...found,
      ids: sorted([...found.ids, ...old.flatMap((s) => s.ids)]),
      osv: sorted([...found.osv, ...(services.includes('osv') ? old.flatMap((s) => s.osv) : [])]),
      versions: sorted([...found.versions, ...(hidden.length > 0 ? old.flatMap((s) => s.versions) : [])]),
      lockfiles: sorted([...found.lockfiles, ...hidden]),
      services,
      first: past(old[0]?.first ?? check.at),
      why: old[0]?.why ?? reasonOf(h, found),
    });
  }

  const gone: Gone[] = [];
  for (const s of known) {
    if (again.has(s)) continue;
    const why = whyGone(s, check, open);
    if (why === undefined) seen.push({ ...s, first: past(s.first) });
    else gone.push(asGone(s, why, check.at));
  }

  const now = new Date(check.at);
  const by = (a: Named & { id: string }, b: Named & { id: string }): number => compareStrings(a.ecosystem, b.ecosystem) || compareStrings(a.package, b.package) || compareStrings(a.id, b.id);
  const isGone = (s: Snooze, ids: readonly string[]): boolean => gone.some((g) => isOf(g, s.ecosystem, s.package) && share(g.ids, ids));
  return {
    ...h,
    check: check.at,
    ...remember(h, check, open),
    seen: seen.sort(by),
    gone: [...gone.sort(by), ...goneBy({ ...h, gone: h.gone.map((g) => ({ ...g, at: past(g.at) })) }, now).filter((g) => !seen.some((s) => isOf(s, g.ecosystem, g.package) && share(s.ids, g.ids)))],
    // one that comes back has to be seen
    snoozes: h.snoozes
      // one that has ended hides nothing. It stays for long: the clock may have been wrong for one check
      .filter((s) => dayOf(new Date(now.getTime() - 365 * DAY_MS)) < s.until)
      .map((s) => ({ ...s, findings: s.findings.filter((f) => !isGone(s, f.ids)) }))
      .filter((s) => s.findings.length > 0),
  };
}

const asGone = ({ ecosystem, package: name, id, ids, versions }: Seen, why: GoneWhy, at: string): Gone => ({ ecosystem, package: name, id, ids, versions, at, why });

const isWithin = (at: string, days: number, now: Date): boolean => now.getTime() - Date.parse(at) <= days * DAY_MS;

/** What is gone, newest first, as long as it is listed. */
export const goneBy = (h: History, now: Date): Gone[] => h.gone.filter((g) => isWithin(g.at, GONE_DAYS, now));

/** Whether a row shows this finding. */
export const isShown = (s: Named & { ids: string[] }, rows: readonly Match[]): boolean => rows.some((row) => isOf(s, row.ecosystem, row.name) && row.advisories.some((j) => share(s.ids, numbersIn(row.ecosystem, j))));

/**
 * The findings of the last check that no row shows now, because the lockfiles changed or something could not be
 * looked at: those that are not installed any more, and those of which lay cannot say what became of them.
 * `answered`: who answered in that check. An answer from before says nothing about another version.
 */
export function unseen(h: History, installed: Installed, { rows, open }: Matches, answered: readonly ServiceId[]): { gone: Gone[]; open: Seen[] } {
  const gone: Gone[] = [];
  const kept: Seen[] = [];
  for (const s of followed(h, installed)) {
    if (isShown(s, rows)) continue;
    const fate = fateOf(s, installed, open);
    if (fate === 'removed' || (fate === 'version' && s.services.every((id) => answered.includes(id)))) gone.push(asGone(s, fate, h.check));
    else kept.push(s);
  }
  return { gone, open: kept };
}

/** Since when a row is new, and why. Undefined: it is not. */
export function whyNew(h: History, row: Match, now: Date): { why: 'advisory' | 'package'; first: string } | undefined {
  if (h.check === '') return undefined;
  const reasons = row.advisories.map((j): Pick<Seen, 'why' | 'first'> => {
    const known = h.seen.find((s) => isShown(s, [{ ...row, advisories: [j] }]));
    // a lockfile changed since the last check: the next one writes this down
    const change = (): Seen['why'] => reasonOf(h, { ecosystem: row.ecosystem, package: row.name, versions: [row.version], lockfiles: row.packages.map((p) => p.lockfile), services: j.said.map((s) => s.service) });
    return known ?? { why: change(), first: now.toISOString() };
  });
  const [newest] = reasons.filter((r) => r.why !== 'start' && isWithin(r.first, NEW_DAYS, now)).sort((a, b) => compareStrings(b.first, a.first) || compareStrings(a.why, b.why));
  return newest && { why: newest.why as 'advisory' | 'package', first: newest.first };
}

/** Whether a snooze is about this finding, as it was then: no worse, and not exploited since. */
const covers = (s: Snooze, j: Joined): boolean => !j.malware && s.findings.some((f) => share(f.ids, j.ids) && bySeverity(j.severity, f.severity) >= 0 && (f.exploited || !j.exploited));
const hides = (s: Snooze, row: Match): boolean => isOf(s, row.ecosystem, row.name) && !s.not?.includes(row.version) && row.advisories.every((j) => covers(s, j));

/** The snooze that hides a row now. One has to be about everything that is found in it. */
export const snoozeOf = (h: History, row: Match, now: Date): Snooze | undefined => h.snoozes.find((s) => dayOf(now) < s.until && hides(s, row));

export function addSnooze(h: History, row: Match, { until, reason, at }: Pick<Snooze, 'until' | 'reason' | 'at'>): History {
  const findings = row.advisories.map(({ ids, severity, exploited }) => ({ ids, severity, exploited }));
  const isReplaced = (s: Snooze): boolean => isOf(s, row.ecosystem, row.name) && s.version === row.version;
  return { ...h, snoozes: [...h.snoozes.filter((s) => !isReplaced(s)), { ecosystem: row.ecosystem, package: row.name, version: row.version, findings, until, reason, at }] };
}

/** Nothing hides this row any more. What was said for another version that is installed goes on for that one. */
export function removeSnooze(h: History, row: Match, { packages }: Pick<Installed, 'packages'>): History {
  const isThere = (s: Snooze): boolean => packages.some((p) => isOf(s, p.ecosystem, p.name) && p.version === s.version);
  return {
    ...h,
    snoozes: h.snoozes.flatMap((s): Snooze[] => {
      if (!hides(s, row)) return [s];
      return s.version === row.version || !isThere(s) ? [] : [{ ...s, not: [...(s.not ?? []), row.version] }];
    }),
  };
}
