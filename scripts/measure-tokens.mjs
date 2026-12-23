/**
 * How many characters an assistant reads to have a question answered by lay's MCP server, with an old
 * build and a new one, next to what a plain text search prints. Characters, not tokens: no model is called.
 *
 * Both servers read the same saved scan, made once by the --scan build, so only the answers differ.
 * Run it on a copy of a pinned commit, never on a folder you work in (see docs/TOKENS.md):
 *
 *   node scripts/measure-tokens.mjs --corpus <dir> --before <old>/dist/cli.js [--after dist/cli.js] [--scan <cli.js>]
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { corpus: { type: 'string' }, before: { type: 'string' }, after: { type: 'string' }, scan: { type: 'string' } } });
if (!values.corpus || !values.before) {
  console.error('usage: node scripts/measure-tokens.mjs --corpus <dir> --before <cli.js> [--after <cli.js>] [--scan <cli.js>]');
  process.exit(2);
}
const corpus = path.resolve(values.corpus);
const demo = path.join(corpus, 'examples', 'system-demo');
const builds = { before: path.resolve(values.before), after: path.resolve(values.after ?? 'dist/cli.js') };
const scanner = path.resolve(values.scan ?? builds.after);

const home = mkdtempSync(path.join(os.tmpdir(), 'lay-measure-'));
const env = { ...process.env, LAY_HOME: home };
for (const root of [corpus, demo]) {
  const done = spawnSync(process.execPath, [scanner, 'scan', root, '--json'], { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (done.status !== 0) throw new Error(`scan of ${root} failed: ${done.stderr}`);
}

function server(cli, root) {
  const child = spawn(process.execPath, [cli, 'mcp', '--root', root], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  let buffer = '';
  let next = 0;
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    const lines = (buffer + chunk).split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line) continue;
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message.result);
    }
  });
  const rpc = (method, params) =>
    new Promise((resolve) => {
      waiting.set(++next, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: next, method, params })}\n`);
    });
  return {
    rpc,
    async ask(name, args) {
      const result = await rpc('tools/call', { name, arguments: args });
      if (result.isError) throw new Error(`${name}: ${result.content[0].text}`);
      return result.content[0].text;
    },
    close: () => child.stdin.end(),
  };
}

function files(root, dir = '') {
  return readdirSync(path.join(root, dir)).flatMap((name) => {
    const rel = dir ? `${dir}/${name}` : name;
    if (['node_modules', '.git', 'dist', '.lay'].includes(name)) return [];
    return statSync(path.join(root, rel)).isDirectory() ? files(root, rel) : [rel];
  });
}

const source = (root, under) => files(root).filter((f) => f.startsWith(under) && /\.(ts|tsx|mjs|js|json|ya?ml)$/.test(f));
const lines = (root, file) => readFileSync(path.join(root, file), 'utf8').split('\n');

/** The matching lines, as a search tool prints them: path:line:text. */
const searched = (root, pattern, under) =>
  source(root, under)
    .flatMap((f) => lines(root, f).flatMap((text, i) => (pattern.test(text) ? [`${f}:${i + 1}:${text.slice(0, 500)}`] : [])))
    .join('\n').length;

/** Whole files, as a read tool prints them: line number, tab, text. */
const read = (root, under) => source(root, under).reduce((n, f) => n + lines(root, f).map((text, i) => `${i + 1}\t${text}`).join('\n').length, 0);

