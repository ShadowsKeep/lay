# Security check: known vulnerabilities, shown where your code uses them

Status: approved by the owner on 2026-12-24, as changed that day. The first version, approved earlier, downloaded the
vulnerability lists. The owner then chose to ask the open online services instead. From the code written
for the first version, only the parts that read records and fetch safely are used again.

Changed by the author after that approval, while writing the plan: records are kept with each project's check instead of in
lay's home folder; registry lines are also read from `.yarnrc.yml` and `pnpm-workspace.yaml`; the first stages do not scan the code; and a project the
lockfile above it does not hold is "not checked".

## Why

New CVEs come out every day, and most of them do not matter to a given project. The owner wants lay to keep
track of them and point out the ones that do. lay already knows which file and which function uses which
package. It does not know which version is installed, so today it cannot say whether a CVE applies.

What lay can add to what `npm audit` and `composer audit` already say is the path: from an endpoint, through
your files, to the affected package, with a file and a line at every step.

This is the first of three pieces of work, each with its own design:

1. **Security check** (this document).
2. **New look**, chosen by the owner from mockups. The browser and VS Code versions stay and get it.
3. **Desktop app**, with its screens drawn in Rust and no web page inside.

## What the owner decided

- Order: security check, then new look, then desktop app.
- The answers come from the open online services, after a yes. Names and versions of packages are sent to them. This
  replaces an earlier choice, downloading the lists so that no names go out.
- The browser and VS Code versions stay, and the desktop app gets its own screens. So everything the check
  works out (order, wording, paths) comes finished from the engine. No screen works anything out itself.

Everything else below is the author's call and can be changed.

## Goals

1. List the installed packages that have a known vulnerability or are known malware, one row for each package
   and version, with the version that fixes it.
2. Keep track: what is new, what is gone and why.
3. Show where the code uses the package, and the path to it from an endpoint when lay can find one.
4. Say plainly what was not checked, and why.

## Not goals

- Finding bugs in the user's own code, leaked passwords or keys.
- Docker images, operating system packages, Node or PHP itself, GitHub Actions.
- Changing versions or running `npm`, `composer` or any other tool.
- Languages other than JavaScript/TypeScript and PHP. Their lockfiles are named as not checked.
- EPSS scores (the chance that a CVE gets exploited). One more source for a finer order; it can come later.
- A drawn path on the map, notifications, and checking all saved projects at once. The first belongs to the
  new look, the other two to the desktop app.

## Anti-goals

Any of these makes the check a failure even if the goals work.

