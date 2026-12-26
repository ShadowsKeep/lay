/** A big project: the shop of code.mjs with a warehouse of 600 files. */
import assert from 'node:assert/strict';
import { APPS, CART, CART_TS, CLASS, SRC, STORE, TO_SRC, at, bigShop, openMap, still, wait, wheelToEnd } from './code.mjs';

export const title = 'The code of a big project';
export const project = { folder: 'examples/system-demo', prepare: bigShop };

const two = (n) => String(n).padStart(2, '0');
const WAREHOUSE = 'package:apps/warehouse';
const FLOOR = 'chunk:apps/warehouse/src';
const HALLS = [WAREHOUSE, FLOOR, ...Array.from({ length: 20 }, (_, i) => `chunk:${FLOOR.slice(6)}/hall-${two(i + 1)}`)];
const head = (p) => p.js(() => [...document.querySelectorAll('.page-h > .dim')].at(-1)?.innerText);

export default function ({ group, check }) {
  group('The map', () => {
    check('only so many parts are drawn, and it says how many are not', async (p) => {
      await openMap(p, { open: [APPS, ...HALLS] });
      await p.see('.map-limit');
      assert.match(await p.text('.map-limit'), /^\d+ more parts are not drawn/);
      assert.ok((await p.count('.map .n')) <= 280);
    });
    check('"show 250 more" and "show all" draw them, and the line above goes', async (p) => {
      await openMap(p, { open: [APPS, ...HALLS] });
      const before = await p.count('.map .n');
      await p.js(() => [...document.querySelectorAll('.map-limit .btn')].find((e) => /250 more/i.test(e.innerText)).click());
      await p.until((n) => document.querySelectorAll('.map .n').length > n, { args: [before + 200], ms: 20000 });
      await still(p);
      await p.js(() => [...document.querySelectorAll('.map-limit .btn')].find((e) => /all/i.test(e.innerText)).click());
      await p.gone('.map-limit', { ms: 20000 });
    });
    check('its buttons are written as the others are: Show 250 More, Show All', async (p) => {
      await openMap(p, { open: [APPS, ...HALLS] });
      assert.deepEqual(await p.texts('.map-limit .btn'), ['Show 250 More', 'Show All']);
    });
    check('the setting for the most parts is followed', async (p) => {
      await p.before(`localStorage.setItem('lay.settings', JSON.stringify({ 'codeMap.mostParts': 5 }))`);
      await openMap(p, { open: TO_SRC });
      await p.see('.map-limit');
      assert.ok((await p.count('.map .n')) <= 9);
    });
    check('in a low window the buttons for the zoom lie over no box', async (p) => {
      await p.size(1400, 420);
      await openMap(p, { open: [APPS, STORE, SRC, CART, CART_TS, CLASS], more: '&ext=1' });
      await still(p, 20);
      const under = await p.js(() => {
        const bar = [...document.querySelectorAll('.map button')].find((e) => /zoom in/i.test(e.getAttribute('aria-label') ?? '')).parentElement.getBoundingClientRect();
        return [...document.querySelectorAll('.map .n-leaf .n-box')].filter((e) => { const r = e.getBoundingClientRect(); return r.right > bar.left && r.left < bar.right && r.bottom > bar.top && r.top < bar.bottom; }).map((e) => e.closest('.n').dataset.nid);
      });
      assert.deepEqual(under, []);
    });
    check('a folder of 30 files opens in less than two seconds', async (p) => {
      await openMap(p, { open: [APPS, WAREHOUSE, FLOOR] });
      const start = Date.now();
      await p.goto(at('map', { open: [APPS, WAREHOUSE, FLOOR, HALLS[2]] }));
      await p.until(() => [...document.querySelectorAll('.map .n')].some((e) => e.dataset.nid.endsWith('hall-01/shelf-30.ts')), { ms: 8000 });
      // the computers of GitHub are slow and uneven: there it only has to open
      assert.ok(process.env.CI || Date.now() - start < 2000, `${Date.now() - start} ms`);
    });
  });

  group('The lists', () => {
    check('All code goes page by page: 500 rows, Next Page and Previous Page', async (p) => {
      await p.goto(at('table'));
      await p.see('.code-table tbody tr');
      assert.equal(await p.count('.code-table tbody tr'), 500);
      assert.match(await head(p), /^1-500 of 7\d\d$/);
      assert.ok(await p.attr('.page-h [aria-label="Previous Page"]', '.disabled') || (await p.attr('.page-h [aria-label="Previous Page"]', 'aria-disabled')) === 'true');
      await wheelToEnd(p, '.code-table', '.code-table tbody tr');
      await p.click('.page-h [aria-label="Next Page"]');
      await p.until(() => /^501-/.test([...document.querySelectorAll('.page-h > .dim')].at(-1).innerText));
      assert.equal(await p.js(() => document.querySelector('.code-table').scrollTop), 0);
      assert.ok(await p.attr('.page-h [aria-label="Next Page"]', '.disabled') || (await p.attr('.page-h [aria-label="Next Page"]', 'aria-disabled')) === 'true');
      await p.click('.page-h [aria-label="Previous Page"]');
      await p.until(() => /^1-500/.test([...document.querySelectorAll('.page-h > .dim')].at(-1).innerText));
    });
    check('another order or a filter goes back to the first page', async (p) => {
      await p.goto(at('table'));
      await p.see('.code-table tbody tr');
      await p.click('.page-h [aria-label="Next Page"]');
      await p.until(() => /^501-/.test([...document.querySelectorAll('.page-h > .dim')].at(-1).innerText));
      await p.click('.code-table th > button :: Name');
      await p.until(() => /^1-500/.test([...document.querySelectorAll('.page-h > .dim')].at(-1).innerText));
      await p.fill('[aria-label="Filter all code"]', 'shelf01');
      await p.until(() => document.querySelectorAll('.code-table tbody tr').length === 30);
      assert.equal(await p.count('.page-h [aria-label="Next Page"]'), 0);
    });
    check('with the keys the last row of a page goes on to the next page', async (p) => {
      await p.goto(at('table'));
      await p.see('.code-table tbody tr');
      await p.js(() => document.querySelector('.code-table').focus());
      await p.press('End');
      await p.press('ArrowDown');
      await p.until(() => /^501-/.test([...document.querySelectorAll('.page-h > .dim')].at(-1)?.innerText ?? ''), { what: 'the next page' });
    });
    check('Show What Calls It with 600 callers: all are there, and it stays quick', async (p) => {
      await p.goto(at('flow', { sel: 'sym:apps/warehouse/src/weigh.ts#weigh' }));
      await p.see('.page-h [aria-label="Show What Calls It"]');
      const start = Date.now();
      await p.click('.page-h [aria-label="Show What Calls It"]');
      await p.until(() => /found/.test(document.querySelector('.page-h').innerText) && document.querySelectorAll('.list .tree-row').length > 10);
      // the computers of GitHub are slow and uneven: there they only have to come
      assert.ok(process.env.CI || Date.now() - start < 2500, `${Date.now() - start} ms`);
      assert.match(await p.text('.page-h'), /600 found/);
      assert.ok(await wheelToEnd(p, '.list', '.list .tree-row'));
    });
    check('Problems says what was not looked for: the types, and the packages', async (p) => {
      await p.goto(at('broken'));
      await p.see('.main .list .tree-row');
      await wheelToEnd(p, '.main .list', '.main .list .page-note');
      assert.match(await p.text('.main .list .page-note'), /Types were not checked.*so unknown names, unknown properties and wrong calls are not in this list\./);
      assert.match(await p.text('.main .list .page-note'), /The packages are not installed/);
    });
  });

  group('The files', () => {
    check('a long list of files can be scrolled to its end, with the wheel and with End', async (p) => {
      await p.goto(at('table', { sel: 'file:apps/warehouse/src/hall-20/shelf-30.ts' }));
      await p.until(() => [...document.querySelectorAll('.tr')].some((e) => e.dataset.id.endsWith('shelf-30.ts')));
      await wait(p, 200);
      const seen = await p.js(() => { const r = [...document.querySelectorAll('.tr')].find((e) => e.dataset.id.endsWith('hall-20/shelf-30.ts')).getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!e?.closest('.tr'); });
      assert.ok(seen, 'the file that is picked is not in sight in the tree');
    });
    check('the tree can be closed again at once, with Collapse All as the list of parts has it', async (p) => {
      await p.goto(at('table', { sel: 'file:apps/warehouse/src/hall-20/shelf-30.ts' }));
      await p.until(() => document.querySelectorAll('.tr').length > 20);
      assert.ok(await p.count('.side-bar [aria-label^="Collapse"]'), 'there is no button for it');
      await p.click('.side-bar [aria-label^="Collapse"]');
      await p.until(() => document.querySelectorAll('.tr').length < 10);
    });
    check('the details of what 600 others use: the first ones, and how many more', async (p) => {
      await p.goto(at('table', { sel: 'sym:apps/warehouse/src/weigh.ts#weigh' }));
      await p.see('.details h3 :: weigh');
      await p.until(() => /600/.test(document.querySelector('.details').innerText));
      assert.ok((await p.count('.details .link-down, .details .row')) < 200, 'all 600 are drawn at once');
      assert.deepEqual(await p.cutOff(), []);
    });
  });
}
