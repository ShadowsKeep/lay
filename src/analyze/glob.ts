/**
 * The patterns of "include", "packInclude" and "exclude": `*`, `**`, `?`, `[abc]`, `{a,b}`. They are the project's, so a
 * path is not tried with one regular expression: that can take minutes for a single name. The braces are written out
 * first, then each pattern goes along the path name by name and never goes back further than to its last star.
 */

/** Far more than a pattern needs. What is over a limit fits nothing: see `patternProblem`. */
const MAX_LETTERS = 1000;
/** With the braces written out: how many patterns, and how many letters they have together. */
const MAX_PATTERNS = 1000;
const MAX_WRITTEN_OUT = 20_000;

/** The code of a letter as it stands, a test for one of `[..]`, or a sign: */
type Token = number | ((letter: number) => boolean);
const STAR = -1;
/** Two stars or more. */
const DEEP = -2;
const ANY_LETTER = -3;
const OPEN = -4;
const OR = -5;
const CLOSE = -6;
const SLASH = 47;

/** What stands between two "/": any number of names, or what one name has to be. */
type Part = typeof DEEP | ((name: string) => boolean);
const ANY_NAME = (): boolean => true;

export interface Glob {
  /** Whether the whole path fits. */
  test(path: string): boolean;
  /** Whether the path, or a folder it is in, fits. */
  covers(path: string): boolean;
  /** Whether that is so for everything in the folder. */
  coversAllIn(folder: string): boolean;
  /** Whether something in the folder can fit. */
  reaches(folder: string): boolean;
}

/** As a regular expression with "i" compares: each letter on its own, so "ß" stays one letter. */
function fold(text: string, ignoreCase: boolean): string {
  if (!ignoreCase) return text;
  if (!/[^\0-\x7f]/.test(text)) return text.toUpperCase();
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const upper = text[i]!.toUpperCase();
    out += upper.length > 1 || (upper < '\x80' && text[i]! >= '\x80') ? text[i] : upper;
  }
  return out;
}

/** Remembers its answers: a regular expression for every letter of every path is slow. Throws on `[z-a]`. */
function oneOf(letters: string, ignoreCase: boolean): Token {
  const known: boolean[] = [];
  const one = new RegExp(`[${letters.replace(/^!/, '^').replace(/\\/g, '\\\\')}]`, ignoreCase ? 'i' : '');
  return (letter) => (known[letter] ??= one.test(String.fromCharCode(letter)));
}

/** Undefined when it can fit nothing: a brace is left open, or a `[z-a]` goes backwards. */
function tokensOf(pattern: string, ignoreCase: boolean): Token[] | undefined {
  const out: Token[] = [];
  const lastEnd = pattern.lastIndexOf(']');
  let depth = 0;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === '*') {
      const from = i;
      while (pattern[i + 1] === '*') i++;
      out.push(i > from ? DEEP : STAR);
    } else if (c === '?') out.push(ANY_LETTER);
    else if (c === '[' && i < lastEnd) {
      const end = pattern.indexOf(']', i);
      try {
        out.push(oneOf(pattern.slice(i + 1, end), ignoreCase));
      } catch {
        return undefined;
      }
      i = end;
    } else if (c === '{') {
      depth++;
      out.push(OPEN);
    } else if (c === '}' && depth > 0) {
      depth--;
      out.push(CLOSE);
    } else out.push(c === ',' && depth > 0 ? OR : fold(c, ignoreCase).charCodeAt(0));
  }
  return depth === 0 ? out : undefined;
}

/** How many patterns it is with the braces written out, and how many letters they have, without writing them. */
function sizeOf(tokens: Token[]): { patterns: number; letters: number } {
  const level = () => ({ patterns: 1, letters: 0, before: { patterns: 0, letters: 0 } });
  const open = [level()];
  for (const token of tokens) {
    const at = open.at(-1)!;
    if (token === OPEN) open.push(level());
    else if (token === OR || token === CLOSE) {
      at.before.patterns += at.patterns;
      at.before.letters += at.letters;
      at.patterns = 1;
      at.letters = 0;
      if (token === OR) continue;
      open.pop();
      const outer = open.at(-1)!;
      outer.letters = outer.letters * at.before.patterns + at.before.letters * outer.patterns;
      outer.patterns *= at.before.patterns;
    } else at.letters += at.patterns;
  }
  return open[0]!;
}

function writtenOut(tokens: Token[]): Token[][] {
  const open: Array<{ before: Token[][]; now: Token[][] }> = [{ before: [], now: [[]] }];
  for (const token of tokens) {
    const at = open.at(-1)!;
    if (token === OPEN) open.push({ before: [], now: [[]] });
    else if (token === OR) {
      at.before.push(...at.now);
      at.now = [[]];
    } else if (token === CLOSE) {
      open.pop();
      const outer = open.at(-1)!;
      const choice = [...at.before, ...at.now];
      outer.now = outer.now.flatMap((start) => choice.map((end) => [...start, ...end]));
    } else for (const list of at.now) list.push(token);
  }
  return open[0]!.now;
}

