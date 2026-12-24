# Security check: implementation plan

**Goal:** `lay security`, a Security tab and one AI tool that list the installed npm and PHP packages with a known
vulnerability, keep track of what is new, and show the path from an endpoint to the package.

**Architecture:** One folder, `src/security/`. lay reads the lockfiles itself, asks OSV and Packagist about the packages
after a yes, and saves what they answered in the project's output folder. One pure function turns that saved check into a
finished report (order, groups, wording); the command line, the page and the AI tool only print it.

**Tech stack:** TypeScript ESM on Node 22.12 or later, vitest, Preact. No new dependency: the built-in `fetch`, and the
`yaml` package lay already has for pnpm and yarn files.

**Spec:** [2026-12-24-security-check-design.md](../specs/2026-12-24-security-check-design.md). Read both.

**Execution:** one stage at a time, task by task, each step ticked when its test passes. Each stage ends in a stop where
the owner decides. Nothing is committed until the owner asks; then on a branch, one pull request per stage.

## Global constraints

- Nothing contacts a server before a yes for that project. Never started by `lay scan`, `lay check`, `lay serve` starting up,
  or an AI tool.
- A request carries names and versions of public packages and nothing else about the project: no path, no project name, no
  lockfile. The addresses are fixed in lay.
- lay never writes into the project and never runs its code.
- lay never says or suggests that something is safe, unreachable or not affected.
- What could not be checked is always listed, with the reason. A failed request is never "nothing found".
- The command line, the page and the AI tool give the same rows for the same saved check.
- Text from a server, a lockfile or a package name is hostile: capped, cleaned, never used as a file name or an object key
  (use `Map` and arrays of pairs; packages named `__proto__` and `constructor` exist).
- Tests make their lockfiles as text in a temporary folder. No vulnerable lockfile is committed, because a public
  repository would raise alerts for it. No test contacts a server: `fetch` is always passed in.
- No names, paths or scan results from the owner's own projects go into the repository.
- Docs change in the same stage as the behaviour.

## Decisions made in this plan

The design leaves these open. They are the author's calls and can be changed.

1. **In stage 1 `lay security` reads the lockfiles and does not scan the code.** Nothing in stage 1 uses the code, and a scan
   can take a minute. Stage 3 adds the scan.
2. **Everything about a project's check is in its output folder**, `security.json` (the check) and `security-settings.json`
   (the yes). Two files, so that a check that is still running cannot undo `--online off`. Nothing is shared between projects.
3. The daily check comes with the page in stage 2. The yes of stage 1 does not cover it, so stage 2 asks for it.
4. With no terminal (CI, a script) lay never asks. Without a yes it says how to give one and ends with 2.
5. With no answer at all, `lay security` ends with 2, also without `--fail-on`: it did not run. The same for a folder with no
   lockfile lay can read.
6. A no is not remembered: lay asks again next time. `--online off` is remembered, and then lay does not ask.
7. A `package.json` that lists packages and is not part of the lockfile above it is "not checked". The design counts it as
   covered, which would be silent about it.
8. `registry.npmjs.org`, `registry.yarnpkg.com` and the public mirror `registry.npmmirror.com` count as public. Any other
   registry means: not sent. lay takes only the registry lines from `.npmrc`, and the same from yarn's `.yarnrc.yml`,
   because yarn's lockfile does not say where a package came from.
9. A PHP package that is not sent (from git, a branch, a private source) is still compared with the PHP malware file,
   because that comparison happens on this computer.
10. One row for each package and version, listing every lockfile that has it.
11. In stages 1 and 2 there are four groups: malware, exploited, "used in your code, or lay cannot tell", and development only.
12. When two services disagree on severity, the highest counts. "Not rated" only when none of them rates it.
13. Below 1.0.0, a new middle number (0.4 to 0.5) is marked "major version" too, because it may break things in the same way.
14. Snoozing is done on the page only. The design names no command for it.
15. "Saw no other server framework" looks at every `package.json` in the scan, not only the app in question. That gives
    "cannot tell" more often, never a wrong "no path found".
16. PHP paths only exist after stage 4, so the trial of the groups on a Laravel project is done there.

## Review focus

Inputs the design does not name and people will meet. Each has a test in the task given.

- A project without any lockfile must not look clean (Task 11).
- A lockfile with merge conflict markers in it: "not checked", with the file named (Task 5).
- Packages named `__proto__`, `constructor` or `toString` (Tasks 4, 5 and 9).
- The connection breaks halfway through a check: the last answer stays, with its date (Task 9).
- A company registry that holds every package: nothing is sent, and the result says so instead of "none known" (Task 10).

## Files

| File in `src/security/` | Holds |
|---|---|
| `types.ts` | The types below. Nothing else. |
| `versions/npm.ts`, `versions/composer.ts` | Comparing versions |
| `installed/json.ts` | JSON with line numbers |
| `installed/npm-lock.ts`, `pnpm.ts`, `yarn.ts`, `bun.ts`, `composer.ts` | One reader for each lockfile kind |
| `installed/graph.ts` | Who installed a package, and development only |
| `installed/registries.ts` | Which registry `.npmrc` and `.yarnrc.yml` name |
| `installed/index.ts` | Finds the files, and says what is not checked |
| `net.ts` | The fixed addresses. The only file that contacts a server |
| `records.ts` | Turns answers into `Advisory` |
| `services.ts` | Asks each service: batches, pages, records |
| `saved.ts` | `security.json`, `security-settings.json` |
| `match.ts` | Installed packages against the answers, and the fixing version. Pure |
| `check.ts` | Runs a check: what to ask, in which order, what to keep |
| `report.ts`, `text.ts` | Order, groups, wording. Pure |
| `cli.ts` | `lay security` |

## The contract

