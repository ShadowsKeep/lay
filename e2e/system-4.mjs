/** The details of a part and of a link in the panel, and the path above the map. */
import assert from 'node:assert/strict';
import { COMPOSE_FILE, ENV, having, LABEL, link, open, PARCEL, pick, pickLine, ROUTE, SHIPPING, SHIPPO, SHOP, still, STRIPE, SWEEP, wait, WEBHOOK, WEBSITE } from './system.mjs';

export const title = 'Details of a part and of a link';
export const project = { folder: 'examples/system-demo' };

export default function ({ group, check }) {
  group('Details of a part', () => {
    const show = async (p, id, name) => {
      await open(p);
      await pick(p, id);
      await p.see(`.panel .sv-title-name :: ${name}`);
      await still(p);
    };
    const section = (p, name) => p.js((name) => [...document.querySelectorAll('.panel .sv-sec-h')].find((e) => e.innerText.trim().startsWith(name))?.getAttribute('aria-expanded'), name);
    check('says what it is, where it stands in the code, and what it holds or is held by', async (p) => {
      await show(p, WEBHOOK, 'parcel-webhook');
      assert.deepEqual(await p.texts('.panel .sv-crumb'), ['Twenty', 'Shipping']);
      assert.match(await p.text('.panel .sv-where code'), /^apps\/shipping\/src\/logic-functions\/parcel-webhook\.ts:12$/);
      assert.deepEqual(await p.texts('.panel .sv-where .btn'), ['Go to Code', 'Open Its Page']);
    });
    check('a name above it goes to the part that holds it', async (p) => {
      await show(p, WEBHOOK, 'parcel-webhook');
      await p.click('.panel .sv-crumb :: Shipping');
      await p.see('.panel .sv-title-name :: Shipping');
      assert.deepEqual(await having(p, 'sn-sel'), [SHIPPING]);
    });
    check('"Go to Code" shows it on the code map', async (p) => {
      await show(p, WEBHOOK, 'parcel-webhook');
      await p.click('.panel .btn :: Go to Code');
      await p.until(() => /tab=map/.test(location.hash) && /parcel-webhook/.test(decodeURIComponent(location.hash)), { what: 'the code map at the file' });
    });
    check('"Open Its Page" opens the page of a function', async (p) => {
      await show(p, WEBHOOK, 'parcel-webhook');
      await p.click('.panel .btn :: Open Its Page');
      await p.see('h1 :: parcel-webhook');
    });
    check('"Open Its Fields" opens the fields of a record', async (p) => {
      await show(p, PARCEL, 'parcel');
      await p.click('.panel .btn :: Open Its Fields');
      await p.see('h1 :: Fields of parcel');
    });
    check('the sign beside its file opens the editor at the line', async (p, server) => {
      await show(p, WEBHOOK, 'parcel-webhook');
      await p.click('.panel .sv-dh a.sv-ed');
      assert.equal(p.asked.length, 1);
      assert.equal(decodeURIComponent(p.asked[0]), `vscode://file/${server.project.replaceAll('\\', '/').replace(/^\//, '')}/apps/shipping/src/logic-functions/parcel-webhook.ts:12`);
    });
    check('the sign beside a place in the code opens the editor there, and does not unfold the row', async (p) => {
      await show(p, WEBHOOK, 'parcel-webhook');
      await p.click('.panel .sv-ev-row a.sv-ed');
      assert.match(p.asked[0], /parcel-webhook\.ts:8:\d+$/);
      assert.equal(await p.count('.panel .sv-src'), 0);
    });
    check('a click on a place in the code shows the lines around it, with that line marked, and again hides them', async (p) => {
      await show(p, WEBHOOK, 'parcel-webhook');
      await p.click('.panel .sv-ev-row .sv-loc');
      await p.see('.panel pre.sv-src');
      assert.match(await p.text('.panel .sv-src-hl'), /await fetch\('https:\/\/api\.goshippo\.com\/tracks/);
      await p.click('.panel .sv-ev-row .sv-loc');
      await p.gone('.panel .sv-src');
    });
    check('lines of code that cannot be read say so in plain words', async (p) => {
      await p.before(`(() => { const real = window.fetch; window.fetch = (u, o) => (String(u).includes('/api/source') ? Promise.resolve(new Response(JSON.stringify({ error: 'The file is gone.' }), { status: 404, headers: { 'content-type': 'application/json' } })) : real(u, o)); })()`);
      await show(p, WEBHOOK, 'parcel-webhook');
      await p.click('.panel .sv-ev-row .sv-loc');
      await p.see('.panel .sv-src-msg');
      assert.match(await p.text('.panel .sv-src-msg'), /The file is gone\./);
    });
    check('while the lines are read it says so', async (p) => {
      await p.before(`(() => { const real = window.fetch; window.fetch = (u, o) => (String(u).includes('/api/source') ? new Promise(() => {}) : real(u, o)); })()`);
      await show(p, WEBHOOK, 'parcel-webhook');
      await p.click('.panel .sv-ev-row .sv-loc');
      assert.match(await p.text('.panel .sv-src-msg'), /Reading the code/);
    });
    check('Outgoing and Incoming name every link with its kind and count, and fold', async (p) => {
      await show(p, PARCEL, 'parcel');
      assert.deepEqual((await p.texts('.panel .sv-sec-h')).map((t) => t.replace(/\s+/g, ' ')), ['Outgoing 1', 'Incoming 4']);
      assert.deepEqual(await p.texts('.panel .sv-lg-h .sv-lk'), ['triggers', 'defines', 'reads', 'writes']);
      for (const name of ['Outgoing', 'Incoming']) {
        await p.click(`.panel .sv-sec-h :: ${name}`);
        assert.equal(await section(p, name), 'false');
      }
      assert.equal(await p.count('.panel .sv-lr'), 0);
      await p.click('.panel .sv-sec-h :: Incoming');
      assert.equal(await p.count('.panel .sv-lr'), 4);
    });
    check('a part in a link is a way to that part', async (p) => {
      await show(p, PARCEL, 'parcel');
      await p.click('.panel .sv-lr .sv-ref :: nightly-sweep');
      await p.see('.panel .sv-title-name :: nightly-sweep');
      assert.deepEqual(await having(p, 'sn-sel'), [SWEEP]);
    });
    check('the row of a link picks that link, and Back returns to the part', async (p) => {
      await show(p, PARCEL, 'parcel');
      await p.click('.panel .sv-lr-h', { dx: 150 });
      await p.see('.panel .sv-ends');
      assert.equal(await p.count('g.se.se-sel'), 1);
      await p.click('.panel .sv-crumb :: Back');
      await p.see('.panel .sv-title-name :: parcel');
      assert.deepEqual(await having(p, 'sn-sel'), [PARCEL]);
    });
    check('a part that holds others lists the links of what is in it, and what is in it', async (p) => {
      await show(p, SHIPPING, 'Shipping');
      assert.ok((await section(p, 'Through children')) !== undefined);
      await p.click('.panel .sv-sec-h :: Through children');
      assert.equal(await section(p, 'Through children'), 'true');
      assert.ok((await p.count('.panel .sv-lr')) > 3);
      await p.click('.panel .sv-ref :: label-on-parcel', { nth: -1 });
      await p.see('.panel .sv-title-name :: label-on-parcel');
    });
    check('its problems are listed with their place in the code', async (p) => {
      await show(p, SHOP, 'shop');
      assert.match(await p.text('.panel .sv-issue-msg'), /hooks\.slack\.com/);
      await p.click('.panel .sv-issue .sv-ev-row .sv-loc');
      await p.see('.panel pre.sv-src');
      await p.click('.panel .sv-sec-h :: Problems');
      assert.equal(await p.count('.panel .sv-issue'), 0);
    });
    check('a part that is in no file says so', async (p) => {
      await show(p, STRIPE, 'Stripe');
      assert.equal(await p.text('.panel .sv-where'), 'not declared in a file');
      assert.equal(await p.count('.panel .sv-dh a.sv-ed'), 0);
    });
    check('no raw data of the program (braces and quotes) stands in the facts about a part', async (p) => {
      await show(p, SHOP, 'shop');
      assert.deepEqual((await p.texts('.panel .sv-attrs td')).filter((t) => /[{[]"/.test(t)), []);
    });
    check('without a choice it counts the parts and the links of every kind, and both lists fold', async (p) => {
      await open(p);
      await p.click('.panel-tab :: Details').catch(async () => {
        await p.press('Ctrl+J');
        await p.click('.panel-tab :: Details');
      });
      assert.equal(await p.text('.panel .sv-title-name'), 'system-demo');
      assert.match(await p.text('.panel .sv-dh .sv-sub'), /^20 parts, 21 links \(1 worked out\)$/);
      assert.ok((await p.count('.panel .sv-kv')) > 10);
      await p.click('.panel .sv-sec-h :: Parts');
      await p.click('.panel .sv-sec-h :: Links');
      assert.equal(await p.count('.panel .sv-kv'), 0);
    });
    check('a part without connections has a small mark, with words for it when you point at it', async (p) => {
      await open(p);
      const words = await p.js((id) => [...document.querySelectorAll('g.sn')].find((e) => e.dataset.nid === id).querySelector('.sn-marker title')?.textContent, COMPOSE_FILE);
      assert.match(words ?? '', /no connections/);
      assert.equal(await p.js((id) => [...[...document.querySelectorAll('g.sn')].find((e) => e.dataset.nid === id).querySelector('.sn-marker').childNodes].filter((e) => e.nodeType === 3).map((e) => e.data).join(''), COMPOSE_FILE), '!');
    });
    check('the rows that can be clicked can be reached and used with the keyboard', async (p) => {
      await show(p, PARCEL, 'parcel');
      const no = await p.js(() => [...document.querySelectorAll('.panel [role=button]')].filter((e) => e.tabIndex < 0).map((e) => e.className));
      assert.deepEqual([...new Set(no)], []);
    });
  });

  group('Details of a link', () => {
    const show = async (p, key) => {
      await open(p);
      await pickLine(p, key);
      await p.see('.panel .sv-ends');
      await still(p);
    };
    check('both ends are ways to that part', async (p) => {
      await show(p, link('http', WEBSITE, STRIPE));
      await p.click('.panel .sv-ends .sv-ref :: Stripe');
      await p.see('.panel .sv-title-name :: Stripe');
      await still(p);
      await pickLine(p, link('http', WEBSITE, STRIPE));
      await p.see('.panel .sv-ends');
      await p.click('.panel .sv-ends .sv-ref :: website');
      await p.see('.panel .sv-title-name :: website');
    });
    check('a link seen in the code and one that is worked out say so', async (p) => {
      await show(p, link('webhook', SHIPPO, ROUTE));
      assert.deepEqual(await p.texts('.panel .sv-chips .sv-chip'), ['worked out']);
      await p.press('Escape');
      await pickLine(p, link('http', WEBSITE, STRIPE));
      await p.see('.panel .sv-ends .sv-ref :: Stripe');
      assert.ok(!(await p.texts('.panel .sv-chips .sv-chip')).includes('worked out'));
    });
    check('a link of your map that was found says so, and has a tick on the map', async (p) => {
      await show(p, `writes|${WEBHOOK}|${PARCEL}|map`);
      assert.ok((await p.texts('.panel .sv-chips .sv-chip')).some((t) => /in your map, found/.test(t)));
      assert.equal(await p.count('g.se-confirmed .se-mark'), 1);
      assert.equal(await p.count('.panel .sv-ev'), 2);
    });
    check('the same words for the same thing: "Seen in the code" on the map, and in its details', async (p) => {
      await show(p, link('http', WEBSITE, STRIPE));
      assert.match((await p.texts('.panel .sv-chips .sv-chip')).join(' '), /seen in the code/i);
    });
    check('its places in the code fold, open and lead to the editor', async (p) => {
      await show(p, link('uses', WEBSITE, ENV));
      assert.equal(await p.text('.panel .sv-sec-h .sv-count'), '2');
      await p.click('.panel .sv-ev-row .sv-loc');
      await p.see('.panel pre.sv-src');
      await p.click('.panel .sv-sec-h :: Places in the code');
      assert.equal(await p.count('.panel .sv-ev'), 0);
      await p.click('.panel .sv-sec-h :: Places in the code');
      await p.click('.panel .sv-ev-row a.sv-ed', { nth: 1 });
      assert.match(p.asked[0], /website\/src\/checkout\.ts:11:\d+$/);
    });
    check('no raw data of the program (braces and quotes) stands in the facts about a link', async (p) => {
      await show(p, `writes|${WEBHOOK}|${PARCEL}|map`);
      assert.deepEqual((await p.texts('.panel .sv-attrs td')).filter((t) => /[{[]"/.test(t)), []);
    });
    check('Escape leaves the link', async (p) => {
      await show(p, link('http', WEBSITE, STRIPE));
      await p.press('Escape');
      await p.gone('.panel .sv-ends');
      assert.equal(await p.count('g.se.se-sel'), 0);
    });
  });

  group('The panel and the path beside the map', () => {
    check('a panel that was closed by hand stays closed at the next pick, and Ctrl+J brings it', async (p) => {
      await open(p);
      await pick(p, STRIPE);
      await p.see('.panel .sv-title-name :: Stripe');
      await p.press('Ctrl+J');
      await p.gone('.panel');
      await pick(p, SHIPPO);
      await wait(p, 400);
      assert.equal(await p.count('.panel'), 0);
      await p.press('Ctrl+J');
      await p.see('.panel .sv-title-name :: Shippo');
    });
    check('the path has the boxes around the part, and a step picks that box', async (p) => {
      await open(p);
      await pick(p, LABEL);
      assert.deepEqual(await p.texts('.path-step, .path-here'), ['system-demo', 'Twenty', 'Shipping', 'label-on-parcel']);
      await p.click('.path-step :: Shipping');
      await p.until((id) => document.querySelector('g.sn-sel')?.dataset.nid === id, { args: [SHIPPING], what: 'Shipping picked' });
    });
    check('the first step of the path, the project, leaves the part: the whole map is shown with nothing picked', async (p) => {
      await open(p);
      await pick(p, LABEL);
      await p.click('.path-step :: system-demo');
      await p.until(() => !document.querySelector('g.sn-sel'), { what: 'nothing picked' });
    });
    check('a low window (420 px) leaves room for the map or the page beside the panel', async (p) => {
      await open(p);
      await pick(p, LABEL);
      await p.see('.panel .sv-title-name');
      await p.size(1000, 420);
      await wait(p, 300);
      const room = Math.round((await p.box('.pages')).h);
      assert.ok(room >= 70, `${room} px are left`);
    });
    check('in the narrow window (620 px) and the low one (420 px) the details can be read to their end', async (p) => {
      for (const [w, h] of [[620, 700], [1000, 420]]) {
        await p.size(w, h);
        await open(p);
        await p.click('.icon-item[aria-label="System"]').catch(() => {});
        await p.press('Ctrl+J');
        await p.see('.panel');
        assert.deepEqual(await p.cutOff('.panel'), [], `${w}x${h}`);
        const wide = await p.js(() => [...document.querySelectorAll('.panel *')].filter((e) => e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflowX === 'visible' && e.clientWidth).map((e) => e.className).slice(0, 3));
        assert.deepEqual(wide, [], `${w}x${h}`);
        await p.press('Ctrl+J');
      }
    });
  });
}
