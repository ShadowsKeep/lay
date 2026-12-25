/** The System map of a project with many apps: the overview, one app, two apps side by side, one part, and the way back. */
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { choose, drawn, hash, having, line, menu, open, part, pick, still, view, wait } from './system.mjs';

export const title = 'The System map of a project with many apps';

export const LONG = 'Desk for returns and complaints of all the shops in the north and the south';
const APPS = ['Billing', 'Booking', 'Catalog', 'Forms', 'Inventory', 'Loyalty', 'Marketing', 'Orders', 'Payroll', 'Support', LONG];
const OUTSIDE = ['adyen', 'dropbox', 'github', 'mailgun', 'openai', 'slack', 'twilio', 'zoom'];
const RECORDS = ['company', 'person', 'note', 'invoice', 'orderLine', 'refund', 'voucher', 'shift', 'ticket', 'visit', 'payslip', 'coupon'];
const key = (name) => name.toLowerCase().split(' ')[0];
const capital = (s) => s[0].toUpperCase() + s.slice(1);

/** Twelve apps that share records, call each other and the outside, with timers and routes. */
export function manyApps(project) {
  APPS.forEach((name, n) => {
    const app = path.join(project, 'apps', key(name));
    const id = String(n + 10);
    const file = (at, text) => {
      mkdirSync(path.dirname(path.join(app, at)), { recursive: true });
      writeFileSync(path.join(app, at), text);
    };
    file('package.json', JSON.stringify({ name: `shop-${key(name)}`, version: '1.0.0', dependencies: { 'twenty-client-sdk': '2.0.0', 'twenty-sdk': '2.0.0' } }));
    file('src/application-config.ts', `import { defineApplication } from 'twenty-sdk/define';\n\nexport default defineApplication({\n  universalIdentifier: '${id}111111-1111-4111-8111-111111111111',\n  displayName: '${name}',\n});\n`);
    const fn = (called, settings, body) => {
      file(
        `src/logic-functions/${called}.ts`,
        `import { CoreApiClient } from 'twenty-client-sdk/core';\nimport { defineLogicFunction } from 'twenty-sdk/define';\n\nconst handler = async (event: { recordId: string }) => {\n  const client = new CoreApiClient();\n${body.map((l) => `  ${l}\n`).join('')}};\n\nexport default defineLogicFunction({\n  name: '${called}',\n  handler,\n  ${settings},\n});\n`,
      );
    };
    const write = (record, field = 'state') => `await client.mutation({ update${capital(record)}: { __args: { id: event.recordId, data: { ${field}: 'done' } }, id: true } });`;
    const read = (record) => `const ${record} = await client.query({ ${record}: { __args: { id: event.recordId }, id: true, state: true } });`;
    const call = (host) => `await fetch('https://api.${host}.com/v1/things', { method: 'POST' });`;
    const saved = (record) => `databaseEventTriggerSettings: { eventName: '${record}.updated' }`;
    const timer = (pattern) => `cronTriggerSettings: { pattern: '${pattern}' }`;
    const route = (at, method = 'POST') => `httpRouteTriggerSettings: { path: '/${at}', httpMethod: '${method}', isAuthRequired: false }`;
    const k = key(name);
    if (name === 'Billing') {
      RECORDS.forEach((r, i) => fn(`billing-${r.toLowerCase()}`, i % 3 ? saved(r) : timer(`${i} 4 * * *`), [write(RECORDS[(i + 1) % RECORDS.length]), call(OUTSIDE[i % OUTSIDE.length])]));
      for (let i = 0; i < 24; i++) fn(`billing-export-${i + 1}`, timer(`${i} ${i} * * 1`), [read('invoice')]);
      return;
    }
    fn(`${k}-on-save`, saved(RECORDS[n % 4]), [write(RECORDS[(n + 1) % 4]), call(OUTSIDE[n % 3])]);
    fn(`${k}-every-night`, timer(`15 ${n} * * *`), [read(RECORDS[n % RECORDS.length]), read(RECORDS[(n + 1) % RECORDS.length])]);
    fn(`${k}-intake`, route(`${k}/intake`), [write('person', 'email')]);
    fn(`${k}-forward`, route(`${k}/forward`, 'GET'), ["await fetch(`${process.env.TWENTY_URL}/s/orders/intake`, { method: 'POST' });"]);
  });
  appendFileSync(path.join(project, 'docker-compose.yml'), ['mailer', 'search', 'images', 'reports', 'queue', 'proxy'].map((s) => `  ${s}:\n    build: ./${s}\n`).join(''));
}
export const project = { folder: 'examples/system-demo', prepare: manyApps };

