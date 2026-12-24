import { describe, expect, it } from 'vitest';
import { cutTo, textWidth } from './measure';

describe('how wide a text is', () => {
  it('knows that letters are not equally wide', () => {
    expect(textWidth('illi')).toBeLessThan(textWidth('mama'));
    expect(textWidth('Record')).toBeGreaterThan(textWidth('Record', 11));
    expect(textWidth('')).toBe(0);
    expect(textWidth('订单')).toBeGreaterThan(24);
  });

  it('cuts a text to the room there is, with a sign that something is missing', () => {
    expect(cutTo('parcel-webhook', 400)).toBe('parcel-webhook');
    const cut = cutTo('parcel-webhook', 60);
    expect(cut.endsWith('…')).toBe(true);
    expect(textWidth(cut)).toBeLessThanOrEqual(60);
    expect(cutTo('parcel', 2)).toBe('…');
    // never half of a sign that takes two places
    expect(cutTo('😀😀😀😀😀😀', 40)).toMatch(/^(😀)*…$/u);
  });
});