```ts
export type Ecosystem = 'npm' | 'php';
export type ServiceId = 'osv' | 'packagist' | 'packagist-malware' | 'kev';
export type Severity = 'critical' | 'high' | 'moderate' | 'low' | 'unrated';

export interface Advisory {
  source: 'osv' | 'packagist' | 'packagist-malware';
  id: string;
  aliases: string[];          // GHSA, CVE and MAL numbers, sorted, without its own id
  name: string;               // PHP names in lower case
  severity: Severity;
  malware?: true;
  title: string;              // one line, at most 200 characters
  url: string;                // made from the id, never taken from an answer
  affected: Affected;
}
export type RangeEvent = { at: 'introduced' | 'fixed' | 'last_affected' | 'limit'; version: string };
export type Affected =
  | { kind: 'osv'; entries: Array<{ versions: string[]; ranges: RangeEvent[][] }> }   // OSV has compared; read for "fixed"
  | { kind: 'composer'; constraint: string }                                          // lay compares
  | { kind: 'unreadable' };

export type NotSentReason = 'not-from-registry' | 'other-registry' | 'other-source' | 'never-send' | 'version' | 'name';   // 'name': no valid package name
export interface InstalledPackage {
  ecosystem: Ecosystem;
  name: string;                              // the real name, not the alias
  version: string;
  lockfile: string;
  line: number;
  dev: boolean;
  originUnknown?: true;                      // the lockfile does not say which registry it came from
  direct: boolean;                           // listed in a package.json or composer.json of the project
  parents: string[];                         // names of the packages that ask for it, at most 20
  notSent?: { reason: NotSentReason; detail?: string };
}
export type NotCheckedReason =
  | NotSentReason
  | 'no-lockfile' | 'not-in-lockfile' | 'lockfile-above' | 'unreadable' | 'unknown-format' | 'left-out' | 'other-language' | 'too-many-files'
  | 'not-asked' | 'advisory-rule';
export interface NotChecked { what: string; file?: string; line?: number; reason: NotCheckedReason; detail?: string }
export interface Installed {
  lockfiles: Array<{ file: string; ecosystem: Ecosystem; format: string }>;
  packages: InstalledPackage[];              // sorted by ecosystem, name, version, lockfile
  notChecked: NotChecked[];                  // files; what is not sent is on the package
}

/** security.json */
export interface SavedCheck {
  v: 1;
  at: string;                                // the last try
  installed: Installed;
  answers: { osv?: OsvAnswer; packagist?: PackagistAnswer; 'packagist-malware'?: MalwareAnswer; kev?: KevAnswer };
  failed: Partial<Record<ServiceId, { at: string; why: string }>>;
}
interface Answer { at: string }              // when it was given, all of it
export interface OsvAnswer extends Answer {
  asked: Array<[ecosystem: Ecosystem, name: string, version: string, ids: string[]]>;   // fixing versions included
  records: Array<[id: string, record: { modified: string; advisories: Advisory[]; unreadable?: true }]>;
}
export interface PackagistAnswer extends Answer { asked: string[]; advisories: Advisory[]; unreadable: string[] }
export interface MalwareAnswer extends Answer { etag?: string; advisories: Advisory[]; unreadable: string[] }
export interface KevAnswer extends Answer { etag?: string; date: string; cves: string[] }

export type GroupId = 'malware' | 'exploited' | 'reached' | 'used' | 'unused' | 'dev';
export interface ReportRow {
  key: string;                               // "npm/axios@1.13.0"
  ecosystem: Ecosystem; package: string; version: string;
  severity: Severity; malware: boolean; exploited: boolean; dev: boolean;
  ids: Array<{ id: string; url: string; title: string; severity: Severity }>;   // worst first
  fix?: { version: string; major: boolean };
  sites: Array<{ file: string; line: number }>;
  head: { severity: string; fix: string };                  // finished words
  lines: string[];                                          // finished sentences below the row
}
export interface Report {
  v: 1;
  ran: boolean;                              // false: no answer yet, or nothing lay could read
  first: string[];                           // the lines above the groups, finished
  services: Array<{ id: ServiceId; label: string; at?: string; state: 'ok' | 'old' | 'missing' }>;
  groups: Array<{ id: GroupId; title: string; rows: ReportRow[] }>;    // empty groups are left out
  notChecked: Array<{ what: string; file?: string; text: string }>;
  totals: { installed: number; asked: number; rows: number };
}
```

Stage 2 adds `isNew`, `badge`, `snoozed` and `gone`; stage 3 adds `path`.

---

# Stage 1: the rows

### Task 1: Clear the old version away
- [ ] Copy of the old code and plan in the git-ignored work folder. Remove `zip.ts`, `store.ts`, `update.ts`, the measuring
  script, `test/helpers/zip.ts` and their tests. Keep `records.ts` and `net.ts` with the tests that still apply.
  `writeFileAtomic` stays in `src/system/persist.ts`.
- [ ] `types.ts` as in the contract. Typecheck.

### Task 2: npm versions
**Files:** `versions/npm.ts`; test `test/security-npm-versions.test.ts`.

**Produces:** `parseSemver(text: string): Semver | undefined` (missing parts count as 0, text after `+` ignored),
`compareSemver(a: Semver, b: Semver): number`, `isExactNpm(text: string): boolean` (three numbers; what may be sent),
`isMajorNpm(from: Semver, to: Semver): boolean`.

- [ ] Tests: the order of versions given at semver.org; numbers longer than 15 digits; `1.0` against `1.0.0`; `not-a-version`,
  `^1.0.0`, `1.0` and a web address are not exact.

### Task 3: Composer versions
**Files:** `versions/composer.ts`; test `test/security-composer-versions.test.ts`.

**Produces:** `normalizeComposer(text: string): string | undefined`, `compareComposer(a: string, b: string): number` (both
normalized), `satisfies(version: string, constraint: string): boolean | 'unreadable'`,
`upperBounds(version: string, constraint: string): string[]` (the versions after `<` in the parts that hold for `version`).

Composer rules that tests alone would not show:

- Versions have four numbers; `v` in front is dropped; the order is `dev`, `alpha`, `beta`, `RC`, none, `patch`.
- `<1.2.3` and `>=1.2.3` mean 1.2.3 **as a dev version**, so 1.2.3-beta1 is not below `<1.2.3` but is included in
  `>=1.2.3`. `<=` and `>` take it as written.
- "or" is `|` or `||`. "and" is a comma or a space. ` - ` with spaces is a range whose short upper end covers everything
  below the next number.
- `^`, `~`, `1.2.*`, `*`, `=`, `==`, `!=` and `<>` are used too. `@dev` and similar at the end are dropped.
- A branch (`dev-main`) equals only the same branch. The malware file names branches.
- A part that cannot be read gives `'unreadable'`, unless the other parts settle the answer without it.

