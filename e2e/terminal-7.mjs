/** Live traffic that is read from a file, and the map tested against it: lay ingest and lay test --live. */
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { sleep } from './lib/browser.mjs';
import { ROOT, ends, place } from './terminal.mjs';

export const title = 'The command line: traffic from files, and the live test';
export const start = place;

export const minutesAgo = (n) => new Date(Date.now() - n * 60_000);
/** One call from the shop to Stripe, as the capture preload writes it. */
export const call = (ts = minutesAgo(5), more = {}) => JSON.stringify({ ts: ts.toISOString(), kind: 'http-out', source: { collector: 'node', service: 'website' }, method: 'POST', host: 'api.stripe.com', path: '/v1/payment_intents', status: 200, ...more });
/** One line of an access log of nginx, in the combined format. */
const nginx = (what = 'POST /s/shippo/webhook', status = 200) => {
  const [, date, month, year, time] = minutesAgo(5).toUTCString().split(' '); // "Fri, 25 Dec 2026 10:00:00 GMT"
  return `203.0.113.9 - secret-user [${date}/${month}/${year}:${time} +0000] "${what}?token=secret-token HTTP/1.1" ${status} 512 "-" "curl/8.5.0"`;
};
/** A log of test/fixtures/live-logs as if it were from yesterday: it is from 12 December 2026, and lay leaves out what is older than 14 days. */
const DAY = 86_400_000;
const yesterdays = (text) => {
  const from = Date.parse('2026-12-12T00:00:00Z');
  const days = Math.floor((Date.now() - from) / DAY) - 1;
  const [, date, month, year] = new Date(from + days * DAY).toUTCString().split(' ');
  return text.replaceAll('12/Dec/2026', `${date}/${month}/${year}`)
    .replaceAll('2026-12-12', new Date(from + days * DAY).toISOString().slice(0, 10))
    .replace(/"ts":(\d+)/g, (_, seconds) => `"ts":${Number(seconds) + days * 86_400}`);
};
export const LIVE_MAP = "import { defineMap } from 'lay-map';\n\nexport default defineMap({ name: 'shop', live: { window: '24h' }, links: [{ from: 'website', to: 'Stripe', kind: 'http', live: true }] });\n";
/** A copy of the example of its own, and `lay ingest` in it: load(text, ...options). */
const shop = (t, name, files) => {
  const cwd = t.demo(name, files);
  const load = (text, ...args) => { t.put(`${name}.log`, text); return t.lay(['ingest', t.at(`${name}.log`), ...args], { cwd }); };
  return { cwd, load };
};

