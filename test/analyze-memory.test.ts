import { describe, expect, it } from 'vitest';
import { SMALL_MB, clearRubbish, tooMuch } from '../src/analyze/memory.js';

describe('when the programs of a folder are not held together any more', () => {
  it('is when they take more than their share', () => {
    expect(tooMuch({ used: 2001, share: 2000, free: 9000 })).toBe(true);
    expect(tooMuch({ used: 1999, share: 2000, free: 9000 })).toBe(false);
  });

  it('is also when the computer has little left, however large the share is', () => {
    expect(tooMuch({ used: 900, share: 9000, free: 900 })).toBe(true);
    // an ordinary computer with a browser open: holding them is quicker
    expect(tooMuch({ used: 900, share: 9000, free: 1300 })).toBe(false);
  });

  it('is not for a little: reading it again would cost time and win nothing', () => {
    expect(tooMuch({ used: SMALL_MB - 1, share: 9000, free: 100 })).toBe(false);
  });

  it('is never when all are asked for, and always when none are', () => {
    expect(tooMuch({ used: 5000, share: Infinity, free: 100 })).toBe(false);
    expect(tooMuch({ used: 1, share: 0, free: 9000 })).toBe(true);
  });
});

describe('clearing up', () => {
  it('takes away what nothing holds any more, without a flag for Node', async () => {
    expect((globalThis as { gc?: unknown }).gc).toBeUndefined();
    const refs = Array.from({ length: 50 }, () => new WeakRef({ text: 'x'.repeat(1000) }));
    await new Promise((done) => setTimeout(done));
    clearRubbish();
    expect(refs.filter((r) => r.deref()).length).toBe(0);
  });
});
