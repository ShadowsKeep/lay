/**
 * Puts what is installed next to what the services said. Pure: the same check always gives the same rows.
 * Whatever cannot be compared is in `notChecked`. It never counts as "no match".
 */
import { compareStrings } from '../model/types.js';
import { whyNotSendable } from './gate.js';
import { MALWARE_ID, OSV_PAGE, SHARED_ID, urlOf } from './records.js';
import type { Advisory, Ecosystem, InstalledPackage, NotChecked, OsvRecord, Question, SavedCheck, ServiceId, Severity } from './types.js';
import { compareComposer, isMajorComposer, normalizeComposer, satisfies, upperBounds } from './versions/composer.js';
import { compareSemver, isMajorNpm, parseSemver } from './versions/npm.js';

/** The same vulnerability, from every service that knows it. */
export interface Joined {
  /** Every number it has, sorted. */
  ids: string[];
  /** Which service names it, by which number of its own. Sorted. */
  said: Array<{ service: ServiceId; id: string }>;
  /** The one to show: its title and its page. */
  best: Advisory;
  /** The worst that any service gives it. */
  severity: Severity;
  malware: boolean;
  exploited: boolean;
  /** No service could say more than its number. */
  unreadable: boolean;
}

export type Fix =
  /** Nothing is known for it, at any service this kind of package needs. */
  | { kind: 'found'; version: string; major: boolean }
  /** No advisory names a newer version without it. */
  | { kind: 'none-known' }
  /** There is a newer version, and lay cannot say that it is free of others. */
  | { kind: 'none-checked' };

export interface Match extends Question {
  /** Every place it is installed. */
  packages: InstalledPackage[];
  /** Worst first. */
  advisories: Joined[];
  fix: Fix;
}

/** What is not known about one version. */
export interface Open {
  /** Services that were not asked about it, or never answered. */
  silent: ServiceId[];
  /** The numbers of each rule of Packagist that lay cannot read. */
  rules: string[][];
  /** Packagist has an entry for the package that lay cannot even name. */
  unnamed: boolean;
}

export interface Matches {
  /** Sorted by ecosystem, name and version. */
  rows: Match[];
  /** By `keyOf`: the versions of which something is not known. */
  open: Map<string, Open>;
  notChecked: NotChecked[];
  /** Fixing versions OSV has to be asked about first. */
  wanted: Question[];
}

const WORST: Severity[] = ['critical', 'high', 'moderate', 'low', 'unrated'];
/** Not rated can be anything: it stands with high. */
const RANK: Record<Severity, number> = { critical: 0, high: 1, unrated: 1, moderate: 2, low: 3 };
export const bySeverity = (a: Severity, b: Severity): number => RANK[a] - RANK[b];

export const keyOf = ({ ecosystem, name, version }: Question): string => `${ecosystem}/${name}@${version}`;

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const list = out.get(key(item));
    if (list) list.push(item);
    else out.set(key(item), [item]);
  }
  return out;
}

/** What is known about one version. */
interface Known {
  advisories: Advisory[];
  /** Rules of Packagist lay cannot read. */
  rules: Advisory[];
  /** Packagist has an entry for this package that lay cannot even name. */
  unnamed: boolean;
  /** Services that were not asked, or never answered. */
  silent: ServiceId[];
}

/** The answers, ready to be looked up. */
function knowledge({ answers }: SavedCheck): (question: Question) => Known {
  const { osv, packagist, 'packagist-malware': malware } = answers;
  const asked = new Map(osv?.asked.map(([ecosystem, name, version, ids]) => [keyOf({ ecosystem, name, version }), ids]));
  const records = new Map<string, OsvRecord>(osv?.records);
  const names = new Set(packagist?.asked);
  const rules = groupBy([...(packagist?.advisories ?? []), ...(malware?.advisories ?? [])], (a) => a.name);
  const unnamed = new Set([...(packagist?.unreadable ?? []), ...(malware?.unreadable ?? [])]);

  const fromOsv = (id: string, { ecosystem, name }: Question): Advisory[] => {
    const record = records.get(id);
    if (record?.withdrawn) return [];
    const own = record?.advisories.filter((a) => a.ecosystem === ecosystem && a.name === name) ?? [];
    const readable = own.find((a) => a.affected.kind !== 'unreadable') ?? own[0];
    if (readable) return [readable];
    // OSV says that it holds for this version. Without its text it still does
    return [{ source: 'osv', ecosystem, id, aliases: [], name, severity: 'unrated', ...(id.startsWith('MAL-') && { malware: true as const }), title: '', url: urlOf(id, [], OSV_PAGE), affected: { kind: 'unreadable' } }];
  };

  return (question) => {
    const { ecosystem, name, version } = question;
    const ids = asked.get(keyOf(question));
    const known: Known = { advisories: ids?.flatMap((id) => fromOsv(id, question)) ?? [], rules: [], unnamed: false, silent: ids ? [] : ['osv'] };
    if (ecosystem === 'npm') return known;
    if (!names.has(name)) known.silent.push('packagist');
    if (!malware) known.silent.push('packagist-malware');
    known.unnamed = unnamed.has(name);
    for (const advisory of rules.get(name) ?? []) {
      const holds = advisory.affected.kind === 'composer' ? satisfies(version, advisory.affected.constraint) : 'unreadable';
      if (holds === true) known.advisories.push(advisory);
      else if (holds === 'unreadable') known.rules.push(advisory);
    }
    return known;
  };
}