export default function ({ group, check }) {
  group('lay ingest', () => {
    check('event lines are imported once, however often the file is given', async (_, t) => {
      const { load } = shop(t, 'events');
      const text = `${call(minutesAgo(5))}\n${call(minutesAgo(4))}\n`;
      assert.match(ends(await load(text, '--format', 'ndjson'), 0).out, /^ingest: 2 lines, 2 accepted, 0 already known, 0 rejected$/m);
      assert.match(ends(await load(text, '--format', 'ndjson'), 0).out, /0 accepted/);
    });
    check('a file that has grown gives only its new lines', async (_, t) => {
      const { cwd, load } = shop(t, 'grown');
      ends(await load(`${call(minutesAgo(5))}\n`, '--format', 'ndjson'), 0);
      appendFileSync(t.at('grown.log'), `${call(minutesAgo(3))}\n`);
      assert.match(ends(await t.lay(['ingest', t.at('grown.log'), '--format', 'ndjson'], { cwd }), 0).out, /1 accepted/);
    });
    check('importing a file again says that it is known, not only zero lines', async (_, t) => {
      const { load } = shop(t, 'again');
      const text = `${nginx()}\n`;
      ends(await load(text, '--format', 'nginx', '--service', 'server'), 0);
      assert.match((await load(text, '--format', 'nginx', '--service', 'server')).out, /already|known|before/);
    });
    check('access logs of nginx, Traefik and Caddy are read', async (_, t) => {
      const { cwd } = shop(t, 'logs');
      const logs = path.join(ROOT, 'test', 'fixtures', 'live-logs');
      for (const [format, more] of [['nginx', ['--service', 'server']], ['traefik', []], ['caddy', []]]) {
        t.put(`${format}.log`, yesterdays(readFileSync(path.join(logs, `${format}.log`), 'utf8')));
        const { out } = ends(await t.lay(['ingest', t.at(`${format}.log`), '--format', format, ...more], { cwd }), 0);
        assert.match(out, /^ingest: [1-9]\d* lines, [1-9]\d* accepted, \d+ skipped from 20\S+Z to 20\S+Z$/m, format);
      }
    });
    check('OpenTelemetry JSON is read', async (_, t) => {
      const nano = `${minutesAgo(5).getTime()}000000`;
      const value = (key, stringValue) => ({ key, value: { stringValue } });
      const span = { traceId: '5b8efff798038103d269b633813fc60c', spanId: 'aaaaaaaaaaaaaaaa', name: 'POST', kind: 3, startTimeUnixNano: nano, endTimeUnixNano: nano, attributes: [value('http.request.method', 'POST'), value('url.full', 'https://api.stripe.com/v1/payment_intents'), value('server.address', 'api.stripe.com')] };
      const { load } = shop(t, 'otlp');
      assert.match(ends(await load(`${JSON.stringify({ resourceSpans: [{ resource: { attributes: [value('service.name', 'website')] }, scopeSpans: [{ spans: [span] }] }] })}\n`, '--format', 'otlp'), 0).out, /1 accepted/);
    });
    check('a wrong --format does not spoil the file for the right one', async (_, t) => {
      const { load } = shop(t, 'format');
      const text = `${nginx()}\n${nginx('GET /health')}\n`;
      ends(await load(text, '--format', 'caddy'), 2);
      assert.match(ends(await load(text, '--format', 'nginx', '--service', 'server'), 0).out, /2 accepted/);
    });
    check('a file of which nothing could be read does not end as if all is well', async (_, t) => {
      const { load } = shop(t, 'nothing');
      assert.notEqual((await load('hello\nworld\n', '--format', 'ndjson')).code, 0);
    });
    check('"1 line", not "1 lines"', async (_, t) => {
      const { load } = shop(t, 'one-line');
      assert.match((await load(`${call()}\n`, '--format', 'ndjson')).out, /^ingest: 1 line,/);
    });
    check('keeps no address, user, query or token', async (_, t) => {
      const { load } = shop(t, 'private');
      ends(await load(`${nginx()}\n`, '--format', 'nginx', '--service', 'server', '--out', t.at('private-out')), 0);
      const kept = readdirSync(t.at('private-out'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(path.join(e.parentPath, e.name), 'utf8')).join('\n');
      assert.match(kept, /shippo/);
      assert.doesNotMatch(kept, /203\.0\.113\.9|secret-user|secret-token|curl/);
    });
    check('--project names the project, and the traffic is on its map', async (_, t) => {
      const project = t.demo('named', { 'lay.ts': LIVE_MAP });
      t.put('named.log', `${call()}\n`);
      ends(await t.lay(['ingest', 'named.log', '--format', 'ndjson', '--project', 'named']), 0);
      const { out } = ends(await t.lay(['test', '--live', project]), 0);
      assert.match(out, /website -> Stripe/);
    });
    check('an app that reports with the name in its package.json is known as the service that is built from its folder', async (_, t) => {
      const project = t.demo('own-name', { 'lay.ts': LIVE_MAP });
      const { name } = JSON.parse(readFileSync(path.join(project, 'website', 'package.json'), 'utf8'));
      t.put('own-name.log', `${call(minutesAgo(5), { source: { collector: 'node', service: name } })}\n`);
      ends(await t.lay(['ingest', 'own-name.log', '--format', 'ndjson', '--project', 'own-name']), 0);
      assert.match(ends(await t.lay(['test', '--live', project]), 0).out, /^ +pass +3: website -> Stripe/m);
    });
    check('--follow keeps reading', async (_, t) => {
      const { cwd } = shop(t, 'follow');
      t.put('follow.log', `${call(minutesAgo(5))}\n`);
      const it = t.start(['ingest', t.at('follow.log'), '--format', 'ndjson', '--follow', '--out', t.at('follow-out')], { cwd });
      const stored = async (n) => {
        for (let i = 0; i < 80; i++) {
          let text = '';
          try { text = readdirSync(t.at('follow-out'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(path.join(e.parentPath, e.name), 'utf8')).join('\n'); } catch { /* not there yet */ }
          if (text.split('payment_intents').length > n) return true;
          await sleep(150);
        }
        return false;
      };
      assert.ok(await stored(1));
      appendFileSync(t.at('follow.log'), `${call(minutesAgo(3))}\n`);
      assert.ok(await stored(2));
      assert.equal(it.child.exitCode, null);
      await it.stop();
    });
    check('a missing file, format or service is named, and ends with 2', async (_, t) => {
      t.put('some.log', `${nginx()}\n`);
      const cwd = t.small('ingest-here', { 'a.ts': 'export {};' });
      const [none, format, file, service] = await t.all([['ingest'], ['ingest', '../some.log', '--format', 'apache'], ['ingest', 'nowhere.log', '--format', 'nginx'], ['ingest', '../some.log', '--format', 'nginx']], { cwd });
      assert.match(ends(none, 2).err, /usage: lay ingest <file> --format traefik\|nginx\|caddy\|ndjson\|otlp/);
      assert.match(ends(format, 2).err, /unknown format "apache"/);
      assert.match(ends(file, 2).err, /no such file: .*nowhere\.log/);
      assert.match(ends(service, 2).err, /--service/);
    });
    check('a folder instead of a file is called a folder', async (_, t) => {
      const cwd = t.small('ingest-folder', { 'logs/a.log': 'x' });
      assert.doesNotMatch((await t.lay(['ingest', 'logs', '--format', 'nginx'], { cwd })).err, /no such file/);
    });
    check('after a mistake the reason is the last thing on the screen, not above the whole help of live traffic', async (_, t) => {
      const { err } = await t.lay(['ingest', 'nowhere.log', '--format', 'nginx']);
      assert.ok(err.trim().split('\n').length <= 3, `${err.trim().split('\n').length} lines`);
    });
  });

  group('lay test --live', () => {
    check('passes when the link was seen, and says so', async (_, t) => {
      const { cwd, load } = shop(t, 'seen', { 'lay.ts': LIVE_MAP });
      ends(await load(`${call()}\n`, '--format', 'ndjson'), 0);
      const { out } = ends(await t.lay(['test', '--live', '--window', '24h'], { cwd }), 0);
      assert.match(out, /^ +pass +3: website -> Stripe \(http\)$/m);
      assert.match(out, /1 passed/);
      const report = ends(await t.lay(['test', '--live', '--json', '--all'], { cwd }), 0).json();
      assert.deepEqual([report.passed, report.failed, report.ok], [1, 0, true]);
    });
    check('without traffic it says that it cannot know; --require-observable makes that a failure', async (_, t) => {
      const { cwd } = shop(t, 'unseen', { 'lay.ts': LIVE_MAP });
      const r = ends(await t.lay(['test', '--live'], { cwd }), 0);
      assert.match(r.out, /unobservable/);
      ends(await t.lay(['test', '--live', '--require-observable'], { cwd }), 1);
    });
    check('--since takes a time with a zone', async (_, t) => {
      const { cwd, load } = shop(t, 'since', { 'lay.ts': LIVE_MAP });
      ends(await load(`${call(minutesAgo(30))}\n`, '--format', 'ndjson'), 0);
      const [wide, narrow] = await t.all([['test', '--live', '--since', minutesAgo(60).toISOString()], ['test', '--live', '--since', minutesAgo(10).toISOString()]], { cwd });
      assert.match(ends(wide, 0).out, /1 passed/);
      assert.doesNotMatch(narrow.out, /1 passed/);
    });
    check('a map with a mistake, or with nothing marked live, ends with 1', async (_, t) => {
      t.demo('problem');
      assert.match(ends(await t.lay(['test', '--live', 'problem']), 1).out, /map problems \(these fail the run\)/);
    });
    check('wrong windows and options are named, and end with 2', async (_, t) => {
      t.small('windows', { 'a.ts': 'export {};' });
      const [window, since, both, strict] = await t.all([['--live', '--window', '5x'], ['--live', '--since', 'yesterday'], ['--live', '--window', '1h', '--since', '2026-01-01T00:00:00Z'], ['--strict']].map((args) => ['test', 'windows', ...args]));
      assert.match(ends(window, 2).err, /5x/);
      assert.match(ends(since, 2).err, /--since needs an ISO time with a time zone, got "yesterday"/);
      assert.match(ends(both, 2).err, /use --window or --since, not both/);
      assert.match(ends(strict, 2).err, /--strict is for the test against live traffic/);
    });
    check('--strict and --window without --live say that they belong to --live', async (_, t) => {
      t.demo('no-live');
      for (const r of await t.all([['test', 'no-live', '--strict'], ['test', 'no-live', '--window', '24h']])) assert.match(ends(r, 2).err, /--live/);
    });
    check('the help says which period is used without --window', async (_, t) => {
      const { out } = await t.lay(['help']);
      const part = out.slice(out.indexOf('  lay test --live'), out.indexOf('  lay serve and lay watch show'));
      assert.match(part, /default/i);
    });
  });
}
