/** Composer's rules about versions. Packagist writes its advisories in them, so lay has to compare. */
import { describe, expect, it } from 'vitest';
import { compareComposer, isMajorComposer, normalizeComposer, satisfies, upperBounds } from '../src/security/versions/composer.js';

describe('a version', () => {
  it.each([
    ['1.2.3', '1.2.3.0'],
    ['v1.2.3', '1.2.3.0'],
    ['1', '1.0.0.0'],
    ['1.2', '1.2.0.0'],
    ['1.2.3.4', '1.2.3.4'],
    ['1.2.3-beta1', '1.2.3.0-beta1'],
    ['1.2.3-beta.1', '1.2.3.0-beta1'],
    ['1.2.3-BETA1', '1.2.3.0-beta1'],
    ['1.2.3b1', '1.2.3.0-beta1'],
    ['1.2.3a', '1.2.3.0-alpha'],
    ['1.2.3RC2', '1.2.3.0-RC2'],
    ['1.2.3-rc-2', '1.2.3.0-RC2'],
    ['1.2.3-p1', '1.2.3.0-patch1'],
    ['1.2.3-pl2', '1.2.3.0-patch2'],
    ['1.2.3-pl', '1.2.3.0-patch'],
    ['1.2.3-patch2', '1.2.3.0-patch2'],
    ['1.2.3-stable', '1.2.3.0'],
    ['1.2.3-dev', '1.2.3.0-dev'],
    ['1.2.3+build7', '1.2.3.0'],
    ['1.2.3@beta', '1.2.3.0'],
    ['20201201', '20201201.0.0.0'],
    ['2020-01-02', '2020.1.2.0'],
    ['9-9-9', undefined],
    ['5.10.0-beta4', '5.10.0.0-beta4'],
    ['8.x-1.2', undefined],
    ['dev-main', 'dev-main'],
    ['dev-Feature/x', 'dev-Feature/x'],
    ['1.x-dev', '1.9999999.9999999.9999999-dev'],
    ['1.2.x-dev', '1.2.9999999.9999999-dev'],
    ['', undefined],
    ['main', undefined],
    ['^1.0', undefined],
  ])('%s is %s', (text, normal) => {
    expect(normalizeComposer(text)).toBe(normal);
  });

  it('comes after dev, alpha, beta and RC of itself, and before its patches', () => {
    const inOrder = ['1.2.2', '1.2.3-dev', '1.2.3-alpha', '1.2.3-alpha1', '1.2.3-alpha2', '1.2.3-beta1', '1.2.3-beta10', '1.2.3-RC1', '1.2.3', '1.2.3-p1', '1.2.3-p2', '1.2.3.1', '1.10.0', '1.x-dev', '2.0.0-dev'].map((v) => normalizeComposer(v)!);
    for (let i = 0; i < inOrder.length; i++) for (let j = 0; j < inOrder.length; j++) expect([inOrder[i], inOrder[j], Math.sign(compareComposer(inOrder[i], inOrder[j]))]).toEqual([inOrder[i], inOrder[j], Math.sign(i - j)]);
  });

  it('major is the first number, below 1.0.0 the second', () => {
    const major = (a: string, b: string) => isMajorComposer(normalizeComposer(a)!, normalizeComposer(b)!);
    expect([major('1.2.3', '1.9.0'), major('1.2.3', '2.0.0'), major('0.4.0', '0.4.9'), major('0.4.0', '0.5.0')]).toEqual([false, true, false, true]);
  });
});