- [ ] Tests: a table of version, rule, answer for each line above, and `>=13.0.0,<13.46.0|<12.77.0` with 12.76.0,
  12.77.0, 13.0.0 and 13.46.0.
- [ ] By hand, not in the repository: every GHSA record in OSV's PHP list that also has a Packagist rule. For each version
  OSV writes out, lay's answer to the rule is the same, or the difference is explained in the work record. Delete the
  downloaded files afterwards.

### Task 4: JSON with line numbers
**Files:** `installed/json.ts`; test `test/security-json.test.ts`.

**Produces:** `parseJsonLines(text: string): { value: unknown; lineOf(o: object): number }`, `JsonError` with `line`. `lineOf`
is the line of the key that holds the object or array. Reads trailing commas and comments (`bun.lock`). At most 200 levels
deep. Objects have no prototype.

- [ ] Tests: the same value as `JSON.parse` for a `package-lock.json` of real size made in the test; 10 MB in under 5
  seconds (loose, because test machines are slow); lines are right after strings with escaped line breaks; `__proto__`
  as a key is an ordinary key; broken text throws with the line.

### Task 5: npm lockfiles
**Files:** `installed/npm-lock.ts`, `pnpm.ts`, `yarn.ts`, `bun.ts`, `graph.ts`; test `test/security-lockfiles.test.ts`.

**Produces:** each exports a `LockReader`:

```ts
export interface LockInput { file: string; text: string; manifests: Map<string, Record<string, unknown>> }  // folder, relative to the lockfile -> package.json
export interface LockResult { format: string; packages: InstalledPackage[]; covers?: Set<string> }          // folders of package.json files it holds, when it says so
export type LockReader = (input: LockInput) => LockResult;   // throws LockError(reason, detail)
```

One table in the test, one line for each rule, with `file text -> packages`:

| Rule | Kinds |
|---|---|
| Name, exact version, line, who asks for it | all: `package-lock` 1, 2, 3, `npm-shrinkwrap`, pnpm 6 and 9, yarn 1 and later, `bun.lock` |
| An alias gives the real name | all |
| `@scope/name`, and a package nested in another | all |
| The same package in two versions: two entries | all |
| `link: true`, `workspace:` and `file:` to a folder of the project: the user's own code, left out | all |
| `dev: true` is development only; `devOptional` is not | npm |
| Development only follows from walking every `package.json`: reached only through `devDependencies` | pnpm, yarn, bun |
| The walk meets something it cannot find: not development only | pnpm, yarn, bun |
| Two YAML documents in one file: both read | pnpm |
| `name@1.0.0(react@18.0.0)` is `name` 1.0.0; `name@work:1.0.0` is from the registry called `work`, so from another one | pnpm |
| A patched package (`patch:`) is the package underneath, with its version | yarn |
| git, file or web address: `not-from-registry` | all |
| Another registry in the address: `other-registry`, with its host and nothing else of the address | npm, pnpm (`tarball`), yarn, bun |
| A workspace has two entries, `link: true` and its own folder: only keys with `node_modules/` are installed packages | npm |
| A `package.json` counts as held by the lockfile only when all its `name@range` pairs are in it | yarn 1 |
| Unknown `lockfileVersion`: `unknown-format`, with the number. Known: npm 1 to 3, pnpm 6 and 9, yarn 1 and 4 to 10, bun 0 to 3 | all |
| Merge conflict markers, broken text, more than 64 MB: `unreadable`, with the line where known | all |
| Packages named `__proto__`, `constructor`, `toString` | all |

- [ ] Red for each kind, implement, green. YAML goes through `yaml` with the `failsafe` schema (a version is text, never a
  number), `mapAsMap` and `maxAliasCount: 0`; yarn 1 has its own reader.

### Task 6: composer.lock, registries, and finding the files
**Files:** `installed/composer.ts`, `installed/registries.ts`, `installed/index.ts`; `src/system/types.ts` and
`src/system/runtime/config.ts` (`security.neverSend`); tests `test/security-installed.test.ts`,
`test/security-lockfiles.test.ts`.

**Produces:** `readInstalled(root: string, config: LayConfig): Installed`. Never throws.

composer.lock: `packages`, and `packages-dev` as development only; `v` in front dropped; `dev-main` and other branches
are `version`; `dist.type: "path"` is `not-from-registry`; from Packagist when `notification-url` is on `packagist.org`,
from Drupal when it is on `packages.drupal.org`, otherwise `other-source`.

`registriesOf(text: string, kind: 'npmrc' | 'yarnrc' | 'pnpm-workspace'): { all?: string; scopes: Map<string, string> }` gives hosts only. No other
part of those files leaves the function, because they can hold passwords. A line lay cannot resolve (`${ACME_REGISTRY}`), or a
file it cannot read, counts as another registry. The error of a parser is never shown: it can quote the line.

`security.neverSend` fails closed. When `lay.config.json` cannot be parsed, or `security` or `neverSend` has the wrong type,
`lay security` makes no request and ends with 2: the names in it may be the ones that must not go out.

Finding: walk the whole folder with lay's own ignore list only (`createIgnore(undefined, root)`), then apply the
project's settings to say what they leave out. If the project's settings were applied first, those files would be
missing without a word.

| Situation | Reason | Text |
|---|---|---|
| `package.json` or `composer.json` that lists packages, no lockfile at or above it | `no-lockfile` | no lockfile, so lay cannot tell which versions are installed |
| A `package.json` below a lockfile that does not hold it | `not-in-lockfile` | not part of the lockfile above it, so lay cannot tell which versions are installed |
| The nearest lockfile is above the scanned folder, in the same repository | `lockfile-above` | its lockfile is above the scanned folder |
| A package the manifest asks for and its lockfile does not have | `not-locked` | asked for in package.json, and the lockfile does not have it |
| A lockfile in `dist`, `build`, `out` or `worktrees` | `generated-folder` | in a folder for generated files, so not read |
| Broken, too large | `unreadable` | cannot be read (line 210) |
| `bun.lockb`, pnpm 5 and older, any unknown number | `unknown-format` | lay cannot read this format |
| In a folder the settings leave out | `left-out` | left out by lay.config.json |
| `Cargo.lock`, `go.sum`, `poetry.lock`, `uv.lock`, `Pipfile.lock`, `Gemfile.lock`, `packages.lock.json`, `mix.lock`, `pubspec.lock`, `Podfile.lock`, `Package.resolved`, `gradle.lockfile` | `other-language` | lay cannot read Rust packages yet (and so on) |
| git, file or web address | `not-from-registry` | not sent: installed from git (a file, a web address) |
| Another registry | `other-registry` | not sent: comes from another registry (npm.example.com) |
| PHP package from elsewhere | `other-source` | not sent: comes from neither Packagist nor Drupal |
| Named in `security.neverSend` | `never-send` | not sent: lay.config.json says so |
| `dev-main` | `version` | not sent: has no version that can be compared |
| The walk stopped at its limit | `too-many-files` | lay stopped looking after 250,000 files |

