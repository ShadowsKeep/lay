/** YAML with line numbers, for the lockfiles of pnpm and yarn. Every value is text: "1.10" is no number. */
import { type Node, LineCounter, isMap, isScalar, isSeq, parseAllDocuments } from 'yaml';
import type { Lines } from './json.js';

export class YamlError extends Error {
  override name = 'YamlError';
  // says nothing of the text: a file can hold a password
  constructor(readonly line: number) {
    super(`broken at line ${line}`);
  }
}

/** Every document of the text, without the empty ones. */
export function parseYamlLines(text: string): Lines[] {
  const counter = new LineCounter();
  const lineAt = (offset: number): number => counter.linePos(offset).line;
  const documents = parseAllDocuments(text, { schema: 'failsafe', lineCounter: counter, prettyErrors: false, strict: true, uniqueKeys: false, logLevel: 'silent' });
  const out: Lines[] = [];
  for (const document of documents) {
    const [error] = document.errors;
    if (error) throw new YamlError(lineAt(error.pos[0]));
    if (document.contents === null) continue;
    const places = new Map<object, number>();
    const plain = (node: unknown, place: number): unknown => {
      if (node === null || node === undefined) return '';
      if (isScalar(node)) return node.value === null ? '' : String(node.value);
      if (isMap(node)) {
        const value = Object.create(null) as Record<string, unknown>;
        places.set(value, place);
        for (const { key, value: child } of node.items) {
          if (!isScalar(key)) throw new YamlError(lineAt((key as Node | null)?.range?.[0] ?? place));
          value[String(key.value)] = plain(child, key.range?.[0] ?? place);
        }
        return value;
      }
      if (isSeq(node)) {
        const value = node.items.map((item) => plain(item, (item as Node | null)?.range?.[0] ?? place));
        places.set(value, place);
        return value;
      }
      // an alias: no package manager writes one, and it can make a small file enormous
      throw new YamlError(lineAt((node as Node).range?.[0] ?? place));
    };
    const value = plain(document.contents, document.contents.range?.[0] ?? 0);
    out.push({ value, lineOf: (o) => lineAt(places.get(o) ?? 0) });
  }
  return out;
}
