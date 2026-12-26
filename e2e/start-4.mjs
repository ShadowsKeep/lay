/** Live traffic: the calls in the panel, on the map and in the details, and the live tests. start-6.mjs has what is said when little, much or nothing comes in. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { serve } from './lib/start.mjs';
import { LABEL, PARCEL, SWEEP, WEBHOOK, WEBSITE, hash, heading, line, link, open, part, pick, pickLine, still, wait } from './system.mjs';

export const title = 'Live traffic';

const MAP = `import { defineMap } from 'lay-map';

export default defineMap({
  name: 'shop',
  links: [
    { from: 'website', to: 'Stripe', live: { within: '1h', minCount: 1 } },
    { from: 'parcel-webhook', to: 'parcels', kind: 'writes', live: true },
    { from: 'nightly-sweep', to: 'hooks.slack.com', kind: 'http', live: true },
  ],
});
`;
export const project = { folder: 'examples/system-demo', prepare: (at) => writeFileSync(path.join(at, 'lay.ts'), MAP) };

export const PAY = link('http', WEBSITE, 'http:external:stripe');
const ago = (seconds, now = Date.now()) => new Date(now - seconds * 1000).toISOString();

/** Sends what a collector of lay sends: `events` of one program, and that it is there. */
export async function send(server, service, events, { collector = 'node', sees = ['http-out', 'http-in', 'function-run'], sentAt = ago(0), every = 60_000 } = {}) {
  const source = { collector, service, runtime: 'server' };
  const res = await fetch(`${server.url}api/live/ingest`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ v: 1, sentAt, batchId: Math.random().toString(16).slice(2), reporter: { ...source, sees, completeness: 'exact', intervalMs: every, startedAt: ago(7200) }, events: events.map((e) => ({ source, ...e })) }),
  });
  const said = await res.json();
  assert.equal(said.accepted, events.length, JSON.stringify(said));
}
export const call = (seconds, host, at, status, durationMs, method = 'POST') => ({ ts: ago(seconds), kind: 'http-out', method, scheme: 'https', host, path: at, status, durationMs });