- [ ] Tests, one for each line of the table, and:
  - `npm-shrinkwrap.json` wins over `package-lock.json`;
  - `package-lock.json` and `yarn.lock` side by side: `packageManager` decides, without it both are read;
  - a lockfile covers the folders below it, down to the next lockfile;
  - a PHP project without the PHP pack gets its packages;
  - an `include` of `packages/a` still reads the lockfile at the top, because it covers that folder;
  - a private scope in `.npmrc` and in `.yarnrc.yml`; an `.npmrc` with a password next to it, which must not appear anywhere in
    the result.
- [ ] Red, implement, green.

### Task 7: Ask the services
**Files:** `net.ts`, `records.ts`, `services.ts`; tests `test/security-net.test.ts`, `test/security-records.test.ts`,
`test/security-services.test.ts`.

**Produces:**
- `net.ts`: `ADDRESSES`, `fetchText(url, { fetch, maxBytes, body?, etag?, … })`. A request that fails without an answer, or with
  429 or 5xx, is tried once more after a second. Node's limit for one connection attempt goes from 250 ms to 3 seconds.
- `records.ts`: `parseOsv` gives the advisories for npm and PHP packages, `parsePackagist` also reads the empty answer `[]`,
  `parseMalware(text)` reads `{"filter":{"malware":{name: rule}}}`.
- `services.ts`: `askOsv(questions: Question[], ask: Ask): Promise<Array<Array<{ id: string; modified: string }>>>`,
  `fetchRecords(ids, before, ask)`, `askPackagist(names, ask)`, `fetchMalware(before, ask)`, `fetchKev(before, ask)`, with
  `Question { ecosystem; name; version }`.

- [ ] Tests, against a local server that records every request:
  - the body of each request, word for word: names and versions, nothing else, and only the headers of `net.ts`;
  - 1,000 in one request and 1,001 in two; answers stay with their question; `next_page_token` is followed for the right
    question; more than 50 pages is an error;
  - an answer with another length, without `results`, or with a strange id is refused as a whole;
  - a last gate: a name that does not fit npm's or Composer's rules for names, or a version that is not exact, throws before any
    request;
  - a record with the same date is not fetched again; 404 or an unreadable record is kept as unreadable and fetched again next
    time; any other failure fails the service. The date is the one of the first answer, not the record's own;
  - Packagist: at most 500 names in one request, names encoded; a name that is not in the answer is fine; a name in the
    answer nobody asked about is left out;
  - malware: a branch, `*`, an answer of another shape is refused; `304` keeps what was there.

### Task 8: What was agreed, and the saved check
**Files:** `saved.ts`, `src/store/outdir.ts` (both names in `MODEL_NAMES`, `looksLikeLay` and `assertPlainOutput`); tests
`test/security-saved.test.ts`, `test/output-guards.test.ts`.

**Produces:** `readSettings(outDir): Settings`, `writeSettings(outDir, s)`, `readCheck(outDir): SavedCheck | 'damaged' | undefined`,
`writeCheck(outDir, c)`, with `Settings { online?: { at: string; services: ServiceId[] } | 'off' }`.
`servicesFor(installed: Installed): ServiceId[]`: npm needs `osv` and `kev`; PHP also needs both of Packagist.
`agreed(s: Settings, needed: ServiceId[]): boolean`.

- [ ] Tests: settings that are broken, of another version, or name an unknown service agree to nothing; a yes for npm does not
  cover PHP; a damaged check is said and never read as "nothing found"; both files are refused when they are a link or
  somebody else's; a folder that holds them is still lay's.

### Task 9: Match, fix, and run a check
**Files:** `match.ts`, `check.ts`; tests `test/security-match.test.ts`, `test/security-check.test.ts`.

**Produces:**
- `matchInstalled(check: SavedCheck): Matches`, pure, with
  `Matches { rows: Match[]; notChecked: NotChecked[]; wanted: Question[] }`,
  `Match { ecosystem; name; version; packages: InstalledPackage[]; advisories: Joined[]; fix: Fix }`,
  `Fix = { kind: 'found'; version: string; major: boolean } | { kind: 'none-known' } | { kind: 'none-checked' }` and
  `Joined { ids: string[]; best: Advisory; severity; malware; exploited }`. `wanted` holds the fixing versions OSV was not asked
  about yet.
- `runCheck(o: { installed: Installed; before?: SavedCheck; fetch: Fetch; now: () => Date; onProgress? }): Promise<SavedCheck>`.
  Never throws for a failed service.

Rules:

- Two advisories for one package are the same when they share any GHSA, CVE or MAL number.
- `best` is OSV's, for its title and address; otherwise Packagist's.
- Exploited: any of its CVE numbers is in the CISA list.
- The fix: gather `fixed` versions (OSV) and `upperBounds` (Packagist) of the advisories found, keep those above the installed
  version, ask OSV about them, and take the lowest one that OSV, Packagist and the malware file have nothing on. A version found
  affected adds the fixes of its own advisories. After 3 rounds: `none-checked`. No candidate at all: `none-known`.
- A fix is named only when it was fully checked: every service that kind of package needs has answered, and no Packagist rule for
  the package is unreadable. Otherwise `none-checked`.
- **Every number OSV gives for a package is a row,** unless its record was withdrawn. A record that does not name the package counts
  as one that cannot be read, never as no match.
- An unreadable rule of Packagist: `advisory-rule`, naming the advisory. Never "no match".
- A package OSV or Packagist was not asked about in the answer in use: `not-asked`.
- A service's answer is replaced only by a whole new one. For OSV that is the first question and its records. A failed round about
  fixing versions only gives `none-checked`, so that it cannot throw away what was found.

