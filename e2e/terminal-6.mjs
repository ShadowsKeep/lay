/** lay serve and lay watch: the options, and every address behind the page. */
import assert from 'node:assert/strict';
import http from 'node:http';
import { sleep } from './lib/browser.mjs';
import { ends, place, saveWithGit } from './terminal.mjs';

export const title = 'lay serve and its addresses';
export const start = place;

const SERVING = /serving (\S+) at (http:\/\/[^\s]+?)( · watching for changes)?\n/;
/** Asks one address without any help of a browser: { status, headers, body, json() }. `first`: stop after the first words. */
function ask(base, address, { method = 'GET', headers = {}, body, first = false } = {}) {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname, port, path: address, method, headers, agent: false }, (res) => {
      let text = '';
      const done = () => resolve({ status: res.statusCode, headers: res.headers, body: text, json: () => JSON.parse(text) });
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; if (first) { done(); req.destroy(); } });
      res.on('end', done);
    });
    req.on('error', reject);
    req.setTimeout(15_000, () => req.destroy(new Error(`${address} did not answer`)));
    req.end(body);
  });
}
const JSON_TYPE = { 'content-type': 'application/json' };
const post = (base, address, value, headers = JSON_TYPE) => ask(base, address, { method: 'POST', headers, body: typeof value === 'string' ? value : JSON.stringify(value) });
/** Starts lay serve on a free port and waits until it answers. */
async function serve(t, args, how) {
  const it = t.start(['serve', ...args], how);
  it.base = (await it.says(SERVING))[2];
  return it;
}
/** What lay serve says when it cannot start. Its input stays open: closing it is how a program that started lay leaves. */
async function fails(t, args) {
  const it = t.start(['serve', ...args]);
  const code = await Promise.race([it.ended, sleep(20_000).then(() => 'still running')]);
  await it.stop();
  return { code, out: it.out, err: it.err };
}
/** One server for all lines that only ask. */
const shared = (t) => t.once('shared', async () => { t.demo('demo'); return serve(t, ['demo', '--port', '0']); });
/** A second lay on the port of the first. */
const twice = (t) => t.once('twice', async () => {
  const busy = Number(new URL((await shared(t)).base).port);
  t.small('busy', { 'a.ts': 'export const a = 1;\n' });
  const it = await serve(t, ['busy', '--port', String(busy)]);
  await it.stop();
  return { busy, base: it.base, said: it.out + it.err };
});
const get = async (t, address, options) => ask((await shared(t)).base, address, options);
/** An address that has to answer with an error in JSON. */
async function refused(t, address, status, said, options) {
  const r = await get(t, address, options);
  assert.equal(r.status, status, `${address}: ${r.status} ${r.body.slice(0, 200)}`);
  assert.match(r.json().error, said, address);
  return r;
}
const CHECKOUT = 'website/src/checkout.ts';
const PAY = encodeURIComponent(`sym:${CHECKOUT}#pay`);