const numbersOf = (a: Advisory): string[] => [a.id, ...a.aliases];

/** Advisories that share a number, directly or through another one, are one. */
function join(advisories: Advisory[], exploited: ReadonlySet<string>): Joined[] {
  let groups: Array<{ numbers: Set<string>; members: Advisory[] }> = [];
  for (const advisory of advisories) {
    const numbers = new Set(numbersOf(advisory));
    const same = groups.filter((g) => [...numbers].some((n) => SHARED_ID.test(n) && g.numbers.has(n)));
    groups = groups.filter((g) => !same.includes(g));
    groups.push({ numbers: new Set([...same.flatMap((g) => [...g.numbers]), ...numbers]), members: [...same.flatMap((g) => g.members), advisory] });
  }
  // Packagist's list of malware has no numbers. When another service says the same, that one says more
  if (groups.some((g) => !g.numbers.has(MALWARE_ID) && g.members.some((a) => a.malware))) {
    const list = groups.find((g) => g.numbers.has(MALWARE_ID));
    const other = groups.find((g) => g !== list && g.members.some((a) => a.malware))!;
    if (list) {
      groups = groups.filter((g) => g !== list);
      other.members.push(...list.members);
    }
  }
  const isEmpty = (a: Advisory): boolean => a.title === '' && a.severity === 'unrated';
  return groups
    .map(({ numbers, members }): Joined => {
      const [best] = [...members].sort(
        (a, b) => Number(isEmpty(a)) - Number(isEmpty(b)) || Number(a.source !== 'osv') - Number(b.source !== 'osv') || bySeverity(a.severity, b.severity) || compareStrings(a.id, b.id),
      );
      return {
        ids: [...numbers].sort(compareStrings),
        said: members.map((a) => ({ service: a.source, id: a.id })).sort((a, b) => compareStrings(a.service, b.service) || compareStrings(a.id, b.id)),
        best,
        severity: WORST.find((s) => members.some((a) => a.severity === s))!,
        malware: members.some((a) => a.malware === true),
        exploited: [...numbers].some((n) => exploited.has(n)),
        unreadable: members.every((a) => isEmpty(a) && a.affected.kind === 'unreadable'),
      };
    })
    .sort((a, b) => Number(b.malware) - Number(a.malware) || Number(b.exploited) - Number(a.exploited) || bySeverity(a.severity, b.severity) || compareStrings(a.best.id, b.best.id));
}

/** How versions of one ecosystem compare. `of` gives undefined for what is no version. */
interface Order<V> {
  of: (version: string) => V | undefined;
  compare: (a: V, b: V) => number;
  isMajor: (from: V, to: V) => boolean;
  isTest: (v: V) => boolean;
}

const NPM: Order<NonNullable<ReturnType<typeof parseSemver>>> = { of: parseSemver, compare: compareSemver, isMajor: isMajorNpm, isTest: (v) => v.pre.length > 0 };
const PHP: Order<string> = {
  of: (text) => {
    const version = normalizeComposer(text);
    // a branch has no place among versions
    return version?.startsWith('dev-') ? undefined : version;
  },
  compare: compareComposer,
  isMajor: isMajorComposer,
  isTest: (v) => v.includes('-') && !/-(?:patch|p)\d*$/i.test(v),
};

/** Lowest first. What is no version comes last. */
export function compareVersions(ecosystem: Ecosystem, a: string, b: string): number {
  const by = <V>(order: Order<V>): number => {
    const [x, y] = [order.of(a), order.of(b)];
    if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined);
    return order.compare(x, y);
  };
  return (ecosystem === 'npm' ? by(NPM) : by(PHP)) || compareStrings(a, b);
}

/** The versions in which these advisories say they are fixed, as they write them. */
function fixesIn(advisories: readonly Advisory[], version: string): string[] {
  return advisories.flatMap(({ affected }) => {
    if (affected.kind === 'composer') return upperBounds(version, affected.constraint);
    if (affected.kind !== 'osv') return [];
    return affected.entries.flatMap((e) => e.ranges.flatMap((events) => events.flatMap((event) => (event.at === 'fixed' ? [event.version] : []))));
  });
}

