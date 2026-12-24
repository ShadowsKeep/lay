/**
 * Versions of PHP packages and the rules about them, read the way Composer reads them. Packagist writes its
 * advisories as such rules. A rule lay cannot read is 'unreadable' and never "does not match".
 */
import { compareDigits, isMajor } from './npm.js';

/** Between a version and its "-dev", in Composer's order. */
const STAGES = ['alpha', 'beta', 'RC', '', 'patch'] as const;
type Stage = (typeof STAGES)[number];
const STAGE = new Map<string, Stage>([
  ['alpha', 'alpha'],
  ['a', 'alpha'],
  ['beta', 'beta'],
  ['b', 'beta'],
  ['rc', 'RC'],
  ['patch', 'patch'],
  ['pl', 'patch'],
  ['p', 'patch'],
  ['stable', ''],
]);

interface Version {
  /** Four numbers. */
  numbers: string[];
  stage: Stage;
  /** The numbers after the stage: "beta10" -> 10. */
  step: string[];
  dev: boolean;
}

const MAX_LENGTH = 256;
// Composer also takes "alpha1-2.0.0" for one version. That is a range somebody wrote without spaces
const STAGE_PART = String.raw`(?:[._-]?(stable|beta|b|rc|alpha|a|patch|pl|p)((?:[.-]?\d+(?:\.\d+)*)?))?([.-]?dev)?`;
const NUMBERS = String.raw`v?(\d{1,5})(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?`;
const CLASSIC = new RegExp(`^${NUMBERS}${STAGE_PART}$`, 'i');
const DATE = new RegExp(String.raw`^v?(\d{4}(?:[.:-]?\d{2}){1,6}(?:[.:-]?\d{1,3}){0,2})${STAGE_PART}$`, 'i');
const BRANCH_NUMBER = /^v?(\d+)((?:\.(?:\d+|[x*])){0,3})[.-]?dev$/i;
const FLAG = /@(stable|rc|beta|alpha|dev)$/i;

const isBranch = (normal: string): boolean => normal.startsWith('dev-');
const four = (numbers: Array<string | undefined>): string[] => Array.from({ length: 4 }, (_, i) => (numbers[i] ?? '0').replace(/^0+(?=\d)/, ''));

function parse(text: string): Version | undefined {
  if (text.length > MAX_LENGTH) return undefined;
  const plain = text.replace(FLAG, '').replace(/^([^,\s+]+)\+\S+$/, '$1');
  const classic = CLASSIC.exec(plain);
  const date = classic ? null : DATE.exec(plain);
  if (classic || date) {
    const numbers = classic ? classic.slice(1, 5) : date![1].split(/\D/);
    const [stage, step, dev] = (classic ?? date!).slice(classic ? 5 : 2);
    if (numbers.length > 4) return undefined;
    return {
      numbers: four(numbers),
      stage: STAGE.get((stage ?? '').toLowerCase()) ?? '',
      step: (stage?.toLowerCase() !== 'stable' && step?.match(/\d+/g)) || [],
      dev: dev !== undefined,
    };
  }
  // "1.2.x-dev" is above every 1.2 there will be
  const branch = BRANCH_NUMBER.exec(plain);
  if (!branch) return undefined;
  const rest = branch[2].split('.').slice(1);
  const top = '9999999';
  return { numbers: [branch[1], ...Array.from({ length: 3 }, (_, i) => (/^\d+$/.test(rest[i] ?? '') ? rest[i] : top))], stage: '', step: [], dev: true };
}

const write = (v: Version): string => `${v.numbers.join('.')}${v.stage && `-${v.stage}${v.step.join('.')}`}${v.dev ? '-dev' : ''}`;

/** Composer's own way of writing a version, or undefined when it is none. "dev-main" is the branch main. */
export function normalizeComposer(text: string): string | undefined {
  const plain = text.trim();
  if (/^dev-\S+$/i.test(plain) && plain.length <= MAX_LENGTH) return `dev-${plain.slice(4)}`;
  const version = parse(plain);
  return version && write(version);
}

