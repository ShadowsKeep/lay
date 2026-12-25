/** What the security check works with, from the lockfiles to the finished report. */

export type Ecosystem = 'npm' | 'php';

/** Who lay asks. npm packages need osv and kev, PHP packages need all four. */
export type ServiceId = 'osv' | 'packagist' | 'packagist-malware' | 'kev';

export type Severity = 'critical' | 'high' | 'moderate' | 'low' | 'unrated';

/** What one service says about one package. */
export interface Advisory {
  source: 'osv' | 'packagist' | 'packagist-malware';
  ecosystem: Ecosystem;
  id: string;
  /** GHSA, CVE and MAL numbers, sorted, without its own id. */
  aliases: string[];
  /** As the service writes it; PHP names in lower case. */
  name: string;
  severity: Severity;
  malware?: true;
  /** One line, at most 200 characters. */
  title: string;
  /** Made from the id, never taken from an answer. */
  url: string;
  affected: Affected;
}

export type RangeEvent = { at: 'introduced' | 'fixed' | 'last_affected' | 'limit'; version: string };

export type Affected =
  /** OSV has compared the version already: lay reads this for the versions that fix it. */
  | { kind: 'osv'; entries: Array<{ versions: string[]; ranges: RangeEvent[][] }> }
  /** Composer's own notation. lay compares. */
  | { kind: 'composer'; constraint: string }
  /** The package is known, the rule about its versions is not: never "no match". */
  | { kind: 'unreadable' };

/** Why a package is in no request. */
export type NotSentReason = 'not-from-registry' | 'other-registry' | 'other-source' | 'never-send' | 'version' | 'name';

export interface InstalledPackage {
  ecosystem: Ecosystem;
  /** The real name, not the alias it was installed under. */
  name: string;
  version: string;
  /** Relative to the project, with forward slashes. */
  lockfile: string;
  line: number;
  /** Only needed while developing. */
  dev: boolean;
  /** Listed in a package.json or composer.json of the project. */
  direct: boolean;
  /** Names of the packages that ask for it, sorted, at most 20. */
  parents: string[];
  /** The lockfile does not say which registry it came from. */
  originUnknown?: true;
  notSent?: { reason: NotSentReason; detail?: string };
}

export type NotCheckedReason =
  | NotSentReason
  | 'no-lockfile'
  | 'not-in-lockfile'
  | 'not-locked'
  | 'generated-folder'
  | 'lockfile-above'
  | 'unreadable'
  | 'linked-folder'
  | 'unknown-format'
  | 'left-out'
  | 'other-language'
  | 'too-many-files'
  | 'not-asked'
  | 'advisory-rule'
  | 'found-before';

export interface NotChecked {
  /** A file or a package: what the person names to accept it. */
  what: string;
  file?: string;
  line?: number;
  reason: NotCheckedReason;
  detail?: string;
}

/** What is installed, read from the lockfiles alone. */
export interface Installed {
  /** `members`: the other folders whose packages it holds, relative to the project. */
  lockfiles: Array<{ file: string; ecosystem: Ecosystem; format: string; members?: string[] }>;
  /** Sorted by ecosystem, name, version and lockfile. */
  packages: InstalledPackage[];
  /** Files. A package that is not sent says so itself. */
  notChecked: NotChecked[];
  /** Each package.json and composer.json that asks for packages, below a lockfile that cannot be read. `notChecked` names that one alone. */
  unheld?: string[];
  /** "npm/@acme/ui": the person's own packages in folders. Listed nowhere, and a name that stays here like the others. */
  own?: string[];
}

/** A package in one version: all that a service is ever told. */
export interface Question {
  ecosystem: Ecosystem;
  name: string;
  version: string;
}

/** The answer of a service, all of it, and when it was given. */
interface Answer {
  at: string;
}

export interface OsvRecord {
  /** As the first answer named it, so that a later check knows whether to fetch it again. */
  modified: string;
  advisories: Advisory[];
  /** Taken back by whoever wrote it: no finding. */
  withdrawn?: true;
  /** Fetched again at the next check, whatever its date. */
  unreadable?: true;
  /** OSV answered that it has no such record. */
  missing?: true;
}

export interface OsvAnswer extends Answer {
  asked: Array<[ecosystem: Ecosystem, name: string, version: string, ids: string[]]>;
  records: Array<[id: string, record: OsvRecord]>;
}

export interface PackagistAnswer extends Answer {
  /** Names. */
  asked: string[];
  advisories: Advisory[];
  /** Packages with an entry that cannot be read. */
  unreadable: string[];
}