- [ ] Tests: axios 1.13.0 is never told to go back to 0.36.0; a fix that has a hole of its own is passed over for the
  next one; `last_affected` only gives no fix; a prerelease is not offered to someone on a normal version when a normal
  one exists; joined through a CVE; joined through a third record; a PHP malware version, branch and `*`; an unreadable PHP
  rule is named; a record that could not be read still gives a row.
- [ ] Tests of a whole check with a made-up server: no private name in any request, for a project that holds one of every
  `NotSentReason`; each service failing alone keeps its old answer, date and reason; a break after the first of three OSV
  requests keeps the old answer; a second check fetches only changed records.

### Task 10: Texts and order
**Files:** `report.ts`, `text.ts`; test `test/security-report.test.ts`.

**Produces:** `buildReport(input: { check: SavedCheck | undefined; installed?: Installed; now: Date }): Report`, pure, and
`formatReport(r: Report, format: 'text' | 'md' | 'json'): string`.

| When | Words |
|---|---|
| Titles | `MALWARE`, `KNOWN TO BE EXPLOITED`, `USED IN YOUR CODE, OR LAY CANNOT TELL`, `DEVELOPMENT ONLY` |
| One advisory, several | `-> 2.1.4 fixes it`, `-> 2.1.4 fixes all 3`, followed by ` (major version)` when it is one |
| No fix | `no fixed version known`, or `no checked fix found` |
| Below a row | the worst advisory's title and number, `and 2 more`; the lockfile lines; `Installed by package-c.` |
| Malware | `this version was published with malicious code`, and below: `Removing the package is not enough: passwords and keys on a computer that installed it may have been taken.` |
| No severity | `not rated` |
| Record not readable | `lay could not read the details of GHSA-...` |
| First line | `Asked about 810 packages on 24 Dec 2026, 14:05.` The oldest date of the answers in use |
| Below it, once | `Where your code uses these packages is not worked out yet.` |
| Older than 7 days | `This check is 9 days old. Run "lay security" to ask again.` |
| A service failed | `OSV could not be asked: api.osv.dev could not be reached. Its answer of 20 Dec 2026, 09:00 is used.`, or `None of its answers are here yet.` |
| No match | `None known for these packages on 24 Dec 2026, 14:05.` Never "safe", "clean", "secure" or a green mark |
| Nothing was sent | `No package was asked about.` and why. Never "none known" |
| Not checked | grouped by reason in `text`, at most 5 names each and how many more; all of them in `md` and `json` |

Order inside a group: critical, high and not rated together, moderate, low; then name; then version.

- [ ] Tests compare whole outputs: a full example; no answer; one failed service with and without an older answer; nothing
  found; a company registry that holds everything. One test goes through every text the code can produce and fails on
  `safe`, `clean`, `secure`, `unaffected`, `not affected` and `unreachable`.
- [ ] Titles and names pass through `clean()` of `src/mcp/shape.ts` in every format, and `|` is escaped in `md`.

### Task 11: `lay security`
**Files:** `cli.ts`, `src/cli-main.ts` (`case 'security'`, usage text, `CliIO.ask` and `CliIO.fetch`); tests
`test/security-cli.test.ts`, `test/no-write.test.ts`.

`lay security [dir] [--format text|md|json] [--online on|off] [--fail-on malware|exploited|critical|high]
[--accept-unchecked <package or file>]... [--out <dir>] [--config <file>] [--exclude <x>]...`

**Produces:** `exitCode(r: Report, failOn: FailOn | undefined, accepted: string[]): { code: 0 | 1 | 2; why: string[] }`.

The question names the services, how many names go to each, that they see the computer's internet address, how many packages are
not sent, the npm scopes whose origin the lockfile does not show (at most 10, and how many more), how to name private packages, and that a yes holds for this project until
`--online off`. Only `y` or `yes` is a yes.

| Situation | With `--fail-on high` | Without |
|---|---|---|
| A finding at or above the level | 1 | 0 |
| The same, and something not checked | 1, and the not checked list is printed | 0 |
| No answer; no lockfile lay can read; wrong folder; bad option | 2 | 2 |
| The check is over 7 days old, or a service this project needs has failed. `--accept-unchecked` does not cover this | 2 | 0 |
| Something not checked | 2 | 0 |
| The same, accepted by its exact package or file name | 0 | 0 |
| An accepted name that is not in the list | 0, with a note | 0, with a note |
| High, development only | 0, and says how many were left out | 0 |
| Development only, malware or exploited | 1 | 0 |
| Not rated | 1 (also with `critical`) | 0 |

- [ ] Tests: one for each line. Also: before a yes no request is made, whatever the options; a no makes none and is asked again
  next time; no terminal and no yes says how to use `--online on` and asks nothing; `--online off` makes none and shows the last
  answer; a new PHP lockfile asks again; `--format json` prints the `Report` and nothing else on stdout; `lay check` gives
  what it gave before; nothing in the project changes.

### Task 12: The AI tool
**Files:** `src/mcp/tools.ts`, `src/mcp/projects.ts`; `skills/lay/SKILL.md` and `plugins/lay/skills/lay/SKILL.md` (identical);
tests `test/mcp.test.ts` (tool list), `test/security-mcp.test.ts`.

Tool `security`, read-only: `project`, `group`, `limit` (1 to 50, default 20), `offset`. Description:
`Installed packages with known vulnerabilities, fixes, and what was not checked.`

Row: `<group> <severity> <package> <version> fix=<version|none> ids=<ids> [dev] at <file:line>`. Name and version are separate
fields: `pkg@1.0.0-rc.dev` would be taken for an e-mail address and blanked by `redactSecrets`.

- [ ] Tests: the same keys in the same order as `--format json`; no check gives a hint for the user
  (`run "lay security" in a terminal`) and makes no request; a title with invisible characters and one with "ignore
  previous instructions" come out cleaned and as data; the answer names the date of the check and `notChecked`; a lockfile
  written after the check is in `changedSinceScan`.

### Stop: end of stage 1
- [ ] README (one section, with the question it asks and `NODE_USE_ENV_PROXY=1` for people behind a proxy), `docs/SAFETY.md`
  (what is sent, to whom, when, how to stop it, and which lines of `.npmrc` and `.yarnrc.yml` are read), `docs/AI.md`,
  `docs/DESIGN.md`, `CHANGELOG.md`, usage text.