function compare(a: Version, b: Version): number {
  for (let i = 0; i < 4; i++) {
    const order = compareDigits(a.numbers[i], b.numbers[i]);
    if (order !== 0) return order;
  }
  // "1.2.3-dev" comes before every stage of 1.2.3
  const rank = (v: Version): number => (v.dev && v.stage === '' ? -1 : STAGES.indexOf(v.stage));
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  for (let i = 0; i < Math.min(a.step.length, b.step.length); i++) {
    const order = compareDigits(a.step[i], b.step[i]);
    if (order !== 0) return order;
  }
  return a.step.length - b.step.length || Number(b.dev) - Number(a.dev);
}

/** Both as normalizeComposer writes them, and no branches: those have no order. */
export function compareComposer(a: string, b: string): number {
  const [x, y] = [parse(a), parse(b)];
  if (!x || !y) throw new Error('only versions can be compared');
  return compare(x, y);
}

/** Both as normalizeComposer writes them. */
export const isMajorComposer = (from: string, to: string): boolean => isMajor(from.split('.'), to.split('.'));

type Operator = '<' | '<=' | '>' | '>=' | '=' | '!=';
/** `text` is what the rule says after a "<": the version that ends it. */
type Bound = { op: Operator; version: Version; text?: string } | { op: '=' | '!='; branch: string };

const at = (numbers: Array<string | undefined>, dev = true): Version => ({ numbers: four(numbers), stage: '', step: [], dev });

/** The version one higher at `position` (0 is the first number), as a dev version: where a range ends. */
function next(numbers: Array<string | undefined>, position: number): Version {
  const up = four(numbers).slice(0, position + 1);
  up[position] = String(BigInt(up[position]) + 1n);
  return at(up);
}

/** How many of the four numbers were written. */
const written = (numbers: Array<string | undefined>): number => numbers.filter((n) => n !== undefined).length;

/** One condition, or undefined when it cannot be read. */
function bounds(condition: string): Bound[] | undefined {
  const flag = /^([^\s,]*?)@(stable|rc|beta|alpha|dev)$/i.exec(condition);
  const text = flag ? flag[1] || '*' : condition;
  if (/^v?[x*](?:\.[x*])*$/i.test(text)) return [];

  const range = /^([~^])(.+)$/.exec(text);
  if (range) {
    const low = parse(range[2]);
    const numbers = new RegExp(`^${NUMBERS}`, 'i').exec(range[2])?.slice(1, 5);
    if (!low || !numbers) return undefined;
    const count = written(numbers);
    const zero = (i: number): boolean => numbers[i] !== undefined && /^0+$/.test(numbers[i]);
    const position = range[1] === '~' ? Math.max(0, count - 2) : !zero(0) || count < 2 ? 0 : !zero(1) || count < 3 ? 1 : 2;
    return [
      { op: '>=', version: low.stage === '' && low.step.length === 0 ? { ...low, dev: true } : low },
      { op: '<', version: next(numbers, position) },
    ];
  }

  const wild = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.[x*])+$/i.exec(text);
  if (wild) {
    const numbers = wild.slice(1, 4);
    return [
      { op: '>=', version: at(numbers) },
      { op: '<', version: next(numbers, written(numbers) - 1) },
    ];
  }

  const hyphen = /^(\S+) +- +(\S+)$/.exec(text);
  if (hyphen) {
    const [low, high] = [parse(hyphen[1]), parse(hyphen[2])];
    const numbers = new RegExp(`^${NUMBERS}(.*)$`, 'i').exec(hyphen[2])?.slice(1, 6);
    if (!low || !high || !numbers) return undefined;
    const rest = numbers.pop();
    const count = written(numbers);
    return [
      { op: '>=', version: low.stage === '' ? { ...low, dev: true } : low },
      count >= 3 || rest !== '' ? { op: '<=', version: high } : { op: '<', version: next(numbers, count - 1) },
    ];
  }

  const plain = /^(<>|!=|>=?|<=?|==?)?\s*(\S+)$/.exec(text);
  if (!plain) return undefined;
  const op = (plain[1] === '<>' ? '!=' : plain[1] === '==' ? '=' : (plain[1] ?? '=')) as Operator;
  if (/^dev-/i.test(plain[2])) return op === '=' || op === '!=' ? [{ op, branch: `dev-${plain[2].slice(4)}` }] : undefined;
  const version = parse(plain[2]);
  if (!version) return undefined;
  const normal = version.stage === '' && !version.dev;
  const stage = STAGE.get(flag?.[2].toLowerCase() ?? '');
  if (normal && op !== '=' && op !== '!=' && stage) version.stage = stage;
  // up to and from a version means: its first dev version. Not so for "<=" and ">"
  else if (normal && (op === '<' || op === '>=' || flag?.[2].toLowerCase() === 'dev') && op !== '=' && op !== '!=') version.dev = true;
  return [{ op, version, ...(op === '<' && { text: plain[2].replace(/^v/i, '') }) }];
}

