# Security check

lay tells you which installed npm and PHP packages have known vulnerabilities (CVEs), and which version fixes each one.

| Where | How |
| --- | --- |
| Desktop app, browser | the shield in the bar of icons, or key `4` |
| VS Code | the menu at the top left of lay's map, or key `4` |
| Terminal and CI | `lay security path/to/your/project` |
| AI assistant | an [AI tool](AI-access) reads the last answer; it cannot start a check |

![The page Security](https://raw.githubusercontent.com/ShadowsKeep/lay/main/docs/images/security.jpg)

## What happens

1. lay reads your lockfiles: npm, pnpm, yarn, bun and Composer. They say which versions are really installed.
2. It tells you which names go to which service, and asks. **Nothing is sent before you answer yes.**
3. It asks the services, and shows the answer.
4. After that, an open page asks again once a day, and looks again when a lockfile, `.npmrc` or `lay.config.json` changes.
   **Check Now** asks at once. Both switches are at the bottom of the page.

A button counts for what you have read. If the question, or what is known about a package, changes before you press, lay
does nothing, says so and shows the new one. Read it and press again.

## What you get

Worst first:

1. **Malware**: a version that was published with malicious code.
2. **Known to be exploited**: attackers have used it, says CISA, the security agency of the United States.
3. The rest, by severity.

Each finding has the lowest version that lay checked and found free of all the problems it knows for that package. What
could not be checked is listed too, with the reason, so silence never means "safe".

Click a package for its known problems, with a link to each, and the line in your lockfile.

## New, gone, snoozed

- **NEW** stands for a week beside a package with a problem that was not there at the check before, and its page says why: a
  new advisory, or a package you added.
- **Gone** lists for 30 days what is no longer found, with the reason: the package was updated or removed, or the
  advisory was taken back.
- **Snooze...** on the page of a package puts it aside until a day you choose, a year at most, with your reason. It comes
  back at once when something new is known about it. Another version with the same problems is put aside with it; **End
  Snooze** counts for one version. Malware cannot be snoozed.

A snooze counts on the computer where you made it: there `--fail-on` leaves it out and says how many there are. CI and
your colleagues still see the finding.

## Who is asked

| Service | Gets | Tells |
| --- | --- | --- |
| [OSV](https://osv.dev) | names and versions of installed packages | known vulnerabilities |
| [Packagist](https://packagist.org) | names of installed PHP packages | PHP advisories and malware |
| [CISA](https://www.cisa.gov/known-exploited-vulnerabilities-catalog) | nothing about your project | which vulnerabilities are being exploited |

No code, file name, folder name or project name is sent. As with any website, each service sees the internet address of
your computer. Your yes counts for one project. `lay security --online off` takes it back.

## Private packages

lay does not send the name of a package when your lockfile or your project's settings show that it comes from git, from a
file, or from a registry of your own. It cannot see that a package on the public npm registry is private, or that a
registry is set only in your home folder. Name such packages in `lay.config.json`, and they stay on your computer:

```json
{ "security": { "neverSend": ["@acme/*"] } }
```

lay remembers which names stayed here when you said yes, your own packages in folders of the project too. If one of them
would be sent later, it names it and asks again.
Did you say yes to lay 0.6? That version did not write those names down, so you are asked once more.

## In CI

```sh
lay security . --online on --fail-on high
```

| Exit code | Means |
| --- | --- |
| 0 | nothing at or above the level you gave |
| 1 | a finding at or above it: `malware`, `exploited`, `critical` or `high` |
| 2 | no answer, an old one, or something that was not checked |

Exit code 2 after an update from lay 0.6, or after you changed `neverSend`? lay wants a new yes. Run `lay security --online off`
once and then `--online on`, or answer the question in a terminal.

`--accept-unchecked <package>` accepts one package that cannot be checked. Behind a proxy, set `NODE_USE_ENV_PROXY=1`
with `HTTPS_PROXY` (Node 22.21 or newer).

## Limits

- npm and PHP packages only. Not checked: other languages, Docker images and the operating system.
- It knows what the services know. A vulnerability nobody has reported is not in there.
- A finding means that the version you have is affected, not that your code can be attacked through it.

All the rules: [SAFETY.md](https://github.com/ShadowsKeep/lay/blob/main/docs/SAFETY.md#lay-security-asks-online-after-a-yes).
Did you find a vulnerability in lay itself? Use a
[private security advisory](https://github.com/ShadowsKeep/lay/security/advisories/new).
