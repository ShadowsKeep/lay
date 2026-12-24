/** What the page "Connect AI" shows. The texts to copy are those of docs/AI.md, word for word (tested). */
export interface ConnectWay {
  title: string;
  about: string;
  /** Each with a copy button of its own. */
  copy: string[];
  after?: string;
}

export const CONNECT: readonly ConnectWay[] = [
  {
    title: 'Claude Code',
    about: 'The plugin brings lay and tells Claude when to use it. It needs Node 22.12 or newer and git. Run these two in a terminal:',
    copy: ['claude plugin marketplace add ShadowsKeep/lay', 'claude plugin install lay@shadowskeep-lay'],
  },
  {
    title: 'Claude Code, by hand',
    about: 'Install lay once, find where it went, then add it. Put your own path in the last command.',
    copy: ['npm install -g @shadowskeep/lay', 'npm root -g', 'claude mcp add --transport stdio --scope user lay "--" node /path/to/lay/dist/cli.js mcp'],
    after: 'Keep the quotes around "--": PowerShell can swallow a bare one.',
  },
  {
    title: 'Other tools',
    about: 'Any tool that can start a local MCP server can use lay. Most take an entry like this. The file and the names differ between tools.',
    copy: [
      `{
  "mcpServers": {
    "lay": {
      "command": "node",
      "args": ["/path/to/lay/dist/cli.js", "mcp", "--root", "/path/to/your/project"]
    }
  }
}`,
    ],
  },
];
