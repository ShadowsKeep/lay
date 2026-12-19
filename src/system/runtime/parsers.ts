/**
 * Parsers for packs that read other languages than TypeScript: tree-sitter, with the grammars lay ships
 * in grammars/ or one a pack brings. A scan keeps every tree until it ends, then frees them all.
 * Parsing reads text only; nothing of the project is ever run.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { Language, Parser, type Tree } from 'web-tree-sitter';
import type { PackGrammar } from '../types.js';

// Node has it; the ES2023 type library does not describe it
declare const WebAssembly: { Module: new (bytes: Uint8Array) => object };

const GRAMMAR_DIR = new URL('../../../grammars/', import.meta.url);

/** The languages lay parses without a pack bringing anything. */
export const SHIPPED_GRAMMARS: readonly string[] = ['csharp', 'go', 'java', 'kotlin', 'php', 'python', 'ruby', 'rust'];

/** Files larger than this are not parsed. */
const MAX_FILE_BYTES = 1024 * 1024;
/** A tree takes up to about twenty times its file, and WebAssembly has little room: this is all one scan parses. */
const MAX_SCAN_BYTES = 80 * 1024 * 1024;

let started: Promise<void> | undefined;
let running = false;
/** Loaded once per process: shipped grammars by name, a pack's own by the hash of its bytes. */
const languages = new Map<string, Language | string>();
const hashes = new WeakMap<Uint8Array, string>();

export async function initParsers(): Promise<void> {
  await (started ??= Parser.init());
  running = true;
}

function keyOf(grammar: string | PackGrammar): string {
  if (typeof grammar === 'string') return grammar;
  let hash = hashes.get(grammar.wasm);
  if (!hash) hashes.set(grammar.wasm, (hash = createHash('sha256').update(grammar.wasm).digest('hex')));
  return `own:${hash}`;
}

/** The language, or why it cannot be had. */
function languageOf(grammar: string | PackGrammar, key: string): Language | string {
  const hit = languages.get(key);
  if (hit !== undefined) return hit;
  let found: Language | string;
  if (typeof grammar === 'string' && !SHIPPED_GRAMMARS.includes(grammar)) {
    found = `no parser for "${grammar}"; lay parses ${SHIPPED_GRAMMARS.join(', ')}, and a pack can bring its own grammar`;
  } else {
    try {
      const bytes = typeof grammar === 'string' ? fs.readFileSync(new URL(`${grammar}.wasm`, GRAMMAR_DIR)) : grammar.wasm;
      found = Language.loadSync(new WebAssembly.Module(bytes) as Parameters<typeof Language.loadSync>[0]);
    } catch (err) {
      const name = typeof grammar === 'string' ? grammar : grammar.name;
      found = `grammar "${name}" cannot be loaded: ${String((err as Error).message ?? err).split('\n')[0]}`;
    }
  }
  languages.set(key, found);
  return found;
}

/** The trees of one scan. `read` decides what may be read, so secret and scope rules hold here too. */
export class ParseSession {
  private readonly trees = new Map<string, Tree | undefined>();
  private readonly said = new Set<string>();
  private parser?: Parser;
  private bytes = 0;

  constructor(private readonly read: (rel: string) => string | undefined) {}

  parse(rel: string, grammar: string | PackGrammar, log: (message: string) => void): Tree | undefined {
    const key = keyOf(grammar);
    const id = `${key}\u0000${rel}`;
    if (this.trees.has(id)) return this.trees.get(id);
    const tree = this.build(rel, grammar, key, log);
    this.trees.set(id, tree);
    return tree;
  }

  private once(message: string, log: (message: string) => void): undefined {
    if (this.said.has(message)) return;
    this.said.add(message);
    log(message);
    return;
  }

  private build(rel: string, grammar: string | PackGrammar, key: string, log: (message: string) => void): Tree | undefined {
    if (!running) return this.once('the parsers did not start, so no file of another language is read', log);
    const language = languageOf(grammar, key);
    if (typeof language === 'string') return this.once(language, log);
    const text = this.read(rel);
    if (text === undefined) return;
    const size = Buffer.byteLength(text);
    if (size > MAX_FILE_BYTES) return this.once(`${rel} is over 1 MB, so it is not parsed`, log);
    if (this.bytes + size > MAX_SCAN_BYTES) return this.once('this scan has parsed 80 MB of source, so the files after that are not read', log);
    try {
      this.parser ??= new Parser();
      this.parser.setLanguage(language);
      const tree = this.parser.parse(text);
      if (!tree) return;
      this.bytes += size;
      if (tree.rootNode.hasError) this.once(`syntax errors in ${rel}; what could be read is used`, log);
      return tree;
    } catch (err) {
      this.parser?.reset();
      return this.once(`${rel} cannot be parsed: ${String((err as Error).message ?? err).split('\n')[0]}`, log);
    }
  }

  /** Free every tree. Nodes a pack still holds are not usable after this. */
  dispose(): void {
    for (const tree of this.trees.values()) tree?.delete();
    this.trees.clear();
    this.parser?.delete();
    this.parser = undefined;
    this.bytes = 0;
  }
}
