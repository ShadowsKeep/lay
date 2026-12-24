import { describe, expect, it } from 'vitest';
import guide from '../../docs/AI.md?raw';
import { CONNECT } from './connect';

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