const APP = (name) => `twenty:app:shop-${name}`;
const [BILLING, BOOKING, ORDERS] = [APP('billing'), APP('booking'), APP('orders')];
const TIMER = 'twenty:scheduler:cron';
const PLATFORM = 'twenty:system:runtime';
const PERSON = 'twenty:object:person';
const DROPBOX = 'http:external:api.dropbox.com';

/** The names in the path over the map: "system-demo > Overview > Booking". */
const way = async (p) => (await p.texts('.path-step, .path-here')).join(' > ');
/** What is written on a box: ["Booking", "reads 2 · writes 2 record types"]. */
const words = (p, id) => p.js((id) => [...document.querySelectorAll('g.sn')].find((e) => e.dataset.nid === id)?.querySelector('title').textContent.split('\n'), id);
const into = async (p, id) => {
  await p.click(await part(p, id), { times: 2 });
  await still(p);
};
/** Opens the map at a place: "" is the overview. */
const at = async (p, place = '') => open(p, `#tab=system${place ? `&sys=${place}` : ''}`);
const details = async (p) => {
  await p.press('Ctrl+J');
  await p.see('.panel .sv-detail');
};
const fold = (p, title) => p.click(`.panel .sv-sec-h :: ${title}`);

export default function ({ group, check }) {
  group('The overview', () => {
    check('a project with more than 60 parts opens with its overview: the apps, the largest first, and what is around them', async (p) => {
      await at(p);
      assert.equal(await way(p), 'system-demo > Overview');
      const shown = await drawn(p);
      for (const id of [PLATFORM, BILLING, 'focus:more:apps', 'compose:service:images', 'focus:more:services', DROPBOX, 'focus:more:outside']) assert.ok(shown.includes(id), id);
      assert.deepEqual(await p.texts('.sv-cap'), ['platform', 'apps (your own, biggest first)', 'services', 'outside services']);
      assert.deepEqual(await words(p, BILLING), ['Billing', 'reads 0 · writes 12 record types']);
    });
    check('"+ 4 more apps" shows them, and "show fewer" hides them again', async (p) => {
      await at(p);
      const before = await drawn(p);
      await p.click(await part(p, 'focus:more:apps'));
      await still(p);
      assert.ok((await drawn(p)).includes(ORDERS));
      assert.equal((await words(p, 'focus:more:apps'))[0], 'Show fewer');
      await p.click(await part(p, 'focus:more:apps'));
      await still(p);
      assert.deepEqual(await drawn(p), before);
    });
    check('the same for services and for outside services', async (p) => {
      await at(p);
      for (const [more, one] of [['focus:more:services', 'compose:service:website'], ['focus:more:outside', 'http:external:stripe']]) {
        await p.click(await part(p, more));
        await still(p);
        assert.ok((await drawn(p)).includes(one), one);
      }
    });
    check('one click picks an app and shows its details, and stays in the overview', async (p) => {
      await at(p);
      await pick(p, BOOKING);
      await p.see('.panel .sv-title-name :: Booking');
      assert.deepEqual(await having(p, 'sn-sel'), [BOOKING]);
      assert.ok((await drawn(p)).includes(PLATFORM));
    });
    check('a double click goes into the app, and Escape back to the overview', async (p) => {
      await at(p);
      await into(p, BOOKING);
      assert.equal(await way(p), 'system-demo > Overview > Booking');
      assert.ok(!(await drawn(p)).includes(PLATFORM));
      await p.press('Escape');
      await still(p);
      assert.equal(await way(p), 'system-demo > Overview');
      assert.ok((await drawn(p)).includes(PLATFORM));
    });
    check('what the details say about clicking is what clicking does', async (p) => {
      await at(p);
      await details(p);
      const said = await p.text('.panel .sv-hint');
      await p.click(await part(p, BOOKING));
      await still(p);
      await wait(p, 400);
      const went = (await drawn(p)).includes('focus:timers');
      assert.ok(went === /^Click an app/.test(said), `it says "${said}", one click ${went ? 'goes there' : 'only picks the app'}`);
    });
    check('one record type is not "1 record types"', async (p) => {
      await at(p);
      assert.doesNotMatch((await words(p, APP('inventory')))[1], /\b1 record types/);
    });
    check('the wheel moves it up and down, Ctrl and the wheel make it larger', async (p) => {
      await p.size(1200, 600);
      await at(p);
      const a = await view(p);
      await p.wheel({ x: 700, y: 300 }, 200);
      const b = await view(p);
      assert.equal(b.k, a.k);
      assert.ok(Math.abs(b.y - a.y) > 100, JSON.stringify([a, b]));
      await p.wheel({ x: 700, y: 300 }, -200, { keys: 'Ctrl' });
      assert.ok((await view(p)).k > a.k);
    });
    check('everything of a high overview can be reached with the wheel', async (p) => {
      await p.size(1200, 420);
      await at(p);
      const sight = () => p.js((id) => { const r = [...document.querySelectorAll('g.sn')].find((e) => e.dataset.nid === id).getBoundingClientRect(); const room = document.querySelector('.sv-canvas').getBoundingClientRect(); return r.top > room.top && r.bottom < room.bottom - 40; }, 'focus:more:services');
      for (let i = 0; i < 20 && !(await sight()); i++) await p.wheel({ x: 700, y: 250 }, 100);
      await part(p, 'focus:more:services');
    });
    check('the wheel stops at the ends: the map is never moved out of sight', async (p) => {
      await at(p);
      for (let i = 0; i < 10; i++) await p.wheel({ x: 700, y: 250 }, 400);
      const left = await p.js(() => { const room = document.querySelector('.sv-canvas').getBoundingClientRect(); return [...document.querySelectorAll('g.sn')].filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > room.top && r.top < room.bottom; }).length; });
      assert.ok(left > 0, 'the window is empty: every box was moved out of it');
    });
    check('the names are large enough to read, also in a small window', async (p) => {
      await p.size(900, 600);
      await at(p);
      const high = await p.js(() => Math.min(...[...document.querySelectorAll('g.sn text.sn-name, g.sn .sn-title, g.sn text')].filter((e) => e.textContent.length > 2).map((e) => e.getBoundingClientRect().height)));
      assert.ok(high >= 9, `${high} dots high`);
    });
    check('"Show Every Part" shows them all, and "Show Overview" goes back', async (p) => {
      await at(p);
      await p.click('.tab-actions [aria-label="Show Every Part"]');
      await still(p);
      assert.ok((await drawn(p)).includes(TIMER));
      assert.equal(await way(p), 'system-demo > System map');
      await p.click('.tab-actions [aria-label="Show Overview"]');
      await still(p);
      assert.equal(await way(p), 'system-demo > Overview');
    });
    check('every part of 150 fits in the window, and each one is there or folded in its box', async (p) => {
      await at(p);
      await p.click('.tab-actions [aria-label="Show Every Part"]');
      await p.press('Ctrl+K Ctrl+J');
      await p.until(() => document.querySelectorAll('g.sn').length > 140, { ms: 20000, what: 'all parts are drawn' });
      await p.press('f');
      await still(p);
      const out = await p.js(() => { const room = document.querySelector('.sv-canvas').getBoundingClientRect(); return [...document.querySelectorAll('g.sn')].filter((e) => { const r = e.getBoundingClientRect(); return r.left < room.left - 1 || r.right > room.right + 1; }).length; });
      assert.equal(out, 0);
    });
    check('the settings say which of the two opens first', async (p) => {
      await p.before(`localStorage.setItem('lay.settings', JSON.stringify({ 'systemMap.startView': 'whole' }))`);
      await at(p);
      assert.equal(await way(p), 'system-demo > System map');
    });
    check('"Shown on the Map" says that its choices are for the whole map, with the way there', async (p) => {
      await at(p);
      await p.click('.side-bar button :: Shown on the Map');
      assert.equal(await p.count('.check-row'), 0);
      await p.click('.side-bar button :: Show Every Part');
      await p.see('.check-row');
    });
    check('Find marks what is on the overview, and Enter picks it', async (p) => {
      await at(p);
      await p.press('Ctrl+F');
      await p.type('billing');
      assert.equal(await p.text('.find-count'), '? of 1');
      await p.press('Enter');
      await still(p);
      assert.deepEqual(await having(p, 'sn-sel'), [BILLING]);
    });
    check('Find also finds an app that is behind "+ 4 more apps", or says where to look', async (p) => {
      await at(p);
      await p.press('Ctrl+F');
      await p.type('payroll');
      assert.notEqual(await p.text('.find-count'), 'No results');
    });
    check('Find with nothing found says so and stays where it is', async (p) => {
      await at(p);
      await p.press('Ctrl+F');
      await p.type('zebra');
      assert.equal(await p.text('.find-count'), 'No results');
      await p.press('Enter');
      assert.equal(await way(p), 'system-demo > Overview');
    });
    check('a click in the tree goes to the app, and its row stays marked', async (p) => {
      await at(p);
      await p.click('.tree-row :: Payroll');
      await still(p);
      assert.match(await way(p), /Payroll$/);
      assert.ok(await p.js(() => [...document.querySelectorAll('.tree-row')].find((e) => /^Payroll/.test(e.innerText)).matches('.on, .at')));
    });
    check('the key has the signs that the lines have', async (p) => {
      await at(p, BOOKING);
      const dashed = (id) => p.js((id) => getComputedStyle(document.querySelector(id)).strokeDasharray !== 'none', id);
      assert.equal(await dashed(`g.se[data-ekey^="triggers|twenty:app"] .se-line`), true);
      const sample = await p.js(() => [...document.querySelectorAll('.sv-legend > span')].filter((e) => /Saving starts it/.test(e.innerText)).map((e) => getComputedStyle(e.querySelector('i')).borderTopStyle));
      assert.deepEqual(sample, ['dashed']);
    });
    check('nothing is cut off and every button has a name', async (p) => {
      await at(p);
      await details(p);
      assert.deepEqual(await p.nameless(), []);
      assert.deepEqual(await p.cutOff('.panel'), []);
    });
    check('a very long name has its end cut with dots and is whole in the tip', async (p) => {
      await at(p);
      assert.equal((await words(p, APP('desk')))[0], LONG);
      const over = await p.js((id) => { const g = [...document.querySelectorAll('g.sn')].find((e) => e.dataset.nid === id); const box = g.querySelector('.sn-box').getBoundingClientRect(); return [...g.querySelectorAll('text')].filter((t) => t.getBoundingClientRect().right > box.right).length; }, APP('desk'));
      assert.equal(over, 0);
    });
  });

  group('Right click in the overview', () => {
    const right = async (p, place) => {
      await p.click(place, { button: 'right' });
      await p.see('.menu-list');
      return menu(p);
    };
    check('on an app', async (p) => {
      await at(p);
      assert.deepEqual(await right(p, await part(p, BOOKING)), ['Open', 'Show Details', '-', 'Show on the Code Map', 'Open in Editor', '-', 'Copy Name', 'Copy Relative Path']);
      await choose(p, 'Open');
      await still(p);
      assert.equal(await way(p), 'system-demo > Overview > Booking');
    });
    check('on "+ 4 more apps", which is no part: the menu of the map', async (p) => {
      await at(p);
      const rows = await right(p, await part(p, 'focus:more:apps')).catch(() => []);
      assert.ok(rows.includes('Fit to Window'), `the menu has: ${rows.join(', ') || 'nothing'}`);
    });
    check('beside the boxes: "Show Every Part", and "Expand All" is off', async (p) => {
      await at(p);
      assert.deepEqual(await right(p, { x: 420, y: 700 }), ['Fit to Window', 'Find', '-', 'Show Every Part', 'Expand All off', 'Collapse All off', '-', 'Reload']);
    });
    check('on a line between two apps: "Open Both Side by Side"', async (p) => {
      await at(p, BOOKING);
      const rows = await right(p, await line(p, `triggers|${BOOKING}|${BILLING}`));
      assert.deepEqual(rows, ['Open Both Side by Side', 'Show Details']);
      await choose(p, 'Open Both Side by Side');
      await still(p);
      assert.match(await way(p), /Booking ↔ Billing|Billing ↔ Booking/);
    });
  });

  group('One app', () => {
    check('it shows what starts it, the apps, the records and the outside services', async (p) => {
      await at(p, BOOKING);
      assert.deepEqual(await words(p, 'focus:timers'), ['Timers', '1 function on a schedule']);
      assert.deepEqual(await words(p, 'focus:changes'), ['Record changes', '1 function · person']);
      assert.deepEqual(await words(p, BOOKING), ['Booking', '4 functions · 2 routes']);
      assert.deepEqual(await words(p, PERSON), ['person', 'reads + writes · 10 other apps too']);
      assert.equal((await p.texts('.sv-cap')).length, 4);
    });
    check('a click on "Timers" and on "Record changes" lists the functions, and one of them opens', async (p) => {
      await at(p, BILLING);
      for (const [box, name] of [['focus:timers', 'Timers'], ['focus:changes', 'Record changes']]) {
        await p.click(await part(p, box));
        await p.see(`.panel .sv-title-name :: ${name}`);
        assert.ok((await p.count('.panel .sv-ref')) > 5);
      }
      await p.click('.panel .sv-ref');
      await still(p);
      assert.match(await way(p), /Billing > billing-/);
    });
    check('one function is not "1 functions"', async (p) => {
      await at(p, BOOKING);
      await p.click(await part(p, 'focus:timers'));
      await p.see('.panel .sv-title-name :: Timers');
      assert.equal(await p.text('.panel .sv-sub'), '1 function');
    });
    check('"+ 6 more connected apps", records and outside services open and close', async (p) => {
      for (const more of ['focus:more:connected', 'focus:more:records', 'focus:more:outside']) {
        await at(p);
        await at(p, BILLING);
        const n = (await drawn(p)).length;
        await p.click(await part(p, more));
        await still(p);
        assert.ok((await drawn(p)).length > n, more);
        assert.equal((await words(p, more))[0], 'Show fewer');
        await p.reload();
      }
    });
    check('a double click on a connected app does what the words over them say: "double-click to compare"', async (p) => {
      await at(p, BOOKING);
      assert.ok((await p.texts('.sv-cap')).includes('connected apps · double-click to compare'));
      await into(p, ORDERS);
      assert.match(await way(p), /↔/);
    });
    check('a double click on a connected app shows the two side by side', async (p) => {
      await at(p, BOOKING);
      await into(p, ORDERS);
      assert.equal(await way(p), 'system-demo > Overview > Booking > Booking ↔ Orders');
    });
    check('a double click on a record opens its fields', async (p) => {
      await at(p, BOOKING);
      await into(p, PERSON).catch(() => {});
      await p.see('h1 :: Fields of person');
    });
    check('a double click on an outside service shows who calls it', async (p) => {
      await at(p, BOOKING);
      await into(p, DROPBOX);
      assert.equal((await words(p, DROPBOX))[1], 'outside service');
      assert.equal((await drawn(p)).filter((id) => /^(twenty:app|out:|.*:app:)/.test(id)).length, 5);
    });
    check('details: the apps it connects to, all of them after "show all", and one opens both side by side', async (p) => {
      await at(p, BOOKING);
      await details(p);
      const rows = () => p.count('.panel .sv-row');
      const n = await rows();
      await p.click('.panel .sv-more :: Show all 10');
      assert.ok((await rows()) > n);
      await p.click('.panel .sv-ref :: Payroll');
      await still(p);
      assert.match(await way(p), /↔ Payroll/);
    });
    check('details: the number beside a record opens the places in the code', async (p) => {
      await at(p, BOOKING);
      await details(p);
      await p.click('.panel .sv-site-n');
      assert.equal(await p.attr('.panel .sv-site-n', 'aria-expanded'), 'true');
      assert.equal(await p.count('.panel .sv-sites .sv-ev'), 2);
      await p.click('.panel .sv-site-n');
      assert.equal(await p.count('.panel .sv-sites .sv-ev'), 0);
    });
    check('details: "compare with" has every other app and service and opens both', async (p) => {
      await at(p, BOOKING);
      await details(p);
      const names = await p.js(() => [...document.querySelectorAll('.panel .sv-compare option')].map((e) => e.textContent));
      assert.equal(names.length, 1 + 11 + 7);
      assert.ok(!names.includes('Booking'));
      await p.js(() => { const s = document.querySelector('.panel .sv-compare select'); s.value = [...s.options].find((o) => o.textContent === 'Payroll').value; s.dispatchEvent(new Event('change', { bubbles: true })); });
      await still(p);
      assert.match(await way(p), /Booking ↔ Payroll/);
    });
    check('details: timers, saved records, routes and functions open, and each leads to its part', async (p) => {
      await at(p, BOOKING);
      await details(p);
      for (const [title, name] of [['Runs on a timer', 'booking-every-night'], ['Runs when a record is saved', 'booking-on-save'], ['Routes', 'GET /s/booking/forward'], ['Functions', 'booking-forward']]) {
        await fold(p, title);
        await p.see(`.panel .sv-ref :: ${name}`);
        await fold(p, title);
      }
      await fold(p, 'Functions');
      await p.click('.panel .sv-ref :: booking-forward');
      await still(p);
      assert.match(await way(p), /booking-forward$/);
    });
    check('details: the problems of the app, and every link with its code', async (p) => {
      await at(p, BILLING);
      await details(p);
      await fold(p, 'Every link, with its code');
      await p.see('.panel .sv-detail .sv-detail');
      assert.deepEqual(await p.nameless(), []);
    });
    check('details: a small label stays on one line', async (p) => {
      await at(p, BOOKING);
      await details(p);
      assert.ok((await p.box('.panel .sv-compare > span')).h < 24);
    });
  });

  group('Two apps side by side', () => {
    const pair = (a, b) => `pair|${a}|${b}`;
    check('the calls, the records and the numbers, on the map and in the details', async (p) => {
      await at(p, pair(BOOKING, ORDERS));
      await details(p);
      assert.deepEqual(await words(p, 'twenty:endpoint:shop-orders/POST /s/orders/intake'), ['POST /s/orders/intake', 'Booking calls Orders']);
      assert.equal(await p.text('.panel .sv-hint'), '1 direct call · 1 record whose saving starts the other · 1 shared record');
      for (const title of ['Direct calls', 'Orders saves, Booking runs', 'Records both use', 'Outside services both call']) await p.see(`.panel .sv-sec-h :: ${title}`);
    });
    check('a name in the details goes to that app', async (p) => {
      await at(p, pair(BOOKING, ORDERS));
      await details(p);
      await p.click('.panel .sv-ends .sv-ref :: Orders');
      await still(p);
      assert.match(await way(p), /Orders$/);
      assert.ok((await drawn(p)).includes('focus:timers'));
    });
    check('two with nothing between them say so', async (p) => {
      await at(p, pair('compose:service:images', BOOKING));
      await details(p);
      assert.deepEqual(await words(p, 'focus:note'), ['no connection found', 'no call, trigger or shared record']);
      await p.see('.panel .sv-none :: No call, trigger or shared record between these two was found in the code.');
    });
    check('an app beside itself, or one that is gone, does not end in an empty page', async (p) => {
      await at(p, pair(BOOKING, 'twenty:app:shop-gone'));
      assert.ok((await drawn(p)).length > 0);
    });
  });

  group('One part, and the way back', () => {
    const FN = 'twenty:function:shop-booking/booking-on-save';
    check('a function: what starts it and what it does', async (p) => {
      await at(p, FN);
      const shown = await drawn(p);
      assert.ok(shown.some((id) => id.includes(FN)) && shown.length > 2, shown.join('\n'));
      assert.match(await way(p), /Overview > .*booking-on-save$/);
    });
    check('a record: which apps read and write it, with "+ more" for a long list', async (p) => {
      await at(p, PERSON);
      const shown = await drawn(p);
      assert.ok(shown.some((id) => id.startsWith('focus:more:')), shown.join('\n'));
    });
    check('a double click on the function in the middle opens its page', async (p) => {
      await at(p, FN);
      await p.click(await part(p, FN), { times: 2 });
      await p.see('h1 :: booking-on-save');
    });
    check('each step of the path goes there', async (p) => {
      await at(p);
      await into(p, BOOKING);
      await into(p, ORDERS);
      await p.click('.path-step :: Booking');
      await still(p);
      assert.equal(await way(p), 'system-demo > Overview > Booking');
      await p.click('.path-step :: Overview');
      await still(p);
      assert.equal(await way(p), 'system-demo > Overview');
    });
    check('Escape goes back one step at a time, and stops at the overview', async (p) => {
      await at(p);
      await into(p, BOOKING);
      await into(p, ORDERS);
      const seen = [];
      for (let i = 0; i < 3; i++) {
        await p.press('Escape');
        await still(p);
        seen.push(await way(p));
      }
      assert.deepEqual(seen, ['system-demo > Overview > Booking', 'system-demo > Overview', 'system-demo > Overview']);
    });
    check('Back and Forward of the window go to the same places', async (p) => {
      await at(p);
      await into(p, BOOKING);
      await into(p, ORDERS);
      await p.press('Alt+ArrowLeft');
      await still(p);
      assert.match(await way(p), /Overview > Booking$/);
      await p.press('Alt+ArrowRight');
      await still(p);
      assert.match(await way(p), /Booking ↔ Orders$/);
    });
    check('after a reload it stands at the same place', async (p) => {
      await at(p);
      await into(p, BOOKING);
      await into(p, ORDERS);
      const before = await hash(p);
      await p.reload();
      await still(p);
      assert.equal(await hash(p), before);
      assert.match(await way(p), /Booking ↔ Orders$/);
    });
    check('a long way still has its first step and its last five', async (p) => {
      await at(p);
      await into(p, BOOKING);
      for (const id of ['billing', 'catalog', 'forms', 'loyalty', 'support']) await at(p, APP(id));
      const steps = (await way(p)).split(' > ');
      assert.equal(steps[1], 'Overview');
      assert.equal(steps.at(-1), 'Support');
      assert.equal(await p.js(() => { const bar = document.querySelector('.path-here').parentElement; return bar.scrollWidth > bar.clientWidth + 1; }), false);
    });
    check('"Fit to Window" and f at a place that is higher than the window show all of it', async (p) => {
      await p.size(1200, 500);
      await at(p, BILLING);
      await p.press('f');
      await still(p);
      const out = await p.js(() => { const room = document.querySelector('.sv-canvas').getBoundingClientRect(); return [...document.querySelectorAll('g.sn')].filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > room.bottom + 1 || r.top < room.top - 1; }).length; });
      assert.equal(out, 0, `${out} boxes are below the window after "Fit to Window"`);
    });
  });
}
