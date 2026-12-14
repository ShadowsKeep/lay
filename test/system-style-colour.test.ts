import { describe, expect, it } from 'vitest';
import { SystemStore, createEmitter } from '../src/system/runtime/store.js';

function colourOf(color: string): string | undefined {
  const store = new SystemStore();
  const staged = createEmitter('test', store, () => undefined, () => {});
  staged.emit.nodeStyle('test/thing', { label: 'Thing', color });
  staged.commit();
  return store.nodeStyles.get('test/thing')?.color;
}

describe('pack colours', () => {
  it('keeps plain colours', () => {
    for (const colour of ['#abc', '#aabbcc88', 'rebeccapurple', 'var(--accent)']) expect(colourOf(colour)).toBe(colour);
  });

  it('drops anything that could make the workbench fetch an address', () => {
    for (const colour of ['url(https://example.com/x)', 'var(--x, url(//example.com))', 'red;background:url(a)', 'image-set("a.png" 1x)']) {
      expect(colourOf(colour)).toBe('#9a9a9a');
    }
  });
});