- [ ] Look for the terms of OSV and Packagist for tools like this. Not clear: tell the owner before releasing.
- [ ] Run it on public packages: `intercom/intercom-php` 5.0.2 is malware and an old `drupal/webform` has dozens of advisories, all not rated (OSV gives no rating for Drupal).
- [ ] Typecheck, build, all tests, one fresh review of the whole change. The owner decides on a release.
- [ ] The trial uses a temporary folder with public packages. Not lay itself: that yes belongs to the owner.

---

# Stage 2: keeping track

### Task 13: History
**Files:** `history.ts`, `src/store/outdir.ts` (`security-history.json` and `security-history.json.bad`, as in Task 8); tests `test/security-history.test.ts`,
`test/output-guards.test.ts`.

**Produces:**

```ts
export interface History {
  v: 1;
  since: Partial<Record<ServiceId, string>>;  // first answer of that service
  packages: string[];                         // "npm/name@version" at the last check
  seen: Seen[]; gone: Gone[]; snoozes: Snooze[];
}
interface Seen { ecosystem: Ecosystem; package: string; ids: string[]; versions: string[]; lockfiles: string[]; services: ServiceId[]; first: string; why: 'start' | 'advisory' | 'package' }
interface Gone { ecosystem: Ecosystem; package: string; id: string; at: string; why: 'version' | 'removed' | 'withdrawn' | 'not-covered' }
interface Snooze { ecosystem: Ecosystem; package: string; ids: string[]; severity: Severity; exploited: boolean; until: string; reason: string; at: string }

export interface HistoryView { new: Map<string, 'advisory' | 'package'>; hidden: Map<string, Snooze>; gone: Gone[] }   // keys: ReportRow.key

export function mergeHistory(prev: History | undefined, now: Date, installed: Installed, matches: Matches): History;
export function historyView(h: History, now: Date): HistoryView;   // what is new, gone and hidden, for buildReport
export function loadHistory(outDir: string): Promise<History | undefined>;
export function changeHistory(outDir: string, change: (h: History | undefined) => History): Promise<History>;   // under withLock
```

The history is merged when the report is built, and saved only by the command line and the page. So the AI tool shows the same
rows and changes nothing. A lock file next to it keeps two writers apart.

- [ ] Tests:
  - the first check marks nothing new; adding PHP later marks nothing new either (`since` is kept for each
    service);
  - new for 7 days and not on day 8; the reason is "new advisory" or "package added or changed";
  - the same finding under another number (first a GHSA, later a CVE) stays one finding;
  - a version change that is still affected stays the same finding, with its first date;
  - gone, once for each of the four reasons (for a package that is still there in the same version lay fetches the record
    once more: withdrawn, or it no longer covers this version); listed for 30 days and not on day 31; back again counts as new;
  - a finding is gone only when every service that reported it has answered since: when only Packagist failed, its findings are
    "not checked", not "withdrawn";
  - its lockfile became unreadable, or the package is no longer sent: not checked, not gone, and its first date is kept;
  - a snooze belongs to the package and the advisories shown then, not to the version: moving to another version with
    the same advisories stays snoozed;
  - a snooze hides the row until its date; a new advisory, a higher severity, or exploited brings it back; malware
    cannot be snoozed; the end of the list counts what is hidden;
  - a damaged history is said, kept as `security-history.json.bad`, and started again;
  - `lay security` and the AI tool give the same rows when run one after the other, and the AI tool does not change the
    file.

### Task 14: The page's buttons
**Files:** `service.ts`, `src/server/index.ts` (`Route.changes?: true`, `ServerOptions.security`,
`RunningServer.watchers(): number`), `src/cli-main.ts` (`runServe`, the `--host` warning); tests
`test/security-server.test.ts`, `test/server.test.ts`.

**Produces:** `GET /api/security` gives `Report & { busy?: string; canChange: boolean; online: boolean; daily: boolean; offer?: string[] }`. With
`changes: true`: `POST /api/security/check` `{ services }` (the services the page named when it asked), `/snooze` `{ row, until, reason }`, `/unsnooze`
`{ row }` (`row` is the key in the report; the server looks up the package and its advisories), `/settings` `{ online, daily }`.

One check for every route with `changes`, before its handler:

| Request | Answer |
|---|---|
| lay listens on the network (`--host`) | 403, `the buttons are off while lay listens on the network; use "lay security" in a terminal` |
| No `Origin`, or `null` | 403 |
| `Origin` whose host and port are not those of the `Host` header | 403 |
| Any content type but `application/json` | 415 |
| Body over 64 KB, or fields of the wrong kind | 400 |

`Origin` is compared with `Host`, which lay already limits to this computer's names. This also works when VS Code
forwards the page to another port.

- [ ] Tests: one for each line, sent to **every** route that has `changes`, found by going through the route table, so
  that a new route is covered by itself; another port on `localhost` is refused; the page's own request works; a snooze
  needs a reason and a date in the next 365 days; two presses on "check now" start one; a yes covers only the services that were named.
- [ ] The daily check: `Settings.online.daily`, and `lay security --daily on|off`. The page's question names it; a yes from stage 1
  does not cover it. A timer every hour, only with a page connected (`watchers() > 0`) and the last check over 24 hours ago. Test with a fake clock: no page, no request.
- [ ] After a check or a snooze the server sends its usual change message, so that every open page reads the rows
  again.
- [ ] The `--host` warning also says that others can read the list of vulnerabilities.

### Task 15: Follow the lockfiles
**Files:** `src/cli-main.ts` (`runServe`); test `test/security-watch.test.ts`.

- [ ] Test: with `--watch`, writing a new `composer.lock` makes the page read the lockfiles again, and new packages are "not asked"
  until the next check. No request is made. The same for `package-lock.json`, and for a lockfile that is deleted.

### Task 16: The Security tab
**Replaced** by Task 30 of [the new look](2026-12-24-new-look.md), so that the screen is built once. What follows is kept
as the list of what it has to do. Stage 2 can be built and released without a page, but
snooze is only on the page, so nobody can use it before that task. The comparison of the three surfaces at the end of
this stage moves there too.

**Files:** `ui/src/components/SecurityView.tsx`, `ui/src/hash.ts`, `ui/src/components/App.tsx`, `ui/src/api.ts`,
`ui/src/styles.css`; tests `ui/src/hash.test.ts`, `ui/src/security.test.ts`.

