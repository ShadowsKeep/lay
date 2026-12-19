/** Reading tree-sitter's PHP tree: calls, arguments, names and the strings that are knowable. */
import type { ParsedNode as Node } from '../../src/system/types.js';

export type { Node };

export const kids = (node: Node): Node[] => node.namedChildren.filter((c) => c.type !== 'comment');
export const field = (node: Node, name: string): Node | undefined => node.childForFieldName(name) ?? undefined;
export const child = (node: Node, type: string): Node | undefined => kids(node).find((c) => c.type === type);

export const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
export const lower = (s: string): string => s.toLowerCase();
/** "App\Models\Event" -> "Event". */
export const shortName = (fqcn: string): string => fqcn.slice(fqcn.lastIndexOf('\\') + 1);
export const dirOf = (rel: string): string => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');

/** "a/b/../c" -> "a/c"; undefined when it climbs out of the root. */
export function joinPath(...parts: string[]): string | undefined {
  const out: string[] = [];
  for (const segment of parts.join('/').split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (!out.length) return undefined;
      out.pop();
    } else out.push(segment);
  }
  return out.join('/');
}

// ---------------------------------------------------------------------------------------------
// calls
// ---------------------------------------------------------------------------------------------

export interface Arg {
  name?: string;
  value: Node;
}

export function argsOf(call: Node): Arg[] {
  const list = field(call, 'arguments') ?? child(call, 'arguments');
  if (!list) return [];
  return kids(list)
    .filter((a) => a.type === 'argument')
    .flatMap((a) => {
      const parts = kids(a);
      const value = parts[parts.length - 1];
      if (!value) return [];
      const name = field(a, 'name')?.text;
      return [name ? { name, value } : { value }];
    });
}

/** The argument of that name, or the one at that position. */
export function arg(call: Node, index: number, name?: string): Node | undefined {
  const all = argsOf(call);
  const named = name ? all.find((a) => a.name === name) : undefined;
  if (named) return named.value;
  const at = all[index];
  return at && !at.name ? at.value : undefined;
}

export interface Step {
  name: string;
  node: Node;
}

/**
 * A call chain taken apart: `Event::query()->where(..)->get()` is a static chain on "Event" with the
 * steps query, where, get. `function`: the first step is a function call. `value`: the chain hangs off
 * an expression (a variable, a property, "new X").
 */
export interface Chain {
  kind: 'static' | 'function' | 'value';
  base: Node;
  steps: Step[];
}

export const isCall = (node: Node): boolean =>
  node.type === 'member_call_expression' || node.type === 'nullsafe_member_call_expression' || node.type === 'scoped_call_expression' || node.type === 'function_call_expression';

export function chainOf(call: Node): Chain {
  const steps: Step[] = [];
  let at = call;
  for (;;) {
    if (at.type === 'member_call_expression' || at.type === 'nullsafe_member_call_expression') {
      steps.unshift({ name: field(at, 'name')?.text ?? '', node: at });
      at = field(at, 'object')!;
    } else if (at.type === 'parenthesized_expression' && kids(at)[0]) {
      at = kids(at)[0]!;
    } else if (at.type === 'scoped_call_expression') {
      steps.unshift({ name: field(at, 'name')?.text ?? '', node: at });
      return { kind: 'static', base: field(at, 'scope')!, steps };
    } else if (at.type === 'function_call_expression') {
      const fn = field(at, 'function')!;
      if (fn.type !== 'name' && fn.type !== 'qualified_name') return { kind: 'value', base: at, steps };
      steps.unshift({ name: fn.text.replace(/^\\/, ''), node: at });
      return { kind: 'function', base: at, steps };
    } else return { kind: 'value', base: at, steps };
  }
}

// ---------------------------------------------------------------------------------------------
// static values
// ---------------------------------------------------------------------------------------------

const ESCAPES: Record<string, string> = { '\\n': '\n', '\\t': '\t', '\\r': '\r', '\\\\': '\\', "\\'": "'", '\\"': '"', '\\$': '$' };

/** How to read the parts of a string the tree alone does not settle. Each may say "not known". */
export interface Lookup {
  constant?(scope: Node, name: string): string | undefined;
  call?(node: Node): string | undefined;
  variable?(node: Node): string | undefined;
  /** The folder of the file, for __DIR__. */
  dir?: string;
}

/**
 * The text of an expression when it is knowable: literals, concatenation, constants and what `lookup`
 * settles. With `gaps`, an unknown part of a longer string is "*" instead of making all of it unknown.
 */
export function stringOf(node: Node | undefined, lookup: Lookup = {}, gaps = false): string | undefined {
  if (!node) return undefined;
  const part = (n: Node): string | undefined => stringOf(n, lookup, gaps) ?? (gaps ? '*' : undefined);
  switch (node.type) {
    case 'string':
    case 'encapsed_string':
    case 'heredoc_body': {
      let out = '';
      for (const piece of kids(node)) {
        if (piece.type === 'string_content') out += piece.text;
        else if (piece.type === 'escape_sequence') out += ESCAPES[piece.text] ?? piece.text;
        else {
          const value = part(piece);
          if (value === undefined) return undefined;
          out += value;
        }
      }
      return out;
    }
    case 'binary_expression': {
      if (field(node, 'operator')?.text !== '.' && !node.children.some((c) => c.type === '.')) return undefined;
      const left = field(node, 'left');
      const right = field(node, 'right');
      if (!left || !right) return undefined;
      const a = part(left);
      const b = part(right);
      return a === undefined || b === undefined || (a === '*' && b === '*') ? undefined : a + b;
    }
    case 'parenthesized_expression':
      return stringOf(kids(node)[0], lookup, gaps);
    case 'name':
      return node.text === '__DIR__' ? lookup.dir : undefined;
    case 'class_constant_access_expression': {
      const [scope, name] = kids(node);
      return scope && name ? lookup.constant?.(scope, name.text) : undefined;
    }
    case 'function_call_expression':
    case 'scoped_call_expression':
    case 'member_call_expression':
      return lookup.call?.(node);
    case 'variable_name':
    case 'member_access_expression':
      return lookup.variable?.(node);
    default:
      return undefined;
  }
}

/** The elements of an array literal: [key, value] with the key missing for list entries. */
export function arrayOf(node: Node | undefined): Array<{ key?: Node; value: Node }> {
  if (node?.type !== 'array_creation_expression') return [];
  return kids(node)
    .filter((e) => e.type === 'array_element_initializer')
    .flatMap((e) => {
      const parts = kids(e);
      if (parts.length === 2) return [{ key: parts[0]!, value: parts[1]! }];
      return parts[0] ? [{ value: parts[0] }] : [];
    });
}

/** The strings of 'a' or ['a', 'b']; entries that are not literals are left out. */
export function stringsOf(node: Node | undefined, lookup: Lookup = {}): string[] {
  if (!node) return [];
  const list = node.type === 'array_creation_expression' ? arrayOf(node).map((e) => e.value) : [node];
  return list.map((n) => stringOf(n, lookup)).filter((s): s is string => s !== undefined);
}

/** "X::class" -> the written name "X". */
export function classRef(node: Node | undefined): string | undefined {
  if (node?.type !== 'class_constant_access_expression') return undefined;
  const [scope, name] = kids(node);
  return name?.text === 'class' && scope && (scope.type === 'name' || scope.type === 'qualified_name') ? scope.text : undefined;
}

export const variableName = (node: Node | undefined): string | undefined => (node?.type === 'variable_name' ? node.text.slice(1) : undefined);
