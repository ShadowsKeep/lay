#!/usr/bin/env node
// Starts lay's MCP server for the Claude Code plugin.
//
// `npx` must not run inside the project: it reads that folder's .npmrc and node_modules, and Windows
// looks there for npx.cmd first, so a scanned project could choose the code that runs. npm also searches
// upwards for a project, so it runs from a folder of the plugin's own with an empty package.json. lay is
// told the project in CLAUDE_PROJECT_DIR.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const PACKAGE = '@shadowskeep/lay@0.7.1';
const HINT = 'lay needs Node 22.12 or newer with npx on PATH, and the npm registry the first time.';

const project = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const own = path.join(process.env.CLAUDE_PLUGIN_DATA || path.join(homedir(), '.lay'), 'run');
mkdirSync(own, { recursive: true });
if (!existsSync(path.join(own, 'package.json'))) writeFileSync(path.join(own, 'package.json'), '{}\n');

// Fixed strings through the shell: npx is a .cmd file on Windows, and nothing in them comes from outside.
// First from the cache: without that a missing network holds the start back past Claude Code's time
// limit. npm also caches the list of versions, so after an update the cache may not know this one; it then
// says ETARGET before reading any input, and the start goes to the registry instead.
function start(flags) {
  const server = spawn(`npx ${flags}-y ${PACKAGE} mcp`, {
    shell: true,
    stdio: ['inherit', 'inherit', 'pipe'],
    cwd: own,
    env: { ...process.env, CLAUDE_PROJECT_DIR: project },
  });
  let said = '';
  server.stderr.on('data', (chunk) => {
    process.stderr.write(chunk);
    said = (said + chunk).slice(-4000);
  });
  server.on('error', (error) => {
    console.error(`lay: the server did not start (${error.message}). ${HINT}`);
    process.exit(1);
  });
  server.on('close', (code) => {
    if (code !== 0 && flags && said.includes('ETARGET')) return start('');
    if (code !== 0) console.error(`lay: the server did not start or stopped with an error. ${HINT}`);
    process.exitCode = code ?? 1;
  });
}

start('--prefer-offline ');
