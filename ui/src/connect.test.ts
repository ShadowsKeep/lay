import { describe, expect, it } from 'vitest';
import guide from '../../docs/AI.md?raw';
import { CONNECT, connectWays } from './connect';

describe('Connect AI', () => {
  it('gives the commands and settings of the guide, word for word', () => {
    const lines = guide.replace(/\r\n/g, '\n');
    const texts = CONNECT.flatMap((c) => c.copy);
    expect(texts.length).toBeGreaterThanOrEqual(5);
    for (const text of texts) expect(lines.includes(`\n${text}\n`), text).toBe(true);
  });

  it('has the plugin first, and the settings of other tools as JSON that can be read', () => {
    expect(CONNECT[0].copy).toEqual(['claude plugin marketplace add ShadowsKeep/lay', 'claude plugin install lay@shadowskeep-lay']);
    expect(JSON.parse(CONNECT.at(-1)!.copy[0]).mcpServers.lay.command).toBe('node');
  });
});

describe('in the app', () => {
  it('names the lay that is in it, quoted for the shell of the computer', () => {
    const windows = connectWays({ node: 'C:\\Program Files\\lay\\node.exe', cli: 'C:\\Program Files\\lay\\dist\\cli.js' });
    expect(windows.map((w) => w.title)).toEqual(CONNECT.map((w) => w.title));
    expect(windows[0]).toEqual(CONNECT[0]);
    expect(windows[1].copy).toEqual(['claude mcp add --transport stdio --scope user lay "--" "C:\\Program Files\\lay\\node.exe" "C:\\Program Files\\lay\\dist\\cli.js" mcp']);
    expect(JSON.parse(windows[2].copy[0])).toEqual({ mcpServers: { lay: { type: 'stdio', command: 'C:\\Program Files\\lay\\node.exe', args: ['C:\\Program Files\\lay\\dist\\cli.js', 'mcp'] } } });
    expect(connectWays({ node: "/opt/lay's/node", cli: '/opt/lay/cli.js' })[1].copy).toEqual(["claude mcp add --transport stdio --scope user lay \"--\" '/opt/lay'\\''s/node' '/opt/lay/cli.js' mcp"]);
  });

  it('has the texts of the guide when that lay may move', () => {
    expect(connectWays(undefined)).toBe(CONNECT);
    for (const node of ['/tmp/.mount_layXYZ/node', '/private/var/folders/x/AppTranslocation/1/lay.app/node']) expect(connectWays({ node, cli: '/x/cli.js' })).toBe(CONNECT);
  });
});