export default function ({ group, check }) {
  group('Starting lay serve', () => {
    check('says what it serves and where, and how to stop it', async (_, t) => {
      const it = await shared(t);
      await it.says(/press Ctrl/);
      assert.match(it.out, /^lay \d+\.\d+\.\d+ · serving demo at http:\/\/127\.0\.0\.1:\d+\npress Ctrl\+C to stop\n$/);
      assert.match(it.err, /no model at .*; scanning/);
    });
    check('serves a saved scan at once and says how old it is; --rescan reads again', async (_, t) => {
      t.small('saved', { 'a.ts': 'export const a = 1;\n' });
      ends(await t.lay(['scan', 'saved']), 0);
      const old = await serve(t, ['saved', '--port', '0']);
      assert.match(old.err, /using the scan saved .* ago; --rescan refreshes it/);
      await old.stop();
      const fresh = await serve(t, ['saved', '--port', '0', '--rescan']);
      assert.match(fresh.err, /scanned in /);
      await fresh.stop();
    });
    check('a saved scan with another exclude is not used, and lay says why', async (_, t) => {
      t.small('other', { 'a.ts': 'export const a = 1;\n', 'b.ts': 'export const b = 1;\n' });
      ends(await t.lay(['scan', 'other']), 0);
      const it = await serve(t, ['other', '--port', '0', '--exclude', 'b.ts']);
      assert.match(it.err, /; scanning .* again/);
      assert.equal((await ask(it.base, '/api/meta')).json().counts.file, 1);
      await it.stop();
    });
    check('a busy port: the next free one is taken and printed', async (_, t) => {
      const { busy, base } = await twice(t);
      assert.ok(Number(new URL(base).port) > busy);
    });
    check('a busy port that was asked for with --port is named, so you know why it is another one', async (_, t) => {
      const { busy, said } = await twice(t);
      assert.match(said, new RegExp(`\\b${busy}\\b`));
    });
    check('--host with an address of the network is warned about before anything is served', async (_, t) => {
      t.small('host', { 'a.ts': 'export const a = 1;\n' });
      const r = await fails(t, ['host', '--port', '0', '--host', '192.0.2.1']);
      assert.notEqual(r.code, 0);
      assert.match(r.err, /warning: --host 192\.0\.2\.1 is not a loopback address: anyone who can reach this computer over the network can read the project's source and its list of known vulnerabilities here, with no password/);
      assert.match(r.err, /192\.0\.2\.1:?\d*$/m);
    });
    check('wrong ports and too many folders are named', async (_, t) => {
      t.small('ports', { 'a.ts': 'export const a = 1;\n' });
      const [word, big, two] = await t.all([['serve', 'ports', '--port', 'abc'], ['serve', 'ports', '--port', '70000'], ['watch', 'ports', '.']]);
      assert.match(ends(word, 2).err, /--port must be an integer, got "abc"/);
      assert.match(ends(big, 2).err, /--port must be between 0 and 65535/);
      assert.match(ends(two, 2).err, /watch takes at most one directory \(got 2\)/);
    });
    check('--diff loads the changes since a Git ref for the page', async (_, t) => {
      t.small('since', { 'a.ts': 'export const a = 1;\n' });
      saveWithGit(t.at('since'));
      t.put('since/b.ts', "import { gone } from './nowhere';\nexport const later = gone;\n");
      const it = await serve(t, ['since', '--port', '0', '--diff', 'HEAD']);
      assert.equal((await ask(it.base, '/api/meta')).json().hasDiff, true);
      assert.ok((await ask(it.base, '/api/diff')).json().entities.added.some((e) => e.name === 'later'));
      await it.stop();
      assert.match(ends(await fails(t, ['since', '--port', '0', '--diff', 'nosuch']), 2).err, /unknown git ref: nosuch/);
    });
    check('lay watch sees a new file, tells the page and has it in the map', async (_, t) => {
      t.small('watched', { 'a.ts': 'export const a = 1;\n' });
      const it = t.start(['watch', 'watched', '--port', '0']);
      const [, , base, watching] = await it.says(SERVING);
      assert.ok(watching);
      assert.equal((await ask(base, '/api/meta')).json().watching, true);
      t.put('watched/b.ts', 'export const brandNew = 1;\n');
      let found = [];
      for (let i = 0; i < 60 && !found.length; i++) { await sleep(200); found = (await ask(base, '/api/search?q=brandNew')).json(); }
      assert.equal(found[0]?.entity.name, 'brandNew');
      assert.ok((await ask(base, '/api/meta')).json().revision > 0);
      await it.stop();
    });
    check('in VS Code an open request reaches the editor, only from the page of lay itself', async (_, t) => {
      t.small('editor', { 'a.ts': 'export const a = 1;\n' });
      const it = await serve(t, ['editor', '--port', '0'], { env: { LAY_HOST: 'vscode' } });
      const own = { ...JSON_TYPE, origin: it.base };
      assert.equal((await post(it.base, '/api/open', { file: 'a.ts', line: 1 }, own)).status < 300, true);
      await it.says(/open in the editor: \{"file":".*a\.ts","line":1\}/);
      assert.equal((await post(it.base, '/api/open', { file: 'a.ts' }, { ...JSON_TYPE, origin: 'http://other.example' })).status, 403);
      assert.equal((await post(it.base, '/api/open', { line: 1 }, own)).status, 400);
      assert.equal((await post(it.base, '/api/open', { file: 'a.ts', line: 0 }, own)).status, 400);
      await it.stop();
    });
    check('stops when the program that started it is gone', async (_, t) => {
      t.small('left', { 'a.ts': 'export const a = 1;\n' });
      const it = await serve(t, ['left', '--port', '0']);
      it.child.stdin.end();
      const code = await Promise.race([it.ended, sleep(10_000).then(() => 'still running')]);
      assert.equal(code, 0);
    });
  });

  group('What the page asks', () => {
    check('/api/meta has the name, the counts and the version', async (_, t) => {
      const meta = (await get(t, '/api/meta')).json();
      assert.deepEqual([meta.rootName, meta.watching, meta.hasDiff], ['demo', false, false]);
      assert.match(meta.toolVersion, /^\d+\.\d+\.\d+$/);
      assert.equal(meta.counts.file, 8);
    });
    check('/api/tree, /api/entity, /api/relation and /api/summary give one thing, and 404 for one that is not there', async (_, t) => {
      const tree = (await get(t, '/api/tree')).json();
      assert.deepEqual(tree.map((n) => n.name), ['shop-shipping', 'shop-website', 'lay.ts']);
      assert.equal((await get(t, '/api/tree?id=package:website')).json()[0].name, 'src');
      const { entity } = (await get(t, `/api/entity?id=file:${CHECKOUT}`)).json();
      assert.equal(entity.name, 'checkout.ts');
      assert.equal((await get(t, '/api/summary?id=package:website')).json().files, 1);
      for (const name of ['tree', 'entity', 'relation', 'summary', 'flow']) await refused(t, `/api/${name}?id=nosuch`, 404, /^not found: nosuch$/);
      for (const name of ['entity', 'relation', 'summary', 'flow']) await refused(t, `/api/${name}`, 400, /^missing required parameter: id$/);
    });
    check('/api/search finds, stays empty without a word, and names a wrong kind', async (_, t) => {
      assert.equal((await get(t, '/api/search?q=pay')).json()[0].entity.name, 'pay');
      assert.deepEqual((await get(t, '/api/search?q=')).json(), []);
      assert.deepEqual((await get(t, `/api/search?q=${encodeURIComponent('<b>"zzz')}`)).json(), []);
      await refused(t, '/api/search?q=pay&kinds=bad', 400, /unknown entity kind in kinds: "bad"/);
      await refused(t, '/api/search?q=pay&limit=1.5', 400, /parameter limit must be an integer, got "1\.5"/);
    });
    check('/api/table pages, filters and names a wrong kind, column and direction', async (_, t) => {
      const page = (await get(t, '/api/table?limit=2&offset=1')).json();
      assert.deepEqual([page.total, page.rows.length], [32, 2]);
      assert.equal((await get(t, '/api/table?q=pay&parent=package:website')).json().total, 1);
      await refused(t, '/api/table?kind=bad', 400, /parameter kind must be one of /);
      await refused(t, '/api/table?sort=bad', 400, /parameter sort must be one of name, kind/);
      await refused(t, '/api/table?dir=bad', 400, /parameter dir must be one of asc, desc, got "bad"/);
      await refused(t, '/api/table?parent=nosuch', 404, /not found: nosuch/);
    });
    check('/api/issues counts, filters and names wrong values', async (_, t) => {
      const all = (await get(t, '/api/issues?limit=2')).json();
      assert.deepEqual([all.total, all.issues.length, all.counts.info], [14, 2, 14]);
      assert.equal((await get(t, '/api/issues?q=pay')).json().total, 1);
      await refused(t, '/api/issues?severity=bad', 400, /unknown value in severity: "bad" \(allowed: error, warn, info\)/);
      await refused(t, '/api/issues?kind=bad', 400, /unknown value in kind: "bad"/);
      await refused(t, '/api/issues?scope=nosuch', 404, /not found: nosuch/);
      await refused(t, '/api/issues?limit=-1', 400, /parameter limit must be >= 0/);
    });
    check('a number below zero is refused by every address that takes one', async (_, t) => {
      const wrong = [];
      for (const address of ['/api/search?q=pay&limit=-1', '/api/table?limit=-5', '/api/table?offset=-5', `/api/flow?id=${PAY}&depth=-1`, `/api/path?from=${PAY}&to=${PAY}&max=-3`, '/api/edge?from=package:apps/shipping&to=package:website&maxNodes=-1']) if ((await get(t, address)).status !== 400) wrong.push(address);
      assert.deepEqual(wrong, []);
    });
    check('/api/flow, /api/path, /api/edge and /api/cycles answer, and name what is missing', async (_, t) => {
      assert.equal((await get(t, `/api/flow?id=${PAY}`)).json().entity.name, 'pay');
      await refused(t, `/api/flow?id=${PAY}&direction=bad`, 400, /parameter direction must be one of out, in, got "bad"/);
      await refused(t, `/api/path?from=${PAY}`, 400, /missing required parameter: to/);
      await refused(t, '/api/path?from=nosuch&to=x', 404, /not found: nosuch/);
      assert.equal((await get(t, '/api/edge?from=package:apps/shipping&to=package:website')).json().total, 0);
      await refused(t, '/api/edge?from=package:website&to=nosuch', 404, /not found: nosuch/);
      assert.deepEqual((await get(t, '/api/cycles')).json(), []);
    });
    check('/api/aggregate takes a question as JSON and refuses anything else', async (_, t) => {
      const { base } = await shared(t);
      assert.deepEqual((await post(base, '/api/aggregate', {})).json().nodes.map((n) => n.name), ['shop-shipping', 'shop-website', 'lay.ts']);
      for (const [body, status, said] of [['{', 400, /body is not valid JSON/], ['[]', 400, /body must be a JSON object/], [{ root: 'nosuch' }, 404, /not found: nosuch/], [{ expanded: 'x' }, 400, /expanded must be an array of strings/]]) {
        const r = await post(base, '/api/aggregate', body);
        assert.equal(r.status, status);
        assert.match(r.json().error, said);
      }
    });
    check('/api/system and /api/system/node give the parts and one part', async (_, t) => {
      const model = (await get(t, '/api/system')).json();
      assert.deepEqual([model.nodes.length, model.links.length], [20, 21]);
      assert.equal((await get(t, `/api/system/node?id=${encodeURIComponent(model.nodes[0].id)}`)).status, 200);
      await refused(t, '/api/system/node?id=nosuch', 404, /^no such System node: nosuch$/);
      await refused(t, '/api/system?wait=maybe', 400, /parameter wait must be true or false/);
    });
    check('/api/touches tells what a file uses, and 404 for one that is not in the scan', async (_, t) => {
      const touches = (await get(t, `/api/touches?file=${CHECKOUT}`)).json();
      assert.equal(touches.system, 'ready');
      assert.ok(touches.uses.length > 0);
      await refused(t, '/api/touches?file=nosuch', 404, /^not in the scan: nosuch$/);
    });
    check('/api/diff without --diff says how to get one', async (_, t) => {
      await refused(t, '/api/diff', 404, /^no diff loaded \(start with: lay serve --diff <git-ref>\)$/);
    });
    check('/api/source shows lines of a file, and nothing outside the project or secret', async (_, t) => {
      const source = (await get(t, `/api/source?file=${CHECKOUT}&line=1&context=1`)).json();
      assert.equal(source.file, CHECKOUT);
      assert.match(JSON.stringify(source), /export async function pay/);
      t.put('outside.txt', 'not for you');
      for (const file of ['../outside.txt', '..%2Foutside.txt', 'website/../../outside.txt']) await refused(t, `/api/source?file=${file}`, 403, /forbidden: path escapes the project root/);
      await refused(t, `/api/source?file=${encodeURIComponent(t.at('outside.txt'))}`, 403, /must be a path relative to the project root/);
      await refused(t, '/api/source?file=.env', 403, /\.env holds secrets and is never shown/);
      await refused(t, '/api/source?file=nosuch.ts', 404, /^file not found: nosuch\.ts$/);
      await refused(t, '/api/source?file=website/src', 404, /^not a file: website\/src$/);
      await refused(t, `/api/source?file=${CHECKOUT}&line=0`, 400, /parameter line must be >= 1/);
      assert.equal((await get(t, `/api/source?file=${CHECKOUT}&line=9999`)).status, 200);
    });
    check('/api/events stays open and says connected', async (_, t) => {
      const r = await get(t, '/api/events', { first: true });
      assert.match(r.headers['content-type'], /^text\/event-stream/);
      assert.match(r.body, /^retry: 3000\n: connected r\d+/);
    });
  });

  group('What nobody should ask', () => {
    check('an address that is not there is a 404 in JSON', async (_, t) => {
      for (const address of ['/api/nosuch', '/api', '/api/', '/api/live/nosuch']) await refused(t, address, 404, /^unknown endpoint: \/api/);
      await refused(t, '/vendor/nosuch.js', 404, /not found/);
    });
    check('a wrong method is a 405 that names the right one', async (_, t) => {
      for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) await refused(t, '/api/meta', 405, new RegExp(`^method ${method} not allowed on /api/meta \\(use GET\\)$`), { method });
      const r = await refused(t, '/api/aggregate', 405, /use POST/);
      assert.equal(r.headers.allow, 'POST');
      await refused(t, '/', 405, /method POST not allowed/, { method: 'POST' });
      assert.equal((await get(t, '/api/meta', { method: 'HEAD' })).body, '');
    });
    check('another host name is refused, on the page and behind it', async (_, t) => {
      for (const host of ['evil.example', '127.0.0.1.evil.example', 'localhost.evil.example']) for (const address of ['/', '/api/meta']) await refused(t, address, 403, /^forbidden host: .* \(lay only answers to localhost\)$/, { headers: { host } });
      for (const host of ['localhost', 'LOCALHOST:99', '[::1]:80']) assert.equal((await get(t, '/api/meta', { headers: { host } })).status, 200, host);
    });
    check('no address gives a file from outside the page, however it is written', async (_, t) => {
      for (const address of ['/../../package.json', '/..%2f..%2fpackage.json', '/..%5c..%5cpackage.json', '/assets/../../cli.js']) assert.doesNotMatch((await get(t, address)).body, /"version"|import /, address);
      for (const address of ['/%', '/%00']) await refused(t, address, 400, /^malformed URL path$/);
    });
    check('the page itself, its files and an address inside the page answer', async (_, t) => {
      const page = await get(t, '/');
      assert.match(page.headers['content-type'], /^text\/html/);
      const script = /src="\.?(\/assets\/[^"]+\.js)"/.exec(page.body)[1];
      const file = await get(t, script);
      assert.match(file.headers['content-type'], /javascript/);
      assert.match(file.headers['cache-control'], /immutable/);
      assert.equal((await get(t, '/some/view')).body, page.body);
    });
    check('a script or picture that is not there is a 404, not the page', async (_, t) => {
      assert.equal((await get(t, '/assets/nosuch.js')).status, 404);
    });
    check('a body that is too big is refused and the server lives on', async (_, t) => {
      const { base } = await shared(t);
      const r = await post(base, '/api/aggregate', `{"root":"${'x'.repeat(9 * 1024 * 1024)}"}`).catch((err) => ({ status: 413, cut: err }));
      assert.equal(r.status, 413);
      assert.equal((await get(t, '/api/meta')).status, 200);
    });
  });

  group('Live traffic on the same port', () => {
    check('/api/live/overlay, recent, test, sources and stream answer without any traffic', async (_, t) => {
      assert.equal((await get(t, '/api/live/overlay')).json().window.label, '1h');
      assert.ok('events' in (await get(t, '/api/live/recent')).json());
      assert.equal((await get(t, '/api/live/test')).json().version, 1);
      assert.equal((await get(t, '/api/live/sources')).json().tokenRequired, false);
      assert.match((await get(t, '/api/live/stream', { first: true })).body, /^retry: 2000\n: connected/);
    });
    check('a wrong window or limit is refused with the ones that work', async (_, t) => {
      await refused(t, '/api/live/overlay?window=5x', 400, /^invalid window \(15m, 1h, 24h, 7d or <iso>\.\.<iso>\)$/);
      await refused(t, '/api/live/recent?limit=-1', 400, /^invalid limit$/);
    });
    check('an event that is sent is in the recent list and on the map', async (_, t) => {
      const { base } = await shared(t);
      const event = { ts: new Date().toISOString(), kind: 'http-out', source: { collector: 'node', service: 'website' }, method: 'POST', host: 'api.stripe.com', path: '/v1/payment_intents', status: 200, durationMs: 12 };
      const sent = (await post(base, '/api/live/ingest', { v: 1, events: [event] })).json();
      assert.deepEqual([sent.ok, sent.accepted, sent.rejected], [true, 1, 0], JSON.stringify(sent));
      assert.match((await get(t, '/api/live/recent')).body, /api\.stripe\.com/);
      assert.ok(Object.keys((await get(t, '/api/live/overlay')).json().links).length > 0);
    });
    check('OpenTelemetry traces, metrics and logs are taken', async (_, t) => {
      const { base } = await shared(t);
      for (const address of ['/v1/traces', '/v1/metrics', '/v1/logs']) assert.equal((await post(base, address, {})).status, 200, address);
      assert.equal((await post(base, '/v1/traces', '{')).status, 400);
    });
    check('a wrong type, method, body or a page of another site is refused', async (_, t) => {
      const { base } = await shared(t);
      const said = async (r, status, text) => { assert.equal(r.status, status, r.body); assert.match(r.json().error, text); };
      await said(await post(base, '/api/live/ingest', '{}', { 'content-type': 'text/plain' }), 415, /unsupported content type/);
      await said(await post(base, '/api/live/ingest', '{'), 400, /invalid JSON/);
      await said(await post(base, '/api/live/ingest', '[]'), 400, /body must be a JSON object/);
      await said(await post(base, '/api/live/ingest', '{}', { ...JSON_TYPE, origin: 'http://other.example' }), 403, /origin not allowed/);
      await said(await get(t, '/api/live/ingest'), 405, /method not allowed/);
    });
  });
}
