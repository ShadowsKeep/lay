/**
 * `lay mcp`: a Model Context Protocol server over stdio. stdout carries the protocol and nothing else.
 * It only reads saved results, except for the scan tool (see scan.ts). No network.
 */
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { readArgs } from '../args.js';
import { Projects } from './projects.js';
import { Connection } from './protocol.js';
import { createToolHost } from './tools.js';

const MAX_LINE = 4 * 1024 * 1024;

export interface McpOptions {
  /** What follows "mcp". */
  argv: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  input: Readable;
  output: Writable;
  /** Ends the server, like the end of the input. */
  signal?: AbortSignal;
  /** The CLI the scan tool runs; default: the one next to this module. */
  cliPath?: string;
}

/** Splits on "\n" only: readline would also split on U+2028, which JSON allows inside a string. */
function readLines(input: Readable, signal: AbortSignal | undefined, line: (text: string) => void, tooLong: () => void): Promise<void> {
  return new Promise((resolve) => {
    let buffer = '';
    let skipping = false;
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      input.off('data', data);
      input.pause();
      if (buffer && !skipping && !signal?.aborted) line(buffer);
      resolve();
    };
    const data = (chunk: string): void => {
      const parts = (buffer + chunk).split('\n');
      buffer = parts.pop()!;
      for (const part of parts) {
        if (skipping) skipping = false;
        else if (part.length > MAX_LINE) tooLong();
        else line(part);
      }
      if (buffer.length > MAX_LINE) {
        if (!skipping) tooLong();
        skipping = true;
        buffer = '';
      }
    };
    input.setEncoding('utf8');
    input.on('data', data);
    input.once('end', finish);
    input.once('close', finish);
    input.once('error', finish);
    signal?.addEventListener('abort', finish, { once: true });
    if (signal?.aborted) finish();
  });
}

export async function runMcp(options: McpOptions): Promise<number> {
  const { values } = readArgs({
    args: [...options.argv],
    options: { root: { type: 'string' }, config: { type: 'string' }, 'no-local-packs': { type: 'boolean' } },
    strict: true,
  });
  const projects = new Projects({
    cwd: options.cwd,
    env: options.env,
    ...(values.root !== undefined ? { root: values.root } : {}),
    // resolved here, once: the scan and live tools would otherwise read it against different folders
    ...(values.config ? { config: path.resolve(options.cwd, values.config) } : {}),
    localPacks: !values['no-local-packs'],
  });
  // told where the assistant keeps its log; the tools say it too, so the person hears of it either way
  for (const problem of projects.problems()) process.stderr.write(`lay mcp: ${problem}\n`);
  const host = createToolHost(projects, {
    cliPath: options.cliPath ?? fileURLToPath(new URL('../cli.js', import.meta.url)),
    // the memory limit lay gave itself carries over; nothing else does
    scanExecArgv: process.execArgv.filter((a) => /^--max[-_]old[-_]space[-_]size=/.test(a)),
  });
  // anything a library prints must not end up between protocol messages
  if (options.output === process.stdout) console.log = console.info = console.debug = console.error.bind(console);

  let open = true;
  options.output.on('error', () => (open = false));
  const connection = new Connection(host, (text) => {
    if (open) options.output.write(text);
  });
  await readLines(
    options.input,
    options.signal,
    (line) => connection.receive(line),
    () => connection.receive('(line too long)'),
  );
  await connection.close();
  return 0;
}
