/**
 * The full list of what a person can do in the pages, each line of it tried in a real browser.
 *
 *   node e2e/run.mjs                  every list
 *   node e2e/run.mjs frame map        the lists frame.mjs and map.mjs
 *   node e2e/run.mjs --only "last tab"   the lines with that text
 *   node e2e/run.mjs frame --part 1/3    a third of the lines, so that three can run at the same time
 *   node e2e/run.mjs --list           the lines, without trying them
 *   node e2e/run.mjs --write          writes them down in e2e/LIST.md
 *
 * A line that fails leaves a picture in e2e/out/. See e2e/README.md.
 */
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Browser } from './lib/browser.mjs';
import { READY, serve } from './lib/start.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = process.env.PAGE_TEST_OUT || path.join(HERE, 'out');
const args = process.argv.slice(2);
const write = args.includes('--write');
const listOnly = write || args.includes('--list');
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].toLowerCase() : '';
const [part, parts] = (args.includes('--part') ? args[args.indexOf('--part') + 1] : '1/1').split('/').map(Number);
const named = args.filter((a, i) => !a.startsWith('--') && !['--only', '--part'].includes(args[i - 1]));
const suites = readdirSync(HERE).filter((f) => f.endsWith('.mjs') && f !== 'run.mjs').map((f) => f.slice(0, -4)).filter((s) => !named.length || named.includes(s));
/** What a line may take, when it says nothing else: `check(name, run, { most })`. */
const MOST_MS = 60_000;

mkdirSync(OUT, { recursive: true });
const browser = listOnly ? undefined : await Browser.start();
const failed = [];
let passed = 0;
const written = [];
try {
  for (const suite of suites) {
    const list = await import(pathToFileURL(path.join(HERE, `${suite}.mjs`)).href);
    const lines = [];
    let group = '';
    await list.default({
      group: (name, inside) => ((group = name), inside(), (group = '')),
      check: (name, run, options = {}) => lines.push({ name: group ? `${group}: ${name}` : name, group, line: name, run, ...options }),
    });
    const todo = lines.map((l, i) => ({ ...l, no: i + 1 })).filter((l) => l.name.toLowerCase().includes(only) && (l.no - 1) % parts === part - 1);
    if (!todo.length) continue;
    console.log(`\n${list.title ?? suite} (${todo.length})`);
    written.push(`\n## ${list.title ?? suite}\n\n\`${suite}.mjs\`, ${todo.length} lines\n`);
    for (const group of new Set(todo.map((l) => l.group))) {
      if (group) written.push(`\n### ${group}\n`);
      written.push(...todo.filter((l) => l.group === group).map((l) => `- ${l.line}`));
    }
    if (listOnly) {
      for (const l of todo) console.log(`  - ${l.name}`);
      continue;
    }
    // a list may start what it needs itself: { url, stop }
    const server = await (list.start ? list.start() : serve(list.project));
    const results = [];
    try {
      for (const { name, no, run, most = MOST_MS } of todo) {
        const page = await browser.page({ url: server.url, ready: list.ready === undefined ? READY : list.ready });
        const from = Date.now();
        let error;
        try {
          let timer;
          await Promise.race([run(page, server), new Promise((_, no) => (timer = setTimeout(() => no(new Error(`Not done after ${most} ms`)), most)))]).finally(() => clearTimeout(timer));
          if (page.unexpected.length) throw new Error(`Went wrong in the page meanwhile:\n${[...new Set(page.unexpected)].join('\n')}`);
        } catch (e) {
          error = e;
          await page.shot(path.join(OUT, `${suite}-${no}.png`)).catch(() => {});
        }
        await page.close();
        results.push({ name, ok: !error, ms: Date.now() - from, ...(error ? { error: String(error.message ?? error), picture: `${suite}-${no}.png` } : {}) });
        console.log(`  ${error ? 'FAILED' : 'ok    '} ${name}${error ? `\n         ${String(error.message ?? error).split('\n').slice(0, 14).join('\n         ')}` : ''}`);
        if (error) failed.push(`${suite}: ${name}`);
        else passed++;
      }
    } finally {
      await server.stop();
      writeFileSync(path.join(OUT, `${suite}${parts > 1 ? `-part${part}` : ''}.json`), JSON.stringify(results, null, 1));
    }
  }
} finally {
  await browser?.stop();
}
if (write) {
  const all = written.filter((l) => l.startsWith('- ')).length;
  writeFileSync(path.join(HERE, 'LIST.md'), `# Everything that is tried before a release\n\n${all} lines, each done as a person does it: in a real browser with a real mouse and real keys, or in a terminal. Written by \`npm run test:page -- --write\`:\ndo not change it by hand. How it works is in [README.md](README.md).\n${written.join('\n')}\n`);
}
if (!listOnly) console.log(`\n${passed} right, ${failed.length} wrong${failed.map((f) => `\n  ${f}`).join('')}`);
process.exitCode = failed.length ? 1 : 0;