- [ ] The ninth tab, `security`, key 9, address `#tab=security&row=<key>`. Everything shown comes from the report as it
  is: no sorting, counting or wording in the page. Test: the page's words are all in the report.
- [ ] Left: the groups with their rows. Right: the row's lines, its advisories with links (`rel="noopener noreferrer"`),
  its lockfile sites, and snooze. Below: snoozed, gone, not checked, and the sources by name: OSV, GitHub Advisory
  Database (CC BY 4.0), Packagist, CISA. A help text says that Next.js server actions and middleware are not known to
  lay (used from stage 3).
- [ ] No answer yet: the question's text and one button. While it runs: `busy`, read again every 2 seconds.
- [ ] With the keyboard alone: arrows through the rows, Enter opens the details, Escape goes back. Severity is a word,
  not only a colour. Add both to `ACCESSIBILITY.md`.
- [ ] Look at it in a real browser and in the VS Code extension: no answer, rows, a snooze, a check that fails.

### Stop: end of stage 2
- [ ] One test runs the command line, the page and the AI tool on the same check and compares the keys, the order and the
  words.
- [ ] README, `docs/SAFETY.md`, `ACCESSIBILITY.md`, `vscode/README.md`, `CHANGELOG.md`. Typecheck, build, all tests. The
  owner decides on a release.

---

# Stage 3: paths in JavaScript and TypeScript

### Task 17: Where a request enters
**Files:** `src/system/types.ts` and `src/system/runtime/store.ts`
(`SystemNode.starts?: { calls: EntityId[]; loads: EntityId[] }`, kept by `canonicalNode` and joined when two packs emit
the same node), `src/system/packs/expo-router/common.ts` (`emitEndpoints`), `src/system/packs/next/index.ts`,
`src/system/packs/twenty/index.ts` and `manifest.ts`; tests `test/security-starts.test.ts`,
`test/system-twenty.test.ts`.

`starts` says where a request enters the code. It is separate from `entity`, which decides who owns a piece of code:
giving Twenty's endpoints an `entity` would move links that are right today.

| Node | `calls` | `loads` |
|---|---|---|
| Next.js, Astro and Expo Router endpoints | the handler function | its file |
| Next.js pages (`next:screen`) | the symbol tagged `default-export` in the file | the file |
| Twenty endpoints | the handler function, also when it is imported from another file | the function's file and the handler's file |
| Astro pages, Expo screens, Inertia pages | nothing: they get no `starts` | |

- [ ] `FunctionDef` gets `handler?: { rel: string; name: string }`; `handlerModule` already finds the file and drops the
  name. A handler written in place has no name: `calls` stays empty and `loads` holds the file.
- [ ] Tests: one for each line. A re-exported handler (`export { GET } from './x'`) and a default export without a name
  give `loads` only. In all existing System tests only the new field may differ: no link and no owner moves.

### Task 18: The search
**Files:** `uses.ts`; test `test/security-uses.test.ts`.

**Produces:**

```ts
export interface UsesResult {
  // the number is the place in installed.packages
  uses: Map<number, Use[]>;
  paths: Map<number, Path>;
  noPath: Set<number>;                       // used, and everything in Task 19's first table holds
  noUse: Set<number>;                        // no use found, and lay could have seen one
  cannotTell: Map<number, string>;           // why. A package in none of these is "cannot tell" as well
}
export interface Use { file: string; line: number; only?: 'one of several versions' }
export interface Path { strength: 'calls' | 'loads'; start: string; signIn: boolean; steps: Array<{ label: string; file: string; line: number }> }
export function findUses(system: SystemModel, code: ModelIndex, installed: Installed): UsesResult;
```

- One search for each strength from **all** starting points at once, breadth first, each piece of code visited once.
  That finds the shortest path to every package in one go. `findPaths` answers one pair at a time and would run
  thousands of times.
- "Calls" follows `calls`, `references` and `renders`. "Loads" follows `imports` between files, dynamic ones and
  re-exports included. Both skip `typeOnly` and stop at `ext:`.
- Starting points and relations are taken in order of their id, so two runs give the same path.
- At most 500,000 pieces of code; above that the search stops, and every package without a path gets an entry in
  `cannotTell`.
- The lockfile readers add what each workspace gets under which name (`deps`, and `top` for what any of them can import).
- `lay security` now scans the code first, as `lay scan` does; a failed scan is an error here.
- `ext:<name>` becomes an installed package through the workspace of the importing file: its `deps`, then the lockfile's
  `top`. Neither: every installed version of that name, marked `one of several versions`.
- Uses in files tagged `test` do not count, unless the file is a starting point.
- `signIn` when the endpoint's `attrs.auth` is `true`, or its `middleware` has `auth` or `auth:...`.

- [ ] Tests: each strength; "calls" wins when both exist; a type-only import gives no path; through a barrel file;
  `await import()`; an endpoint in a folder called `tests`; an alias; two versions in two workspaces; a loop; the same
  result twice; 50,000 pieces of code in under 5 seconds.

### Task 19: The three answers
**Files:** `uses.ts`, `report.ts`; tests `test/security-uses.test.ts`, `test/security-report.test.ts`.

"Cannot tell" is what a package gets unless something else is shown. A package goes into `noPath`, and its row says "No
path found from the endpoints lay knows.", only when **all** of these hold. In every other case the row says
`lay cannot tell what reaches this:` and the reason.

| Must hold | Otherwise |
|---|---|
| Every workspace with a use of the package has a starting point | `lay found no endpoints here.` |
| No `package.json` lists `express`, `fastify`, `hono`, `koa`, `@nestjs/core`, `@remix-run/*`, `@sveltejs/kit` or `nuxt` | `it does not read Express endpoints.` |
| The search finished | `the search stopped early.` |
| No `include` or `exclude` leaves code out | `lay.config.json leaves some code out.` |