- It says or suggests that something is safe, unreachable or not affected. The public records do not name the
  vulnerable function (none of the 8,452 npm and 6,726 PHP records from GitHub's database do), so lay cannot know.
- It stays silent about something it could not check.
- It contacts any server before the user said yes, or sends more than names and versions of public packages: no paths, no
  project name, no code, no lockfile.
- It writes into the project, or runs code from it.
- The browser, VS Code, the command line and AI tools give different rows for the same scan and answers.

## What you see

```
lay security

Asked about 810 packages on 24 Dec 2026, 14:05.   3 new in the last 7 days, 1 gone
Not checked: 2 packages (installed from git, not sent), Cargo.lock (lay cannot read Rust packages yet)

MALWARE
  package-m 1.14.1        this version was published with malicious code     NEW
      package-lock.json:210
KNOWN TO BE EXPLOITED
  package-a 2.1.0   high  -> 2.1.4 fixes all 3                               NEW
      POST /checkout -> src/pay.ts:42 -> package-a          (calls)
REACHED FROM AN ENDPOINT OR PAGE
  package-c 4.0.1   critical  -> 5.0.0 fixes it (major version)
      GET /report -> src/report.ts:12 -> package-c          (loads)
USED IN YOUR CODE, OR LAY CANNOT TELL
  package-d 1.3.0   moderate  -> 1.3.2 fixes it
      Imported at src/jobs/clean.ts:3. No path found from the endpoints lay knows.
NO DIRECT USE FOUND IN YOUR CODE
  package-e 1.0.2   high      no fixed version known
      Installed by package-c, which GET /report reaches. It may use this.
DEVELOPMENT ONLY
  package-g 0.9.0   low  -> 0.9.1 fixes it
```

The page gets a Security tab with the same rows: a plain list with a details panel, readable without the map.
It is restyled, and gets a drawn path, with the new look.

## Approaches

| | How it works | Trade-off |
|---|---|---|
| A | Download the official lists and compare on the user's computer. | Nothing about the project leaves the computer. 247 MB for each user, about 100 MB kept on disk, and lay must compare all versions itself. Partly built and measured before the owner chose C. |
| B | The project publishes its own smaller copy every day. | A daily job to keep alive, and users must trust the copy. |
| **C, chosen by the owner** | Ask the open online services about each package. | Almost nothing to download, always current, and OSV compares the versions. Names and versions of the packages leave the computer, and it needs the internet. |

## Build order

Each stage can be released by itself. The owner's first words were "keep track" and "point out", so those come
before the paths.

| Stage | What works after it |
|---|---|
| 1. Rows | `lay security` and the AI tool list npm and PHP packages, with fixes and what was not checked. |
| 2. Keeping track | New, gone, snooze, and the Security tab in the browser and VS Code. |
| 3. Paths, JavaScript/TypeScript | Where the code uses a package, and from which endpoint. |
| 4. Paths, PHP | The same for PHP, through the PHP pack. |

Until stages 3 and 4 are there, the rows say "where your code uses this is not worked out yet", and groups 3 and 4
below are one group.

## Where the answers come from

| Service | For | What it gets | Address |
|---|---|---|---|
| OSV, run by Google | npm and PHP packages, Drupal modules, malware | names and versions | `api.osv.dev` |
| Packagist | PHP advisories OSV misses | names of the PHP packages | `packagist.org/api/security-advisories/` |
| Packagist malware | PHP malware | nothing: one 9 KB file | `repo.packagist.org/lists/all/summary.json` |
| CISA KEV | which CVEs are known to be exploited | nothing: one 2 MB file | `www.cisa.gov` |

All four are free and need no key. Tried on 2026-12-24 with public packages:

- **OSV gives the same answers as its list.** For 1,000 pairs of an npm package and a version, half of them malware,
  the expected record came back every time.
- **It is fast enough.** 1,000 packages took 4 to 7 seconds, and 87 full records 5 seconds.
- **PHP needs Packagist too.** 4,360 of its 11,688 advisories are not in OSV under that package. Records for
  the same advisory are joined by their GHSA or CVE number, and a version counts as affected when either says so.
- **PHP malware needs the small file too.** OSV does not know `bfunky/http-parser` 2.2.5, which is in it.

These addresses are fixed in lay. No project, config file or pack can add or change one.

### Asking first

- Only `lay security` in a terminal or the button on the page can start the first check. A scan, `lay check` and AI
  tools never contact a server. They read the last answer and show its date.
- lay asks once for each project, and says: which services, how many names go to each, that they also see the
  computer's internet address, that private packages are left out as far as lay can recognise them, and that
  it then checks again once a day while the page is open.
- The yes is for the services that were named. When the project later needs another one, lay asks again.
- `lay security --online on` gives the yes without a question, for CI. `--online off` takes it back. `--daily off` keeps the
  yes but stops the daily check. All three can be set in the tab as well.
- The answer to the question is kept in the project's output folder, never in the project. So a cloned project cannot
  bring its own yes.

### What is never sent

- Workspace packages, and packages from git, a file or a web address.
- npm packages for which the lockfile or the project's `.npmrc`, `.yarnrc`, `.yarnrc.yml` or `pnpm-workspace.yaml` names another registry. From those files
  lay uses only the registry lines. PHP packages that come from neither Packagist nor Drupal.
- Names listed under `security.neverSend` in `lay.config.json`, such as `@my-company/*`. Every such file counts: in the
  project, below it, and above it up to the top of its repository.

All of these are listed under "not checked". Some private packages cannot be recognised, because not every
lockfile says where a package came from. The question says so, and names the setting.

### How a check runs

1. Each package and version is asked once, at most 1,000 in one request, which is OSV's limit. PHP names are sent in lower
   case, because OSV finds nothing for `Laravel/Framework`. npm names are sent as they are.
2. OSV answers by position. An answer with another length than the question is refused, and every further page is fetched.
3. OSV first gives only ids and dates. lay then fetches each record, and keeps it with the check in the
   project's output folder, by id and date, so the next check fetches only what changed.
4. The fixing version is asked about as well, before lay names it (see "Comparing versions").

Rules, each of which needs a test:

- **A version that cannot be compared is not sent.** OSV answers something for `not-a-version`, 24 advisories for axios,
  instead of an error.
- **OSV gives the same empty answer for a package without advisories and for a name it does not know.** So
  the wording is "none known", never "safe".
- **Each service's answer is all or nothing.** When a request fails, the last answer of that service stays in use, with
  its date and the reason. Packages that service was never asked about are "not checked", and so are all of
  them when there is no earlier answer. A failed request never makes a finding "gone".
- **When only one record cannot be read,** the row still appears, with its number and "lay could not read the details".
- After 7 days without a full check the first line of the result says so.
- Node gives up on a connection after 250 ms, which is too short for a server far away: Packagist failed that way
  once in this trial. lay waits longer, and tries a failed request once more.

## What lay reads from the project

lay itself looks for every known lockfile in the scanned folder. No pack is needed for this, PHP included: the PHP
pack is optional and off until the user trusts it, so a PHP project without it would otherwise be skipped in
silence. This is an exception to "new languages come as packs", and only for the list of installed packages. Where
the code uses them still comes from the pack.

- **npm:** `npm-shrinkwrap.json`, `package-lock.json` (versions 1 to 3), `pnpm-lock.yaml` (6 and 9), `yarn.lock` (both
  syntaxes) and `bun.lock`.
- **PHP:** `composer.lock`.

For each package: real name and alias, exact version, which package installed it, whether it is for development
only, and the line in the lockfile. These facts are saved with the check, and every screen and tool reads that
saved copy. `lay security` reads the lockfiles again each time; from stage 3 on it also scans the code first. A changed
lockfile is read again while the page is open with `--watch`; lay does not follow all of these files today.

Rules, each of which needs a test:

- `npm-shrinkwrap.json` wins over `package-lock.json`. With two kinds in one folder, the `packageManager` field in
  `package.json` decides. Without it both are read, and each row names its lockfile.
- Each lockfile covers the projects under it, down to the next lockfile. A project under it that the lockfile does not hold is
  "not checked".
- Workspace packages (`link` entries) are the user's own code, not installed packages.
- A pnpm lockfile can hold two documents. Both are read, because the first lists packages that are really installed.
- pnpm and yarn have no "development only" mark. It follows from walking the `package.json` files. When it cannot be
  decided, the package is not treated as development only. npm's `devOptional` is not development only either.
- One project can hold several versions of a package. Each is its own row. An import counts for the version
  installed for the workspace of the file that imports it. When that cannot be decided, the row says which
  versions are possible.

**Not checked** is a list with a reason for each entry:

- a `package.json` or `composer.json` with no lockfile, or one whose lockfile is above the scanned folder;
- a lockfile that cannot be read, has an unknown format (`bun.lockb`, old pnpm versions), or sits in a folder the
  project's settings leave out;
- lockfiles of other languages (`Cargo.lock`, `go.sum`, `poetry.lock` and so on);
- a package with a version that cannot be compared (`dev-main`);
- a package that is never sent, with the reason (see "What is never sent");
- a package added since the last check;
- a Packagist advisory whose version rule lay cannot read, by name.

## Comparing versions

- **OSV compares the versions itself,** for npm and for its PHP records. Withdrawn records are skipped.
- **Packagist gives only the rule,** such as `>=8.0,<8.22.1`, so lay compares those itself with Composer's own version rules.
  Of the 11,688 rules, about 350 use a less common notation (spaces for "and", hyphen ranges, stability
  flags), and 9 cannot be read. This part is written in lay, with no new dependency, and tested against the version lists
  OSV writes out for the same advisories.
- **The fixing version** is the lowest version above the installed one that an advisory names as fixed and that no known
  advisory or malware record affects. OSV's answer covers only the installed version, so lay asks again about the
  version it wants to name, and moves on to the next one when that is affected too. After 3 rounds it says "no checked
  fix found". Without "above the installed one", axios 1.13.0 would be told to go back to 0.36.0.
- Packagist has no field for the fixing version, so there it is the upper bound of a rule written with `<`. When there is
  none, the row says "no fixed version known". A new major version is marked. For a package installed by another one, lay
  names that other package and does not promise the upgrade is possible.
- An advisory without a severity is shown as "not rated" and sorted with "high", not at the bottom.

## How the code uses it

"No path found" is easily read as good news, so it is the exception and not the fallback.

| Answer | When | What the row says |
|---|---|---|
| Path | A path exists | `POST /checkout -> src/pay.ts:42 -> package-a` |
| No path | lay found endpoints in this app, saw no other server framework, and finished the search | "No path found from the endpoints lay knows." |
| Cannot tell | Every other case | "lay cannot tell what reaches this", and why: it does not read Express endpoints, it found no endpoints here, or the search stopped early. |

- lay knows endpoints for Next.js, Astro, Expo Router, Twenty, and Laravel through the PHP pack. Recognising Express,
  Fastify, Hono, Koa, Nest, Remix, SvelteKit and Nuxt by their package, to give the third answer, is new work.
- Next.js server actions and middleware are not known to lay yet; the tab's help text says so.
- When the code says an endpoint needs a sign-in, the row says that too. lay never calls an endpoint "public".
- Type-only imports do not count as use. Test files do not either, but a file that is itself an endpoint or page is
  never treated as a test, whatever its folder is called.

### Two strengths of path

lay records an import on the file and a call on the function it is in, so there are two kinds of path. The row says
which one it is and prefers the first.

| Starting point | "Calls" starts at | "Loads" starts at |
|---|---|---|
| Next.js, Astro and Expo Router endpoints | the handler function | the file it is in |
| Next.js pages | the page's default export | the page file |
| Twenty functions with a route | the handler function, also when it is in another file | that file and the function's own file |

- **Calls:** calls, uses and renders from function to function, ending at a call to the package or a use of it.
- **Loads:** imports from file to file, dynamic ones and re-exports included, ending at an import of the package.
- Astro pages, Expo screens and Inertia pages are not starting points: lay does not read the code of the first, and
  nobody sends a request to the other two.

### When lay cannot see the use

- lay does not read imports in `.vue`, `.svelte`, `.astro` and Blade files. When a project has such files, a package
  without a use says "lay does not read 143 .vue files here, so it cannot say whether your code uses this", and
  goes in the group "used, or lay cannot tell", not below it.
- A package the user installed directly, without an import: "Listed in your package.json. No import found."
- A package installed by another one: the chain from the lockfile. It says who installed it, not that it is called.

### PHP

lay's code map holds no PHP files, so the PHP pack reports the uses itself:

- `composer.lock` says which namespaces each package owns. The pack uses that to turn a class name into a package.
  Packages that only load plain functions, or are not listed by namespace, get "lay cannot tell where your code uses this".
- The pack already follows a route's handler, up to 4 calls deep and 400 methods. It does not keep the steps today, or say
  when it stopped early. It will report each use with its endpoint, the list of file:line steps, and whether the search
  was cut off.
- A path does not continue into queued jobs and listeners. A use there is "used in your code".
- When the pack is missing, off or too old, the PHP rows still appear and say "where your code uses this was not
  checked", with the command that fixes it.

This needs one addition to what packs can report: uses of a package. A pack gives facts only. It cannot name a
download address or decide what is vulnerable.

## Order of the rows

1. Malware
2. Known to be exploited (in the CISA list)
3. Reached from an endpoint or page: your own code on the path calls or loads this package
4. Used in your code, or lay cannot tell
5. No direct use found in your code. Those installed by a package from group 3 come first.
6. Development only: marked so, and no file other than tests imports it

Inside a group: severity, then name. A development package that the code does use goes in the group of that use, with
a mark. The first two groups include development packages too, because malware runs when it is installed. For malware
the row adds that removing the package is not enough: passwords and keys on a computer that installed it may
have been taken.

Before stages 3 and 4 are released, the groups are tried on one public Next.js project and one public Laravel project. If
nearly everything lands in group 3, the rule changes.

## Keeping track

A **finding** is one advisory for one package in one project. A row shows all findings for one version of a package.
Kept for each project in its output folder, outside the project:

- When each finding was first seen. The first check is the starting point, so it marks nothing as new. After that
  "new" always means first seen in the last 7 days, with the reason: a new advisory, or a package that was added
  or changed. A row is new when one of its findings is.
- Findings that are gone stay listed for 30 days with the reason: the version changed, the package was removed, the
  advisory was withdrawn, or it no longer covers this version. A finding that can no longer be checked is listed under
  "not checked", never as gone.
- **Snooze:** hide the findings shown now until a date, with a written reason. A new advisory for the same package, a higher
  severity, or news that it is exploited or malware brings the row back. The end of the list always counts what is
  snoozed. Malware cannot be snoozed.
- Only `lay security` and the running page write this history. The AI tool only reads it, so a question from an AI
  tool never changes what is new.

## Where it shows

- **Command line:** `lay security [dir] [--format text|md|json] [--online on|off] [--daily on|off]
  [--fail-on malware|exploited|critical|high] [--accept-unchecked <package or file>]...`
- **Page (browser and VS Code):** a Security tab, reading `/api/security`.
- **AI tools:** one read-only tool, `security`: rows with package, version, ids, severity, fixing version and path,
  with the date of the answers and what was not checked. It cannot go online, snooze or turn anything on. When there is
  no answer yet it says how the user can get one. Titles come from strangers, so they go through the same cleaning as all
  other results.

`lay check` and its exit codes do not change. Without `--fail-on`, `lay security` ends with 0 when it could run. With it:

| Code | When |
|---|---|
| 1 | A finding at or above the level. Wins over 2; what was not checked is still printed. |
| 2 | No answer, an answer older than 7 days, a service that could not be asked, anything not checked that was not accepted by name, or an error such as a wrong folder. |
| 0 | None of these. |

- The levels are one scale: malware, exploited, critical, high. A "not rated" advisory counts at both critical and high,
  because lay cannot rule either out.
- Snoozed findings do not count. Development-only ones count for malware and exploited. What was left out is printed.

## Safety

- [SAFETY.md](../../SAFETY.md) gets a section: what is sent, to whom, when, what the servers can see, and how to
  stop it. This is the first time lay itself sends anything about a project, so it is said plainly there and in the README.
- Every answer is treated as hostile: sizes and counts are capped, ids must match a pattern before they become part of an
  address or a file name, and redirects are refused.
- **The page's buttons** (check now, snooze, the online settings) change something. Today the server checks only the host name,
  which would let another website press them. These requests must carry an `Origin` equal to lay's own address, port
  included, and a JSON content type.
- **When lay listens on the network** (`--host`), the buttons are refused; the command line still works. The warning at
  start then also says that others can read the list of vulnerabilities.
- The tab names its sources: OSV, GitHub Advisory Database (CC BY 4.0), Packagist, CISA.

## Risks

- **Private names can go out** when the lockfile does not show that a package is private. The question says so.
- **A service can be down, change or set a limit.** OSV's pages name no limit on how often it may be asked. The last
  answer stays in use, with its date.
- **A wrong comparison is silent.** That is why the Composer tests use outside answers and not only lay's own.
- **Advisories lag.** Reviews can take weeks, so "none known" always carries the date of the check.
- **Installer signing.** One free signing service refuses software that looks for vulnerabilities, with exceptions
  that may not cover lay. Ask them before the desktop release.
- The terms of OSV and Packagist for tools like this were not checked yet. Do that before the release.

## Left to the builder

File and function names, how many requests run at once, how the path search is cut off on very large
projects (it must say so when it is), and the exact layout of the tab.

## Done means

- **Stage 1:** a test shows that no request leaves before a yes, and compares every request, word for word, with what may be
  sent. A project with private packages in it sends none that lay can recognise. A failed or half-finished check
  leaves the last answer in use and says so. Every rule and every "not checked" reason has a test that fails
  without its fix. `intercom/intercom-php` 5.0.2 is shown as malware and an old `drupal/webform` as not rated (OSV gives no rating for Drupal). A PHP
  project without the PHP pack still gets its rows.
- **Stage 2:** the command line, the page and the AI tool give the same rows. A new advisory brings back a snoozed row. A
  request from another website or port cannot press a button.
- **Stage 3:** a sample gives a path of each strength. A sample Express app, a command-line tool and a Vue project get "cannot
  tell", not "no path found".
- **Stage 4:** the same for a Laravel sample, with every step's file and line.
- With each stage: SAFETY.md, README.md, AI.md, PACKS.md, ACCESSIBILITY.md and the changelog, where they are touched.