/** Why a pattern is not used, to be said after its name. */
export function patternProblem(pattern: string): string | undefined {
  const over = (limit: number): string => `than ${limit.toLocaleString('en-US')}`;
  // the length first: nothing else may look at a text of any size
  if (pattern.length > MAX_LETTERS) return `it is longer ${over(MAX_LETTERS)} characters`;
  const tokens = tokensOf(pattern, false);
  if (!tokens) return undefined;
  const { patterns, letters } = sizeOf(tokens);
  if (patterns > MAX_PATTERNS) return `with its braces written out it is more ${over(MAX_PATTERNS)} patterns`;
  return letters > MAX_WRITTEN_OUT ? `with its braces written out it is longer ${over(MAX_WRITTEN_OUT)} characters` : undefined;
}

const isOne = (token: Token, letter: number): boolean => token === letter || token === ANY_LETTER || (typeof token === 'function' && token(letter));

/** Goes back to the last star only, so it takes at most name times pattern. */
function fits(name: string, tokens: Token[]): boolean {
  let end = name.length;
  let last = tokens.length;
  // what follows the last star has one place, and most names already fail there
  for (; last > 0 && tokens[last - 1] !== STAR; last--) if (end === 0 || !isOne(tokens[last - 1]!, name.charCodeAt(--end))) return false;
  if (last === 0) return end === 0;
  let at = 0;
  let star = -1;
  let from = 0;
  for (let i = 0; i < end; ) {
    const token = tokens[at]!;
    if (token === STAR) {
      star = at++;
      from = i;
      if (at === last) return true;
    } else if (isOne(token, name.charCodeAt(i))) {
      at++;
      i++;
    } else if (star >= 0) {
      at = star + 1;
      i = ++from;
    } else return false;
  }
  while (at < last && tokens[at] === STAR) at++;
  return at === last;
}

function partOf(tokens: Token[]): Part {
  if (tokens.length === 1 && tokens[0] === DEEP) return DEEP;
  if (tokens.length === 1 && tokens[0] === STAR) return ANY_NAME;
  if (tokens.every((t) => typeof t === 'number' && t >= 0)) {
    const text = String.fromCharCode(...(tokens as number[]));
    return (name) => name === text;
  }
  const inOneName = tokens.map((t) => (t === DEEP ? STAR : t));
  return (name) => fits(name, inOneName);
}

function partsOf(tokens: Token[]): Part[] {
  const out: Part[] = [];
  for (let from = 0; from <= tokens.length; ) {
    const slash = tokens.indexOf(SLASH, from);
    const end = slash < 0 ? tokens.length : slash;
    const part = partOf(tokens.slice(from, end));
    if (part !== DEEP || out.at(-1) !== DEEP) out.push(part);
    from = end + 1;
  }
  // "a/**" is what is in "a", and not "a" itself; elsewhere "**" can also be no name at all
  if (out.at(-1) === DEEP) out.splice(-1, 1, ANY_NAME, DEEP);
  return out;
}

/** As `fits`, with names for letters and `**` for the star. `isFree`: more names may follow. */
function leads(names: string[], parts: Part[], isFree: boolean): boolean {
  let at = 0;
  let deep = -1;
  let from = 0;
  for (let i = 0; ; ) {
    const part = parts[at];
    if (part === undefined && (isFree || i === names.length)) return true;
    if (part === DEEP) {
      deep = at++;
      from = i;
    } else if (i === names.length) return false;
    else if (part?.(names[i]!)) {
      at++;
      i++;
    } else if (deep >= 0) {
      at = deep + 1;
      i = ++from;
    } else return false;
  }
}

/** Whether names below these can fit. After the first `**` that is always so. */
function canGoOn(names: string[], parts: Part[]): boolean {
  for (let i = 0; i < names.length; i++) {
    const part = parts[i];
    if (part === DEEP) return true;
    if (!part?.(names[i]!)) return false;
  }
  return parts.length > names.length;
}

/** Of a pattern that ends in "/*" or "/**": what stands before. */
function folderOf(parts: Part[]): Part[] | undefined {
  const end = parts.at(-1) === DEEP ? -2 : -1;
  return parts.at(end) === ANY_NAME ? parts.slice(0, end) : undefined;
}

/** The names of the last path: the patterns of a list are tried on it one after the other. */
let tried = { path: '', ignoreCase: false, names: [''] };

function namesOf(path: string, ignoreCase: boolean): string[] {
  if (tried.path !== path || tried.ignoreCase !== ignoreCase) tried = { path, ignoreCase, names: fold(path, ignoreCase).split('/') };
  return tried.names;
}

/** `anywhere`: the pattern is one name, at any depth. */
export function createGlob(pattern: string, ignoreCase: boolean, anywhere = false): Glob {
  const tokens = patternProblem(pattern) === undefined ? tokensOf(pattern, ignoreCase) : undefined;
  const patterns = tokens ? writtenOut(tokens).map((list) => partsOf(anywhere ? [DEEP, SLASH, ...list] : list)) : [];
  const folders = patterns.map(folderOf).filter((parts) => parts !== undefined);
  const fit = (path: string, list: Part[][], isFree: boolean): boolean => {
    const names = namesOf(path, ignoreCase);
    return list.some((parts) => leads(names, parts, isFree));
  };
  return {
    test: (path) => fit(path, patterns, false),
    covers: (path) => fit(path, patterns, true),
    coversAllIn: (folder) => fit(folder, patterns, true) || fit(folder, folders, false),
    reaches: (folder) => patterns.some((parts) => canGoOn(namesOf(folder, ignoreCase), parts)),
  };
}