| Group | Rule |
|---|---|
| `reached` | it has a path. Line: `POST /checkout -> src/pay.ts:42 -> package-a          (calls)`, with `needs a sign-in` when `signIn` |
| `used` | everything that is in no other group: a use without a path, and every package lay cannot judge |
| `used`, files not read | `lay does not read 143 .vue files here, so it cannot say whether your code uses this.` |
| `used`, code left out | `lay.config.json leaves some code out, so lay cannot say whether your code uses this.` |
| `used`, PHP before stage 4 | `Where your code uses this is not worked out yet.` |
| `used`, several versions | `lay cannot tell which version this import gets: 1.2.0 or 2.0.0.` |
| `unused` | it is in `noUse`: no use, no unread files, no code left out, and lay looked. `Listed in your package.json. No import found.`, or `Installed by package-c, which GET /report reaches. It may use this.` Those come first |
| `dev` | development only, and no use outside tests. With a use it goes to that group, marked `development` |

- [ ] Tests: a PHP package in this stage, and a package used only in a folder the settings leave out, are both "cannot
  tell" and in `used`; an empty `UsesResult` puts every package there; a Next.js sample with a path of each strength;
  Express, a command-line tool and a Vue project get "cannot tell"; every line of both tables; an app with Next.js and
  Express in two workspaces gets "cannot tell".
- [ ] The words test of Task 10 covers the new sentences.

### Stop: end of stage 3
- [ ] **Try the groups.** Ask the owner which public Next.js project to download, naming its size. If nearly everything
  lands in `reached`, stop and change the rule with the owner.
- [ ] README (the example of the design), `docs/PACKS.md` (`starts`), `docs/AI.md`, `CHANGELOG.md`. Typecheck, build,
  all tests. The owner decides on a release.

---

# Stage 4: paths in PHP

### Task 20: Packs can report uses
**Files:** `src/system/types.ts`, `src/system/runtime/store.ts`, `src/system/kit/format.ts` (`LAY_FEATURES` gets
`package-uses`), `docs/PACKS.md`; tests `test/system-runtime.test.ts`, `test/kit.test.ts`.

**Produces**, on `PackEmitter`:

```ts
/** A use of an installed package. `endpoint` and `steps` when a route reaches it: the call sites in order, the use last. */
packageUse(use: { ecosystem: 'php'; package: string; site: Evidence; endpoint?: string; steps?: Evidence[] }): void;
/** How far the search went. Without it, lay says it cannot tell. */
usesSearched(r: { ecosystem: 'php'; complete: boolean; why?: string }): void;
```

Both end up in
`SystemModel.packageUses?: { uses: PackageUse[]; searched: Array<{ pack: string; ecosystem: 'php'; complete: boolean; why?: string }> }`.
At most 20,000 uses; beyond that `complete` is false. A pack gives facts only: there is no field for an address, a
severity or a version.

- [ ] Tests: a use with a site outside the project is refused like every other site; order does not depend on the packs'
  order; a pack that needs `package-uses` is refused by an older lay with the usual sentence.

### Task 21: The PHP pack keeps the steps
**Files:** `library-src/php/project.ts`, `flow.ts`, `index.ts`, `meta.json` (version 1.1.0,
`requires: ["parsers", "package-uses"]`), `library/php.mjs` (from `npm run build:library`); test
`test/php-pack.test.ts`.

- [ ] `Project` reads each app's `composer.lock` and gets
  `packageOf(fqcn: string, app: App | undefined): string | undefined`: the longest namespace that fits. A namespace two
  packages share gives nothing.
- [ ] `Walk` gets `uses: Array<{ package: string; site: Evidence; steps: Evidence[] }>` and `cutOff: boolean`, next to
  `effects`, not as a new `Effect`: effects become links on the map, and these must not. `follow` is given the call site
  and keeps the list of sites on the way down. `cutOff` is set when it stops because of `MAX_DEPTH` or `MAX_FOLLOWS`,
  not when a method was already visited.
- [ ] A use is: `new X`, `X::call()`, a call on a parameter or property whose type is `X`, and the parent, interfaces
  and traits of a class on the way.
- [ ] Endpoints report their uses with `endpoint` and `steps`. A `use X;` line anywhere else, and uses in jobs and
  listeners, are reported without. `usesSearched` once for each scan.
- [ ] The cache of effects by class and method also keeps the uses, or the second route to the same handler loses them.
- [ ] Tests on made-up Laravel projects: every step's file and line for controller, service, vendor class; 5 levels deep
  gives `complete: false`; a queued job's use has no endpoint; two routes to one handler both have a path; the map's
  nodes and links are the same as before.

### Task 22: PHP rows
**Files:** `uses.ts`, `report.ts`; tests `test/security-uses.test.ts`, `test/security-report.test.ts`.

- [ ] `packageUses` joins the result of `findUses`; a use of a package that is not in `installed` is left out here, with
  a test (the packs do not know what is installed). PHP paths have the strength `calls`.
- [ ] A package without `namespaces`, or that shares them: `lay cannot tell where your code uses this.`
- [ ] PHP packages, and no `usesSearched` in the scan: `Where your code uses this was not checked.` followed by the
  command that fixes it. Not added: `lay kit add php`. Added and not allowed: `lay kit trust php/php --sha256 <hash>`.
  Too old: `lay kit add php --replace`, then trust again.
- [ ] The composer reader adds `namespaces`, from the keys of `autoload.psr-4` and `psr-0`.
- [ ] Blade files are `unread`, like `.vue`.
- [ ] Tests: each of the three commands, a cut-off search, a sign-in through `auth:sanctum`, and Task 19's table for a
  Laravel project.

### Stop: end of stage 4
- [ ] The trial on one public Laravel project, asked for as in stage 3. `laravel/framework` will be reached from every
  endpoint: see whether that drowns the rest, and change the rule with the owner if it does.
- [ ] README, `docs/PACKS.md`, `docs/wiki/`, `CHANGELOG.md`. Typecheck, build, `npm run build:library`, all tests. The
  owner decides on a release.

## Where each part of the design is built

| Design | Tasks |
|---|---|
| Asking first, what is never sent | 6, 7, 8, 11 |
| How a check runs, failures | 7, 9 |
| What lay reads, not checked | 4, 5, 6 |
| Comparing, fixing version | 2, 3, 9 |
| Wording and order | 10, 19, 22 |
| Command line, exit codes | 11 |
| AI tool | 12 |
| New, gone, snooze | 13 |
| Page, buttons, daily check, network | 14, 15, 16 |
| Paths, three answers | 17, 18, 19 |
| PHP paths | 20, 21, 22 |
| Hostile answers | 7, 8, 10 |
