/** Turns a check and its history into what every surface shows: finished words, in order. Pure. */
import { createHash } from 'node:crypto';
import { clean } from '../mcp/shape.js';
import { compareStrings } from '../model/types.js';
import { type Fix, type Joined, type Match, bySeverity, keyOf, matchInstalled } from './match.js';
import { questionsOf } from './check.js';
import { GONE_DAYS, type Gone, type GoneWhy, type History, NEW_DAYS, NO_HISTORY, type Seen, goneBy, isShown, snoozeOf, unseen, whyNew } from './history.js';
import { MALWARE_ID } from './records.js';
import { SERVICES, servicesFor } from './saved.js';
import type { Answers, GoneRow, GroupId, Installed, NotChecked, NotCheckedReason, Report, ReportRow, SavedCheck, ServiceId, Severity } from './types.js';

const DAY_MS = 86_400_000;
/** After this many days an answer is old. */
export const OLD_DAYS = 7;

export const SERVICE_LABEL: Record<ServiceId, string> = {
  osv: 'OSV',
  packagist: 'Packagist',
  'packagist-malware': "Packagist's list of malware",
  kev: "CISA's list",
};

const TITLES: Record<GroupId, string> = {
  malware: 'MALWARE',
  exploited: 'KNOWN TO BE EXPLOITED',
  reached: 'REACHED FROM AN ENDPOINT OR PAGE',
  used: 'USED IN YOUR CODE, OR LAY CANNOT TELL',
  unused: 'NO DIRECT USE FOUND IN YOUR CODE',
  dev: 'DEVELOPMENT ONLY',
};
const GROUPS = Object.keys(TITLES) as GroupId[];

