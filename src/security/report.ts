/** Turns a check into what every surface shows: finished words, in order. Pure. */
import { clean } from '../mcp/shape.js';
import { compareStrings } from '../model/types.js';
import { type Fix, type Joined, type Match, bySeverity, keyOf, matchInstalled } from './match.js';
import { questionsOf } from './check.js';
import { MALWARE_ID } from './records.js';
import { servicesFor } from './saved.js';
import type { Answers, GroupId, Installed, NotChecked, NotCheckedReason, Report, ReportRow, SavedCheck, ServiceId, Severity } from './types.js';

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

function rowOf(m: Match): ReportRow {
  const [name, version] = [clean(m.name, 220), clean(m.version, 100)];
  const [malware, dev] = [isMalware(m), isDev(m)];
  const severity = worst(m.advisories);
  const parents = m.packages.some((p) => p.direct) ? [] : [...new Set(m.packages.flatMap((p) => p.parents))].sort(compareStrings).map((p) => clean(p, 220));
  const sites = new Map(m.packages.map((p) => [`${p.lockfile}:${p.line}`, { file: clean(p.lockfile, 300), line: p.line }]));
  return {
    key: `${m.ecosystem}/${name}@${version}`,
    ecosystem: m.ecosystem,
    package: name,
    version,
    severity,
    malware,
    exploited: isExploited(m),
    dev,
    ids: m.advisories.map(({ best, severity: own }) => ({ id: best.id, url: best.url, title: clean(best.title, 200), severity: own })),
    numbers: [...new Set(m.advisories.flatMap(({ best, ids }) => [best.id, ...ids]))],
    ...(m.fix.kind === 'found' && { fix: { version: clean(m.fix.version, 80), major: m.fix.major } }),
    sites: [...sites.values()],
    head: { severity: severity === 'unrated' ? 'not rated' : severity, fix: fixWords(m.fix, m.advisories.length) },
    lines: [
      firstLine(m.advisories),
      ...(malware ? ['This version was published with malicious code. Removing the package is not enough: passwords and keys on a computer that installed it may have been taken.'] : []),
      ...(parents.length > 0 ? [`Installed by ${firstOf(parents, 3)}.`] : []),
      ...(dev && (malware || isExploited(m)) ? ['Only needed while developing.'] : []),
    ],
  };
}

export interface ReportInput {
  /** Asking online is switched off for this project. */
  off?: boolean;
  /** The last check. 'damaged': there was one. */
  check: SavedCheck | 'damaged' | undefined;
  /** What is installed now, when that is known. Default: what the check saw. */
  installed?: Installed;
  now: Date;
}

const NOTHING: Installed = { lockfiles: [], packages: [], notChecked: [] };

export function buildReport({ check: given, installed: seen, now, off }: ReportInput): Report {
  const check = given === 'damaged' ? undefined : given;
  const installed = seen ?? check?.installed ?? NOTHING;
  const answers: Answers = check?.answers ?? {};
  const matches = matchInstalled({ v: 1, at: check?.at ?? '', installed, answers, failed: {} });

  const needed = servicesFor(installed);
  const isOld = (at: string): boolean => now.getTime() - Date.parse(at) > OLD_DAYS * DAY_MS;
  const services = needed.map((id): Report['services'][number] => {
    const at = answers[id]?.at;
    return { id, label: SERVICE_LABEL[id], ...(at !== undefined && { at }), state: at === undefined ? 'missing' : check?.failed[id] || isOld(at) ? 'old' : 'ok' };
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
  const first: string[] = [];
  // while asking is off, the plain command asks nothing: name the one that does
  const again = `Run "lay security${off ? ' --online on' : ''}" to ask`;
  if (!ran) {
    if (given === 'damaged') first.push(`The last check cannot be read, so what it said is lost. ${again} again.`);
    else if (hasLockfile || !seen) first.push(`No answer yet. ${again}.`);
    else first.push('No lockfile lay can read was found here, so nothing was checked.');
    first.push(...failures);
  } else {
    if (questions.length > 0) first.push(`Asked about ${count(asked, 'package')} on ${dayAndTime(dates[0])}.`);
    else if (total === 0) first.push('No package is in the lockfiles, so there was nothing to ask.');
    else first.push(`No package was asked about: ${total === 1 ? 'the only one is' : `all ${total} are`} private, or cannot be looked up.`);
    if (dates.length > 0 && isOld(dates[0])) first.push(`This check is ${count(Math.floor((now.getTime() - Date.parse(dates[0])) / DAY_MS), 'day')} old. ${again} again.`);
    first.push(...failures);
    if (matches.rows.length > 0) first.push('Where your code uses these packages is not worked out yet.');
    else if (questions.length > 0) first.push(complete ? `None known for these packages on ${dayAndTime(dates[0])}.` : 'Nothing was found in the answers that are here.');
  }

  const groupOf = (m: Match): GroupId => (isMalware(m) ? 'malware' : isExploited(m) ? 'exploited' : isDev(m) ? 'dev' : 'used');
  const groups = GROUPS.map((id) => ({
    id,
    title: TITLES[id],
    rows: matches.rows
      .filter((m) => groupOf(m) === id)
      .map(rowOf)
      // the versions of one package are in order already
      .sort((a, b) => bySeverity(a.severity, b.severity) || compareStrings(a.package, b.package)),
  })).filter((g) => g.rows.length > 0);

  const labelled = (n: NotChecked): NotChecked => {
    const detail = n.reason === 'not-asked' ? n.detail?.split(', ').map((id) => SERVICE_LABEL[id as ServiceId] ?? id).join(', ') : n.detail;
    return { ...n, ...(detail !== undefined && { detail: clean(detail, 200) }) };
  };
  return {
    v: 1,
    ran,
    first,
    services,
    groups,
    // without any answer the first line says it for all of them
    notChecked: matches.notChecked.filter((n) => ran || n.reason !== 'not-asked').map(labelled).map((n) => ({
      what: clean(n.what, 300),
      ...(n.file !== undefined && { file: clean(n.file, 300) }),
      ...(n.line !== undefined && { line: n.line }),
      reason: n.reason,
      ...(n.detail !== undefined && { detail: n.detail }),
      text: whyNot(n),
    })),
    totals: { installed: total, asked, rows: matches.rows.length },
  };
}
