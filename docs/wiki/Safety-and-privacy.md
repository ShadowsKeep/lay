# Safety and privacy

- **lay does not change your projects.** Results go to `~/.lay` or a folder you name with `--out`. A folder
  inside a repository is refused.
- **Scanning does not run your code.** Code is read as text. Packs written in JavaScript run only with
  `--local-packs`, or after you trust an imported pack by its hash.
- **Nothing is sent anywhere.** The workbench is served on `127.0.0.1`, and its page may only load from there.
- **Live traffic records shapes, not content.** See [Live traffic](Live-traffic).
- **The desktop installers are not signed**, so your system will warn you the first time.

Found a problem? Use a
[private security advisory](https://github.com/ShadowsKeep/lay/security/advisories/new), not a public issue.