/** What src/mcp/tools.ts imports, and who imports it. */
const bothWays = () =>
  searched(corpus, /^import |^\} from /, 'src/mcp/tools.ts') + searched(corpus, /from '\.\/tools\.js'/, 'src/mcp/') + searched(corpus, /mcp\/tools\.js'/, 'src/');
/** Not a search: every file of the demo, which is what there is to read without a map of it. */
const everything = () => `${read(demo, '')} (every file)`;

const questions = [
  { ask: 'Find a function by its exact name', tool: 'search', args: { query: 'fit', kind: ['function'] }, plain: () => searched(corpus, /function fit\b/, 'src/') },
  { ask: 'Find symbols by part of a name', tool: 'search', args: { query: 'resolveWin' }, plain: () => searched(corpus, /(function|const|class|interface|type) \w*resolveWin/i, 'src/') },
  { ask: 'A word that one thing is named and others contain', tool: 'search', args: { query: 'Window' }, plain: () => searched(corpus, /(function|const|class|interface|type) \w*Window/i, 'src/') },
  { ask: 'The same, then listing the others (two calls)', tool: 'search', args: { query: 'Window' }, then: { query: 'Window', similar: true }, plain: () => searched(corpus, /(function|const|class|interface|type) \w*Window/i, 'src/') },
  { ask: 'Who calls clean()', tool: 'touches', args: { target: 'src/mcp/shape.ts#clean', direction: 'in', limit: 50 }, plain: () => searched(corpus, /\bclean\(|import.*\bclean\b/, 'src/') },
  { ask: 'Which files import mcp/projects.ts', tool: 'touches', args: { target: 'src/mcp/projects.ts', direction: 'in', limit: 50 }, plain: () => searched(corpus, /projects\.js['"]/, 'src/') },
  { ask: 'What a change to resolveWindow reaches (2 steps)', tool: 'touches', args: { target: 'src/live/store.ts#resolveWindow', direction: 'in', depth: 2, limit: 50 }, plain: () => searched(corpus, /\bresolveWindow\b/, 'src/') },
  { ask: 'What a large file uses and what uses it', tool: 'touches', args: { target: 'src/mcp/tools.ts', limit: 50 }, plain: bothWays },
  { ask: 'Where an error message comes from', tool: 'search', args: { query: 'already running' }, plain: () => searched(corpus, /already running/, 'src/') },
  { ask: 'Demo: how website and Shipping connect', root: demo, tool: 'connections', args: { from: 'website', to: 'Shipping' }, plain: everything },
  { ask: 'Demo: everything in and out of website', root: demo, tool: 'connections', args: { from: 'website' }, plain: everything },
];

/** How many rows an answer holds, not how many there are in all, so that a short answer that lost some is seen. */
function items(text) {
  const answer = JSON.parse(text);
  if (answer.code !== undefined) return answer.code.length + answer.links.length;
  const listed = answer.results ?? answer.links ?? [...(answer.direct ?? []), ...(answer.directBack ?? []), ...(answer.path ?? []), ...(answer.pathBack ?? [])];
  return listed.length;
}

const servers = {};
for (const [which, cli] of Object.entries(builds)) {
  servers[which] = new Map();
  for (const root of [corpus, demo]) {
    const s = server(cli, root);
    s.instructions = (await s.rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'measure', version: '0' } })).instructions;
    servers[which].set(root, s);
  }
}

console.log('| Question | Before | After | Smaller by | Items before/after | Text search |');
console.log('| --- | --: | --: | --: | --: | --: |');
for (const q of questions) {
  const root = q.root ?? corpus;
  const before = await servers.before.get(root).ask(q.tool, q.args);
  let after = await servers.after.get(root).ask(q.tool, q.args);
  let length = after.length;
  if (q.then) {
    // the new server needed a second call to say what the old one said in one
    after = await servers.after.get(root).ask(q.tool, q.then);
    length += after.length;
  }
  console.log(`| ${q.ask} | ${before.length} | ${length} | ${(before.length / length).toFixed(1)}x | ${items(before)}/${items(after)} | ${q.plain()} |`);
}

console.log('\n| Read once a session | Before | After |\n| --- | --: | --: |');
const fixed = {};
for (const [which, cli] of Object.entries(builds)) {
  const s = servers[which].get(corpus);
  fixed[which] = {
    'Tool list': JSON.stringify((await s.rpc('tools/list', {})).tools).length,
    'Server instructions': s.instructions.length,
    'Skill (when loaded)': readFileSync(path.join(path.dirname(cli), '..', 'skills', 'lay', 'SKILL.md'), 'utf8').length,
  };
}
for (const part of Object.keys(fixed.after)) console.log(`| ${part} | ${fixed.before[part]} | ${fixed.after[part]} |`);

for (const which of Object.keys(builds)) for (const s of servers[which].values()) s.close();
// the servers may hold the folder a moment longer on Windows
await new Promise((resolve) => setTimeout(resolve, 500));
rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
