# lay

lay reads a TypeScript project and shows what is in it: the code model and its broken links, a map of
what runs and how the parts connect, your own expected connections (`lay.ts`), what changed since a git
ref, and the traffic that actually happened.

```sh
npm ci && npm run build
node dist/cli.js serve path/to/project    # or: scan, check, system, test, diff, query, live
node dist/cli.js help
```

- `docs/USER-MAP.md`: writing `lay.ts` and `lay test`.
- `docs/LIVE.md`: live traffic and `lay test --live`.
- `docs/PACKS.md`: writing a pack.
- `docs/DESIGN.md`: how it is built.

## lay does not alter your projects

lay reads a project. It does not create, change or delete anything in it, `.git` included.

### Where the output goes

| What | Where |
| --- | --- |
| default | `~/.lay/projects/<folder name>-<12 hex characters>/` |
| with the `LAY_HOME` variable set (an absolute path) | `<LAY_HOME>/projects/<folder name>-<12 hex characters>/` |
| with `--out <dir>` | that folder, if lay accepts it |

The 12 characters are a hash of the project's real path (lower-cased on Windows), so two projects with the
same folder name do not share output. The folder holds `model.ndjson`, `system.json`, `live/` and a
`.lay-output` marker.

`lay serve` (and `watch`) start from the saved scan and say how old it is; `--rescan` refreshes it first. A
saved scan made with another `include`, `exclude` or `--tsconfig` is not used: lay says so in one line and
scans again. `lay query` always answers from the saved scan and says on stderr how old it is and what it was
limited to (nothing is said for a scan saved by an earlier lay). `scan`, `check`, `diff`, `system`, `packs` and
`test` always read the code afresh.

An older lay wrote to `<project>/.lay`. That folder is left as it is: lay no longer reads or writes it.
Scan again, or delete it yourself when you no longer want it.

### Folders lay refuses

lay follows junctions, symlinks and short (8.3) names first, then judges the folder that is really meant. It
stops with exit code 2 and one sentence when:

| Folder | Refused for |
| --- | --- |
| the project lay reads, or anything inside it | default, `LAY_HOME` and `--out` |
| the repository around the project, or its git directory | default, `LAY_HOME` and `--out` |
| inside any git repository | default, `LAY_HOME` and `--out` |
| an existing folder with other things in it, not made by lay | `--out` |
| a relative path, or one that starts with `~` | `LAY_HOME` |
| a relative `HOME` or `USERPROFILE`, with `LAY_HOME` not set | default |
| on Windows, a name in the path ends in a dot or a space, or has a `:` | `LAY_HOME` and `--out` |
| an output folder in which a file lay writes is a link, has a second hard link, or was not written by lay | every output folder |

A home folder that is exactly the top of a git work tree (dotfiles) does not count for the default folder or
`LAY_HOME`, only for `--out`. A git directory, or a home folder lower down in a repository, always counts.
That top is also not treated as part of the project for programs found on `PATH`: `lay live run` still refuses
one from the current folder, or from a `node_modules` between it and the home folder, but runs one from
elsewhere in the home repository (its own `node_modules` included), and `diff` may use a `git` found there.
If an output folder is replaced by a link while lay is running, lay stops writing there.

`--out` therefore has to be a new folder, an empty one, or one lay wrote before. lay writes a `.gitignore`
only into a folder it created itself. Old live data is deleted only from an output folder lay marked, and
only the day files lay wrote.

lay tells a project from any other folder by the path you give it and by `.git`. A folder that is neither the
scanned project nor inside a git repository can be named with `--out` if it is new or empty.

Things that used to work and are now refused, with what to do instead:

| Now refused | Do this |
| --- | --- |
| `lay scan ~`, or `lay ingest <file>` run from the home folder: the default output would be inside the "project" | set `LAY_HOME` to a folder outside the home folder |
| `--out` inside a checkout (CI artifacts) or under a home folder that is a git repository | name a folder outside every repository |
| `lay query` on a project that only has the old `<project>/.lay` | run `lay scan` again |
| one hard-linked old day file in `live/` makes every `lay ingest` stop | delete or copy that file |
| a bare `gradlew` in the current folder | write `./gradlew` |
| `lay ingest <file> --out <dir>` run from a folder that holds `<dir>`: that folder counts as the project | add `--project <the project>` |
| `diff` or `check --since` when the only repository is a dotfiles home and `TEMP` is under it (the Windows default) | set `TEMP` and `TMP` (or `TMPDIR`) to a folder outside the home folder |
| `live.tokenEnv`, or a `proxy` source listening beyond this computer, set only in the project's own `lay.config.json` | name the file with `--config` |

### Git refs (`diff`, `check --since`, `serve --diff`)

git is only read (`rev-parse`, `ls-tree`, `cat-file`); there is no worktree and no checkout, and no hook or
filter runs. lay gives git only the environment variables it needs, so:

- `GIT_DIR` and `GIT_WORK_TREE` are ignored: lay finds the repository through a `.git` at or above the folder.
- git configuration from the environment (`GIT_CONFIG_*`, `GIT_CONFIG_GLOBAL`) is ignored: put
  `safe.directory` in your user or system gitconfig.
- A file git stores through a filter (LFS, git-crypt, another clean/smudge filter) is not the same bytes as
  what is in your folder. An LFS file that did not change is recognised by its hash. Any other one is not
  compared, so changes in it are not shown; one line names them.
- Symbolic links, submodules and names your file system cannot hold are left out, with a line saying so.
- The temporary folder (`TEMP` or `TMPDIR`) must be an absolute path outside the project and outside git
  directories.

## lay does not run your projects' code

lay reads code as text. Some projects bring code that lay can run: packs in `lay-packs/`, code packs named
by a config, and live source modules. None of it runs unless you add `--local-packs`:

```sh
node dist/cli.js system path/to/project --local-packs
```

| Runs only with `--local-packs` | Always on |
| --- | --- |
| `lay-packs/*.mjs` and `*.js` | `lay-packs/*.json` |
| code packs named in `"packs"` | `"declarativePacks"` in a config |
| module paths in `live.sources` or `--source` | the built-in packs and sources |

`scan`, `serve`, `watch`, `system`, `packs`, `test`, `live`, `live pull` and `ingest` take the flag. When code
is skipped, one line names it. `--no-local-packs` is still accepted: it turns off every pack that comes from the
project, JSON ones too, and wins over `--local-packs`.

`lay live run -- <command>` runs the command you give it, with the capture preload that ships with lay. It
and `lay live env` take the project's own `lay-map` instead only with `--local-packs` (before `--`).

A bare program name is looked up on `PATH` only, never in the current folder: write `./name` for a program in
the folder. When `PATH` leads to a program of the project (its folder, its repository, or a `node_modules` in or
above it, which `npm run` puts on `PATH`), `live run` wants `--local-packs` or the written path:
`lay live run --local-packs -- vite`, or `lay live run -- ./node_modules/.bin/vite`.

That is how lay finds the program you name. What that program starts in turn is found the way the Windows
shell does it: the current folder first. A `.cmd` shim of a globally installed tool that calls plain `node`
therefore runs a `node.cmd` lying in the project, exactly as it would without lay. To turn that off, set
`NoDefaultCurrentDirectoryInExePath=1` in the environment you start `lay live run` from.