function findFix<V>(question: Question, order: Order<V>, advisories: readonly Advisory[], known: (q: Question) => Known, maySend: boolean): { fix: Fix; wanted: Question[] } {
  const from = order.of(question.version);
  if (from === undefined) return { fix: { kind: 'none-known' }, wanted: [] };
  // grows while it is walked: a version with a hole of its own leads to the one that fixes that
  const candidates: Array<{ q: Question; at: V }> = [];
  const add = (versions: string[]): void => {
    for (const version of versions) {
      const q = { ...question, version };
      const at = order.of(version);
      if (at === undefined || whyNotSendable(q) || order.compare(at, from) <= 0 || candidates.some((c) => order.compare(c.at, at) === 0)) continue;
      candidates.push({ q, at });
    }
  };
  add(fixesIn(advisories, question.version));
  const free: typeof candidates = [];
  const open: typeof candidates = [];
  for (const candidate of candidates) {
    const it = known(candidate.q);
    if (it.advisories.length > 0) add(fixesIn(it.advisories, candidate.q.version));
    else if (it.rules.length > 0 || it.unnamed || it.silent.some((id) => id !== 'osv')) continue;
    else (it.silent.length > 0 ? open : free).push(candidate);
  }
  // lowest first. A test version only for someone who has one, or when there is no other
  const last = (v: V): number => Number(order.isTest(v) && !order.isTest(from));
  const better = (a: { at: V }, b: { at: V }): number => last(a.at) - last(b.at) || order.compare(a.at, b.at);
  const best = free.sort(better)[0];
  const wanted = maySend ? open.filter((c) => !best || better(c, best) < 0).map((c) => c.q) : [];
  if (best) return { fix: { kind: 'found', version: best.q.version, major: order.isMajor(from, best.at) }, wanted };
  return { fix: { kind: candidates.length > 0 ? 'none-checked' : 'none-known' }, wanted };
}

const fixFor = (question: Question, ...rest: [readonly Advisory[], (q: Question) => Known, boolean]): { fix: Fix; wanted: Question[] } =>
  question.ecosystem === 'npm' ? findFix(question, NPM, ...rest) : findFix(question, PHP, ...rest);

const ecosystems: Ecosystem[] = ['npm', 'php'];

/** What the services know about what is installed. */
export function matchInstalled(check: SavedCheck): Matches {
  const known = knowledge(check);
  const exploited = new Set(check.answers.kev?.cves);
  const rows: Match[] = [];
  const wanted = new Map<string, Question>();
  const open = new Map<string, Open>();
  const notChecked = [...check.installed.notChecked];

  for (const packages of groupBy(check.installed.packages, keyOf).values()) {
    const [{ ecosystem, name, version, lockfile, line }] = packages;
    const question = { ecosystem, name, version };
    const miss = (reason: NotChecked['reason'], detail?: string, at = { lockfile, line }): void =>
      void notChecked.push({ what: name, file: at.lockfile, line: at.line, reason, ...(detail !== undefined && { detail }) });

    const kept = packages.filter((p) => p.notSent);
    for (const same of groupBy(kept, (p) => `${p.notSent!.reason} ${p.notSent!.detail ?? ''}`).values()) miss(same[0].notSent!.reason, same[0].notSent!.detail, same[0]);
    const sent = kept.length < packages.length;
    const it = known(question);
    if (it.silent.length + it.rules.length > 0 || it.unnamed) open.set(keyOf(question), { silent: it.silent, rules: it.rules.map(numbersOf), unnamed: it.unnamed });
    if (sent && it.silent.length > 0) miss('not-asked', it.silent.join(', '));

    const advisories = join(it.advisories, exploited);
    if (sent) {
      if (it.unnamed) miss('advisory-rule');
      const said = new Set(advisories.flatMap((j) => j.ids));
      for (const rule of it.rules) if (!numbersOf(rule).some((n) => said.has(n))) miss('advisory-rule', rule.id);
    }
    if (advisories.length === 0) continue;
    const { fix, wanted: more } = fixFor(question, it.advisories, known, sent);
    rows.push({ ...question, packages, advisories, fix });
    for (const q of more) wanted.set(keyOf(q), q);
  }

  const by = compareStrings;
  rows.sort((a, b) => ecosystems.indexOf(a.ecosystem) - ecosystems.indexOf(b.ecosystem) || by(a.name, b.name) || compareVersions(a.ecosystem, a.version, b.version));
  notChecked.sort((a, b) => by(a.what, b.what) || by(a.reason, b.reason) || by(a.detail ?? '', b.detail ?? ''));
  return { rows, open, notChecked, wanted: [...wanted.values()] };
}
