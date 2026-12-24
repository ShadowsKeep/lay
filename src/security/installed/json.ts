/**
 * JSON with line numbers, for lockfiles: a finding points at the line of its package. Reads comments and
 * commas at the end as well (bun.lock). Objects have no prototype, because packages called "constructor"
 * and "__proto__" exist.
 */

export class JsonError extends Error {
  override name = 'JsonError';
  // says nothing of the text: a file can hold a password
  constructor(readonly line: number) {
    super(`broken at line ${line}`);
  }
}

export interface Lines {
  value: unknown;
  /** The line of the key that holds the object or list. In a list: the line of the object's own first key. */
  lineOf(o: object): number;
}

const MAX_DEPTH = 200;
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const WORDS: ReadonlyArray<[string, unknown]> = [
  ['true', true],
  ['false', false],
  ['null', null],
];

/** Finds the line of a place in a text. Fast for many places. */
export function lineCounter(text: string): (offset: number) => number {
  let starts: number[] | undefined;
  return (offset) => {
    if (!starts) {
      starts = [0];
      for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
    }
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
}

export function parseJsonLines(text: string): Lines {
  const line = lineCounter(text);
  const places = new Map<object, number>();
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  const broken = (where = at): never => {
    throw new JsonError(line(Math.min(where, Math.max(0, text.length - 1))));
  };

  /** Over spaces and comments. */
  const skip = (): void => {
    for (;;) {
      const c = text.charCodeAt(at);
      if (c === 32 || c === 10 || c === 13 || c === 9) at++;
      else if (c === 47 && text.charCodeAt(at + 1) === 47) {
        const end = text.indexOf('\n', at);
        at = end < 0 ? text.length : end;
      } else if (c === 47 && text.charCodeAt(at + 1) === 42) {
        const end = text.indexOf('*/', at + 2);
        if (end < 0) broken();
        at = end + 2;
      } else return;
    }
  };

  const string = (): string => {
    const from = at;
    for (let i = from + 1; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c === 34) {
        at = i + 1;
        return text.slice(from + 1, i);
      }
      if (c < 32) broken(from);
      if (c === 92) {
        // rare, and JSON.parse knows every escape
        while (i < text.length && text.charCodeAt(i) !== 34) i += text.charCodeAt(i) === 92 ? 2 : 1;
        at = i + 1;
        try {
          return JSON.parse(text.slice(from, at)) as string;
        } catch {
          broken(from);
        }
      }
    }
    return broken(from);
  };

  const value = (depth: number, key: number): unknown => {
    const c = text.charCodeAt(at);
    if (c === 34) return string();
    if (c === 123) {
      if (depth >= MAX_DEPTH) broken();
      const out = Object.create(null) as Record<string, unknown>;
      places.set(out, key < 0 ? at : key);
      at++;
      for (let first = true; ; first = false) {
        skip();
        if (text.charCodeAt(at) === 125) {
          at++;
          return out;
        }
        if (!first) {
          if (text.charCodeAt(at) !== 44) broken();
          at++;
          skip();
          if (text.charCodeAt(at) === 125) {
            at++;
            return out;
          }
        }
        if (text.charCodeAt(at) !== 34) broken();
        const place = at;
        if (first && key < 0 && depth > 0) places.set(out, place);
        const name = string();
        skip();
        if (text.charCodeAt(at) !== 58) broken();
        at++;
        skip();
        out[name] = value(depth + 1, place);
      }
    }
    if (c === 91) {
      if (depth >= MAX_DEPTH) broken();
      const out: unknown[] = [];
      places.set(out, key < 0 ? at : key);
      at++;
      for (let first = true; ; first = false) {
        skip();
        if (text.charCodeAt(at) === 93) {
          at++;
          return out;
        }
        if (!first) {
          if (text.charCodeAt(at) !== 44) broken();
          at++;
          skip();
          if (text.charCodeAt(at) === 93) {
            at++;
            return out;
          }
        }
        out.push(value(depth + 1, -1));
      }
    }
    for (const [word, meaning] of WORDS) {
      if (text.startsWith(word, at)) {
        at += word.length;
        return meaning;
      }
    }
    NUMBER.lastIndex = at;
    const number = NUMBER.exec(text);
    if (!number) return broken();
    at += number[0].length;
    // "01" and "1." end too early for the number they begin
    if (/[\d.]/.test(text[at] ?? '')) broken();
    return Number(number[0]);
  };

  skip();
  if (at >= text.length) broken();
  const result = value(0, -1);
  skip();
  if (at < text.length) broken();
  return { value: result, lineOf: (o) => line(places.get(o) ?? 0) };
}
