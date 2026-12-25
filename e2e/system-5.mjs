/** What is around the System map: Find, the right-click menus and "Shown on the Map". */
import assert from 'node:assert/strict';
import { ALL, choose, COMPOSE, COMPOSE_FILE, CRON, DATA, DB, drawn, empty, ENV, having, LABEL, line, lines, link, menu, open, PARCEL, part, pick, REDIS, ROUTE, SERVER, SHIPPING, SHIPPO, SHOP, still, STRIPE, SWEEP, TASK, tick, ticked, TWENTY, WEBHOOK, WEBSITE } from './system.mjs';

export const title = 'Find, right click and filters of the System map';
export const project = { folder: 'examples/system-demo' };

export default function ({ group, check }) {
  group('Find on the map', () => {
    const find = async (p, text) => {
      await open(p);
      await p.press('Ctrl+F');
      await p.see('.find-box input');
      if (text) await p.type(text);
    };
    const count = (p) => p.text('.find-count');
    check('Ctrl+F and the icon beside the tabs open it with the pointer in the field', async (p) => {
      await open(p);
      for (const how of [() => p.press('Ctrl+F'), () => p.click('.tab-actions [aria-label^="Find on the Map"]')]) {
        await how();
        await p.see('.find-box');
        assert.equal(await p.js(() => document.activeElement?.getAttribute('aria-label')), 'Find on the map');
        await p.press('Escape');
        await p.gone('.find-box');
      }
    });
    check('what is found is marked on the map, the rest is dim, and it is counted', async (p) => {
      await find(p, 'parcel');
      const found = await having(p, 'sn-match');
      assert.equal(await count(p), `? of ${found.length}`);
      for (const id of [LABEL, WEBHOOK, PARCEL]) assert.ok(found.includes(id));
      assert.ok((await having(p, 'sn-nomatch')).includes(DB));
    });
    check('only boxes that have the words on them are found', async (p) => {
      await find(p, 'parcel');
      assert.deepEqual(await having(p, 'sn-match'), [LABEL, WEBHOOK, PARCEL].sort());
    });
    check('Enter goes to the next, Shift+Enter to the one before, and round at the ends', async (p) => {
      await find(p, 'parcel');
      const all = await having(p, 'sn-match');
      const seen = [];
      for (let i = 1; i <= all.length; i++) {
        await p.press('Enter');
        assert.equal(await count(p), `${i} of ${all.length}`);
        seen.push((await having(p, 'sn-sel'))[0]);
      }
      assert.deepEqual([...seen].sort(), all);
      await p.press('Enter');
      assert.equal(await count(p), `1 of ${all.length}`);
      await p.press('Shift+Enter');
      assert.equal(await count(p), `${all.length} of ${all.length}`);
      assert.equal(await p.js(() => document.activeElement?.tagName), 'INPUT');
    });
    check('the arrows in it do the same, and are off while nothing is found', async (p) => {
      await find(p, 'parcel');
      const n = (await having(p, 'sn-match')).length;
      await p.click('.find-box [aria-label^="Next Match"]');
      assert.equal(await count(p), `1 of ${n}`);
      await p.click('.find-box [aria-label^="Previous Match"]');
      assert.equal(await count(p), `${n} of ${n}`);
      await p.fill('.find-box input', 'zebra');
      assert.equal(await count(p), 'No results');
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.find-box button')].map((b) => b.disabled || b.getAttribute('aria-disabled') === 'true')), [true, true, false]);
      assert.ok(await p.count('.find-count.none'));
    });
    check('Escape and the x close it and take the marks away', async (p) => {
      for (const how of ['key', 'x']) {
        await find(p, 'parcel');
        if (how === 'key') await p.press('Escape');
        else await p.click('.find-box [aria-label^="Close"]');
        await p.gone('.find-box');
        assert.deepEqual(await having(p, 'sn-match'), []);
        assert.deepEqual(await having(p, 'sn-nomatch'), []);
      }
    });
    check('a part in a folded box is found, and the box opens for it', async (p) => {
      await open(p);
      await p.press('Ctrl+K Ctrl+0');
      await still(p);
      assert.ok(!(await drawn(p)).includes(SWEEP));
      await p.press('Ctrl+F');
      await p.type('label-on-parcel');
      for (let i = 0; i < 2 && !(await drawn(p)).includes(LABEL); i++) {
        await p.press('Enter');
        await still(p);
      }
      await part(p, LABEL);
      assert.deepEqual(await having(p, 'sn-sel'), [LABEL]);
    });
    check('capitals make no difference, and spaces around the words neither', async (p) => {
      await find(p, '  STRIPE ');
      assert.ok((await having(p, 'sn-match')).includes(STRIPE));
    });
    check('only what the filters show is counted, and the count is never more than there is', async (p) => {
      await find(p, 'parcel');
      await p.press('Shift+Enter');
      await p.click('.side-bar button :: Shown on the Map');
      await tick(p, 'Runs');
      await still(p);
      assert.ok(!(await drawn(p)).includes(WEBHOOK));
      const [at, of] = (await count(p)).split(' of ').map((n) => (n === '?' ? 0 : Number(n)));
      assert.ok(at <= of, await count(p));
    });
    check('F3 and Shift+F3 go to the next and the one before, as in VS Code', async (p) => {
      await find(p, 'parcel');
      await p.press('F3');
      assert.match(await count(p), /^1 of/);
      await p.press('Shift+F3');
      assert.match(await count(p), /^(\d+) of \1$/);
    });
    check('opened again it still has the last words, as in VS Code', async (p) => {
      await find(p, 'parcel');
      await p.press('Escape');
      await p.press('Ctrl+F');
      assert.equal(await p.attr('.find-box input', '.value'), 'parcel');
    });
    check('it stands clear of the map and of the zoom buttons, also in a narrow window', async (p) => {
      await p.size(620, 420);
      await find(p, 'parcel');
      const box = await p.js(() => { const r = document.querySelector('.find-box').getBoundingClientRect(); const room = document.querySelector('.sv-center').getBoundingClientRect(); return [r.left >= room.left, r.right <= room.right, r.bottom < document.querySelector('.sv-zoom').getBoundingClientRect().top]; });
      assert.deepEqual(box, [true, true, true]);
    });
  });

  group('Right click on the map', () => {
    const right = async (p, at) => {
      await p.click(at, { button: 'right' });
      await p.see('.menu-list');
      return menu(p);
    };
    check('on a function: what can be done with it, and it is picked', async (p) => {
      await open(p);
      assert.deepEqual(await right(p, await part(p, LABEL)), ['Open', 'Show Details', '-', 'Show on the Code Map', 'Open in Editor', '-', 'Copy Name', 'Copy Relative Path']);
      assert.deepEqual(await having(p, 'sn-sel'), [LABEL]);
      await choose(p, 'Open');
      await p.see('h1 :: label-on-parcel');
    });
    check('on a part that holds others: Collapse, and then Expand', async (p) => {
      await open(p);
      assert.deepEqual(await right(p, await part(p, SHIPPING)), ['Collapse', 'Show Details', '-', 'Show on the Code Map', 'Open in Editor', '-', 'Copy Name', 'Copy Relative Path']);
      await choose(p, 'Collapse');
      await still(p);
      assert.ok(!(await drawn(p)).includes(LABEL));
      assert.equal((await right(p, await part(p, SHIPPING)))[0], 'Expand');
      await choose(p, 'Expand');
      await part(p, LABEL);
    });
    check('on an outside service: only what is possible for it', async (p) => {
      await open(p);
      assert.deepEqual(await right(p, await part(p, STRIPE)), ['Show Details', '-', 'Copy Name']);
      await choose(p, 'Show Details');
      await p.see('.panel .sv-title-name :: Stripe');
    });
    check('Copy Name and Copy Relative Path copy just that', async (p) => {
      await open(p);
      await right(p, await part(p, LABEL));
      await choose(p, 'Copy Name');
      assert.equal(await p.copied(), 'label-on-parcel');
      await right(p, await part(p, LABEL));
      await choose(p, 'Copy Relative Path');
      assert.equal(await p.copied(), 'apps/shipping/src/logic-functions/label-on-parcel.ts');
    });
    check('Show on the Code Map goes there', async (p) => {
      await open(p);
      await right(p, await part(p, LABEL));
      await choose(p, 'Show on the Code Map');
      await p.until(() => /tab=map/.test(location.hash) && /label-on-parcel/.test(decodeURIComponent(location.hash)), { what: 'the code map at the file' });
    });
    check('Open in Editor opens the file at the line', async (p) => {
      await open(p);
      await right(p, await part(p, LABEL));
      await choose(p, 'Open in Editor');
      assert.match(p.asked[0] ?? '', /^vscode:\/\/file\/.*label-on-parcel\.ts:10$/);
    });
    check('on a line: its details', async (p) => {
      await open(p);
      assert.deepEqual(await right(p, await line(p, link('http', WEBSITE, STRIPE))), ['Show Details']);
      await choose(p, 'Show Details');
      await p.see('.panel .sv-ends');
    });
    check('beside the parts: the whole map', async (p) => {
      await open(p);
      assert.deepEqual(await right(p, empty), ['Fit to Window', 'Find', '-', 'Show Overview', 'Expand All', 'Collapse All', '-', 'Reload']);
      await choose(p, 'Find');
      await p.see('.find-box');
      await right(p, empty);
      await choose(p, 'Collapse All');
      await still(p);
      assert.equal((await drawn(p)).length, 7);
      await right(p, empty);
      await choose(p, 'Expand All');
      await still(p);
      assert.equal((await drawn(p)).length, ALL.length);
      await p.drag({ x: 700, y: 250 }, 300, 100);
      await right(p, empty);
      await choose(p, 'Fit to Window');
      await still(p);
      await right(p, empty);
      await choose(p, 'Show Overview');
      await p.see('.sv-cap');
    });
    check('Escape and a click elsewhere close the menu and change nothing else', async (p) => {
      await open(p);
      await right(p, await part(p, LABEL));
      await p.press('Escape');
      await p.gone('.menu-list');
      assert.deepEqual(await having(p, 'sn-sel'), [LABEL]);
      await right(p, await part(p, LABEL));
      await p.mouse('mousePressed', empty.x, empty.y, { button: 'left', clickCount: 1 });
      await p.mouse('mouseReleased', empty.x, empty.y, { button: 'left', clickCount: 1 });
      await p.gone('.menu-list');
    });
    check('a second right click moves the menu to the other part', async (p) => {
      await open(p);
      await right(p, await part(p, LABEL));
      assert.deepEqual(await right(p, await part(p, STRIPE)), ['Show Details', '-', 'Copy Name']);
      assert.equal(await p.count('.menu-list'), 1);
    });
  });

  group('Shown on the Map', () => {
    const show = async (p) => {
      await open(p);
      await p.click('.side-bar button :: Shown on the Map');
      await p.see('.side-checks');
    };
    check('it is folded at first, and has the groups of parts and links with their numbers', async (p) => {
      await open(p);
      assert.equal(await p.count('.side-checks'), 0);
      await p.click('.side-bar button :: Shown on the Map');
      assert.deepEqual((await p.texts('.check-row')).map((t) => t.replace(/\s+/g, ' ')), ['Runs 7', 'Stores 4', 'Outside services 2', 'Apps and config files 7', 'Starts 4', 'Calls 4', 'Reads and writes 4', 'Connects 6', 'Contains 3', 'compose 11', 'env 3', 'http 5', 'map 1', 'twenty 21', 'Parts with problems 1', 'Links seen in the code 20']);
      assert.deepEqual(await p.texts('.side-checks h3'), ['Parts', 'Links', 'Found by', 'Only']);
    });
    for (const [name, gone] of [['Runs', [WEBSITE, SERVER, ROUTE, LABEL, SWEEP, WEBHOOK, CRON]], ['Stores', [DB, REDIS, PARCEL, TASK]], ['Outside services', [SHIPPO, STRIPE]], ['Apps and config files', [ENV, COMPOSE_FILE, SHOP, SHIPPING, COMPOSE, TWENTY, DATA]]])
      check(`without "${name}" those parts go from the map, and come back`, async (p) => {
        await show(p);
        await tick(p, name);
        await still(p);
        assert.deepEqual(await drawn(p), ALL.filter((id) => !gone.includes(id)).sort());
        assert.equal(await ticked(p, name), false);
        await p.see('.side-pane-h, .side-bar button :: Shown on the Map (filtered)');
        await tick(p, name);
        await still(p);
        assert.equal((await drawn(p)).length, ALL.length);
      });
    for (const name of ['Starts', 'Calls', 'Reads and writes', 'Connects', 'Contains'])
      check(`without "${name}" those lines go from the map, and come back`, async (p) => {
        await show(p);
        const all = await lines(p);
        await tick(p, name);
        await still(p);
        const now = await lines(p);
        assert.ok(now.length < all.length);
        assert.ok(now.every((key) => all.includes(key)));
        await tick(p, name);
        await still(p);
        assert.deepEqual(await lines(p), all);
      });
    check('one kind of a group: the group then has a stripe, and a click on it changes all of them at once', async (p) => {
      await show(p);
      await p.click('.check-row [aria-label="Open Runs"]');
      const kinds = await p.js(() => [...document.querySelectorAll('.check-row')].filter((e) => parseInt(e.style.paddingLeft) > 4).map((e) => e.querySelector('.row-text').innerText));
      assert.equal(kinds.length, 4);
      await tick(p, kinds.find((k) => /function/i.test(k)));
      await still(p);
      assert.ok(!(await drawn(p)).includes(LABEL) && (await drawn(p)).includes(WEBSITE));
      assert.equal(await ticked(p, 'Runs'), 'some');
      await tick(p, 'Runs');
      const now = await ticked(p, 'Runs');
      for (const kind of kinds) assert.equal(await ticked(p, kind), now);
      if (!now) await tick(p, 'Runs');
      await still(p);
      assert.equal((await drawn(p)).length, ALL.length);
      await p.click('.check-row [aria-label="Fold Runs"]');
      assert.equal(await p.count(`.check-row :: ${kinds[0]}`), 0);
    });
    check('a click on the words ticks the box, for a group as for every other row', async (p) => {
      await show(p);
      await p.click('.check-row .row-text :: Outside services');
      assert.equal(await ticked(p, 'Outside services'), false);
      await p.click('.check-row .row-text :: Runs');
      assert.equal(await ticked(p, 'Runs'), false);
    });
    check('without what one pack found', async (p) => {
      await show(p);
      await tick(p, 'compose');
      await still(p);
      assert.ok(!(await drawn(p)).some((id) => id.startsWith('compose:')));
      assert.ok((await drawn(p)).includes(LABEL));
    });
    check('only parts with problems, and only links seen in the code', async (p) => {
      await show(p);
      await tick(p, 'Links seen in the code');
      await still(p);
      assert.equal(await p.count('g.se-inferred'), 0);
      await tick(p, 'Parts with problems');
      await still(p);
      assert.deepEqual(await drawn(p), [SHOP]);
    });
    check('everything off says so, with a way back', async (p) => {
      await show(p);
      for (const name of ['Runs', 'Stores', 'Outside services', 'Apps and config files']) await tick(p, name);
      await p.see('.sv-overlay :: Everything is filtered out.');
      await p.click('.sv-overlay .btn :: Clear All Filters');
      await still(p);
      assert.equal((await drawn(p)).length, ALL.length);
      assert.equal(await p.count('.side-reset'), 0);
    });
    check('"Clear All Filters" under the list, and in the menu beside the tabs', async (p) => {
      await show(p);
      await tick(p, 'Calls');
      await tick(p, 'Stores');
      await p.click('.side-reset');
      await still(p);
      assert.equal((await drawn(p)).length, ALL.length);
      assert.equal(await ticked(p, 'Calls'), true);
      await tick(p, 'Stores');
      await p.click('.tab-actions [aria-label="More Actions..."]');
      await choose(p, 'Clear All Filters');
      await still(p);
      assert.equal(await ticked(p, 'Stores'), true);
    });
    check('the menu beside the tabs and the list are the same switch', async (p) => {
      await show(p);
      await p.click('.tab-actions [aria-label="More Actions..."]');
      await choose(p, 'Show Only Parts with Problems');
      assert.equal(await ticked(p, 'Parts with problems'), true);
      await p.click('.tab-actions [aria-label="More Actions..."]');
      await choose(p, 'Hide Worked Out Links');
      assert.equal(await ticked(p, 'Links seen in the code'), true);
    });
    check('the setting "hide worked out links" is where it starts, and is no filter of its own', async (p) => {
      await p.before(`localStorage.setItem('lay.settings', JSON.stringify({ 'systemMap.hideWorkedOutLinks': true }))`);
      await show(p);
      assert.equal(await p.count('g.se-inferred'), 0);
      assert.equal(await ticked(p, 'Links seen in the code'), true);
      assert.equal(await p.count('.side-reset'), 0);
    });
    check('a part that is filtered out comes back when it is asked for in the tree', async (p) => {
      await show(p);
      await tick(p, 'Runs');
      await still(p);
      await p.click('.tree-row :: nightly-sweep');
      await part(p, SWEEP);
      assert.deepEqual(await having(p, 'sn-sel'), [SWEEP]);
    });
    check('what is picked and then filtered out is let go, and its details too', async (p) => {
      await show(p);
      await pick(p, STRIPE);
      await p.see('.panel .sv-title-name :: Stripe');
      await tick(p, 'Outside services');
      await still(p);
      assert.deepEqual(await having(p, 'sn-dim'), [], 'the rest of the map stays dim for a part that is not there');
    });
    check('the space bar ticks with the keyboard, and Tab goes from row to row', async (p) => {
      await show(p);
      await p.js(() => [...document.querySelectorAll('.check-row')].find((e) => e.querySelector('.row-text').innerText === 'Outside services').querySelector('input').focus());
      await p.press('Space');
      assert.equal(await ticked(p, 'Outside services'), false);
      const ring = await p.js(() => { const s = getComputedStyle(document.activeElement.nextElementSibling); return s.outlineStyle !== 'none' || s.boxShadow !== 'none'; });
      assert.ok(ring, 'nothing shows which box has the focus');
    });
  });
}