export interface MalwareAnswer extends Answer {
  etag?: string;
  advisories: Advisory[];
  unreadable: string[];
}

export interface KevAnswer extends Answer {
  etag?: string;
  /** Of the list itself. */
  date: string;
  cves: string[];
}

export interface Answers {
  osv?: OsvAnswer;
  packagist?: PackagistAnswer;
  'packagist-malware'?: MalwareAnswer;
  kev?: KevAnswer;
}

/** security.json in the project's output folder. */
export interface SavedCheck {
  v: 1;
  /** Its `projectKey`: two projects can share an output folder. lay 0.6 did not write it. */
  project?: string;
  /** The options it was made with, for whoever reads the project again without any. */
  scope?: { config?: string; exclude?: string[] };
  /** The last try. Each answer has a date of its own. */
  at: string;
  installed: Installed;
  answers: Answers;
  failed: Partial<Record<ServiceId, { at: string; why: string }>>;
}

export type GroupId = 'malware' | 'exploited' | 'reached' | 'used' | 'unused' | 'dev';

export interface ReportRow {
  /** "npm/axios@1.13.0" */
  key: string;
  ecosystem: Ecosystem;
  package: string;
  version: string;
  severity: Severity;
  malware: boolean;
  exploited: boolean;
  dev: boolean;
  /** Worst first. `rating` is the severity as a finished word. */
  ids: Array<{ id: string; url: string; title: string; severity: Severity; rating: string }>;
  /** Every number of all of them, GHSA, CVE and others, in the same order. */
  numbers: string[];
  fix?: { version: string; major: boolean };
  sites: Array<{ file: string; line: number }>;
  /** Finished words for the line of the row. */
  head: { severity: string; fix: string };
  /** Finished lines below it. The first is about the worst of `ids`. */
  lines: string[];
  /** First seen in the last 7 days. `badge` is the finished word for it. */
  isNew: boolean;
  badge?: string;
  /** Stands for everything a person decides by. A snooze counts only for the row that was on the screen. */
  mark: string;
}

/** What the page asks a person. */
export interface Offer {
  /** Stands for every word of it and for the project. */
  mark: string;
  title: string;
  /** An empty one is a gap. */
  lines: string[];
  button: string;
  /** A second button, for the question about the daily check alone. */
  no?: string;
}

/** GET /api/security, and the answer to every button. */
export interface SecurityAnswer extends Report {
  /** A check is running. */
  busy?: true;
  /** What went wrong, or stands in the way. */
  problem?: string;
  /** What else a person should know. */
  notes: string[];
  /** False: every button is off, and `whyNot` says why. */
  canChange: boolean;
  whyNot?: string;
  /** Whether "Check now" needs no answer first. */
  canCheck: boolean;
  online: 'never' | 'off' | 'on';
  daily: boolean;
  offer?: Offer;
  /** The first and the last day a snooze can end on. */
  days: { first: string; last: string };
}

/** A package that had findings and has them no longer. */
export interface GoneRow {
  ecosystem: Ecosystem;
  package: string;
  versions: string[];
  /** The keys of the rows it had. */
  keys: string[];
  numbers: string[];
  why: 'version' | 'removed' | 'withdrawn' | 'not-covered';
  at: string;
  /** Finished words that go on after the name. */
  text: string;
}

/** What every surface shows: finished, in order. */
export interface Report {
  v: 1;
  /** False: no answer yet, or no lockfile lay could read. */
  ran: boolean;
  /** The lines above the groups. */
  first: string[];
  /** What would help: a first check, a new one, or switching asking on. Each surface says how that is done there. */
  wants?: 'ask' | 'again' | 'on';
  /** `text` goes on after `label`. */
  services: Array<{ id: ServiceId; label: string; at?: string; state: 'ok' | 'old' | 'missing'; text: string }>;
  /** Where the answers come from. */
  sources: string[];
  /** Groups without a row are left out. */
  groups: Array<{ id: GroupId; title: string; rows: ReportRow[] }>;
  /** Rows a person put off. `text` goes on after the name. */
  snoozed: { title: string; rows: Array<{ row: ReportRow; until: string; reason: string; text: string }> };
  gone: { title: string; rows: GoneRow[] };
  /** `text` is a sentence that goes on after `what`. */
  notChecked: Array<NotChecked & { text: string }>;
  /** The same under headings, in short. */
  missing: { title: string; groups: Array<{ reason: NotCheckedReason; title: string; names: string[] }> };
  /** `rows` counts the snoozed ones too; `packages` are those with a row that is not. */
  totals: { installed: number; asked: number; rows: number; packages: number };
}