/** The parts of a rule of which one has to hold, each with the conditions that hold together. */
const parts = (constraint: string): string[][] =>
  constraint
    .trim()
    .replace(/\s+/g, ' ')
    .split(/ ?\|\|? ?/)
    // Composer's own way to tell "and" from the spaces in ">= 1.0" and "1.0 - 2.0"
    .map((part) => part.split(/(?<!^|[=>< ,]) ?(?<!-)[, ](?!-) ?(?!,|$)/));

type Answer = boolean | 'unreadable';

function holds(bound: Bound, version: Version | undefined, branch: string | undefined): Answer {
  if ('branch' in bound) return (bound.branch === branch) === (bound.op === '=');
  // a branch is no version: it differs from all of them, and has no place in a range
  if (branch !== undefined) return bound.op === '=' ? false : bound.op === '!=' ? true : 'unreadable';
  const order = compare(version!, bound.version);
  if (bound.op === '<') return order < 0;
  if (bound.op === '<=') return order <= 0;
  if (bound.op === '>') return order > 0;
  if (bound.op === '>=') return order >= 0;
  return (order === 0) === (bound.op === '=');
}

/** Whether all conditions of a part hold. One that does not hold settles it, also next to one lay cannot read. */
function partHolds(part: string[], version: Version | undefined, branch: string | undefined): Answer {
  let answer: Answer = true;
  for (const condition of part) {
    const read = bounds(condition);
    const all = read ? read.map((bound) => holds(bound, version, branch)) : (['unreadable'] as const);
    if (all.includes(false as never)) return false;
    if (all.includes('unreadable' as never)) answer = 'unreadable';
  }
  return answer;
}

function subject(version: string): { version?: Version; branch?: string } | undefined {
  const normal = normalizeComposer(version);
  if (normal === undefined) return undefined;
  return isBranch(normal) ? { branch: normal } : { version: parse(normal) };
}

/** Whether a version falls under a rule. */
export function satisfies(version: string, constraint: string): Answer {
  const it = subject(version);
  if (!it || constraint.trim() === '') return 'unreadable';
  const answers = parts(constraint).map((part) => partHolds(part, it.version, it.branch));
  return answers.includes(true) ? true : answers.includes('unreadable') ? 'unreadable' : false;
}

/** The versions after "<" in the parts of a rule that hold for `version`: what may fix it, as the rule writes it. */
export function upperBounds(version: string, constraint: string): string[] {
  const it = subject(version);
  if (!it || constraint.trim() === '') return [];
  const found = parts(constraint)
    .filter((part) => partHolds(part, it.version, it.branch) === true)
    .flatMap((part) => part.flatMap((condition) => bounds(condition) ?? []))
    .flatMap((bound) => ('text' in bound && bound.text !== undefined ? [bound.text] : []));
  return [...new Set(found)];
}
