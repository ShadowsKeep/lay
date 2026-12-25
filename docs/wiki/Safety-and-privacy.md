# Safety and privacy

- **lay does not change your projects.** Results go to `~/.lay` or a folder you name with `--out`. A folder
  inside a repository is refused.
- **Scanning does not run your code.** Code is read as text. Packs written in JavaScript run only with
  `--local-packs`, or after you trust an imported pack by its hash.
- **No telemetry, and lay does not upload your code.** It uses the network for what you set up: the `twenty`
  live source asks your Twenty server, the `proxy` source passes your app's requests on, and `lay-map` sends
  traffic to the address in `LAY_URL`. The security check sends names and
  versions of installed packages, only after your yes: see [Security check](Security-check). An AI tool you connect passes
  what it reads to its model. A project's config can also name a network path, which lay then reads.
- **The page is on `127.0.0.1`**, your own computer, and may only load from there. `serve --host` with another
  address opens it to your network, source code included, with no password, and lay warns you first.
- **A project's settings file cannot pick your secrets.** It cannot name the live token variable, and the
  Twenty variables it names must start with `LAY_` or `TWENTY_`.
- **Live traffic records shapes, not content.** See [Live traffic](Live-traffic).
- **The desktop installers are not signed**, so your system will warn you the first time.

Found a problem? Use a
[private security advisory](https://github.com/ShadowsKeep/lay/security/advisories/new), not a public issue.
