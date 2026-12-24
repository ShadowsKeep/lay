/** Versions of npm packages (semver.org): their order, and which of them may be asked about. */

export interface Semver {
  /** Three numbers, as text: they may be longer than a computer counts exactly. */
  numbers: [string, string, string];
  /** Empty for a normal version. */
  pre: string[];
}

const MAX_LENGTH = 256;
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z.-]+)?$/;
const LOOSE = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

/** A version as the registry has it: not a range, a tag or an address. Only these are ever sent. */
export const isExactNpm = (text: string): boolean => text.length <= MAX_LENGTH && EXACT.test(text);

/** Numbers that are missing count as 0, as in OSV's "introduced: 0". */
export function parseSemver(text: string): Semver | undefined {
  const m = text.length <= MAX_LENGTH ? LOOSE.exec(text) : null;
  return m ? { numbers: [m[1], m[2] ?? '0', m[3] ?? '0'], pre: m[4]?.split('.') ?? [] } : undefined;
}

/** Two whole numbers of any length. */
export function compareDigits(a: string, b: string): number {
  const [x, y] = [a.replace(/^0+(?=\d)/, ''), b.replace(/^0+(?=\d)/, '')];
  return x.length - y.length || (x < y ? -1 : x > y ? 1 : 0);
}

function comparePart(a: string, b: string): number {
  const [x, y] = [/^\d+$/.test(a), /^\d+$/.test(b)];
  if (x && y) return compareDigits(a, b);
  if (x !== y) return x ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareSemver(a: Semver, b: Semver): number {
  for (let i = 0; i < 3; i++) {
    const order = compareDigits(a.numbers[i], b.numbers[i]);
    if (order !== 0) return order;
  }
  if (a.pre.length === 0 || b.pre.length === 0) return b.pre.length - a.pre.length;
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const order = comparePart(a.pre[i], b.pre[i]);
    if (order !== 0) return order;
  }
  return a.pre.length - b.pre.length;
}

/** Whether going from one to the other may break things. Below 1.0.0 that is a new middle number. */
export function isMajor(from: readonly string[], to: readonly string[]): boolean {
  if (compareDigits(from[0], to[0]) !== 0) return true;
  return compareDigits(from[0], '0') === 0 && compareDigits(from[1], to[1]) !== 0;
}

export const isMajorNpm = (from: Semver, to: Semver): boolean => isMajor(from.numbers, to.numbers);
