/**
 * Which files git stores differently from how they are checked out (a clean/smudge filter such as LFS or
 * git-crypt, "ident", "working-tree-encoding"), read from the gitattributes files themselves: asking git
 * (check-attr) is not one of the commands lay runs, and running a filter is out.
 *
 * A subset of gitattributes(5), enough to tell those paths apart. The system-wide attributes file and
 * core.attributesFile are not read.
 */
import { lstatSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Value = string | boolean | undefined;
type Assignment = [name: string, value: Value];

interface Rule {
  matches: (relative: string) => boolean;
  assign: Assignment[];
}

/** One attributes file: its rules apply below `base` ('' for the whole tree). */
interface Layer {
  base: string;
  rules: Rule[];
}

export type Stored = 'lfs' | 'filter' | undefined;

/** A file of the ref or the working tree, or a file outside them that applies to the whole tree. */
export interface AttributeSource {
  base: string;
  text: string;
}

const IGNORE_CASE = process.platform !== 'linux';

function globToRegExp(pattern: string): RegExp | undefined {
  // a pattern that names a directory says nothing about the files in it
  if (pattern.endsWith('/')) return undefined;
  const anchored = pattern.includes('/');
  const glob = pattern.replace(/^\//, '');
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      const double = glob[i + 1] === '*';
      const starts = i === 0 || glob[i - 1] === '/';
      while (glob[i + 1] === '*') i++;
      if (double && starts && glob[i + 1] === '/') {
        out += '(?:.*/)?';
        i++;
      } else if (double && starts && i === glob.length - 1) out += '.*';
      else out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else if (c === '[') {
      const end = glob.indexOf(']', i + 2);
      if (end < 0) out += '\\[';
      else {
        const body = glob.slice(i + 1, end);
        const negated = body[0] === '!' || body[0] === '^';
        out += `[${negated ? '^/' : ''}${(negated ? body.slice(1) : body).replace(/[\\\]^]/g, '\\$&')}]`;
        i = end;
      }
    } else {
      const literal = c === '\\' && i + 1 < glob.length ? glob[++i] : c;
      out += literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  try {
    return new RegExp(`${anchored ? '^' : '(?:^|/)'}${out}$`, IGNORE_CASE ? 'i' : '');
  } catch {
    return undefined;
  }
}

function assignment(token: string): Assignment {
  if (token.startsWith('-')) return [token.slice(1), false];
  if (token.startsWith('!')) return [token.slice(1), undefined];
  const eq = token.indexOf('=');
  return eq < 0 ? [token, true] : [token.slice(0, eq), token.slice(eq + 1)];
}

/** Rules in file order, and the macros ("[attr]name ...") the file defines. */
function parse(text: string): { rules: Rule[]; macros: Array<[string, Assignment[]]> } {
  const rules: Rule[] = [];
  const macros: Array<[string, Assignment[]]> = [];
  // git skips a byte order mark (Notepad and PowerShell 5 write one); left in, it would be part of the first pattern
  for (const raw of text.replace(/^\uFEFF/, '').split('\n')) {
    const line = raw.replace(/\r$/, '').replace(/^[ \t]+/, '');
    if (!line || line.startsWith('#')) continue;
    const quoted = /^"((?:[^"\\]|\\.)*)"/.exec(line);
    const pattern = quoted ? quoted[1].replace(/\\(["\\])/g, '$1') : line.split(/[ \t]/, 1)[0];
    const assign = line
      .slice(quoted ? quoted[0].length : pattern.length)
      .split(/[ \t]+/)
      .filter(Boolean)
      .map(assignment);
    if (pattern.startsWith('[attr]')) {
      macros.push([pattern.slice(6), assign]);
      continue;
    }
    const regexp = globToRegExp(pattern);
    if (regexp) rules.push({ matches: (relative) => regexp.test(relative), assign });
  }
  return { rules, macros };
}

export class Attributes {
  private readonly layers: Layer[] = [];
  private readonly macros = new Map<string, Assignment[]>();

  /** `sources` from the lowest precedence to the highest. */
  constructor(sources: AttributeSource[]) {
    for (const { base, text } of sources) {
      const { rules, macros } = parse(text);
      this.layers.push({ base, rules });
      for (const [name, assign] of macros) this.macros.set(name, assign);
    }
  }

  /** How git stores the file at `file` (a "/" path in the tree). */
  stored(file: string): Stored {
    const attributes = new Map<string, Value>();
    const set = (assign: Assignment[], depth: number): void => {
      for (const [name, value] of assign) {
        attributes.set(name, value);
        const macro = value === true && depth < 5 ? this.macros.get(name) : undefined;
        if (macro) set(macro, depth + 1);
      }
    };
    for (const { base, rules } of this.layers) {
      if (base && !file.startsWith(`${base}/`)) continue;
      const relative = base ? file.slice(base.length + 1) : file;
      for (const rule of rules) if (rule.matches(relative)) set(rule.assign, 0);
    }
    const filter = attributes.get('filter');
    if (filter === 'lfs') return 'lfs';
    if (typeof filter === 'string' || attributes.get('ident') === true || typeof attributes.get('working-tree-encoding') === 'string') return 'filter';
    return undefined;
  }
}

/** A regular file's text; links are not followed (git ignores a linked .gitattributes too). */
export function readRegular(file: string): string | undefined {
  try {
    return lstatSync(file).isFile() ? readFileSync(file, 'utf8') : undefined;
  } catch {
    return undefined;
  }
}

/** The attribute files that are not in the tree: the person's own (lowest), and the repository's (highest). */
export function outsideTree(commonDir: string): { own: AttributeSource[]; repository: AttributeSource[] } {
  const config = process.env.XDG_CONFIG_HOME || path.join(process.env.HOME || os.homedir(), '.config');
  const read = (file: string): AttributeSource[] => {
    const text = readRegular(file);
    return text === undefined ? [] : [{ base: '', text }];
  };
  return { own: read(path.join(config, 'git', 'attributes')), repository: read(path.join(commonDir, 'info', 'attributes')) };
}
