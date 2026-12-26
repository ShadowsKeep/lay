/** The pages about the parts: Functions and routes, one function, Fields, Timers, Your map and Packs. */
import assert from 'node:assert/strict';
import { answer, hash, listen, PARCEL, said, TASK, wait, WEBHOOK } from './system.mjs';

export const title = 'The pages about the parts';
export const project = { folder: 'examples/system-demo' };

const at = async (p, tab, what) => {
  await p.goto(`#tab=${tab}`);
  await p.see(what);
};
/** The page of a part that is not there. It says so in a ".waiting", so it never looks ready. */
const gone = async (p, tab) => {
  await p.goto(`#tab=${tab}`, { ready: '' });
  await p.see('.waiting :: This is no longer in the scan.');
};
const tabs = (p) => p.texts('.tab-strip [role=tab]');
const shown = (p) => p.text('.tab-strip [role=tab][aria-selected=true]');
const page = (p) => p.text('.pages .sv-page');
/** Boxes of the drawing on a function's page. */
const boxes = (p) => p.js(() => [...document.querySelectorAll('.rp-diagram g.sn')].map((e) => e.querySelector('title').textContent.replace(/\n/g, ' / ')));
const box = async (p, id) => {
  await p.see('.rp-diagram g.sn');
  await p.click(
    await p.js((id) => {
      const e = [...document.querySelectorAll('.rp-diagram g.sn')].find((g) => g.dataset.nid === id);
      if (!e) throw new Error(`no box ${id}`);
      e.scrollIntoView({ block: 'center', inline: 'center' });
      const r = e.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, id),
  );
};
/** Things that are wider than the page they are on, and no bar to move them. */
const tooWide = (p, root = '.pages .sv-page') =>
  p.js((root) => {
    const page = document.querySelector(root);
    const room = page.getBoundingClientRect();
    if (page.scrollWidth > page.clientWidth + 1 && !/auto|scroll/.test(getComputedStyle(page).overflowX)) return ['the page'];
    const moves = (e) => e && e !== page.parentElement && (/auto|scroll/.test(getComputedStyle(e).overflowX) || moves(e.parentElement));
    return [...page.querySelectorAll('*')].filter((e) => !e.closest('svg') && e.getBoundingClientRect().width && e.getBoundingClientRect().right > room.right + 1 && !moves(e)).map((e) => `${e.className}: ${e.innerText?.slice(0, 40)}`);
  }, root);
const FN = 'function&sys=twenty:function:shop-shipping/';

export default function ({ group, check }) {
  group('Functions and routes', () => {
    const list = (p) => at(p, 'function', '.rp-search');
    check('all of them, with their app and what starts them, and the field is ready to type in', async (p) => {
      await list(p);
      assert.deepEqual((await p.texts('.rp-pick')).map((t) => t.replace(/\n/g, ' | ')), ['label-on-parcel | Shipping | parcel.created', 'nightly-sweep | Shipping | every day at 03:00 (0 3 * * *)', 'parcel-webhook | Shipping | a call to POST /s/shippo/webhook', 'POST /s/shippo/webhook | Shipping | called by Shippo']);
      assert.equal(await p.js(() => document.activeElement?.className), 'rp-search');
    });
    for (const [what, text, one] of [['a function', 'nightly', 'nightly-sweep'], ['a route', '/s/shippo', 'POST /s/shippo/webhook'], ['an app', 'Shipping', 'label-on-parcel'], ['a record', 'task', 'nightly-sweep'], ['a field', 'trackingNumber', 'parcel-webhook']])
      check(`the search finds by ${what}`, async (p) => {
        await list(p);
        await p.type(text);
        assert.ok((await p.texts('.rp-pick .rp-name')).includes(one));
      });
    check('nothing found says so with the words that were typed, Escape brings all back', async (p) => {
      await list(p);
      await p.type('zebra');
      await p.see('.sv-page .sv-dim :: No function, route, app, object or field matches "zebra".');
      await p.press('Enter');
      assert.deepEqual(await tabs(p), ['Functions and routes']);
      await p.press('Escape');
      assert.equal(await p.count('.rp-pick'), 4);
      assert.equal(await p.attr('.rp-search', '.value'), '');
    });
    check('Enter opens the first one', async (p) => {
      await list(p);
      await p.type('sweep');
      await p.press('Enter');
      await p.see('h1 :: nightly-sweep');
    });
    check('a click opens one in a tab of its own, and the list keeps its tab', async (p) => {
      await list(p);
      await p.click('.rp-pick :: parcel-webhook');
      await p.see('.rp-diagram g.sn');
      assert.deepEqual(await tabs(p), ['Functions and routes', 'parcel-webhook']);
    });
    check('the arrow keys go through the list from the field, as in every list of VS Code', async (p) => {
      await list(p);
      await p.press('ArrowDown');
      assert.equal(await p.js(() => !!document.activeElement?.closest('.rp-results') || !!document.querySelector('.rp-pick.on, .rp-pick[aria-selected=true]')), true);
    });
    check('what was typed is still there after another tab was looked at', async (p) => {
      await list(p);
      await p.type('sweep');
      await p.press('Enter');
      await p.see('h1 :: nightly-sweep');
      await p.click('.tab-strip [role=tab] :: Functions and routes');
      assert.equal(await p.attr('.rp-search', '.value'), 'sweep');
    });
    check('a project without functions says so', async (p) => {
      await answer(p, `(m) => ({ ...m, nodes: m.nodes.filter((n) => n.kind !== 'function' && n.kind !== 'endpoint') })`);
      await list(p);
      assert.match(await page(p), /No functions or routes found in this scan\./);
    });
    check('more than fifty: it shows fifty, says so, and finds the others', async (p) => {
      await answer(p, `(m) => { const one = m.nodes.find((n) => n.name === 'nightly-sweep'); for (let i = 1; i <= 70; i++) m.nodes.push({ ...one, id: 'demo:' + i, name: 'demo-function-' + i }); return m; }`);
      await list(p);
      await p.see('.sv-page .sv-dim :: Showing 50 of 73. Type to narrow.');
      await p.type('demo-function-70');
      assert.equal((await p.text('.rp-pick')).split('\n')[0], 'demo-function-70');
    });
    check('a very long name does not push the others away, also at 620 px', async (p) => {
      await answer(p, `(m) => { m.nodes.find((n) => n.name === 'nightly-sweep').name = 'nightly-sweep-of-all-the-parcels-that-were-never-picked-up-by-anybody-in-the-last-year'; return m; }`);
      await list(p);
      for (const w of [1400, 620]) {
        await p.size(w, 700);
        assert.deepEqual(await tooWide(p), [], `at ${w} px`);
        const over = await p.js(() => [...document.querySelectorAll('.rp-pick')].filter((row) => [...row.children].some((e, i, all) => all[i + 1] && e.getBoundingClientRect().right > all[i + 1].getBoundingClientRect().left + 1 && e.getBoundingClientRect().bottom > all[i + 1].getBoundingClientRect().top + 4)).length);
        assert.equal(over, 0, `names over each other at ${w} px`);
      }
    });
  });

  group('The page of a function', () => {
    const fn = async (p, name) => {
      await at(p, FN + name, '.rp-diagram g.sn');
      await wait(p, 150);
    };
    check('its name, app and place in the code, which opens in the editor', async (p) => {
      await fn(p, 'parcel-webhook');
      assert.equal(await p.text('.pages h1'), 'parcel-webhook');
      assert.match(await p.text('.rp-meta'), /app: Shipping\s+apps\/shipping\/src\/logic-functions\/parcel-webhook\.ts:12/);
      await p.click('.rp-meta a.sv-ed');
      assert.match(p.asked[0] ?? '', /^vscode:\/\/file\/.*parcel-webhook\.ts:12$/);
    });
    check('the drawing: what starts it, what it reads, changes and sends, and who feels it', async (p) => {
      await fn(p, 'parcel-webhook');
      assert.deepEqual(await boxes(p), ['POST /s/shippo/webhook / calls it', 'no record reads / none in the scanned code', 'parcel-webhook / function · Shipping', 'parcel / trackingNumber', 'Shippo / outside service · POST', 'label-on-parcel / saving wakes · calls Shippo', 'no one else / no other function or route', 'parcel / changed by label-on-parcel']);
      assert.deepEqual(await p.texts('.sv-cap'), ['started by', 'it reads', 'it changes', 'it sends to', 'saving it wakes', 'who else uses it', 'what those change']);
    });
    check('a drawing that is wider than the page can be moved sideways to its end', async (p) => {
      await p.size(620, 700);
      await fn(p, 'parcel-webhook');
      const end = await p.js(() => {
        const wrap = [...document.querySelectorAll('.rp-diagram, .rp-diagram *')].find((e) => e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(e).overflowX));
        wrap.scrollLeft = 99999;
        return Math.max(...[...document.querySelectorAll('.rp-diagram g.sn')].map((e) => e.getBoundingClientRect().right)) <= wrap.getBoundingClientRect().right + 1;
      });
      assert.ok(end);
    });
    check('a click on a record shows its fields, comments and code lines', async (p) => {
      await fn(p, 'parcel-webhook');
      await box(p, `change:${PARCEL}`);
      await p.see('.rp-picked');
      const said = await p.text('.rp-picked');
      assert.match(said, /fields of parcel/);
      assert.match(said, /\.trackingNumber/);
      assert.match(said, /parcel-webhook\.ts:7/);
      await p.click('.rp-picked a.sv-ed');
      assert.match(p.asked[0] ?? '', /parcel-webhook\.ts:7$/);
    });
    check('"close" and Escape close it, and a second Escape goes back to the list', async (p) => {
      await at(p, 'function', '.rp-search');
      await p.click('.rp-pick :: parcel-webhook');
      await box(p, `change:${PARCEL}`);
      await p.click('.rp-close');
      await p.gone('.rp-picked');
      await box(p, `change:${PARCEL}`);
      await p.see('.rp-picked');
      await p.press('Escape');
      await p.gone('.rp-picked');
      await p.press('Escape');
      await p.until(() => /Functions and routes/.test(document.querySelector('.tab-strip [aria-selected=true]')?.textContent), { what: 'the list' });
    });
    check('"fields of parcel" opens the fields of the record', async (p) => {
      await fn(p, 'parcel-webhook');
      await box(p, `change:${PARCEL}`);
      await p.click('.rp-picked .rp-obj');
      await p.see('h1 :: Fields of parcel');
    });
    check('a click on an outside service shows the code line of the call', async (p) => {
      await fn(p, 'parcel-webhook');
      await box(p, 'send:http:external:shippo');
      assert.match(await p.text('.rp-picked'), /Shippo[\s\S]*parcel-webhook\.ts:8/);
    });
    check('a click on the function itself shows where it is declared', async (p) => {
      await fn(p, 'parcel-webhook');
      await box(p, WEBHOOK);
      assert.match(await p.text('.rp-picked'), /parcel-webhook\.ts:\d+/);
    });
    check('a click on a route or another function opens its page', async (p) => {
      await fn(p, 'parcel-webhook');
      await box(p, 'start:twenty:endpoint:shop-shipping/POST /s/shippo/webhook');
      await p.see('h1 :: POST /s/shippo/webhook');
      await fn(p, 'parcel-webhook');
      await box(p, 'off:twenty:function:shop-shipping/label-on-parcel');
      await p.see('h1 :: label-on-parcel');
    });
    check('a click on a record that the next function changes says who changes it', async (p) => {
      await fn(p, 'parcel-webhook');
      await box(p, `after:${PARCEL}`);
      assert.match(await p.text('.rp-picked'), /changed by: label-on-parcel/);
    });
    check('a click on a box that says "nothing" does nothing', async (p) => {
      await fn(p, 'parcel-webhook');
      await box(p, 'note:reads');
      assert.equal(await p.count('.rp-picked'), 0);
      assert.equal(await shown(p), 'parcel-webhook');
    });
    check('what it reads: the fields and who sets them', async (p) => {
      await fn(p, 'nightly-sweep');
      const id = await p.js(() => [...document.querySelectorAll('.rp-diagram g.sn')].map((e) => e.dataset.nid).find((id) => id.startsWith('read:')));
      await box(p, id);
      assert.match(await p.text('.rp-picked'), /fields of parcel[\s\S]*(set|written) by/);
    });
    check('"Show as a list" has the same facts in words, and its names open', async (p) => {
      await fn(p, 'parcel-webhook');
      await p.click('.rp-list summary');
      assert.deepEqual(await p.texts('.rp-list h3'), ['What it changes, and who feels it', 'What it sets off', 'What it sends out', 'What it relies on, and where that comes from']);
      assert.match(await p.text('.rp-list'), /a call to POST \/s\/shippo\/webhook/);
      await p.click('.rp-list .rp-fn :: label-on-parcel');
      await p.see('h1 :: label-on-parcel');
    });
    check('a route: a web request starts it, and what it calls', async (p) => {
      await at(p, 'function&sys=twenty:endpoint:shop-shipping/POST /s/shippo/webhook', '.rp-diagram g.sn');
      assert.equal(await p.text('.pages h1'), 'POST /s/shippo/webhook');
      assert.ok((await boxes(p)).some((b) => /^Shippo/.test(b)), (await boxes(p)).join('\n'));
    });
    check('"back" goes to where it was opened from, "all functions" to the list', async (p) => {
      await at(p, 'timers', '.sv-table');
      await p.click('.sv-table .sv-ref :: nightly-sweep');
      await p.see('h1 :: nightly-sweep');
      await p.click('.rp-back :: Back');
      await p.until(() => /Timers/.test(document.querySelector('.tab-strip [aria-selected=true]')?.textContent), { what: 'Timers' });
      await fn(p, 'parcel-webhook');
      await p.click('.rp-back :: All functions');
      await p.see('.rp-search');
    });
    check('no "back" when there is nothing to go back to', async (p) => {
      await fn(p, 'parcel-webhook');
      assert.deepEqual(await p.texts('.rp-back'), ['All functions']);
    });
    check('the key under the drawing has the signs that the lines have', async (p) => {
      await fn(p, 'parcel-webhook');
      const sample = await p.js(() => [...document.querySelectorAll('.rp-diagram .sv-legend > span')].filter((e) => /Saving starts it/.test(e.innerText)).map((e) => getComputedStyle(e.querySelector('i')).borderTopStyle));
      assert.deepEqual(sample, ['dashed']);
    });
    check('a function that is gone says so, with a way on, and the last tab closed goes to Welcome', async (p) => {
      await gone(p, `${FN}gone`);
      await p.click('.pages button :: Close the tab');
      await p.see('h1 :: lay');
      assert.deepEqual(await tabs(p), ['Welcome']);
    });
    check('the path and the tree name the same function', async (p) => {
      await fn(p, 'parcel-webhook');
      assert.equal((await p.texts('.path-step, .path-here')).join(' > '), 'system-demo > Twenty > Shipping > parcel-webhook');
      assert.equal(await p.text('.tree-row.on'), 'parcel-webhook');
    });
    check('Ctrl+F does not leave a find box that finds nothing here', async (p) => {
      await fn(p, 'parcel-webhook');
      await p.press('Ctrl+F');
      await wait(p, 200);
      assert.equal(await p.count('.find-box'), 0);
    });
  });

  group('Fields', () => {
    const fields = (p, id = PARCEL) => at(p, `fields&sys=${id}`, 'h1 :: Fields of');
    check('who writes, reads and selects each field, and the names open', async (p) => {
      await at(p, `fields&sys=${PARCEL}`, '.sv-table');
      assert.deepEqual(await p.texts('.sv-table th'), ['Field', 'Written by', 'Read by', 'Selected on by', 'Wakes when updated']);
      assert.deepEqual((await p.texts('.sv-table tbody tr')).map((t) => t.replace(/\s+/g, ' ')), ['id - nightly-sweep - -', 'labelled label-on-parcel - - -', 'trackingNumber parcel-webhook - - -']);
      await p.click('.sv-table .rp-fn :: nightly-sweep');
      await p.see('h1 :: nightly-sweep');
    });
    check('a record without named fields says so in a sentence', async (p) => {
      await answer(p, `(m) => { for (const n of m.nodes) delete n.uses, delete n.detail; for (const l of m.links) delete l.uses, delete l.fields, delete l.detail; for (const l of m.links) if (l.attrs) l.attrs = {}; return m; }`);
      await at(p, `fields&sys=${TASK}`, '.pages h1 :: Fields of task');
      assert.match(await page(p), /Fields of task[\s\S]*No field of this object is named in the scanned code\./);
      assert.equal(await p.count('.sv-table'), 0);
    });
    check('a record that is gone says so', async (p) => {
      await gone(p, 'fields&sys=twenty:object:gone');
    });
    check('"back" goes back to where it came from', async (p) => {
      await at(p, `${FN}parcel-webhook`, '.rp-diagram g.sn');
      await box(p, `change:${PARCEL}`);
      await p.click('.rp-picked .rp-obj');
      await p.see('h1 :: Fields of parcel');
      await p.click('.rp-back :: Back');
      await p.see('h1 :: parcel-webhook');
    });
    check('at 620 px the table can be read or moved sideways', async (p) => {
      await p.size(620, 700);
      await at(p, `fields&sys=${PARCEL}`, '.sv-table');
      assert.deepEqual(await tooWide(p), []);
    });
  });

  group('Timers', () => {
    check('when, which function, its app, what it reads and writes', async (p) => {
      await at(p, 'timers', '.sv-table');
      assert.deepEqual((await p.texts('.sv-table tbody td')).map((t) => t.replace(/\s+/g, ' ')), ['every day at 03:00 0 3 * * *', 'nightly-sweep', 'Shipping', 'parcel', 'task']);
      assert.match(await page(p), /1 schedule\./);
    });
    check('its app, and what it reads and writes, are links too', async (p) => {
      await at(p, 'timers', '.sv-table');
      await p.click('.sv-table .sv-ref :: parcel');
      await p.see('h1 :: Fields of parcel');
      await at(p, 'timers', '.sv-table');
      await p.click('.sv-table .sv-ref :: Shipping');
      await p.until(() => /tab=system/.test(location.hash), { what: 'the map' });
    });
    check('a project without timers says so', async (p) => {
      await answer(p, `(m) => ({ ...m, links: m.links.filter((l) => !/cron/.test(l.from)), nodes: m.nodes.filter((n) => n.kind !== 'scheduler') })`);
      await at(p, 'timers', 'h1 :: Timers');
      assert.match(await page(p), /No scheduled functions found in this scan\./);
    });
    check('a pattern that is no time is shown as it was written', async (p) => {
      await answer(p, `(m) => { const s = JSON.stringify(m).replaceAll('0 3 * * *', 'whenever it rains'); return JSON.parse(s); }`);
      await at(p, 'timers', '.sv-table');
      assert.match(await p.text('.sv-table tbody td'), /^whenever it rains$/);
    });
    check('at 620 px the table can be read or moved sideways', async (p) => {
      await p.size(620, 700);
      await at(p, 'timers', '.sv-table');
      assert.deepEqual(await tooWide(p), []);
    });
  });

  group('Your map', () => {
    const map = (p) => at(p, 'checks', '.sv-verdict');
    check('what was found and what was not, each with its line, which opens in the editor', async (p) => {
      await map(p);
      assert.match(await page(p), /nightly-sweep -> hooks\.slack\.com[\s\S]*parcel-webhook -> parcels/);
      await p.click('.sv-check a.sv-ed');
      assert.match(p.asked[0] ?? '', /lay\.ts:9$/);
    });
    check('a row that was found shows its line on the map', async (p) => {
      await map(p);
      await p.click('.sv-check-pass .sv-check-h.sv-clickable');
      await p.until(() => /tab=system/.test(location.hash), { what: 'the map' });
      await p.see('g.se-sel');
    });
    check('the parts without connections open and fold, and one of them shows on the map', async (p) => {
      await map(p);
      const n = await p.count('.sv-check');
      await p.click('.sv-checks .sv-more');
      assert.equal(await p.count('.sv-check'), n + 1);
      await p.click('.sv-checks .sv-more');
      assert.equal(await p.count('.sv-check'), n);
      await p.click('.sv-checks .sv-more');
      await p.click('.sv-check-h.sv-clickable', { nth: 1 });
      await p.until(() => /tab=system/.test(location.hash), { what: 'the map' });
    });
    check('"copy" copies the report as text and says "copied", and later "copy" again', async (p) => {
      await map(p);
      await listen(p, '.sv-checks .btn');
      await p.click('.sv-checks .btn');
      await said(p, 'Copied');
      assert.match(await p.copied(), /hooks\.slack\.com/);
      await p.until(() => document.querySelector('.sv-checks .btn').innerText.trim() === 'Copy', { what: '"copy" again' });
    });
    check('the rows can be used with the keyboard', async (p) => {
      await map(p);
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.sv-check-h.sv-clickable')].filter((e) => e.tabIndex < 0).map((e) => e.innerText.trim())), []);
    });
    check('it counts in plain words: "1 part", not "1 isolated node(s)" or "2 assertion(s)"', async (p) => {
      await map(p);
      assert.doesNotMatch(await page(p), /\(s\)/);
    });
    check('a project without a lay.ts says what one is for, not "user map : 0 connection(s)"', async (p) => {
      await answer(p, `(m) => ({ ...m, issues: m.issues.filter((i) => i.pack !== 'map'), nodes: m.nodes.filter((n) => !n.id.startsWith('map:')).map((n) => ({ ...n, attrs: { ...n.attrs, map: undefined } })), links: m.links.filter((l) => l.pack !== 'map').map((l) => ({ ...l, attrs: { ...l.attrs, status: undefined, intended: undefined } })), packs: m.packs.map((k) => (k.name === 'map' ? { ...k, applied: false, nodes: 0, links: 0, issues: 0 } : k)) })`);
      await map(p);
      assert.match(await p.text('.sv-checks .sv-sub'), /lay\.ts/);
      assert.doesNotMatch(await p.text('.sv-checks .sv-sub'), /user map ?:/);
    });
  });

  group('Packs', () => {
    const packs = (p, one = '') => at(p, `packs${one}`, '.sv-pack');
    check('every pack: those in use first, with what was found', async (p) => {
      await packs(p);
      assert.deepEqual(await p.texts('.sv-pack-h b'), ['compose', 'env', 'http', 'map', 'twenty', 'astro', 'expo-router', 'next']);
      assert.equal(await p.count('.sv-pack-off'), 3);
      assert.match(await p.text('.sv-pack'), /Docker Compose projects[\s\S]*5 parts, 6 links/);
    });
    check('one thing is not "1 parts", "1 links" or "1 problems"', async (p) => {
      await packs(p);
      assert.doesNotMatch(await page(p), /\b1 (parts|links|problems)\b|\(s\)/);
    });
    check('a click in the side bar opens the page of that pack, a double click keeps its tab', async (p) => {
      await packs(p);
      await p.click('.pack-row', { nth: 1 });
      await p.see('h1 :: env');
      assert.equal(await p.count('.sv-pack'), 1);
      assert.equal(await p.attr('.pack-row.on', 'aria-current'), 'page');
      assert.match(await hash(p), /tab=packs&pack=env/);
      await p.dblclick('.pack-row', { nth: 1 });
      assert.equal(await p.js(() => getComputedStyle(document.querySelector('.tab-strip [aria-selected=true] *')).fontStyle), 'normal');
    });
    check('the groups fold, also while something is typed in the search', async (p) => {
      await packs(p);
      await p.click('.side-pane-h :: In use');
      assert.equal(await p.count('.pack-row'), 3);
      await p.click('.side-pane-h :: In use');
      assert.equal(await p.count('.pack-row'), 8);
      await p.click('[aria-label="Search packs"]');
      await p.type('a');
      const n = await p.count('.pack-row');
      await p.click('.side-pane-h :: In use');
      assert.ok((await p.count('.pack-row')) < n, 'the click has no answer');
    });
    check('a pack that is gone says so', async (p) => {
      await at(p, 'packs&pack=gone', '.pages p :: This pack is no longer in the scan.');
    });
    check('a pack that failed is first, with its error whole and readable', async (p) => {
      await answer(p, `(m) => { const k = m.packs.find((k) => k.name === 'http'); k.applied = false; k.error = 'Error: the demo pack stopped\\n    at read (packs/http.js:12:7)\\n' + 'a long line without an end '.repeat(12); return m; }`);
      await packs(p);
      assert.equal(await p.text('.sv-pack-h b'), 'http');
      assert.match(await p.text('.sv-pack-error'), /the demo pack stopped/);
      assert.deepEqual(await p.texts('.side-pane-h'), ['Failed\n1', 'In use\n4', 'Not used here\n3']);
      assert.deepEqual(await tooWide(p), []);
    });
    check('a pack of the project shows its file, which opens in the editor', async (p) => {
      await answer(p, `(m) => { m.packs.push({ name: 'warehouse', version: '1.0.0', source: 'project', origin: 'lay-packs/warehouse.json', applied: true, reason: 'a demo', nodes: 0, links: 0, issues: 0 }); return m; }`);
      await packs(p, '&pack=warehouse');
      await p.click('.sv-pack a.sv-ed');
      assert.match(p.asked[0] ?? '', /lay-packs\/warehouse\.json$/);
    });
    check('no pack at all says so', async (p) => {
      await answer(p, `(m) => ({ ...m, packs: [] })`);
      await at(p, 'packs', 'h1 :: Packs');
      assert.match(await page(p), /no pack information|No packs/i);
      await p.see('.side-note :: No packs found.');
    });
    check('it says how to get more in a way that a person can follow: a link or a command', async (p) => {
      await packs(p);
      assert.match(await p.text('.sv-page-sub'), /lay kit/);
    });
  });

  group('Every page', () => {
    const pages = [['function', '.rp-search'], [`${FN}parcel-webhook`, '.rp-diagram g.sn'], [`fields&sys=${PARCEL}`, '.sv-table'], ['timers', '.sv-table'], ['checks', '.sv-verdict'], ['packs', '.sv-pack'], ['packs&pack=twenty', '.sv-pack']];
    for (const [tab, what] of pages)
      check(`${tab.replace(/&sys=.*/, ', one').replace('&pack=', ', ')}: nothing cut off, nothing without a name, in 1400, 620 and 420 px high`, async (p) => {
        for (const [w, h] of [[1400, 900], [620, 700], [1000, 420]]) {
          await p.size(w, h);
          await at(p, tab, what);
          assert.deepEqual(await p.nameless(), [], `${w}x${h}`);
          assert.deepEqual(await p.cutOff('.pages'), [], `${w}x${h}`);
          assert.deepEqual(await tooWide(p), [], `${w}x${h}`);
          const reach = await p.js(() => { const e = document.querySelector('.pages .sv-page'); const box = [e, e.parentElement, e.parentElement.parentElement].find((x) => x.scrollHeight > x.clientHeight + 1); return !box || /auto|scroll/.test(getComputedStyle(box).overflowY); });
          assert.ok(reach, `${w}x${h}: the end of the page cannot be reached`);
        }
      });
    check('while the parts are read each page says so, and then shows itself', async (p) => {
      // each new page holds the answer until it is let go
      await answer(p, `(m) => window.__free ? m : new Promise((done) => (window.__held ??= []).push(() => done(m)))`);
      for (const [tab, what] of [['timers', '.sv-table'], ['checks', '.sv-verdict'], ['packs', '.sv-pack']]) {
        await p.goto(`#tab=${tab}`, { ready: '' });
        await p.reload();
        await p.see('.pages :: Reading your parts…');
        await p.until(() => window.__held?.length, { what: 'the question for the parts' });
        await p.js(() => { window.__free = true; window.__held.splice(0).forEach((go) => go()); });
        await p.see(what);
      }
    });
    check('when they cannot be read each page says why, with "Try again", which works', async (p) => {
      await answer(p, `(m) => (window.once ??= 0, window.once++ ? m : { status: 500, error: 'The demo server is out of order.' })`);
      await p.goto('#tab=timers');
      await p.see('.pages :: Could not read your parts');
      assert.match(await p.text('.pages'), /The demo server is out of order\./);
      await p.click('.pages .btn :: Try again');
      await p.see('.sv-table');
    });
    check('every page has its heading at the same place and in the same size', async (p) => {
      const seen = [];
      for (const [tab, what] of pages.filter(([tab]) => !/sys=/.test(tab))) {
        await at(p, tab, what);
        seen.push(await p.js(() => { const h = document.querySelector('.pages .sv-page-h'); const r = h.getBoundingClientRect(); return `${Math.round(r.left)} ${Math.round(r.top)} ${getComputedStyle(h).fontSize}`; }));
      }
      assert.equal(new Set(seen).size, 1, seen.join('\n'));
    });
  });
}
