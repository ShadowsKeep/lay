/** Live traffic as it happens: lay live, live pull, live env and live run. */
import assert from 'node:assert/strict';
import { cpSync, readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { ROOT, ends, place } from './terminal.mjs';
import { call } from './terminal-7.mjs';

export const title = 'The command line: live traffic as it happens';
export const start = place;

const ask = (url, method = 'GET', body, headers = { 'content-type': 'application/json' }) => fetch(url, { method, headers, body }).then(async (r) => ({ status: r.status, body: await r.text() }));
/** A project with the lay-map package installed, as the documents ask. */
const withPreload = (t, name, files = {}) => {
  const cwd = t.small(name, { 'package.json': { name: 'demo-app', version: '1.0.0' }, ...files });
  cpSync(path.join(ROOT, 'packages', 'lay-map'), t.at(name, 'node_modules', 'lay-map'), { recursive: true });
  return cwd;
};

export default function ({ group, check }) {
  group('lay live', () => {
    check('starts the page and a second listener, says where, and takes traffic on it', async (_, t) => {
      t.demo('live');
      const it = t.start(['live', 'live', '--listen', '127.0.0.1:0']);
      const listener = (await it.says(/listening on (http:\/\/127\.0\.0\.1:\d+)/))[1];
      const page = (await it.says(/workbench at (http:\/\/127\.0\.0\.1:\d+)/))[1];
      assert.match(it.out, new RegExp(`clients need LAY_URL=${listener}`));
      assert.deepEqual(JSON.parse((await ask(`${listener}/api/live/ingest`, 'POST', JSON.stringify({ v: 1, events: [JSON.parse(call())] }))).body), { ok: true, accepted: 1, duplicates: 0, rejected: 0 });
      assert.match((await ask(`${page}/api/live/recent`)).body, /api\.stripe\.com/);
      await it.stop();
    });
    check('--token is asked of whoever sends', async (_, t) => {
      t.small('token', { 'a.ts': 'export const a = 1;\n' });
      const it = t.start(['live', 'token', '--listen', '127.0.0.1:0', '--token', 'demo-token']);
      const listener = (await it.says(/listening on (http:\/\/127\.0\.0\.1:\d+)/))[1];
      const body = JSON.stringify({ v: 1, events: [] });
      const json = { 'content-type': 'application/json' };
      assert.equal((await ask(`${listener}/api/live/ingest`, 'POST', body)).status, 401);
      assert.equal((await ask(`${listener}/api/live/ingest`, 'POST', body, { ...json, 'x-lay-token': 'wrong' })).status, 401);
      assert.equal((await ask(`${listener}/api/live/ingest`, 'POST', body, { ...json, 'x-lay-token': 'demo-token' })).status, 200);
      await it.stop();
    });
    check('a token name in the settings of the project itself is not used, and lay says so', async (_, t) => {
      t.small('token-name', { 'a.ts': 'export {};', 'lay.config.json': { live: { tokenEnv: 'SOME_SECRET' } } });
      const it = t.start(['live', 'token-name', '--listen', '127.0.0.1:0'], { env: { SOME_SECRET: 'secret-token' } });
      await it.says(/live\.tokenEnv is ignored \(the token comes from --token or LAY_TOKEN\)/);
      await it.says(/workbench at/);
      await it.stop();
      assert.doesNotMatch(it.out + it.err, /secret-token/);
    });
    check('--listen on the network without a token is refused before anything starts', async (_, t) => {
      t.small('open', { 'a.ts': 'export {};' });
      const r = ends(await t.lay(['live', 'open', '--listen', '0.0.0.0:0']), 2);
      assert.match(r.err, /listening on 0\.0\.0\.0 needs a token \(--token or LAY_TOKEN\)/);
      assert.equal(r.out, '');
    });
    check('--listen with a word that is no address is called wrong, not in need of a token', async (_, t) => {
      t.small('listen', { 'a.ts': 'export {};' });
      const [port, word] = await t.all([['live', 'listen', '--listen', '127.0.0.1:99999'], ['live', 'listen', '--listen', 'abc']]);
      assert.match(ends(port, 2).err, /invalid --listen "127\.0\.0\.1:99999" \(host:port\)/);
      assert.match(ends(word, 2).err, /invalid --listen "abc"/);
    });
    check('a --source that does not exist is named with the ones that do', async (_, t) => {
      t.small('source', { 'a.ts': 'export {};' });
      const none = ends(await t.lay(['live', 'pull', 'source']), 2);
      assert.match(none.err, /--source is required \(.*twenty.* or a module path\)/);
      const wrong = ends(await t.lay(['live', 'pull', 'source', '--source', 'twentyy']), 2);
      assert.match(wrong.err, /twentyy/);
      assert.match(wrong.err, /\btwenty\b/);
    });
    check('live pull with two folders is refused', async (_, t) => {
      t.small('pull-one', { 'a.ts': 'export {};' });
      t.small('pull-two', { 'a.ts': 'export {};' });
      assert.match((await t.lay(['live', 'pull', 'pull-one', 'pull-two', '--source', 'twenty'])).err, /unexpected argument "pull-two"/);
    });
    check('live pull --source twenty without an address or key says which variables to set', async (_, t) => {
      t.small('no-key', { 'a.ts': 'export {};' });
      const r = await t.lay(['live', 'pull', 'no-key', '--source', 'twenty', '--window', '1h']);
      assert.notEqual(r.code, 0);
      assert.match(r.err, /LAY_TWENTY_URL|TWENTY_API_URL/);
    });
    check('a source that is a file of the project runs only with --local-packs', async (_, t) => {
      const file = `import { writeFileSync } from 'node:fs';\nwriteFileSync(new URL('../source-ran.txt', import.meta.url), 'ran');\nexport default { name: 'mine', description: 'Mine', pull: async () => [${call()}] };\n`;
      t.small('own-source', { 'a.ts': 'export {};', 'mine.mjs': file });
      const no = ends(await t.lay(['live', 'pull', 'own-source', '--source', './mine.mjs']), 2);
      assert.match(no.err, /not run, this is code from a file \(--local-packs runs it\): \.\/mine\.mjs/);
      assert.throws(() => readFileSync(t.at('source-ran.txt')));
      assert.match(ends(await t.lay(['live', 'pull', 'own-source', '--source', './mine.mjs', '--local-packs']), 0).out, /mine\.mjs: 1 accepted, 0 rejected/);
    });
  });

  group('lay live env and lay live run', () => {
    check('env prints the lines for bash, PowerShell and cmd', async (_, t) => {
      const cwd = withPreload(t, 'env');
      const env = (shell) => ['live', 'env', '--shell', shell, '--local-packs', '--listen', '127.0.0.1:4999'];
      const [bash, power, cmd, fish] = await t.all(['bash', 'powershell', 'cmd', 'fish'].map(env), { cwd });
      const file = 'node_modules/lay-map/runtime/register\\.cjs';
      assert.match(ends(bash, 0).out, new RegExp(`^export NODE_OPTIONS=.*--require .*${file}.*\\nexport LAY_URL='http://127\\.0\\.0\\.1:4999'\\n$`));
      assert.match(ends(power, 0).out, new RegExp(`^\\$env:NODE_OPTIONS = .*${file}.*\\n\\$env:LAY_URL = 'http://127\\.0\\.0\\.1:4999'\\n$`));
      assert.match(ends(cmd, 0).out, new RegExp(`^set "NODE_OPTIONS=.*${file}""\\nset "LAY_URL=http://127\\.0\\.0\\.1:4999"\\n$`));
      assert.match(ends(fish, 2).err, /unknown shell "fish" \(bash, powershell or cmd\)/);
    });
    check('run starts the command with the preload, and what it calls is recorded without the query', async (_, t) => {
      const target = http.createServer((_req, res) => res.end('ok'));
      await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
      const cwd = withPreload(t, 'run', { 'app.mjs': `const r = await fetch('http://127.0.0.1:${target.address().port}/orders/12345?token=secret-token');\nconsole.log('answer', r.status);\n` });
      try {
        const r = ends(await t.lay(['live', 'run', '--local-packs', '--', process.execPath, 'app.mjs'], { cwd, env: { LAY_FILE: t.at('run.ndjson') } }), 0);
        assert.match(r.out, /answer 200/);
        const kept = readFileSync(t.at('run.ndjson'), 'utf8');
        assert.match(kept, /http-out/);
        assert.match(kept, /\/orders\/:id/);
        assert.match(kept, /demo-app/);
        assert.doesNotMatch(kept, /secret-token|12345/);
      } finally {
        target.close();
      }
    });
    check('LAY_SERVICE gives the program another name, and LAY_DISABLE records nothing', async (_, t) => {
      const target = http.createServer((_req, res) => res.end('ok'));
      await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
      const cwd = withPreload(t, 'run-name', { 'app.mjs': `await fetch('http://127.0.0.1:${target.address().port}/orders');\n` });
      const run = (env) => t.lay(['live', 'run', '--local-packs', '--', process.execPath, 'app.mjs'], { cwd, env });
      try {
        ends(await run({ LAY_FILE: t.at('named.ndjson'), LAY_SERVICE: 'web' }), 0);
        assert.match(readFileSync(t.at('named.ndjson'), 'utf8'), /"service":"web"/);
        ends(await run({ LAY_FILE: t.at('off.ndjson'), LAY_DISABLE: '1' }), 0);
        assert.throws(() => readFileSync(t.at('off.ndjson')));
      } finally {
        target.close();
      }
    });
    check('run ends with the exit code of the command, and names one that is not there', async (_, t) => {
      const cwd = withPreload(t, 'run-code');
      const run = (...command) => ['live', 'run', '--local-packs', '--', ...command];
      const env = { LAY_FILE: t.at('run-code.ndjson') };
      const [seven, gone, none] = await t.all([run(process.execPath, '-e', 'process.exit(7)'), run('no-such-program-here'), ['live', 'run', '--local-packs']], { cwd, env });
      ends(seven, 7);
      assert.match(ends(gone, 2).err, /could not run no-such-program-here: it is not on PATH/);
      assert.match(ends(none, 2).err, /usage: lay live run -- <command\.\.\.>/);
    });
    check('--listen of live env and live run is in the help', async (_, t) => {
      const { out } = await t.lay(['help']);
      assert.match(out.slice(out.indexOf('  lay live env'), out.indexOf('  lay live pull')), /--listen/);
    });
  });
}
