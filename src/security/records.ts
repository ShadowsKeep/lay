/**
 * Turns the answers of each service into advisories. The texts come from strangers: a field of the wrong kind
 * makes a record unreadable, which is counted and shown, and never makes it disappear without a word.
 */
import { isRecord } from '../system/runtime/util.js';
import type { Advisory, Affected, Ecosystem, RangeEvent, Severity } from './types.js';

/** A record's number, checked before it becomes part of an address. */
export const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,99}$/;
/** The numbers by which the services know each other's records. */
export const SHARED_ID = /^(?:GHSA|CVE|MAL)-[A-Za-z0-9-]{1,40}$/;
/** Stands where an advisory has its number. */
export const MALWARE_ID = 'packagist-malware';
const CVE = /^CVE-\d{4}-\d{4,}$/;
const MAX_NAME = 300;
const MAX_TITLE = 200;
const MAX_CONSTRAINT = 20_000;

type Json = Record<string, unknown>;

const isId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
const isName = (value: unknown): value is string => typeof value === 'string' && value.length <= MAX_NAME && /^[^\s\p{C}]+$/u.test(value);

export interface ParsedRecord {
  id?: string;
  advisories: Advisory[];
  /** Taken back by whoever wrote it. */
  withdrawn?: true;
  /** Why (a part of) the record cannot be tied to a package. */
  unreadable?: string;
}

const SEVERITIES = new Map<string, Severity>([
  ['critical', 'critical'],
  ['high', 'high'],
  ['moderate', 'moderate'],
  ['medium', 'moderate'],
  ['low', 'low'],
]);
const severityOf = (value: unknown): Severity => (typeof value === 'string' && SEVERITIES.get(value.toLowerCase())) || 'unrated';

function titleOf(value: unknown): string {
  if (typeof value !== 'string') return '';
  const line = value.slice(0, 10 * MAX_TITLE).replace(/[\s\p{C}]+/gu, ' ').trim();
  return [...line].slice(0, MAX_TITLE).join('');
}

