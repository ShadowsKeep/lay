/**
 * Position-aware reading of a compose file: aliases and `<<` merge keys are followed by hand so each
 * value keeps the file, line and column where it is actually written (often inside an anchor).
 */
import { LineCounter, isAlias, isMap, isScalar, isSeq, parseDocument } from 'yaml';

export interface Located {
  /** Resolved (alias-free) YAML node. */
  node: unknown;
  file: string;
  line: number;
  col: number;
}

export type Entries = Map<string, Located>;

export interface YamlFile {
  root: Entries;
  entries(value: Located | undefined): Entries;
  items(value: Located | undefined): Located[];
  text(value: Located | undefined): string | undefined;
}

export function readComposeYaml(file: string, source: string): YamlFile | { error: string; line: number; col: number } {
  const lines = new LineCounter();
  let doc: ReturnType<typeof parseDocument>;
  try {
    doc = parseDocument(source, { merge: true, lineCounter: lines, uniqueKeys: false });
  } catch (err) {
    return { error: (err as Error).message.split('\n')[0], line: 1, col: 1 };
  }
  const fatal = doc.errors.find((e) => e.code !== 'MULTIPLE_DOCS');
  if (fatal) {
    // something left open is only noticed at the end of the file: say the last line that holds text
    const { line, col } = lines.linePos(Math.min(fatal.pos[0], source.trimEnd().length));
    return { error: fatal.message.split('\n')[0], line, col };
  }

  const resolve = (node: unknown): unknown => {
    let n = node;
    for (let i = 0; i < 32 && isAlias(n); i++) n = n.resolve(doc);
    return n;
  };
  const at = (node: unknown, fallback: Located): { line: number; col: number } => {
    const range = (node as { range?: [number, number, number] } | null)?.range;
    if (!range) return { line: fallback.line, col: fallback.col };
    const p = lines.linePos(range[0]);
    return { line: p.line, col: p.col };
  };

  const entriesOf = (node: unknown, parent: Located, depth: number): Entries => {
    const out: Entries = new Map();
    const map = resolve(node);
    if (!isMap(map) || depth > 16) return out;
    const merges: unknown[] = [];
    for (const pair of map.items) {
      const key = pair.key as { value?: unknown };
      // yaml marks a plain `<<` key with a symbol value
      if (typeof key?.value === 'symbol') {
        merges.push(pair.value);
        continue;
      }
      const name = isScalar(pair.key) ? String(pair.key.value) : String(pair.key);
      out.set(name, { node: resolve(pair.value), file, ...at(pair.key, parent) });
    }
    // explicit keys win over merged ones; among merge sources the first wins
    for (const merge of merges) {
      const target = resolve(merge);
      const sources = isSeq(target) ? target.items : [target];
      for (const source2 of sources) for (const [k, v] of entriesOf(source2, parent, depth + 1)) if (!out.has(k)) out.set(k, v);
    }
    return out;
  };

  const start: Located = { node: doc.contents, file, line: 1, col: 1 };
  return {
    root: entriesOf(doc.contents, start, 0),
    entries: (value) => (value ? entriesOf(value.node, value, 0) : new Map()),
    items(value) {
      const seq = value && resolve(value.node);
      if (!value || !isSeq(seq)) return [];
      return seq.items.map((item) => ({ node: resolve(item), file, ...at(item, value) }));
    },
    text(value) {
      const node = value && resolve(value.node);
      if (!isScalar(node)) return undefined;
      const v = node.value;
      return v === null || v === undefined || typeof v === 'object' ? undefined : String(v);
    },
  };
}

/**
 * Compose interpolation as far as the file itself decides it: `${VAR:-default}` and `${VAR-default}`
 * become the default, any other variable stays as `${VAR}`, `$$` is a literal dollar.
 */
export function interpolate(value: string, depth = 0): string {
  let out = '';
  let i = 0;
  while (i < value.length) {
    if (value[i] !== '$' || depth > 8) {
      out += value[i++];
      continue;
    }
    if (value[i + 1] === '$') {
      out += '$';
      i += 2;
      continue;
    }
    if (value[i + 1] === '{') {
      let level = 0;
      let j = i + 1;
      for (; j < value.length; j++) {
        if (value[j] === '{') level++;
        else if (value[j] === '}' && --level === 0) break;
      }
      const body = value.slice(i + 2, j);
      const m = /^([A-Za-z_][A-Za-z0-9_]*)(:?-)([\s\S]*)$/.exec(body);
      if (m) out += interpolate(m[3], depth + 1);
      else out += '${' + (/^[A-Za-z_][A-Za-z0-9_]*/.exec(body)?.[0] ?? body) + '}';
      i = j + 1;
      continue;
    }
    const m = /^\$([A-Za-z_][A-Za-z0-9_]*)/.exec(value.slice(i));
    if (m) {
      out += '${' + m[1] + '}';
      i += m[0].length;
      continue;
    }
    out += value[i++];
  }
  return out;
}
