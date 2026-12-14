/** The entry of `lay`: on an old Node it says so in one line, before it loads anything such a Node cannot. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as entry from '../src/cli.js';
import * as command from '../src/cli-main.js';

const read = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

/** Everything src/cli.ts loads before its first line runs. */
function staticImports(source: string): string[] {
  const file = ts.createSourceFile('cli.ts', source, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  for (const statement of file.statements) {
    const typeOnly =
      (ts.isImportDeclaration(statement) && statement.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword) ||
      (ts.isExportDeclaration(statement) && statement.isTypeOnly);
    if (typeOnly || !(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) || !statement.moduleSpecifier) continue;
    out.push((statement.moduleSpecifier as ts.StringLiteral).text);
  }
  return out;
}

describe('the Node version check', () => {
  it('accepts the version package.json asks for and newer, and nothing older', () => {
    expect(JSON.parse(read('package.json')).engines.node).toBe(`>=${entry.MIN_NODE}`);
    for (const version of ['22.12.0', '22.13.1', '23.0.0', '24.19.0', '26.0.0-nightly']) expect(entry.oldNodeMessage(version), version).toBeUndefined();
    for (const version of ['22.11.0', '22.0.0', '20.18.1', '18.20.4', '16.0.0']) {
      expect(entry.oldNodeMessage(version), version).toBe(`lay: Node 22.12 or newer is needed, and this is Node ${version}`);
    }
  });

  it('is in an entry that statically imports only what old versions have', () => {
    expect(staticImports(read('src/cli.ts'))).toEqual(['node:fs', 'node:url']);
  });

  it('hands on everything the command module offers, but for the part that runs it as a program', () => {
    const offered = Object.keys(command).filter((name) => name !== 'runProgram');
    expect(Object.keys(entry).sort()).toEqual([...offered, 'MIN_NODE', 'oldNodeMessage'].sort());
    expect(entry.main).toBe(command.main);
  });

  describe('run by an old Node', () => {
    let dir: string;
    beforeAll(() => {
      dir = mkdtempSync(path.join(os.tmpdir(), 'lay old node '));
      // The compiled entry alone: it can only get as far as the message if it loads nothing else first.
      const { outputText } = ts.transpileModule(read('src/cli.ts'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } });
      mkdirSync(path.join(dir, 'dist'));
      writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
      writeFileSync(path.join(dir, 'dist', 'cli.js'), outputText);
      writeFileSync(path.join(dir, 'old.mjs'), "Object.defineProperty(process.versions, 'node', { value: '20.11.0' });\n");
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

    it('prints one line and exits with 2', () => {
      const run = spawnSync(process.execPath, ['--import', pathToFileURL(path.join(dir, 'old.mjs')).href, path.join(dir, 'dist', 'cli.js'), 'scan'], {
        encoding: 'utf8',
      });
      expect(run.stderr).toBe('lay: Node 22.12 or newer is needed, and this is Node 20.11.0\n');
      expect(run.stdout).toBe('');
      expect(run.status).toBe(2);
    });
  });
});
