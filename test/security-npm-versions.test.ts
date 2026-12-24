/** The order of npm versions, as semver.org gives it. */
import { describe, expect, it } from 'vitest';
import { compareSemver, isExactNpm, isMajorNpm, parseSemver } from '../src/security/versions/npm.js';

const compare = (a: string, b: string): number => Math.sign(compareSemver(parseSemver(a)!, parseSemver(b)!));

describe('the order of versions', () => {
  it('is the one of semver.org', () => {
    const inOrder = ['0.9.9', '1.0.0-0', '1.0.0-1', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.1.0', '1.10.0', '2.0.0-0', '2.0.0'];
    for (let i = 0; i < inOrder.length; i++) for (let j = 0; j < inOrder.length; j++) expect([inOrder[i], inOrder[j], compare(inOrder[i], inOrder[j])]).toEqual([inOrder[i], inOrder[j], Math.sign(i - j)]);
  });

  it.each([
    ['1.0', '1.0.0'],
    ['0', '0.0.0'],
    ['v1.2.3', '1.2.3'],
    ['1.2.3+build.5', '1.2.3'],
    ['1.2.3-rc.1+build', '1.2.3-rc.1'],
  ])('%s is the same as %s', (a, b) => {
    expect(compare(a, b)).toBe(0);
  });

  it('holds for numbers longer than a computer counts exactly', () => {
    expect(compare('1.0.20260101000000000001', '1.0.20260101000000000002')).toBe(-1);
    expect(compare('1.0.0-20260101000000000001', '1.0.0-20260101000000000002')).toBe(-1);
  });
});

it.each(['', 'not-a-version', '^1.0.0', '1.x', '*', 'latest', '1.0.0 || 2.0.0', '1..0', '1.0.0-', '1.0.0-a..b', '1.2.3.4', 'https://example.invalid/a.tgz', `1.0.${'9'.repeat(300)}`])('%s is no version', (text) => {
  expect(parseSemver(text)).toBeUndefined();
});

it('only a version with all three numbers may be asked about', () => {
  expect(['1.0.0', '1.0.0-rc.1', '1.0.0+build', '0.0.1'].map(isExactNpm)).toEqual([true, true, true, true]);
  expect(['1.0', 'v1.0.0', '^1.0.0', 'not-a-version', '', ' 1.0.0', '1.0.0\n', 'file:../a', 'git+https://example.invalid/a.git'].map(isExactNpm)).toEqual(Array(9).fill(false));
});

it.each([
  ['1.2.3', '1.9.0', false],
  ['1.2.3', '2.0.0', true],
  ['0.4.1', '0.4.9', false],
  ['0.4.1', '0.5.0', true],
  ['0.0.1', '0.0.2', false],
  ['0.9.0', '1.0.0', true],
])('from %s to %s is a major version: %s', (from, to, major) => {
  expect(isMajorNpm(parseSemver(from)!, parseSemver(to)!)).toBe(major);
});
