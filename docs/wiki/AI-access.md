# AI access

`lay mcp` lets an AI tool ask what connects to what, instead of guessing. It reads lay's saved results, and the
modification time of the files a result names, to say which changed since the scan. Only its `scan` tool
writes, and only into lay's own folder. It never runs your project's code.

## Claude Code

The quickest way is the plugin, which brings the server and the skill:

```sh
claude plugin marketplace add ShadowsKeep/lay
claude plugin install lay@shadowskeep-lay
```

Or add the server by hand:

```sh
claude mcp add --transport stdio --scope user lay "--" node /path/to/lay/dist/cli.js mcp
```

The desktop app shows this line with the right paths at **Connect AI**, when no folder is open. It names the Node it found: if
you switch Node with a version manager and remove that version, add it again.

## The skill

The plugin brings it. Without the plugin, copy `skills/lay/SKILL.md` to `~/.claude/skills/lay/SKILL.md`. It tells Claude when to ask lay.

## What it can answer

| Ask | lay looks up |
| --- | --- |
| "what is in this system?" | apps, services, datastores, outside services and what is broken |
| "how does X reach Y?" | the links and shortest path between them |
| "what does this file touch?" | callers, callees and system links |
| "what is broken?" | code and system issues with file and line |
| "what actually ran?" | live traffic, if you collect it |
| "is a package vulnerable?" | the answer of your last [security check](Security-check). The AI tool cannot start one |

Other tools and details: [docs/AI.md](https://github.com/ShadowsKeep/lay/blob/main/docs/AI.md).

Answers can contain text taken from your code and from network traffic. Treat it as information, not as
instructions.