export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** "a, b, c and 2 more" */
export function firstOf(names: readonly string[], max: number, comma = ''): string {
  const more = names.length - max;
  return more > 0 ? `${names.slice(0, max).join(', ')}${comma} and ${more} more` : names.join(', ');
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "24 Dec 2026, 14:05", in the time of this computer. */
export function dayAndTime(iso: string): string {
  const d = new Date(iso);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** "24 Dec 2026", of a date or of "2026-12-24". */
export const dayText = (iso: string): string => dayAndTime(iso.length === 10 ? `${iso}T00:00:00` : iso).split(',')[0];

const HEADINGS: Record<NotCheckedReason, string> = {
  'not-from-registry': 'From git, a file, a folder or a web address, so not sent',
  'other-registry': 'From another registry, so not sent',
  'other-source': 'PHP packages from neither Packagist nor Drupal, so not sent',
  'never-send': 'Named in "neverSend", so not sent',
  version: 'In a version that cannot be looked up, such as a branch',
  name: 'With a name no public registry allows',
  'no-lockfile': 'Projects without a lockfile',
  'not-in-lockfile': 'Projects the lockfile above them does not hold',
  'not-locked': 'Asked for in package.json or composer.json, and not in the lockfile',
  'generated-folder': 'In folders for generated files, so not read',
  'lockfile-above': 'Projects with their lockfile above the folder that was checked',
  unreadable: 'Files and folders lay cannot read',
  'linked-folder': 'Links to folders outside the project, so not read',
  'unknown-format': 'Lockfiles in a format lay does not know',
  'left-out': 'Left out by the settings',
  'other-language': 'Languages lay does not check',
  'too-many-files': 'More files than lay looks through',
  'not-asked': 'Not asked about yet',
  'advisory-rule': 'With a rule about versions that lay cannot read',
  'found-before': 'Found before, and lay cannot tell what became of it',
};
/** Where the heading does not say it all. */
const WITH_DETAIL = new Set<NotCheckedReason>(['not-locked', 'unreadable', 'unknown-format', 'other-language', 'too-many-files', 'not-asked', 'advisory-rule', 'found-before']);

type Missing = Report['notChecked'][number];
export const nameOf = (n: Missing): string => `${n.what}${n.file === n.what && n.line !== undefined ? `:${n.line}` : ''}`;

/** The sentence about one thing that is not checked, after its name. */
function whyNot({ reason, detail }: NotChecked): string {
  const more = detail === undefined ? '' : ` (${detail})`;
  const texts: Record<NotCheckedReason, string> = {
    'not-from-registry': `installed from ${detail ?? 'somewhere else'}, not from a registry, so lay did not send its name`,
    'other-registry': `${detail === undefined ? 'may come from another registry' : `comes from the registry ${detail}`}, so lay did not send its name`,
    'other-source': 'comes neither from Packagist nor from Drupal, so lay did not send its name',
    'never-send': 'named in "neverSend", so lay did not send its name',
    version: 'installed in a version that cannot be looked up, such as a branch',
    name: 'has a name no public registry allows',
    'no-lockfile': 'lists packages, and there is no lockfile that says which versions are installed',
    'not-in-lockfile': 'is not part of the lockfile above it',
    'not-locked': `is asked for in ${detail ?? 'a project'}, and the lockfile does not have it`,
    'generated-folder': 'is in a folder for generated files (dist, build, out, worktrees), so lay did not read it. Check that folder',
    'lockfile-above': 'has its lockfile above the folder that was checked. Check that folder',
    unreadable: `cannot be read${more}`,
    'linked-folder': 'is a link to a folder outside this project, and lay does not follow it. Check that folder',
    'unknown-format': `has a format lay does not know${more}`,
    'left-out': 'left out by the settings',
    'other-language': `is a lockfile for ${detail ?? 'another language'}, which lay does not check`,
    'too-many-files': `has more files than lay looks through${more}`,
    'not-asked': `was not asked about yet${more}`,
    'advisory-rule': `has an advisory${more} whose rule about versions lay cannot read`,
    'found-before': `was found before with a known problem${more}, and lay cannot tell what became of it`,
  };
  return texts[reason];
}

const isExploited = (m: Match): boolean => m.advisories.some((j) => j.exploited);
const isMalware = (m: Match): boolean => m.advisories.some((j) => j.malware);
const isDev = (m: Match): boolean => m.packages.every((p) => p.dev);

const LEVELS: Severity[] = ['critical', 'high', 'unrated', 'moderate', 'low'];
/** The worst of them. One that nobody rated can be anything, and counts as high. */
const worst = (advisories: readonly Joined[]): Severity => LEVELS.find((level) => advisories.some((j) => j.severity === level))!;

function fixWords(fix: Fix, findings: number): string {
  if (fix.kind === 'none-known') return 'no fixed version known';
  if (fix.kind === 'none-checked') return 'no checked fix found';
  const what = findings === 1 ? 'it' : findings === 2 ? 'both' : `all ${findings}`;
  return `${clean(fix.version, 80)} fixes ${what}${fix.major ? ' (major version)' : ''}`;
}

function firstLine(advisories: readonly Joined[]): string {
  const [{ best, ids, unreadable }] = advisories;
  const cve = ids.find((id) => id.startsWith('CVE-') && id !== best.id);
  const numbers = [...(best.id === MALWARE_ID ? [] : [best.id]), ...(cve ? [cve] : [])].join(', ');
  const title = clean(best.title, 200);
  const it = unreadable ? `lay could not read the details of ${numbers}` : title === '' ? numbers : numbers === '' ? title : `${title} (${numbers})`;
  return advisories.length > 1 ? `${it}, and ${advisories.length - 1} more` : it;
}

const ratingOf = (severity: Severity): string => (severity === 'unrated' ? 'not rated' : severity);

/** Another one as soon as something changes that a person decides by. */
export const markOf = (m: Match): string =>
  createHash('sha256').update(JSON.stringify([keyOf(m), m.advisories.map((j) => [j.ids, j.severity, j.malware, j.exploited])])).digest('hex').slice(0, 16);

const NEW_WHY = { advisory: 'a new advisory', package: 'the package was added or changed' };

/** The `key` of its row. */
export const rowKey = (m: Match): string => `${m.ecosystem}/${clean(m.name, 220)}@${clean(m.version, 100)}`;

function rowOf(m: Match, news: ReturnType<typeof whyNew>): ReportRow {
  const [name, version] = [clean(m.name, 220), clean(m.version, 100)];
  const [malware, dev] = [isMalware(m), isDev(m)];
  const severity = worst(m.advisories);
  const parents = m.packages.some((p) => p.direct) ? [] : [...new Set(m.packages.flatMap((p) => p.parents))].sort(compareStrings).map((p) => clean(p, 220));
  const sites = new Map(m.packages.map((p) => [`${p.lockfile}:${p.line}`, { file: clean(p.lockfile, 300), line: p.line }]));
  return {
    key: rowKey(m),
    ecosystem: m.ecosystem,
    package: name,
    version,
    severity,
    malware,
    exploited: isExploited(m),
    dev,
    ids: m.advisories.map(({ best, severity: own }) => ({ id: best.id, url: best.url, title: clean(best.title, 200), severity: own, rating: ratingOf(own) })),
    numbers: [...new Set(m.advisories.flatMap(({ best, ids }) => [best.id, ...ids]))],
    ...(m.fix.kind === 'found' && { fix: { version: clean(m.fix.version, 80), major: m.fix.major } }),
    sites: [...sites.values()],
    head: { severity: ratingOf(severity), fix: fixWords(m.fix, m.advisories.length) },
    lines: [
      firstLine(m.advisories),
      ...(news ? [`New since ${dayText(news.first)}: ${NEW_WHY[news.why]}.`] : []),
      ...(malware ? ['This version was published with malicious code. Removing the package is not enough: passwords and keys on a computer that installed it may have been taken.'] : []),
      ...(parents.length > 0 ? [`Installed by ${firstOf(parents, 3)}.`] : []),
      ...(dev && (malware || isExploited(m)) ? ['Only needed while developing.'] : []),
    ],
    isNew: news !== undefined,
    ...(news && { badge: 'NEW' }),
    mark: markOf(m),
  };
}

function goneText(why: GoneWhy, versions: number, findings: number): string {
  if (why === 'removed') return 'the package was removed';
  if (why === 'version') return versions === 1 ? 'this version is not installed any more' : 'these versions are not installed any more';
  const [one, many] = why === 'withdrawn' ? ['its advisory was withdrawn', 'its advisories were withdrawn'] : ['its advisory is not about this version any more', 'its advisories are not about this version any more'];
  return findings === 1 ? one : many;
}

/** One line for a package, a reason and a day. `since`: it is not written down yet, so only the last check has a date. */
function goneRows(all: readonly Gone[], since: string): GoneRow[] {
  const groups = new Map<string, Gone[]>();
  for (const g of all) {
    const key = JSON.stringify([g.ecosystem, g.package, g.why, g.at]);
    groups.set(key, [...(groups.get(key) ?? []), g]);
  }
  return [...groups.values()].map((group): GoneRow => {
    const [{ ecosystem, package: given, why, at }] = group;
    const [name, versions] = [clean(given, 220), [...new Set(group.flatMap((g) => g.versions))].map((v) => clean(v, 100))];
    return {
      ecosystem,
      package: name,
      versions,
      keys: versions.map((version) => `${ecosystem}/${name}@${version}`),
      numbers: group.map((g) => (g.id === MALWARE_ID ? 'malware' : clean(g.id, 100))),
      why,
      at,
      text: `${goneText(why, versions.length, group.length)}, ${since}${dayText(at)}`,
    };
  });
}

/** The findings of which lay cannot say what became of them, a line for each package. */
function keptRows(all: readonly Seen[]): NotChecked[] {
  const packages = [...new Set(all.map((s) => `${s.ecosystem}/${s.package}`))];
  return packages.map((key) => {
    const own = all.filter((s) => `${s.ecosystem}/${s.package}` === key);
    const each = (of: (s: Seen) => string[]): string[] => [...new Set(own.flatMap(of))].sort(compareStrings);
    const files = each((s) => s.lockfiles);
    const severity = own.map((s) => s.severity).sort(bySeverity)[0];
    return { what: own[0].package, ...(files.length > 0 && { file: files[0] }), reason: 'found-before', detail: [firstOf(each((s) => s.versions), 3), ratingOf(severity), firstOf(files, 2)].filter(Boolean).join(', ') };
  });
}

export interface ReportInput {
  /** Asking online is switched off for this project. */
  off?: boolean;
  /** The last check. 'damaged': there was one. */
  check: SavedCheck | 'damaged' | undefined;
  /** What is installed now, when that is known. Default: what the check saw. */
  installed?: Installed;
  /** With the last check in it (`readFollowed`). */
  history?: History;
  now: Date;
}

const NOTHING: Installed = { lockfiles: [], packages: [], notChecked: [] };

/** Of what is found, the packages: a person mends those, not rows or advisories. */
const packagesIn = (rows: ReadonlyArray<{ ecosystem: string; package: string }>): number => new Set(rows.map((r) => `${r.ecosystem}/${r.package}`)).size;

/** Where answers come from, by whoever has to be named. */
const SOURCES: Record<ServiceId, string[]> = {
  osv: ['OSV (osv.dev)', 'GitHub Advisory Database (CC BY 4.0)'],
  packagist: ['Packagist (packagist.org)'],
  'packagist-malware': [],
  kev: ["CISA's list of exploited vulnerabilities"],
};

export function buildReport({ check: given, installed: seen, history = NO_HISTORY, now, off }: ReportInput): Report {
  const check = given === 'damaged' ? undefined : given;
  const installed = seen ?? check?.installed ?? NOTHING;
  const answers: Answers = check?.answers ?? {};
  const matches = matchInstalled({ v: 1, at: check?.at ?? '', installed, answers, failed: {} });

  const needed = servicesFor(installed);
  const isOld = (at: string): boolean => now.getTime() - Date.parse(at) > OLD_DAYS * DAY_MS;
  const daysSince = (at: string): number => Math.floor((now.getTime() - Date.parse(at)) / DAY_MS);
  const services = needed.map((id): Report['services'][number] => {
    const at = answers[id]?.at;
    const failure = check?.failed[id];
    const text = failure
      ? `could not be asked on ${dayAndTime(failure.at)}: ${clean(failure.why, 300)}. ${at === undefined ? 'None of its answers are here yet' : `Its answer of ${dayAndTime(at)} is used`}`
      : at === undefined
        ? 'not asked yet'
        : `asked on ${dayAndTime(at)}${isOld(at) ? `, which is ${count(daysSince(at), 'day')} ago` : ''}`;
    return { id, label: SERVICE_LABEL[id], ...(at !== undefined && { at }), state: at === undefined ? 'missing' : failure || isOld(at) ? 'old' : 'ok', text };
  });
  const dates = services.flatMap((s) => s.at ?? []).sort(compareStrings);

  const questions = questionsOf(installed);
  const knownToOsv = new Set(answers.osv?.asked.map(([ecosystem, name, version]) => keyOf({ ecosystem, name, version })));
  const knownToPackagist = new Set(answers.packagist?.asked);
  const asked = questions.filter((q) => knownToOsv.has(keyOf(q)) || (q.ecosystem === 'php' && knownToPackagist.has(q.name))).length;
  const complete = services.every((s) => s.state !== 'missing');
  const hasLockfile = installed.lockfiles.length > 0;
  const ran = hasLockfile && (questions.length > 0 ? asked > 0 : complete);
  const total = new Set(installed.packages.map(keyOf)).size;

  const failures = needed.flatMap((id) => {
    const failure = check?.failed[id];
    if (!failure) return [];
    const at = answers[id]?.at;
    return [`${SERVICE_LABEL[id]} could not be asked: ${clean(failure.why, 300)}. ${at === undefined ? 'None of its answers are here yet.' : `Its answer of ${dayAndTime(at)} is used.`}`];
  });

  const groupOf = (m: Match): GroupId => (isMalware(m) ? 'malware' : isExploited(m) ? 'exploited' : isDev(m) ? 'dev' : 'used');
  const all = matches.rows.map((m) => ({ group: groupOf(m), row: rowOf(m, whyNew(history, m, now)), snooze: snoozeOf(history, m, now) }));
  // the versions of one package are in order already
  const byWeight = (a: ReportRow, b: ReportRow): number => bySeverity(a.severity, b.severity) || compareStrings(a.package, b.package);
  const shown = all.filter((x) => !x.snooze);
  const groups = GROUPS.map((id) => ({ id, title: TITLES[id], rows: shown.flatMap((x) => (x.group === id ? [x.row] : [])).sort(byWeight) })).filter((g) => g.rows.length > 0);
  const snoozed = all
    .flatMap(({ row, snooze }) => (snooze ? [{ row, until: snooze.until, reason: clean(snooze.reason, 500) }] : []))
    .map((s) => ({ ...s, text: `until ${dayText(s.until)}: ${s.reason}` }))
    .sort((a, b) => byWeight(a.row, b.row));

  const answered = SERVICES.filter((id) => answers[id] !== undefined && answers[id].at === check?.at);
  const between = unseen(history, installed, matches, answered);
  const gone = [...goneRows(between.gone, 'since the check of '), ...goneRows(goneBy(history, now).filter((g) => !isShown(g, matches.rows)), '')];
  const kept = keptRows(between.open);

  const first: string[] = [];
  const isLate = ran && dates.length > 0 && isOld(dates[0]);
  const isAsking = given === 'damaged' || hasLockfile || !seen;
  const wants = !(ran ? isLate || off : isAsking) ? undefined : off ? 'on' : ran || given === 'damaged' ? 'again' : 'ask';
  if (!ran) {
    if (given === 'damaged') first.push('The last check cannot be read, so what it said is lost.');
    else if (hasLockfile || !seen) first.push('No answer yet.');
    else first.push('No lockfile lay can read was found here, so nothing was checked.');
  } else if (questions.length > 0) first.push(`Asked about ${count(asked, 'package')} on ${dayAndTime(dates[0])}.`);
  else if (total === 0) first.push('No package is in the lockfiles, so there was nothing to ask.');
  else first.push(`No package was asked about: ${total === 1 ? 'the only one is' : `all ${total} are`} private, or cannot be looked up.`);
  if (off) first.push('Asking online is off for this project.');
  if (isLate) first.push(`This check is ${count(daysSince(dates[0]), 'day')} old.`);
  first.push(...failures);
  if (history.damaged !== undefined && (history.isUnheard || !isOld(history.damaged))) {
    first.push(`The file with what was new, gone and snoozed could not be read. lay started again on ${dayText(history.damaged)}, and kept the old one as security-history.json.bad.`);
  }
  if (history.unread) {
    const next = history.unread === 'aside' ? 'lay starts again with the next check, and keeps the old one as security-history.json.bad.' : 'It does not look like one lay wrote, so lay does not replace it, and cannot check before it is moved or deleted.';
    first.push(`The file with what was new, gone and snoozed (security-history.json) cannot be read. ${next}`);
  }
  // what went since a check of long ago may have gone on any day since
  const isLongAgo = (g: GoneRow): boolean => now.getTime() - Date.parse(g.at) > GONE_DAYS * DAY_MS;
  const [newer, fewer, earlier] = [packagesIn(shown.flatMap((x) => (x.row.isNew ? [x.row] : []))), packagesIn(gone.filter((g) => !isLongAgo(g))), packagesIn(gone.filter(isLongAgo))];
  const [inNew, inGone] = [`new in the last ${NEW_DAYS} days`, `gone in the last ${GONE_DAYS} days`];
  if (newer > 0) first.push(`${count(newer, 'package')} ${inNew}${fewer > 0 ? `, ${fewer} ${inGone}` : ''}.`);
  else if (fewer > 0) first.push(`${count(fewer, 'package')} ${inGone}.`);
  if (earlier > 0) first.push(`${count(earlier, 'package')} gone since the check of ${dayText(history.check)}.`);
  if (kept.length > 0) first.push(`${count(kept.length, 'package')} that ${kept.length === 1 ? 'was' : 'were'} found before cannot be looked at now. ${kept.length === 1 ? 'It is' : 'They are'} under NOT CHECKED.`);
  const hidden = packagesIn(snoozed.map((s) => s.row));
  if (hidden > 0) first.push(shown.length > 0 ? `${count(hidden, 'package')} ${hidden === 1 ? 'is' : 'are'} snoozed.` : `Everything found is snoozed: ${count(hidden, 'package')}.`);
  if (shown.length > 0) first.push('Where your code uses these packages is not worked out yet.');
  else if (ran && hidden === 0 && questions.length > 0) first.push(complete && kept.length === 0 ? `None known for these packages on ${dayAndTime(dates[0])}.` : 'Nothing was found in the answers that are here.');

  const labelled = (n: NotChecked): NotChecked => {
    const detail = n.reason === 'not-asked' ? n.detail?.split(', ').map((id) => SERVICE_LABEL[id as ServiceId] ?? id).join(', ') : n.detail;
    return { ...n, ...(detail !== undefined && { detail: clean(detail, 200) }) };
  };
  // without any answer the first line says it for all of them
  const notChecked = [...matches.notChecked.filter((n) => ran || n.reason !== 'not-asked'), ...kept].map(labelled).map((n) => ({
    what: clean(n.what, 300),
    ...(n.file !== undefined && { file: clean(n.file, 300) }),
    ...(n.line !== undefined && { line: n.line }),
    reason: n.reason,
    ...(n.detail !== undefined && { detail: n.detail }),
    text: whyNot(n),
  }));
  const inShort = (n: Missing): string => (WITH_DETAIL.has(n.reason) && n.detail !== undefined ? `${nameOf(n)} (${n.detail})` : nameOf(n));
  const reasons = [...new Set(notChecked.map((n) => n.reason))].sort((a, b) => compareStrings(HEADINGS[a], HEADINGS[b]));
  return {
    v: 1,
    ran,
    first,
    ...(wants && { wants }),
    services,
    sources: needed.flatMap((id) => SOURCES[id]),
    groups,
    snoozed: { title: 'SNOOZED', rows: snoozed },
    gone: { title: 'GONE', rows: gone },
    notChecked,
    missing: { title: 'NOT CHECKED', groups: reasons.map((reason) => ({ reason, title: HEADINGS[reason], names: [...new Set(notChecked.filter((n) => n.reason === reason).map(inShort))] })) },
    totals: { installed: total, asked, rows: all.length, packages: packagesIn(shown.map((x) => x.row)) },
  };
}