const SAYS_WHAT_IS_WRONG = /n['’]t\b|\bnot\b|\bcould\b|vulnerab|attacker|malicious|improper|insufficient|bypass/i;

/**
 * The paragraph of a Drupal module's advisory that says what is wrong. The first one says what the module does, often
 * more follow about a part of it, and the last ones say what makes it less bad.
 */
function problemIn(paragraphs: string[]): string | undefined {
  const texts = paragraphs.filter((p) => !/^\s*#/.test(p));
  const end = texts.findIndex((p, i) => i > 0 && /mitigat/i.test(p));
  const [first, ...rest] = end < 0 ? texts : texts.slice(0, end);
  return rest.find((p) => SAYS_WHAT_IS_WRONG.test(p)) ?? rest[0] ?? first;
}

/** For a record without a title, as all of Drupal's are: the paragraph of its text that says most. */
function titleFrom(id: string, details: unknown): string {
  if (typeof details !== 'string') return '';
  const paragraphs = details.slice(0, 100 * MAX_TITLE).split(/\n\s*\n/).filter((p) => /\p{L}/u.test(p));
  const text = ((id.startsWith('DRUPAL-CONTRIB-') ? problemIn(paragraphs) : undefined) ?? paragraphs[0] ?? '')
    .slice(0, 10 * MAX_TITLE)
    .replace(/[\s\p{C}]+/gu, ' ')
    .replace(/^ ?(#+|[*+-]) /, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\\(?=[^\w\s])/g, '')
    .replace(/\\_/g, '_')
    .trim();
  const letters = [...text];
  return letters.length <= MAX_TITLE ? text : `${letters.slice(0, MAX_TITLE - 1).join('').replace(/\s+\S*$/, '')}…`;
}

/** `ids` without its own, and without numbers no other service uses. */
function aliasesOf(own: string, ids: unknown[]): string[] {
  const shared = ids.filter((id): id is string => typeof id === 'string' && id !== own && SHARED_ID.test(id));
  return [...new Set(shared)].sort();
}

/** Where OSV shows a record. */
export const OSV_PAGE = 'https://osv.dev/vulnerability/';
/** Where Packagist shows one, and a package. The desktop app lets these addresses out of its window: RECORDS in desktop/src-tauri/src/main.rs. */
export const PACKAGIST_RECORD = 'https://packagist.org/security-advisories/';
export const PACKAGIST_PAGE = 'https://packagist.org/packages/';

/** Made from the number, never taken from the answer: a service cannot put a link on lay's page. */
export function urlOf(id: string, aliases: string[], elsewhere: string): string {
  const ghsa = [id, ...aliases].find((a) => a.startsWith('GHSA-'));
  return ghsa ? `https://github.com/advisories/${ghsa}` : elsewhere + id;
}

const EVENTS = ['introduced', 'fixed', 'last_affected', 'limit'] as const;

/** The events of a range, or undefined when lay does not know what they mean. */
function eventsOf(range: Json): RangeEvent[] | undefined {
  if ((range.type !== 'SEMVER' && range.type !== 'ECOSYSTEM') || !Array.isArray(range.events)) return undefined;
  const out: RangeEvent[] = [];
  for (const event of range.events as unknown[]) {
    if (!isRecord(event) || Object.keys(event).length === 0) return undefined;
    for (const [key, version] of Object.entries(event)) {
      const at = EVENTS.find((e) => e === key);
      if (!at || typeof version !== 'string' || version === '') return undefined;
      out.push({ at, version });
    }
  }
  return out.some((e) => e.at === 'introduced') ? out : undefined;
}

type Entry = { versions: string[]; ranges: RangeEvent[][] };

/** One entry of `affected`, or undefined when its rule cannot be read. */
function entryOf(affected: Json): Entry | undefined {
  const versions = affected.versions ?? [];
  const given = affected.ranges ?? [];
  if (!Array.isArray(versions) || !versions.every((v) => typeof v === 'string') || !Array.isArray(given)) return undefined;
  const ranges: RangeEvent[][] = [];
  for (const range of given as unknown[]) {
    if (!isRecord(range)) return undefined;
    // commits, not versions. With nothing else to go by, the entry is unreadable
    if (range.type === 'GIT') continue;
    const events = eventsOf(range);
    if (!events) return undefined;
    ranges.push(events);
  }
  return versions.length > 0 || ranges.length > 0 ? { versions: versions as string[], ranges } : undefined;
}

/** Drupal's own list is "Packagist:https://packages.drupal.org/8". */
const ecosystemOf = (kind: string): Ecosystem | undefined => (kind === 'npm' ? 'npm' : kind === 'Packagist' || kind.startsWith('Packagist:') ? 'php' : undefined);

/** One record of OSV: an advisory for each npm and PHP package in it. */
export function parseOsv(text: string): ParsedRecord {
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch {
    return { advisories: [], unreadable: 'it is not JSON' };
  }
  if (!isRecord(record) || !isId(record.id)) return { advisories: [], unreadable: 'it has no number' };
  const { id } = record;
  if (typeof record.withdrawn === 'string') return { id, advisories: [], withdrawn: true };
  if (!Array.isArray(record.affected)) return { id, advisories: [], unreadable: 'it names no package' };

  /** undefined stands for an entry whose rule cannot be read. */
  const packages = new Map<string, { ecosystem: Ecosystem; name: string; entries: Array<Entry | undefined> }>();
  let unreadable: string | undefined;
  for (const affected of record.affected as unknown[]) {
    if (!isRecord(affected)) {
      unreadable = 'it has a package that cannot be read';
      continue;
    }
    // allowed: an entry about a repository only
    if (affected.package === undefined) continue;
    const { ecosystem: kind, name } = isRecord(affected.package) ? affected.package : ({} as Json);
    const ecosystem = typeof kind === 'string' ? ecosystemOf(kind) : undefined;
    if (typeof kind === 'string' && !ecosystem) continue;
    if (!ecosystem || !isName(name)) {
      unreadable = 'it has a package that cannot be read';
      continue;
    }
    const own = ecosystem === 'php' ? name.toLowerCase() : name;
    const found = packages.get(`${ecosystem}/${own}`) ?? { ecosystem, name: own, entries: [] };
    found.entries.push(entryOf(affected));
    packages.set(`${ecosystem}/${own}`, found);
  }
  if (packages.size === 0) unreadable ??= 'it names no npm or PHP package';

  const aliases = aliasesOf(id, Array.isArray(record.aliases) ? record.aliases : []);
  const common = {
    source: 'osv' as const,
    id,
    aliases,
    severity: severityOf(isRecord(record.database_specific) ? record.database_specific.severity : undefined),
    ...([id, ...aliases].some((a) => a.startsWith('MAL-')) && { malware: true as const }),
    title: titleOf(record.summary) || titleFrom(id, record.details),
    url: urlOf(id, aliases, OSV_PAGE),
  };
  const advisories: Advisory[] = [];
  for (const { ecosystem, name, entries } of packages.values()) {
    const readable = entries.filter((e) => e !== undefined);
    if (readable.length > 0) advisories.push({ ...common, ecosystem, name, affected: { kind: 'osv', entries: readable } });
    if (readable.length < entries.length) advisories.push({ ...common, ecosystem, name, affected: { kind: 'unreadable' } });
  }
  return { id, advisories, ...(unreadable !== undefined && { unreadable }) };
}

function parseList(text: string, whose: string): Json {
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    throw new Error(`the answer of ${whose} is not JSON`);
  }
  if (!isRecord(list)) throw new Error(`the answer of ${whose} is not a list of advisories`);
  return list;
}

/** PHP writes an empty object as an empty list. */
const orEmpty = (value: unknown): unknown => (Array.isArray(value) && value.length === 0 ? {} : value);

const ruleOf = (rule: unknown): Affected =>
  typeof rule === 'string' && rule.trim() !== '' && rule.length <= MAX_CONSTRAINT ? { kind: 'composer', constraint: rule } : { kind: 'unreadable' };

/** The answer of Packagist's advisory service. Throws when it is something else. */
export function parsePackagist(text: string): { advisories: Advisory[]; unreadable: string[] } {
  const byPackage = orEmpty(parseList(text, 'Packagist').advisories);
  if (!isRecord(byPackage)) throw new Error('the answer of Packagist is not a list of advisories');
  const advisories: Advisory[] = [];
  const unreadable: string[] = [];
  for (const [name, given] of Object.entries(byPackage)) {
    // PHP numbers the entries of a list that lost one
    const entries = isRecord(given) ? Object.values(given) : given;
    if (!isName(name) || !Array.isArray(entries)) {
      unreadable.push(titleOf(name).toLowerCase());
      continue;
    }
    for (const entry of entries as unknown[]) {
      if (!isRecord(entry) || !isId(entry.advisoryId)) {
        unreadable.push(name.toLowerCase());
        continue;
      }
      const id = entry.advisoryId;
      const sources = Array.isArray(entry.sources) ? (entry.sources as unknown[]) : [];
      const aliases = aliasesOf(id, [entry.cve, ...sources.map((s) => (isRecord(s) ? s.remoteId : undefined))]);
      advisories.push({
        source: 'packagist',
        ecosystem: 'php',
        id,
        aliases,
        name: name.toLowerCase(),
        severity: severityOf(entry.severity),
        title: titleOf(entry.title),
        url: urlOf(id, aliases, PACKAGIST_RECORD),
        affected: ruleOf(entry.affectedVersions),
      });
    }
  }
  return { advisories, unreadable };
}

/** Packagist's list of malware: a rule for each package. Throws when it is something else. */
export function parseMalware(text: string): { advisories: Advisory[]; unreadable: string[] } {
  const { filter } = parseList(text, 'Packagist');
  const list = isRecord(filter) ? orEmpty(filter.malware) : undefined;
  if (!isRecord(list)) throw new Error('the answer of Packagist is not its list of malware');
  const advisories: Advisory[] = [];
  const unreadable: string[] = [];
  for (const [given, rule] of Object.entries(list)) {
    const affected = ruleOf(rule);
    if (!isName(given) || affected.kind === 'unreadable') {
      unreadable.push(titleOf(given).toLowerCase());
      continue;
    }
    const name = given.toLowerCase();
    advisories.push({
      source: 'packagist-malware',
      ecosystem: 'php',
      // the list has no numbers of its own
      id: MALWARE_ID,
      aliases: [],
      name,
      severity: 'critical',
      malware: true,
      title: 'Packagist lists this version as malware',
      url: PACKAGIST_PAGE + name.split('/').map(encodeURIComponent).join('/'),
      affected,
    });
  }
  return { advisories, unreadable };
}

/** CISA's list of vulnerabilities known to be exploited: CVE number -> the day it was added. */
export function parseKev(text: string): { date: string; cves: Map<string, string>; unreadable: string[] } {
  const list = parseList(text, 'CISA');
  const date = new Date(typeof list.dateReleased === 'string' ? list.dateReleased : NaN);
  if (!Array.isArray(list.vulnerabilities) || Number.isNaN(date.getTime())) throw new Error('the answer of CISA is not its list');
  if (list.count !== list.vulnerabilities.length) throw new Error('the list of CISA is not complete');
  const cves = new Map<string, string>();
  const unreadable: string[] = [];
  for (const entry of list.vulnerabilities as unknown[]) {
    if (isRecord(entry) && typeof entry.cveID === 'string' && CVE.test(entry.cveID) && typeof entry.dateAdded === 'string') cves.set(entry.cveID, entry.dateAdded.slice(0, 10));
    else unreadable.push(isRecord(entry) ? titleOf(entry.cveID) : '');
  }
  return { date: date.toISOString(), cves, unreadable };
}
