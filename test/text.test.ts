import { describe, expect, it } from 'vitest';
import { textOf } from '../src/text.js';

const words = 'name: “é” 名';

describe('a text file', () => {
  it('is read by the mark at its start', () => {
    const little = Buffer.from(`\ufeff${words}`, 'utf16le');
    expect(textOf(little)).toBe(words);
    expect(textOf(Buffer.from(little).swap16())).toBe(words);
    expect(textOf(Buffer.from(`\ufeff${words}`))).toBe(words);
    expect(textOf(Buffer.from(words))).toBe(words);
  });
  it('that is empty, or cut off in the middle of a letter, does not throw', () => {
    expect(textOf(Buffer.alloc(0))).toBe('');
    expect(textOf(Buffer.from([0xfe, 0xff, 0x00]))).toBe('');
  });
});
