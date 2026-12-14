# Live traffic

The System map shows what the code says connects. Live traffic shows what actually fired: how often, how slow,
how often it failed, and traffic that no code explains.

For a Node service, with the `lay-map` package installed as in [User maps](User-maps):

```sh
node /path/to/lay/dist/cli.js live .                      # map and collector
node /path/to/lay/dist/cli.js live run "--" npm run dev   # second terminal: your app
```

If something else uses port 4777, `lay live` prints another address. Set `LAY_URL` to it in the second
terminal, or nothing arrives.

lay never records bodies, headers, cookies or query values. User ids in paths are replaced by pattern, which
can miss one that looks like an ordinary word, so read
[the limits](https://github.com/ShadowsKeep/lay/blob/main/docs/LIVE.md#privacy) before you share a recording.
The collector listens on this computer only; accepting traffic from elsewhere needs a token.

The `twenty` source sends your Twenty API key to your Twenty address, and reads both from environment
variables. A project's own `lay.config.json` may only name variables that start with `LAY_` or `TWENTY_`
for them, other than `LAY_TOKEN` and `LAY_URL`.

Server logs, proxies and other sources are covered in
[docs/LIVE.md](https://github.com/ShadowsKeep/lay/blob/main/docs/LIVE.md).