describe('a rule', () => {
  it.each<[string, string, boolean | 'unreadable']>([
    // each pair of a rule holds together, and any pair will do
    ['12.76.0', '>=13.0.0,<13.46.0|<12.77.0', true],
    ['12.77.0', '>=13.0.0,<13.46.0|<12.77.0', false],
    ['13.0.0', '>=13.0.0,<13.46.0|<12.77.0', true],
    ['13.45.9', '>=13.0.0 <13.46.0 || <12.77.0', true],
    ['13.46.0', '>=13.0.0,<13.46.0|<12.77.0', false],
    ['1.5.0', '>= 1.0 , < 2.0', true],
    // "<" and ">=" mean the dev version, "<=" and ">" the version as written
    ['1.2.3-beta1', '<1.2.3', false],
    ['1.2.3-beta1', '>=1.2.3', true],
    ['1.2.3-beta1', '<=1.2.3', true],
    ['1.2.3-beta1', '>1.2.3', false],
    ['1.2.3', '<=1.2.3', true],
    ['1.2.3-p1', '<=1.2.3', false],
    ['1.2.3-p1', '>1.2.3', true],
    ['1.2.3-beta1', '<1.2.3-beta2', true],
    ['1.2.3-beta2', '<1.2.3-beta2', false],
    ['1.2.3', '<1.2.3-p1', true],
    // hyphens
    ['1.9.9', '1.0.0 - 2.0.0', true],
    ['2.0.0', '1.0.0 - 2.0.0', true],
    ['2.0.1', '1.0.0 - 2.0.0', false],
    ['2.0.9', '1.0 - 2.0', true],
    ['2.1.0', '1.0 - 2.0', false],
    ['1.0.0-beta1', '1.0.0 - 2.0.0', true],
    // one version
    ['1.2.3', '1.2.3', true],
    ['1.2.3', '=1.2.3', true],
    ['v1.2.3', '==1.2.3', true],
    ['1.2.3-beta1', '1.2.3', false],
    ['1.2.3', '!=1.2.3', false],
    ['1.2.4', '<>1.2.3', true],
    ['1.2.0', '1.2', true],
    ['1.2.1', '1.2', false],
    // wildcards
    ['1.2.9', '1.2.*', true],
    ['1.3.0', '1.2.*', false],
    ['1.3.0', '1.x', true],
    ['2.0.0', '1.x', false],
    ['0.0.1', '*', true],
    ['0.0.1-dev', '0.*', true],
    // caret and tilde
    ['1.9.0', '^1.2.3', true],
    ['1.2.2', '^1.2.3', false],
    ['2.0.0-dev', '^1.2.3', false],
    ['0.3.5', '^0.3', true],
    ['0.4.0', '^0.3', false],
    ['0.0.3', '^0.0.3', true],
    ['0.0.4', '^0.0.3', false],
    ['1.9.0', '~1.2', true],
    ['2.0.0', '~1.2', false],
    ['1.2.9', '~1.2.3', true],
    ['1.3.0', '~1.2.3', false],
    ['1.9.0', '~1', true],
    // what the end of a rule may carry
    ['1.0.0', '<2.0@dev', true],
    ['1.0.0', '<2.0 @beta', true],
    ['1.0.0', '<v2.0', true],
    ['1.0.0', '>=1.0.0RC.1', true],
    // branches equal only themselves
    ['dev-main', 'dev-main', true],
    ['dev-main', 'dev-master|dev-main', true],
    ['dev-main', '1.0.0|3.0.2', false],
    ['dev-main', '*', true],
    ['dev-main', '<2.0', 'unreadable'],
    ['1.0.0', 'dev-main', false],
    ['1.0.0', '*|3.0.2|3.0.4', true],
    // broken
    ['1.0.0', '', 'unreadable'],
    ['1.0.0', '<1.0.0a.b.c', 'unreadable'],
    ['1.0.0', 'anything', 'unreadable'],
    ['1.0.0', '9.9.9-alpha9-9.9.9', 'unreadable'],
    ['1.0.0', '<9 foo', 'unreadable'],
    ['not a version', '<2.0', 'unreadable'],
    // a part that settles it does so without the broken one
    ['1.0.0', '<2.0|anything', true],
    ['3.0.0', '<2.0|anything', 'unreadable'],
    ['3.0.0', '<2.0,anything', false],
    ['1.0.0', '<2.0,anything', 'unreadable'],
  ])('%s under "%s": %s', (version, rule, holds) => {
    expect(satisfies(version, rule)).toBe(holds);
  });
});

describe('the versions that end a rule', () => {
  it.each([
    ['12.76.0', '>=13.0.0,<13.46.0|<12.77.0', ['12.77.0']],
    ['13.1.0', '>=13.0.0,<13.46.0|<12.77.0', ['13.46.0']],
    ['1.0.0', '<v2.0', ['2.0']],
    ['1.0.0', '<=2.0', []],
    ['1.0.0', '*', []],
    ['1.0.0', '<2.0|<3.0', ['2.0', '3.0']],
    ['1.0.0', 'anything', []],
  ])('%s under "%s": %s', (version, rule, bounds) => {
    expect(upperBounds(version, rule)).toEqual(bounds);
  });
});
