import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SHIPPED_GRAMMARS } from '../src/system/runtime/parsers.js';
import { runPackOnFixture } from '../src/system/testing.js';
import { type PackContext, type SystemModel, definePack } from '../src/system/types.js';

const GRAMMARS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'grammars');

/** One small valid file per shipped grammar, and the type of its root node. */
const SAMPLES: Record<string, [file: string, code: string, root: string]> = {
  csharp: ['a.cs', 'class A { void B() {} }\n', 'compilation_unit'],
  go: ['a.go', 'package a\nfunc B() {}\n', 'source_file'],
  java: ['A.java', 'class A { void b() {} }\n', 'program'],
  kotlin: ['a.kt', 'fun b() {}\n', 'source_file'],
  php: ['a.php', '<?php function b() {}\n', 'program'],
  python: ['a.py', 'def b():\n    pass\n', 'module'],
  ruby: ['a.rb', 'def b\nend\n', 'program'],
  rust: ['a.rs', 'fn b() {}\n', 'source_file'],
};

let root: string;
let system: SystemModel;
const log: string[] = [];
const seen: Record<string, string> = {};

const parsed = (ctx: PackContext, rel: string, grammar: Parameters<PackContext['parse']>[1]): string => {
  const tree = ctx.parse(rel, grammar);
  return tree ? `${tree.rootNode.type}${tree.rootNode.hasError ? ' with errors' : ''}` : 'nothing';
};

const probe = definePack({
  name: 'probe',
  detect: () => true,
  extract(ctx) {
    for (const [name, [file]] of Object.entries(SAMPLES)) seen[name] = parsed(ctx, file, name);
    seen.broken = parsed(ctx, 'broken.php', 'php');
    seen.brokenAgain = parsed(ctx, 'broken.php', 'php');
    seen.large = parsed(ctx, 'large.php', 'php');
    seen.secret = parsed(ctx, '.env', 'php');
    seen.missing = parsed(ctx, 'nope.php', 'php');
    seen.unknown = parsed(ctx, 'a.php', 'cobol');
    seen.unknownAgain = parsed(ctx, 'a.py', 'cobol');
    seen.same = String(ctx.parse('a.php', 'php') === ctx.parse('a.php', 'php'));
    const own = fs.readFileSync(path.join(GRAMMARS, 'php.wasm'));
    seen.own = parsed(ctx, 'a.php', { name: 'own-php', wasm: own });
    seen.ownCopy = parsed(ctx, 'a.php', { name: 'own-php', wasm: new Uint8Array(own) });
    seen.badOwn = parsed(ctx, 'a.php', { name: 'bad', wasm: new Uint8Array([0, 97, 115, 109, 9, 9]) });
    // columns are counted the way editors and JavaScript count them
    const tree = ctx.parse('wide.php', 'php')!;
    const call = tree.rootNode.descendantsOfType('function_call_expression')[0]!;
    seen.column = String(call.startPosition.column);
  },
});

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'lay-parsers-'));
  for (const [file, code] of Object.values(SAMPLES)) fs.writeFileSync(path.join(root, file), code);
  fs.writeFileSync(path.join(root, 'broken.php'), '<?php function ( {\n');
  fs.writeFileSync(path.join(root, 'large.php'), '<?php\n' + '//\n'.repeat(400_000));
  fs.writeFileSync(path.join(root, '.env'), '<?php\n');
  fs.writeFileSync(path.join(root, 'wide.php'), "<?php $a = '😀'; f();\n");
  system = await runPackOnFixture(root, [probe], { onProgress: (m) => log.push(m) });
});

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const lines = (part: string) => log.filter((m) => m.includes(part));

describe('ctx.parse', () => {
  it('runs the probe without an error', () => {
    expect(system.packs.find((p) => p.name === 'probe')?.error).toBeUndefined();
  });

  it('has a sample for every grammar lay ships', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...SHIPPED_GRAMMARS].sort());
  });

  it.each(Object.entries(SAMPLES))('parses %s', (name, [, , type]) => {
    expect(seen[name]).toBe(type);
  });

  it('keeps one tree per file and grammar', () => {
    expect(seen.same).toBe('true');
  });

  it('gives a partial tree for syntax errors and logs the file once', () => {
    expect(seen.broken).toBe('program with errors');
    expect(seen.brokenAgain).toBe('program with errors');
    expect(lines('syntax errors in broken.php')).toHaveLength(1);
  });

  it('leaves out files over 1 MB, secret files and missing files', () => {
    expect(seen.large).toBe('nothing');
    expect(seen.secret).toBe('nothing');
    expect(seen.missing).toBe('nothing');
    expect(lines('large.php is over 1 MB')).toHaveLength(1);
  });

  it('says once that it has no parser for a language', () => {
    expect(seen.unknown).toBe('nothing');
    expect(seen.unknownAgain).toBe('nothing');
    expect(lines('no parser for "cobol"')).toHaveLength(1);
  });

  it('loads a grammar a pack brings, and reports one that does not load', () => {
    expect(seen.own).toBe('program');
    expect(seen.ownCopy).toBe('program');
    expect(seen.badOwn).toBe('nothing');
    expect(lines('grammar "bad" cannot be loaded')).toHaveLength(1);
  });

  it('counts columns in UTF-16 units', () => {
    expect(seen.column).toBe('17');
  });
});

describe('shipped grammars', () => {
  it('match the checksums written beside them, each with a licence', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(GRAMMARS, 'grammars.json'), 'utf8')) as Record<string, { sha256: string }>;
    expect(Object.keys(manifest).sort()).toEqual([...SHIPPED_GRAMMARS].sort());
    for (const [name, entry] of Object.entries(manifest)) {
      const bytes = fs.readFileSync(path.join(GRAMMARS, `${name}.wasm`));
      expect(createHash('sha256').update(bytes).digest('hex'), name).toBe(entry.sha256);
      expect(fs.existsSync(path.join(GRAMMARS, `${name}.LICENSE`)), name).toBe(true);
    }
  });
});
