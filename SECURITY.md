# Security

Report a problem privately:
[open a security advisory](https://github.com/ShadowsKeep/lay/security/advisories/new). Please do not open a
public issue first.

lay reads source code and can receive live traffic, so these count as security problems:

- scanning a project runs its code without you opting in
- lay writes into the scanned project
- secrets, request content or user data end up in lay's output
- another website or a scanned project can read from lay's local server, or make it send data out

## Known limits

- Desktop installers are not code-signed.
- `lay serve --host` with a non-loopback address serves the workbench, source code included, to your network
  with no password.
- A project's `lay.config.json` or `tsconfig.json` can point at a network path, which lay will try to read.
  Only open folders you trust on Windows.