/** The traffic that most lines look at: ten calls of two programs. */
const sent = new WeakMap();
export const traffic = (server) => {
  const now = Date.now();
  const run = (seconds, kind, more) => ({ ts: ago(seconds, now), kind, ...more });
  const out = (seconds, host, at, status, durationMs, method = 'POST') => run(seconds, 'http-out', { method, scheme: 'https', host, path: at, status, durationMs });
  if (!sent.has(server))
    sent.set(
      server,
      send(server, 'website', [
        out(2400, 'api.stripe.com', '/v1/payment_intents', 200, 180),
        out(60, 'api.stripe.com', '/v1/payment_intents', 200, 120),
        out(50, 'api.stripe.com', '/v1/payment_intents', 500, 90),
        out(40, 'api.weather.example', '/today', 200, 35, 'GET'),
      ]).then(() =>
        send(server, 'shop-shipping', [
          run(45, 'http-in', { method: 'POST', path: '/s/shippo/webhook', status: 200, durationMs: 12, attrs: { caller: 'shippo' } }),
          run(44, 'http-in', { method: 'GET', path: '/s/nothing/here', status: 200, durationMs: 3 }),
          run(43, 'function-run', { durationMs: 40, attrs: { function: 'parcel-webhook', trigger: 'route' } }),
          run(42, 'data-write', { attrs: { object: 'parcel', app: 'shop-shipping' } }),
          run(41, 'function-run', { ok: false, error: 'TimeoutError', durationMs: 2500, attrs: { function: 'label-on-parcel', trigger: 'db-event', object: 'parcel' } }),
          run(39, 'function-run', { attrs: { function: 'send-letter' } }),
        ]),
      ),
    );
  return sent.get(server);
};
/** The map with the panel at Live Calls. */
export async function live(p, server) {
  await traffic(server);
  await open(p);
  await p.press('Ctrl+J');
  await p.click('.panel-tab :: Live Calls');
  await p.see('.live-status :: Live');
  await p.until(() => /call/.test(document.querySelector('.live-toolbar').innerText), { what: 'the count of the calls' });
  // the map is drawn anew for what only the traffic knows
  await p.until(() => [...document.querySelectorAll('g.sn')].some((g) => g.dataset.nid.startsWith('live:')), { what: 'the part that only the traffic knows' });
  await still(p);
}
export const list = (p) => p.js(() => [...document.querySelectorAll('.live-row')].map((r) => [...r.children].map((c) => c.innerText.trim())));
const whats = async (p) => (await list(p)).map((r) => r[3]);
/** A button of a row of choices by the start of its text: "Unmatched 2". */
export const choice = async (p, text) => {
  await p.click(await p.until((text) => {
    const b = [...document.querySelectorAll('.live-seg-b')].find((e) => e.innerText.trim().startsWith(text));
    const r = b?.getBoundingClientRect();
    return r && { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, { args: [text], what: `the choice ${text}` }));
};
/** How well text can be read on what is behind it: 1 is not at all, 21 is black on white. */
const contrast = (p, front, back) =>
  p.js((front, back) => {
    const light = (css) => {
      const [r, g, b] = css.match(/[\d.]+/g).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [a, b] = [light(getComputedStyle(document.querySelector(front)).fill), light(getComputedStyle(document.querySelector(back)).fill)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  }, front, back);
/** Another answer than the real one for an address of the live traffic. */
export const instead = (p, address, status, body) =>
  p.before(`{ const real = window.fetch; window.fetch = (url, init) => String(url?.url ?? url).includes(${JSON.stringify(address)}) ? Promise.resolve(new Response(${JSON.stringify(JSON.stringify(body))}, { status: ${status}, headers: { 'content-type': 'application/json' } })) : real(url, init); }`);

export default function ({ group, check }) {
  group('The list of calls', () => {
    check('one row for each call, the newest first: when, what, by whom, how it ended and how long it took', async (p, server) => {
      await live(p, server);
      const rows = await list(p);
      assert.equal(rows.length, 10);
      assert.match(rows[0][0], /^\d\d:\d\d:\d\d$/);
      assert.deepEqual(rows.map((r) => r.slice(1)), [
        ['shop-shipping', 'run', 'send-letter', '', ''],
        ['website', 'out', 'GET api.weather.example/today', '200', '35ms'],
        ['shop-shipping', 'run', 'label-on-parcel (db-event)', 'TimeoutError', '2.5s'],
        ['shop-shipping', 'write', 'parcel by shop-shipping', '', ''],
        ['shop-shipping', 'run', 'parcel-webhook (route)', '', '40ms'],
        ['shop-shipping', 'in', 'GET /s/nothing/here', '200', '3ms'],
        ['shop-shipping', 'in', 'POST /s/shippo/webhook', '200', '12ms'],
        ['website', 'out', 'POST api.stripe.com/v1/payment_intents', '500', '90ms'],
        ['website', 'out', 'POST api.stripe.com/v1/payment_intents', '200', '120ms'],
        ['website', 'out', 'POST api.stripe.com/v1/payment_intents', '200', '180ms'],
      ]);
      assert.deepEqual(await p.cutOff('.panel'), []);
      assert.deepEqual(await p.nameless(), []);
    });
    check('a call that failed has another colour, and the hover says all of a call', async (p, server) => {
      await live(p, server);
      const colour = (nth) => p.js((nth) => getComputedStyle(document.querySelectorAll('.live-c-status')[nth]).color, nth);
      assert.notEqual(await colour(1), await colour(2));
      const said = await p.js(() => document.querySelectorAll('.live-row')[2].title);
      assert.match(said, /shop-shipping via node\nfunction-run label-on-parcel \(db-event\)\nTimeoutError$/);
    });
    check('a click on a call shows it in the map or in the details, as every other row of a list does something', async (p, server) => {
      await live(p, server);
      const before = await p.js(() => document.querySelectorAll('.sn-sel, .se-sel').length + location.hash);
      await p.click('.live-row', { nth: 7 });
      await p.until((before) => document.querySelectorAll('.sn-sel, .se-sel').length + location.hash !== before, { args: [before], what: 'the call on the map or in the details' });
    });
    check('the arrow keys go through the calls, and a call without a place says why', async (p, server) => {
      await live(p, server);
      await p.js(() => document.querySelector('.live-scroll').focus());
      await p.press('ArrowDown');
      await p.until(() => /^Not on the map: .*no function with this name/.test(document.querySelector('.live-why').innerText), { what: 'why it has no place' });
      assert.equal(await p.count('.live-row[aria-selected=true]'), 1);
      await p.press('End');
      await p.until(() => /stripe/.test(decodeURIComponent(location.hash)), { what: 'the last call on the map' });
      assert.equal(await p.js(() => document.querySelector('.live-why').textContent.trim()), '');
      assert.match(await p.text('.live-row.on'), /payment_intents/);
      assert.deepEqual(await p.nameless(), []);
    });
    check('the filter looks at the program, the address, the status and the error, and says when nothing is left', async (p, server) => {
      await live(p, server);
      for (const [text, left] of [['website', 4], ['STRIPE', 3], ['timeout', 1], ['500', 1], ['http-in', 2]]) {
        await p.fill('.live-filter input', text);
        await p.until((n) => document.querySelectorAll('.live-row').length === n, { args: [left], what: `${left} rows for "${text}"` });
      }
      await p.fill('.live-filter input', 'zebra');
      await p.see('.live-empty :: Nothing matches the filter.');
      await p.fill('.live-filter input', '');
      await p.until(() => document.querySelectorAll('.live-row').length === 10);
    });
    check('Escape empties the filter, as in the other fields that filter a list', async (p, server) => {
      await live(p, server);
      await p.click('.live-filter input');
      await p.type('stripe');
      await p.press('Escape');
      assert.equal(await p.attr('.live-filter input', '.value'), '');
    });
    check('"unmatched" shows what could not be placed on the map, with why and how long ago', async (p, server) => {
      await live(p, server);
      await choice(p, 'Unmatched');
      const rows = await p.texts('.live-unmatched');
      assert.equal(rows.length, 2);
      assert.match(rows.join('\n'), /1× http-in GET \/s\/nothing\/here\s+shop-shipping: no endpoint declares this route · (\d+[sm] ago)/);
      assert.equal(await p.count('.live-filter'), 0);
    });
    check('"unmatched" names the function that lay does not know', async (p, server) => {
      await live(p, server);
      await choice(p, 'Unmatched');
      const row = (await p.texts('.live-unmatched')).find((t) => t.includes('no function with this name'));
      assert.match(row, /send-letter/);
    });
    check('the choices that are on are said to be on: the time, the list, traffic or tests', async (p, server) => {
      await live(p, server);
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.live-seg-b.live-on')].filter((b) => b.getAttribute('aria-pressed') !== 'true').map((b) => b.innerText)), []);
    });
    check('the time window goes for the counts and for the list', async (p, server) => {
      await live(p, server);
      await p.see(':: 10 calls, 2 unmatched');
      await choice(p, '15m');
      await p.see(':: 9 calls, 2 unmatched');
      assert.equal((await list(p)).length, 9, 'a call of 40 minutes ago is still in the list');
    });
    check('the map stays as it is while the traffic of another time window is on its way', async (p, server) => {
      await p.before(`{ const real = window.fetch; window.fetch = (url, init) => String(url?.url ?? url).includes('api/live') ? new Promise((done) => setTimeout(done, 400)).then(() => real(url, init)) : real(url, init); }`);
      await live(p, server);
      await p.js(() => {
        window.__fewest = Infinity;
        const look = () => { window.__fewest = Math.min(window.__fewest, document.querySelectorAll('g.sn').length); window.__looking = requestAnimationFrame(look); };
        look();
      });
      const before = await p.count('g.sn');
      await choice(p, '24h');
      await p.until((n) => window.__fewest < n || document.querySelector('.live-row'), { args: [before] });
      await wait(p, 900);
      await still(p);
      assert.equal(await p.count('g.sn'), before);
      assert.equal(await p.js('window.__fewest'), before, 'parts went away and came back');
    });
    check('the time window is kept, also after a reload', async (p, server) => {
      await live(p, server);
      await choice(p, '24h');
      await p.reload();
      await still(p);
      await p.click('.panel-tab :: Live Calls');
      await p.see('.live-seg-b.live-on :: 24h');
    });
    check('after a reload the panel is still at Live Calls', async (p, server) => {
      await live(p, server);
      await p.reload();
      await still(p);
      assert.equal(await p.text('.panel-tab.on'), 'Live Calls');
    });
    check('new calls come by themselves; what somebody scrolled to stays in sight', async (p, server) => {
      await live(p, server);
      await p.js(() => (document.querySelector('.live-scroll').scrollTop = 120));
      const top = () => p.js(() => { const at = document.querySelector('.live-scroll').getBoundingClientRect().top; return [...document.querySelectorAll('.live-row')].find((r) => r.getBoundingClientRect().bottom > at + 4).innerText; });
      const was = await top();
      const before = await p.js(() => document.querySelector('.live-spacer').offsetHeight);
      await send(server, 'website', [call(1, 'api.weather.example', '/tomorrow', 200, 20, 'GET')]);
      await p.until((h) => document.querySelector('.live-spacer').offsetHeight > h, { args: [before], what: 'one more row' });
      assert.equal(await top(), was);
      await p.js(() => (document.querySelector('.live-scroll').scrollTop = 0));
      assert.match((await p.until(() => document.querySelector('.live-row')?.innerText)) ?? '', /tomorrow/);
    });
    check('Pause holds the picture and says of when it is; Resume brings what came meanwhile', async (p, server) => {
      await live(p, server);
      await p.click('.live-toolbar button[title="Keep what is shown as it is"]');
      await p.see('.live-status :: Paused');
      await p.see(':: /^As of \\d/').catch(async () => assert.match(await p.text('.live-toolbar'), /As of \d\d:\d\d:\d\d/));
      const was = await list(p);
      await send(server, 'website', [call(1, 'api.weather.example', '/next-week', 200, 20, 'GET')]);
      await wait(p, 1200);
      assert.deepEqual(await list(p), was);
      await p.click('.live-toolbar button[title="Show new calls again"]');
      await p.until(() => /next-week/.test(document.querySelector('.live-row')?.innerText ?? ''), { what: 'the call that came while it was paused' });
    });
    check('who sends is counted, and named on hover with when it was last heard', async (p, server) => {
      await live(p, server);
      const at = await p.js(() => { const e = [...document.querySelectorAll('.live-toolbar .live-dim')].find((e) => /program/.test(e.innerText)); return [e.innerText, e.title]; });
      assert.equal(at[0], '2 programs');
      assert.match(at[1], /^(shop-shipping|website) \(node, exact\) .+\n(shop-shipping|website) \(node, exact\) /);
    });
    check('off and on again: the box, the text and the map', async (p, server) => {
      await live(p, server);
      assert.ok((await p.count('.live-badge')) > 0);
      await p.click('.live-switch input');
      await p.see('.panel-note :: Live traffic is off. Turn it on');
      await p.until(() => !document.querySelector('.live-badge, .live-edge'));
      assert.equal(await p.count('.sv-legend :: Live traffic'), 0);
      await p.click('.panel-note button :: Turn it on');
      await p.see('.live-row');
      await p.see('.live-badge');
    });
    check('it can all be used in a narrow and in a low window', async (p, server) => {
      await live(p, server);
      await p.size(620, 900);
      assert.deepEqual(await p.cutOff('.panel'), []);
      const reach = () => p.js(() => { const panel = document.querySelector('.panel').getBoundingClientRect(); return [...document.querySelectorAll('.live-toolbar button, .live-head button, .live-filter')].filter((b) => { const r = b.getBoundingClientRect(); return r.right > panel.right + 1 || r.bottom > panel.bottom + 1; }).map((b) => b.innerText); });
      assert.deepEqual(await reach(), []);
      await p.size(1400, 420);
      assert.deepEqual(await reach(), []);
      assert.ok((await p.js(() => document.querySelector('.live-scroll').clientHeight)) >= 60);
      await p.js(() => (document.querySelector('.live-scroll').scrollTop = 1e6));
      assert.ok((await whats(p)).at(-1).includes('payment_intents'));
    });
    check('in a low window the map keeps room beside it', async (p, server) => {
      await live(p, server);
      await p.size(1400, 420);
      await wait(p, 200);
      assert.ok((await p.js(() => document.querySelector('.sv-svg').getBoundingClientRect().height)) > 60, `${await p.js(() => document.querySelector('.sv-svg').getBoundingClientRect().height)} px`);
    });
  });

  group('Live tests', () => {
    check('what is marked live in lay.ts, each with how it went, why, and where it is written', async (p, server) => {
      await live(p, server);
      await choice(p, 'Tests');
      await p.see('.live-result-fail :: Failing');
      const rows = await p.texts('.live-assert');
      assert.equal(rows.length, 3);
      assert.match(rows[0], /nightly-sweep -> hooks\.slack\.com \(http\)\s+Unknown node "hooks\.slack\.com"[^\n]+\s+lay\.ts:8/);
      assert.match(rows[1], /website -> Stripe\s+3 calls, last [^\n]+\s+lay\.ts:6, 3 seen, 1 failed/);
      assert.match(rows[2], /parcel-webhook -> parcel \(writes\)\s+saw 1 call that could belong to another link; not proof of this link\s+lay\.ts:7/);
      assert.match(await p.text('.live-tests .live-head'), /✓ 1\s+✗ 0\s+– 1\s+○ 0\s+Last 1h/);
      assert.deepEqual(await p.cutOff('.panel'), []);
    });
    check('says when it was last seen as a time of this computer, as everywhere else', async (p, server) => {
      await live(p, server);
      await choice(p, 'Tests');
      const said = await p.js(() => document.querySelectorAll('.live-assert-msg')[1].innerText);
      assert.doesNotMatch(said, /\d{4}-\d\d-\d\dT/, said);
    });
    check('a result leads to its line on the map, with the mouse and with Enter', async (p, server) => {
      await live(p, server);
      await choice(p, 'Tests');
      await p.click('.live-assert.live-clickable');
      await p.until(() => /reaches|stripe/.test(decodeURIComponent(location.hash)), { what: 'the link in the address' });
      await p.press('Escape');
      await p.js(() => document.querySelectorAll('.live-assert.live-clickable')[1].focus());
      await p.press('Enter');
      await p.until(() => /parcel-webhook/.test(decodeURIComponent(location.hash)), { what: 'the other link in the address' });
    });
    check('a result leads to the map from another page too', async (p, server) => {
      await live(p, server);
      await choice(p, 'Tests');
      await p.press('2');
      await p.click('.live-assert.live-clickable');
      await still(p);
      assert.match(await hash(p), /reaches|stripe/);
    });
    check('"problems only" leaves what needs a look', async (p, server) => {
      await live(p, server);
      await choice(p, 'Tests');
      await p.click('.live-tests .live-switch input');
      const left = await p.texts('.live-assert-label');
      assert.deepEqual(left, ['nightly-sweep -> hooks.slack.com (http)', 'parcel-webhook -> parcel (writes)']);
    });
    check('"problems only" says so when there are none', async (p, server) => {
      const fine = { type: 'link', file: 'lay.ts', line: 6, label: 'website -> Stripe', status: 'pass', message: '3 calls' };
      await instead(p, '/api/live/test', 200, { version: 1, generatedAt: ago(0), window: { from: ago(3600), to: ago(0), label: '1h' }, files: [{ file: 'lay.ts', assertions: [fine], passed: 1, failed: 0, unobservable: 0, skipped: 0 }], passed: 1, failed: 0, unobservable: 0, skipped: 0, ok: true, problems: [] });
      await live(p, server);
      await choice(p, 'Tests');
      await p.see('.live-result-pass :: No failures');
      await p.click('.live-tests .live-switch input');
      assert.equal(await p.count('.live-assert'), 0);
      assert.ok((await p.count('.live-tests .live-empty')) > 0, 'there is nothing but an empty list');
    });
    check('a failed live test is counted on the button that leads to it', async (p, server) => {
      const bad = { type: 'flow', file: 'lay.ts', line: 6, label: 'checkout', status: 'fail', message: 'never seen, although it could have been', observed: 0 };
      await instead(p, '/api/live/test', 200, { version: 1, generatedAt: ago(0), window: { from: ago(3600), to: ago(0), label: '1h' }, files: [{ file: 'lay.ts', assertions: [bad], passed: 0, failed: 1, unobservable: 0, skipped: 0 }], passed: 0, failed: 1, unobservable: 0, skipped: 0, ok: false, problems: [] });
      await live(p, server);
      await p.until(() => [...document.querySelectorAll('.live-seg-b')].some((b) => /Tests\s*✗ 1/.test(b.innerText)), { what: 'the count of failed tests' });
      await choice(p, 'Tests');
      assert.match(await p.text('.live-assert'), /✗\s+flow\s*checkout/);
    });
  });

  group('On the map and in the details', () => {
    check('a line that was used, one that failed, one only seen in traffic and one that cannot be seen look different', async (p, server) => {
      await live(p, server);
      const look = (key) => p.js((key) => { const g = [...document.querySelectorAll('g.se')].find((e) => e.dataset.ekey === key); const c = getComputedStyle(g.querySelector('.se-line')); return { state: /live-edge-([a-z-]+)/.exec(g.className.baseVal)?.[1], look: [c.stroke, c.strokeWidth, c.strokeDasharray].join(' ') }; }, key);
      const all = [await look(link('triggers', PARCEL, LABEL)), await look(link('webhook', 'twenty:endpoint:shop-shipping/POST /s/shippo/webhook', WEBHOOK)), await look(link('http', WEBSITE, 'live:external:api.weather.example')), await look(link('reads', SWEEP, PARCEL))];
      assert.deepEqual(all.map((a) => a.state), ['error', 'observed', 'live-only', 'unknown']);
      assert.equal(new Set(all.map((a) => a.look)).size, 4);
      await p.see('.sv-legend span :: Live traffic');
    });
    check('the key of the map shows "Live traffic" with another line than "Seen in the code"', async (p, server) => {
      await live(p, server);
      const looks = await p.js(() => [...document.querySelectorAll('.sv-legend span')].filter((s) => /Live traffic|Seen in the code/.test(s.innerText)).map((s) => { const c = getComputedStyle(s.querySelector('i')); return [c.borderTopWidth, c.borderTopStyle, c.borderTopColor].join(' '); }));
      assert.equal(looks.length, 2);
      assert.notEqual(looks[0], looks[1]);
    });
    check('a function that ran has how often on its box, with the errors; the hover says it in words', async (p, server) => {
      await live(p, server);
      const badge = await p.until(() => { const b = document.querySelector('.live-badge-error'); return b && [b.querySelector('text').textContent.trim(), b.querySelector('title').textContent]; });
      assert.equal(badge[0], '1/h ✗1');
      assert.match(badge[1], /^1 run in 1h\n.*1 err/);
    });
    check('what is on such a box can be read, dark and light, and stays inside its pill', async (p, server) => {
      await live(p, server);
      await p.see('.live-badge-error');
      for (const scheme of ['dark', 'light']) {
        await p.scheme(scheme);
        await wait(p, 150);
        const ratio = await contrast(p, '.live-badge-error text', '.live-badge-error rect');
        assert.ok(ratio >= 4.5, `${scheme}: ${ratio.toFixed(1)}`);
      }
      const [text, pill] = await p.js(() => ['text', 'rect'].map((s) => document.querySelector(`.live-badge-error ${s}`).getBBox().height));
      assert.ok(text <= pill + 1, `the text is ${text.toFixed(1)} high, the pill ${pill}`);
    });
    check('the details of a line that was used: calls, errors, how fast, by whom, and the statuses', async (p, server) => {
      await live(p, server);
      await open(p, `#tab=system&sys=${encodeURIComponent(PAY)}`).catch(() => {});
      if (!(await p.count('.live-stats'))) {
        await p.goto('#tab=system');
        await still(p);
        await pickLine(p, PAY);
      }
      await p.click('.panel-tab :: Details').catch(() => {});
      await p.see('.live-detail');
      const said = await p.text('.live-detail');
      for (const has of ['Live traffic, last 1h', 'observed', 'website', 'Stripe']) assert.ok(said.includes(has), `${has}\n${said}`);
      const rows = await p.js(() => Object.fromEntries([...document.querySelectorAll('.live-stats tr')].map((r) => [r.children[0].innerText, r.children[1].innerText])));
      assert.match(rows.Calls, /^3 \(3\/h\)$/);
      assert.equal(rows.Errors, '1 (33.3%)');
      assert.equal(rows.Slowest, '180ms');
      assert.equal(rows['Seen by'], 'node');
      assert.equal(rows['Reported by'], 'website');
      assert.deepEqual(await p.texts('.live-hist-k'), ['200', '500']);
      assert.deepEqual(await p.cutOff('.panel'), []);
    });
    check('a line that only the traffic knows says that no code explains it, and its ends can be gone to', async (p, server) => {
      await live(p, server);
      await pickLine(p, link('http', WEBSITE, 'live:external:api.weather.example'));
      await p.click('.panel-tab :: Details').catch(() => {});
      await p.see('.live-note :: This happened, and no code lay scanned explains it.');
      assert.ok((await p.count('.live-samples .live-row')) > 0);
      await p.click('.live-ref :: website');
      await p.see('.panel .sv-title-name :: website');
    });
    check('a part that only the traffic knows says so too', async (p, server) => {
      await live(p, server);
      p.expects('404');
      await pick(p, 'live:external:api.weather.example');
      await p.click('.panel-tab :: Details');
      await p.see('.live-note :: Seen in traffic only: lay did not find this in the code.');
      assert.equal(await heading(p), 'api.weather.example');
      assert.doesNotMatch(await p.text('.live-detail'), /No calls or runs seen here/, 'it was called once');
    });
    check('a call that was seen in the traffic is not called "worked out"', async (p, server) => {
      await live(p, server);
      p.expects('404');
      await pick(p, 'live:external:api.weather.example');
      await p.click('.panel-tab :: Details');
      await p.see('.live-note');
      assert.doesNotMatch(await p.text('.panel'), /worked out/);
    });
    check('nothing goes wrong behind the scenes when such a part is picked', async (p, server) => {
      await live(p, server);
      await pick(p, 'live:external:api.weather.example');
      await p.click('.panel-tab :: Details');
      await p.see('.live-note');
      await wait(p, 300);
    });
    check('the details of a function: runs, errors, and what could be seen of it', async (p, server) => {
      await live(p, server);
      await pick(p, LABEL);
      await p.click('.panel-tab :: Details').catch(() => {});
      await p.see('.live-detail');
      const rows = await p.js(() => Object.fromEntries([...document.querySelectorAll('.live-detail .live-stats tr')].map((r) => [r.children[0].innerText, r.children[1].innerText])));
      assert.match(rows.Calls ?? rows.Runs, /^1/);
      assert.equal(rows.Errors, '1 (100.0%)');
      assert.match(rows.Runs, /observable/);
    });
    check('a line that nothing went over: "silent" only when it would have been seen, else "not observable" with why', async (p, server) => {
      await live(p, server);
      await choice(p, '15m');
      await p.see(':: 2 programs');
      await p.until(() => document.querySelectorAll('.live-badge').length > 2, { what: 'the map with its traffic again' });
      await still(p);
      await pickLine(p, link('reads', SWEEP, PARCEL));
      await p.click('.panel-tab :: Details').catch(() => {});
      await p.see('.live-chip :: not observable');
      assert.match(await p.text('.live-detail'), /Coverage: not observable: /);
    });
    check('a program that is watched and does nothing makes its lines silent', async (p) => {
      const own = await serve(project);
      try {
        // twenty minutes of looking, told in pieces of five
        for (const minutes of [15, 10, 5, 0]) await send(own, 'website', [], { collector: 'otlp', sees: ['http-out'], sentAt: ago(minutes * 60), every: 300_000 });
        await p.goto(`${own.url}#tab=system`);
        await still(p);
        await p.press('Ctrl+J');
        await p.click('.panel-tab :: Live Calls');
        await choice(p, '15m');
        await p.until((key) => [...document.querySelectorAll('g.se')].find((e) => e.dataset.ekey === key)?.classList.contains('live-edge-silent'), { args: [PAY], what: 'the line to be silent' });
        await p.see(':: 1 program');
        await pickLine(p, PAY);
        await p.click('.panel-tab :: Details').catch(() => {});
        await p.see('.live-chip :: silent');
        assert.match(await p.text('.live-detail'), /Coverage: fully observable/);
      } finally {
        p.serverStops();
        await own.stop();
      }
    });
  });
}
