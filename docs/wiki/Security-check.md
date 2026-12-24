# Security check

`lay security` tells you which installed npm and PHP packages have known vulnerabilities (CVEs), and which version fixes
each one.

```sh
lay security path/to/your/project
```

It is a command in the terminal, and an [AI tool](AI-access) can read its last answer. The map does not show it yet, so
if you use the desktop app or VS Code, install the [npm package](npm-and-terminal) for it.

## What happens

1. lay reads your lockfiles: npm, pnpm, yarn, bun and Composer. They say which versions are really installed.
2. It tells you which names go to which service, and asks. **Nothing is sent before you answer yes.**
3. It asks the services, and prints the answer.

## What you get

Worst first:

1. **Malware**: a version that was published with malicious code.
2. **Known to be exploited**: attackers have used it, says CISA, the security agency of the United States.
3. The rest, by severity.

Each finding has the lowest version that lay checked and found free of all the problems it knows for that package. What
could not be checked is listed too, with the reason, so silence never means "safe".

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

## In CI

```sh
lay security . --online on --fail-on high
```

| Exit code | Means |
| --- | --- |
| 0 | nothing at or above the level you gave |
| 1 | a finding at or above it: `malware`, `exploited`, `critical` or `high` |
| 2 | no answer, an old one, or something that was not checked |

`--accept-unchecked <package>` accepts one package that cannot be checked. Behind a proxy, set `NODE_USE_ENV_PROXY=1`
with `HTTPS_PROXY` (Node 22.21 or newer).

## Limits

- npm and PHP packages only. Not checked: other languages, Docker images and the operating system.
- It knows what the services know. A vulnerability nobody has reported is not in there.
- A finding means that the version you have is affected, not that your code can be attacked through it.

All the rules: [SAFETY.md](https://github.com/ShadowsKeep/lay/blob/main/docs/SAFETY.md#lay-security-asks-online-after-a-yes).
Did you find a vulnerability in lay itself? Use a
[private security advisory](https://github.com/ShadowsKeep/lay/security/advisories/new).
