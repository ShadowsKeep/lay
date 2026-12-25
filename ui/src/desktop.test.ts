import { describe, expect, it } from 'vitest';
import { folderName, sameFolder, within } from './desktop';

describe('folders', () => {
  it('have a name and a folder around them, with either slash', () => {
    expect([folderName('C:\\code\\shop\\'), within('C:\\code\\shop\\')]).toEqual(['shop', 'C:\\code']);
    expect([folderName('/home/me/shop'), within('/home/me/shop')]).toEqual(['shop', '/home/me']);
  });

  it('are the same when only the slashes differ, and on Windows the case', () => {
    expect(sameFolder('C:\\Code\\Shop', 'c:/code/shop/')).toBe(true);
    expect(sameFolder('/home/me/Shop', '/home/me/shop')).toBe(false);
    expect(sameFolder('C:\\code\\shop', 'C:\\code\\shop2')).toBe(false);
  });
});
