/** The lists of the code: All code, Calls, About this and Import cycles. The shop is made in code.mjs. */
import assert from 'node:assert/strict';
import { CART, CART_TS, CLASS, INDEX_TS, LONG_FILE, LONG_NAME, LONG_TS, MAIN, MONEY, NAMES, NET, PRICE_TS, STORE, WEBSITE, at, choose, hash, having, menu, net, shop, still, wait, wheelToEnd } from './code.mjs';

export const title = 'The lists of the code';
export const project = { folder: 'examples/system-demo', prepare: shop, args: ['--typecheck', 'on'] };

const names = (p) => p.texts('.code-table tbody td:first-child');
const rowOf = (name) => `.code-table tbody .row-text :: ${name}`;
const sorted = (p) => p.js(() => [...document.querySelectorAll('.code-table th[aria-sort]')].map((e) => `${e.innerText.trim()} ${e.getAttribute('aria-sort')}`));
const table = async (p, sel) => { await p.goto(at('table', { sel })); await p.see('.code-table tbody tr'); };
const count = (p) => p.js(() => [...document.querySelectorAll('.page-h > .dim')].at(-1)?.innerText);
const kinds = async (p, text) => { await p.click('.page-h [aria-label="Kinds in the Table"]'); await choose(p, text); };
const FILTER = '[aria-label="Filter all code"]';

const calls = async (p, sel, more) => { await p.goto(at('flow', { sel, more })); await p.see('.list .tree-row'); };
/** The rows of a list: how deep, and the name. */
const tree = (p) => p.js(() => [...document.querySelectorAll('.list .tree-row')].map((e) => `${'  '.repeat(e.getAttribute('aria-level') - 1)}${e.querySelector('.row-name')?.innerText}`));
const picked = (p) => p.text('.list .tree-row.at .row-name');
const line = (name) => `.list .row-name :: ${name}`;
/** Until the code under the list is that of the row that was picked: until then the code of the row before stays. */
const codeBelow = (p, text) => p.until((text) => document.querySelector('.list-code .sv-src:not(.old) .sv-src-hl')?.innerText.includes(text), { args: [text], what: `the code with "${text}" under the list` });

export default function ({ group, check }) {
  group('All code', () => {
    check('at first the functions and types, those that are used most at the top', async (p) => {
      await table(p);
      assert.equal((await names(p))[0], 'Cart');
      assert.deepEqual(await sorted(p), ['Used by descending']);
      assert.equal(await p.text('.page-h [aria-label="Kinds in the Table"]'), 'Functions and Types');
      assert.equal(await count(p), String(await p.count('.code-table tbody tr')));
    });
    check('a click on a heading sorts by it, and again the other way round', async (p) => {
      await p.size(1700, 900); // in a narrow table one of the three numbers is left out
      await table(p);
      const numbers = (n) => p.js((n) => [...document.querySelectorAll('.code-table tbody tr')].map((r) => Number(r.children[n].innerText.replace(/\D/g, ''))), n);
      for (const [name, column] of [['Lines', 3], ['Uses', 5], ['Used by', 4]]) {
        await p.click(`.code-table th > button :: ${name}`);
        await p.until((name) => document.querySelector('.code-table th[aria-sort]').innerText.trim() === name, { args: [name] });
        // the rows go with the click, and come in their new order
        await p.see('.code-table tbody tr');
        const down = await numbers(column);
        assert.deepEqual(down, [...down].sort((a, b) => b - a), name);
        await p.click(`.code-table th > button :: ${name}`);
        await p.see('.code-table tbody tr');
        const up = await numbers(column);
        assert.deepEqual(up, [...up].sort((a, b) => a - b), `${name} the other way round`);
      }
      for (const name of ['Name', 'File']) {
        await p.click(`.code-table th > button :: ${name}`);
        await wait(p, 200);
        assert.deepEqual(await sorted(p), [`${name} ascending`]);
      }
    });
    check('sorted by name, capitals and small letters go together', async (p) => {
      await table(p);
      await p.click('.code-table th > button :: Name');
      await p.until(() => document.querySelector('.code-table th[aria-sort]').innerText.trim() === 'Name');
      // the rows went with the click: these come with the answer
      await p.see('.code-table tbody tr');
      const list = (await names(p)).map((n) => n.toLowerCase());
      assert.ok(list.indexOf('announceparcel') < list.indexOf('size'), 'announceParcel comes after Size');
    });
    check('on a wide screen also the kind, the exported ones and the tags', async (p) => {
      await p.size(2300, 900);
      await table(p, PRICE_TS);
      assert.deepEqual((await p.texts('.code-table th')).map((t) => t.trim()), ['Name', 'Kind', 'File', 'Lines', 'Used by', 'Uses', 'Exported', 'Tags']);
      assert.deepEqual(await p.cutOff(), []);
      await p.click('.code-table th > button :: Exported');
      await p.see('.code-table tbody tr:first-child .c-exported .icon');
      assert.deepEqual(await sorted(p), ['Exported descending']);
      assert.equal(await p.count('.code-table tbody tr:first-child .c-exported .icon'), 1);
      await p.click('.code-table th > button :: Kind');
      await wait(p, 200);
      assert.deepEqual(await sorted(p), ['Kind ascending']);
    });
    check('the filter looks in the names and the files, without minding capitals', async (p) => {
      await table(p);
      await p.fill(FILTER, 'CART.C');
      await p.until(() => [...document.querySelectorAll('.code-table tbody .row-text')].map((e) => e.innerText).includes('Cart.cost') && document.querySelectorAll('.code-table tbody tr').length < 20);
      await p.fill(FILTER, 'orders/printer');
      await p.until(() => [...document.querySelectorAll('.code-table tbody .row-text')].map((e) => e.innerText).join() === 'print');
      assert.equal(await count(p), '1');
    });
    check('Escape and the x in the filter empty it, and the filter stays when you come back', async (p) => {
      await table(p);
      const all = await p.count('.code-table tbody tr');
      await p.fill(FILTER, 'money');
      await p.until(() => document.querySelectorAll('.code-table tbody tr').length < 5);
      await p.press('2');
      await p.press('Escape');
      await p.until((n) => document.querySelectorAll('.code-table tbody tr').length === n, { args: [all] });
      await p.fill(FILTER, 'money');
      await p.click('.side-bar button :: Import cycles');
      await p.see('.page-tab.on :: Import cycles');
      await p.click('.side-bar button :: All code');
      await p.see(FILTER);
      assert.equal(await p.attr(FILTER, '.value'), 'money');
      await p.click('.page-filter button');
      assert.equal(await p.attr(FILTER, '.value'), '');
    });
    check('Ctrl+F goes to the filter', async (p) => {
      await table(p);
      await p.press('Ctrl+F');
      assert.equal(await p.js(() => document.activeElement.getAttribute('aria-label')), 'Filter all code');
    });
    check('when nothing is found it says so', async (p) => {
      await table(p);
      await p.fill(FILTER, 'zzzzz');
      // while the page reads the code it has a note too, and no number yet
      await p.until(() => [...document.querySelectorAll('.page-h > .dim')].at(-1)?.innerText === '0' && document.querySelector('.code-table .page-note'));
      assert.match(await p.text('.code-table .page-note'), /zzzzz/);
    });
    check('a kind of which there is none says that, and says nothing about a name', async (p) => {
      await table(p, PRICE_TS);
      await p.click('.page-h .text-link :: Only inside price.ts');
      await kinds(p, 'Hooks');
      await p.until(() => !document.querySelector('.code-table tbody tr') && document.querySelector('.code-table .page-note'));
      assert.ok(!/in its name/.test(await p.text('.code-table .page-note')), await p.text('.code-table .page-note'));
    });
    check('the menu of kinds: everything, files and folders, and one kind', async (p) => {
      await table(p);
      const few = Number(await count(p));
      await kinds(p, 'Everything');
      await p.until((n) => Number([...document.querySelectorAll('.page-h > .dim')].at(-1).innerText) > n, { args: [few] });
      await kinds(p, 'Files and Folders');
      await p.see(rowOf('price.ts'));
      assert.ok(!(await names(p)).includes('money'));
      await kinds(p, 'Classes');
      await p.until(() => document.querySelectorAll('.code-table tbody tr').length === 2);
      assert.deepEqual((await names(p)).sort(), ['Basket', 'Cart']);
      await p.click('.page-h [aria-label="Kinds in the Table"]');
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.menu-list [aria-checked=true]')].map((e) => e.querySelector('.menu-text').innerText)), ['Classes']);
    });
    check('"Only inside" keeps to what is in the folder or the file that is picked, and "Show Everywhere" ends it', async (p) => {
      await table(p, PRICE_TS);
      const all = await count(p);
      await p.click('.page-h .text-link :: Only inside price.ts');
      await p.see('.page-h .chosen');
      await p.until(() => document.querySelectorAll('.code-table tbody tr').length === 3);
      assert.deepEqual((await names(p)).sort(), ['emptyCart', 'money', 'total']);
      await p.click('.page-h [aria-label="Show Everywhere"]');
      await p.until((n) => [...document.querySelectorAll('.page-h > .dim')].at(-1).innerText === n, { args: [all] });
    });
    check('a click picks a row, a double click goes to it on the map, a right click opens its menu', async (p) => {
      await table(p);
      await p.click(rowOf('money'));
      await p.see('.details h3 :: money');
      assert.equal(await p.count('.code-table tr.on'), 1);
      await p.click(rowOf('total'), { button: 'right' });
      assert.deepEqual(await menu(p), ['Show on the Code Map', 'Show Calls', 'About This', '-', 'Open in Editor', '-', 'Copy Name', 'Copy Path']);
      await choose(p, 'Copy Path');
      assert.equal(await p.copied(), 'apps/store/src/cart/price.ts:5');
      await p.dblclick(rowOf('money'));
      await p.see('.page-tab.on :: Code map');
      await still(p, 6);
      assert.deepEqual(await having(p, 'sel'), [MONEY]);
    });
    check('the row of a right click is marked while its menu is open', async (p) => {
      await table(p, MONEY);
      await p.click(rowOf('total'), { button: 'right' });
      await p.see('.menu-list');
      const look = await p.js(() => { const r = (n) => [...document.querySelectorAll('.code-table tbody tr')].find((e) => e.querySelector('.row-text').innerText === n); const s = (e) => `${getComputedStyle(e).backgroundColor} ${getComputedStyle(e).outlineStyle}`; return [s(r('total')), s(r('emptyCart')), s(r('ship'))]; });
      assert.ok(look[0] !== look[1] && look[0] !== look[2], look.join(' / '));
    });
    check('with the keys: down, up, a page, the first, the last, and Enter goes to the map', async (p) => {
      await table(p);
      await p.click(rowOf('money'));
      await p.js(() => document.querySelector('.code-table').focus());
      const now = () => p.js(() => [...document.querySelectorAll('.code-table tbody tr')].findIndex((e) => e.matches('.on')));
      assert.equal(await now(), 1);
      await p.press('ArrowDown');
      assert.equal(await now(), 2);
      await p.press('ArrowUp', { times: 2 });
      assert.equal(await now(), 0);
      await p.press('PageDown');
      assert.equal(await now(), 20);
      await p.press('End');
      assert.equal(await now(), (await p.count('.code-table tbody tr')) - 1);
      const seen = await p.js(() => { const r = document.querySelector('.code-table tr.on').getBoundingClientRect(); const room = document.querySelector('.code-table').getBoundingClientRect(); return r.bottom <= room.bottom + 1; });
      assert.ok(seen, 'the last row is not in sight');
      await p.press('Home');
      const under = await p.js(() => document.querySelector('.code-table tr.on').getBoundingClientRect().top >= document.querySelector('.code-table th').getBoundingClientRect().bottom - 1);
      assert.ok(under, 'the first row lies under the headings');
      await p.press('Enter');
      await p.see('.page-tab.on :: Code map');
    });
    check('going up with the keys keeps the row clear of the headings', async (p) => {
      await p.size(1400, 420);
      await table(p);
      await p.click(rowOf('Cart'));
      await p.js(() => document.querySelector('.code-table').focus());
      await p.press('PageDown');
      await p.press('PageDown');
      await p.press('PageUp');
      await p.press('ArrowUp', { times: 6 });
      const gap = await p.js(() => document.querySelector('.code-table tr.on').getBoundingClientRect().top - document.querySelector('.code-table th').getBoundingClientRect().bottom);
      assert.ok(gap >= -1, `${gap} dots under the headings`);
    });
    check('it can be scrolled to its end, and the headings stay', async (p) => {
      await p.size(1400, 420);
      await table(p);
      assert.ok(await wheelToEnd(p, '.code-table', '.code-table tbody tr'));
      const top = await p.js(() => document.querySelector('.code-table th').getBoundingClientRect().top - document.querySelector('.code-table').getBoundingClientRect().top);
      assert.ok(Math.abs(top) < 2);
    });
    check('in a narrow window the file name of a row can still be read', async (p) => {
      await p.size(620, 700);
      await table(p);
      const cut = await p.js(() => [...document.querySelectorAll('.code-table tbody tr')].slice(0, 20).filter((r) => { const name = r.querySelector('.file-name'); // a name of its own that is longer than the column ends in "..."
        return name.innerText.length < 25 && name.scrollWidth > name.clientWidth + 1; }).length);
      assert.equal(cut, 0, `of ${cut} of the first 20 rows the end of the path, the file name, is cut off`);
    });
    for (const font of ['the usual font', 'a wide font'])
      check(`with ${font} every heading and number has room, and the file can be seen, at any width and by whatever it is sorted`, async (p) => {
        if (font === 'a wide font') await p.font('Verdana, "DejaVu Sans"');
        // a large project: a folder with many lines, that much is used
        await p.before(`{ const real = window.fetch; window.fetch = async (...a) => { const res = await real(...a); if (!/\\/api\\/table\\?/.test(String(a[0]))) return res; const said = await res.json(); for (const r of said.rows) Object.assign(r, { loc: 999999, fanIn: 888888, fanOut: 777777 }); return new Response(JSON.stringify(said), { status: res.status, headers: { 'content-type': 'application/json' } }); }; }`);
        await p.size(2300, 500);
        await table(p);
        const wrong = [];
        for (const title of await p.texts('.code-table th > button')) {
          await p.size(2300, 500);
          await p.click(`.code-table th > button :: ${title}`);
          await p.until((title) => document.querySelector('.code-table th[aria-sort]').innerText.trim() === title, { args: [title] });
          await p.see('.code-table tbody tr'); // empty until lay has answered
          for (const w of [2300, 1400, 1100, 900, 620, 400]) {
            await p.size(w, 500);
            const bad = await p.js(() => {
              const seen = (e) => e.getClientRects().length > 0;
              /** Where the words of a cell may be, and where they are. */
              const room = (e) => { const [r, s] = [e.getBoundingClientRect(), getComputedStyle(e)]; return [r.left + parseFloat(s.paddingLeft), r.right - parseFloat(s.paddingRight)]; };
              const words = (e) => { const r = document.createRange(); r.selectNodeContents(e); const b = r.getBoundingClientRect(); return [b.left, b.right]; };
              const out = [];
              const heads = [...document.querySelectorAll('.code-table th')].filter(seen);
              const cells = [...document.querySelector('.code-table tbody tr').children].filter(seen);
              if (heads.length !== cells.length) out.push(`${heads.length} headings over ${cells.length} cells`);
              heads.forEach((th, i) => {
                const name = th.innerText.trim();
                const head = th.querySelector('button') ?? th;
                const [[a, b], [l, r]] = [room(head), words(head)];
                if (l < a - 1 || r > b + 1) out.push(`the heading ${name} is wider than its room`);
                if (cells[i].matches('.num')) {
                  const [[c, d], [m, n]] = [room(cells[i]), words(cells[i])];
                  if (m < c - 1 || n > d + 1) out.push(`the number under ${name} is cut off`);
                  if (Math.abs(n - r) > 1) out.push(`the number under ${name} does not end where its heading ends`);
                }
                if (name === 'File' && b - a < 30) out.push(`the file has ${Math.round(b - a)} px`);
              });
              return out;
            });
            wrong.push(...bad.map((x) => `${w} px, sorted by ${title}: ${x}`));
          }
        }
        assert.deepEqual(wrong, []);
      });
    check('without an answer it says what is wrong in plain words', async (p) => {
      await p.before(NET);
      await p.goto(at('cycles'));
      await net(p, '/api/table', 'fail');
      await p.goto(at('table'));
      await p.see('.code-table [role=alert]');
      const words = await p.text('.code-table');
      assert.ok(!/fetch|network error/i.test(words), words);
    });
    check('when lay answers again, Reload reads the table', async (p) => {
      await p.before(NET);
      await p.goto(at('cycles'));
      await net(p, '/api/table', 'fail');
      await p.goto(at('table'));
      await p.see('.code-table [role=alert]');
      await net(p, '/api/table');
      await p.click('.main [aria-label="Reload"]');
      await p.see('.code-table tbody tr');
      await p.gone('.code-table [role=alert]');
    });
    check('closing the last tab of the code goes to the Welcome page, and the project stays open', async (p) => {
      await table(p);
      while (await p.count('.page-tab-close')) {
        if (await p.count('.page-tab.on :: Welcome')) break;
        await p.click('.page-tab.on .page-tab-close');
        await wait(p, 100);
      }
      await p.see('.page-tab.on :: Welcome', { ms: 2000 });
      await p.click('.side-bar button :: All code');
      await p.see('.code-table tbody tr');
    });
  });

  group('Calls', () => {
    check('without anything picked it says what to do, and the arrows and folds are off or do nothing', async (p) => {
      await p.goto(at('flow'));
      await p.see('.page-note :: Pick a function, a class or a file, in the list of files or with the search, to see what it calls.');
      assert.equal(await p.attr('.page-h [aria-label="Expand All"]', '.disabled') || (await p.attr('.page-h [aria-label="Expand All"]', 'aria-disabled')) === 'true', true);
    });
    check('without anything picked its words follow the direction', async (p) => {
      await p.goto(at('flow'));
      await p.click('.page-h [aria-label="Show What Calls It"]');
      assert.match(await p.text('.page-note'), /what calls it/);
    });
    check('what a function calls, three steps deep, with how many were found', async (p) => {
      await calls(p, MAIN);
      const rows = await tree(p);
      assert.equal(rows[0], 'main');
      for (const row of ['  Cart', '  total', '    money', '  stepOne', '    stepTwo', '      stepThree']) assert.ok(rows.includes(row), `"${row}" is not in ${rows}`);
      assert.match(await p.text('.page-h'), /What main calls/);
      assert.match(await p.text('.page-h'), /\d+ found, 1 with more/);
    });
    check('"Show What Calls It" turns it round', async (p) => {
      await calls(p, MONEY);
      await p.click('.page-h [aria-label="Show What Calls It"]');
      await p.see(line('often'));
      assert.match(await p.text('.page-h'), /What calls money/);
      assert.ok((await tree(p)).includes('    Cart.cost') || (await tree(p)).includes('  Cart.cost'));
      assert.equal(await p.attr('.page-h [aria-label="Show What Calls It"]', 'aria-pressed'), 'true');
      await p.click('.page-h [aria-label="Show What It Calls"]');
      await p.see('.page-note :: lay found no calls from money to anything else.');
    });
    check('"Show More" on the last step starts again from there, and Back returns', async (p) => {
      await calls(p, MAIN);
      await p.click('.list .text-link :: Show More');
      await p.see('.page-h-text :: What stepThree calls');
      await p.press('Alt+ArrowLeft');
      await p.see('.page-h-text :: What main calls', { ms: 2000 });
    });
    check('How Many Steps: more steps show more, and one step less', async (p) => {
      await calls(p, MAIN);
      const set = async (text) => { await p.click('.page-h [aria-label="How Many Steps"]'); await choose(p, text); };
      // the list is gone from the click until the answer
      await set('1 step');
      await p.see('.list .tree-row');
      assert.ok(!(await tree(p)).some((r) => r.startsWith('    ')));
      await set('10 steps');
      await p.see(line('stepSeven'));
      assert.ok((await tree(p)).some((r) => r.trim() === 'stepSeven'));
      await p.click('.page-h [aria-label="How Many Steps"]');
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.menu-list [aria-checked=true]')].map((e) => e.querySelector('.menu-text').innerText)), ['10 steps']);
    });
    check('functions that call each other in a circle are marked as a loop and not opened for ever', async (p) => {
      await calls(p, 'sym:apps/store/src/orders/order.ts#ship');
      await p.click('.page-h [aria-label="How Many Steps"]');
      await choose(p, '6 steps');
      await p.see('.list .row-mark :: loop');
      assert.match(await p.text('.page-h'), /in a loop/);
    });
    check('a function that calls itself directly is not said to call nothing', async (p) => {
      await calls(p, 'sym:apps/store/src/steps.ts#walk');
      await wait(p, 300);
      assert.ok(!(await p.texts('.page-note')).some((t) => /lay found no calls from walk\.|walk calls nothing/.test(t)));
    });
    check('Kinds of Links: others can be added, and none says so', async (p) => {
      await calls(p, CART_TS);
      const set = async (text) => { await p.click('.page-h [aria-label="Kinds of Links"]'); await choose(p, text); };
      await p.see('.page-note');
      assert.match(await p.text('.page-note'), /Calls go from function to function: pick one that is inside it\./);
      await set('Imports');
      await p.see(line('price.ts'));
      assert.match(await p.text('.page-h'), /What cart.ts uses/);
      for (const text of ['Imports', 'Calls', 'Renders']) await set(text);
      await p.see('.page-note :: Every kind of link is switched off.');
      assert.match(await p.text('.page-h [aria-label="Kinds of Links"]'), /No links/);
    });
    check('Collapse All and Expand All, and the arrow of one row', async (p) => {
      await calls(p, MAIN);
      const all = await tree(p);
      await p.click('.page-h [aria-label="Collapse All"]');
      assert.ok(!(await tree(p)).some((r) => r.startsWith('    ')));
      await p.click('.page-h [aria-label="Expand All"]');
      assert.deepEqual(await tree(p), all);
      const total = all.indexOf('  total');
      await p.click('.list .tree-row .tree-turn', { nth: total });
      assert.equal((await tree(p)).length, all.length - 1);
      await p.click('.list .tree-row .tree-turn', { nth: total });
      assert.deepEqual(await tree(p), all);
    });
    check('a click on a row picks it and shows the place of the call under the list, not another tree', async (p) => {
      await calls(p, MAIN);
      await p.click(line('total'));
      await p.see('.details h3 :: total');
      await codeBelow(p, 'pad(total(cart.items)');
      assert.match(await p.text('.page-h'), /What main calls/);
    });
    check('the code under the list: more places one by one, the editor, and closing it', async (p) => {
      await calls(p, 'sym:apps/store/src/names/often.ts#often');
      await p.click(line('money'));
      await codeBelow(p, 'money(1)');
      const first = await p.text('.list-code .sv-src-hl');
      await p.click('.list-code [aria-label="Next Place"]');
      await p.until((first) => { const now = document.querySelector('.list-code .sv-src-hl')?.innerText.trim(); return now && now !== first; }, { args: [first] });
      await p.click('.list-code [aria-label="Previous Place"]');
      await p.until((first) => document.querySelector('.list-code .sv-src-hl')?.innerText.trim() === first, { args: [first] });
      await p.click('.list-code [aria-label="Close"]');
      await p.gone('.list-code');
      await p.click(line('money'));
      await p.see('.list-code');
      await p.click('.list-code [aria-label="Open in Editor"]');
      await wait(p, 200);
      assert.match(decodeURIComponent(p.asked.at(-1) ?? ''), /often\.ts:5/);
    });
    check('the head over the code stays where it is while the next place is read', async (p) => {
      await p.before(NET);
      await calls(p, 'sym:apps/store/src/names/often.ts#often');
      await p.click(line('money'));
      await codeBelow(p, 'money(1)');
      const top = () => p.js(() => document.querySelector('.list-code header').getBoundingClientRect().top);
      const before = await top();
      await net(p, '/api/source', 'hold');
      await p.click('.list-code [aria-label="Next Place"]');
      const meanwhile = await top();
      await net(p, '/api/source');
      assert.ok(Math.abs(meanwhile - before) < 2, `it jumps ${meanwhile - before} dots down and back`);
    });
    check('in a low window the marked line of the code under the list can be seen', async (p) => {
      await p.size(1400, 420);
      await calls(p, MAIN);
      await p.click(line('Cart'));
      await p.see('.list-code .sv-src-hl');
      await wait(p, 200);
      const seen = await p.js(() => { const r = document.querySelector('.list-code .sv-src-hl').getBoundingClientRect(); const room = document.querySelector('.list-code').getBoundingClientRect(); return r.bottom <= room.bottom + 1 && r.top >= room.top; });
      assert.ok(seen, 'only the lines before it are in sight');
    });
    check('the row that is picked stays in sight when its code opens under the list', async (p) => {
      await calls(p, 'sym:apps/store/src/cart/price.ts#money');
      await p.click('.page-h [aria-label="Show What Calls It"]');
      await p.see(line('often'));
      await p.size(1400, 420);
      await p.click('.list-code [aria-label="Close"]').catch(() => {});
      await p.gone('.list-code');
      await p.js(() => { const l = document.querySelector('.list'); l.scrollTop = 0; });
      await wait(p, 100);
      const low = await p.js(() => { const room = document.querySelector('.list').getBoundingClientRect(); const all = [...document.querySelectorAll('.list .tree-row')].filter((e) => e.getBoundingClientRect().bottom <= room.bottom); const r = all.at(-1).getBoundingClientRect(); return { x: r.left + 120, y: r.top + 10, n: all.length }; });
      assert.ok(low.n > 6, `only ${low.n} rows fit`);
      await p.click(low);
      await p.see('.list-code .sv-src-hl');
      await wait(p, 200);
      const seen = await p.js(() => { const r = document.querySelector('.list .tree-row.at')?.getBoundingClientRect(); const room = document.querySelector('.list').getBoundingClientRect(); return !!r && r.bottom <= room.bottom + 1; });
      assert.ok(seen, 'the code lies over the row that was clicked');
    });
    check('"of 60": the number of places is the number there is', async (p) => {
      await calls(p, 'sym:apps/store/src/names/often.ts#often');
      await p.click(line('money'));
      // at first it counts the few that came with the calls
      await p.until(() => /1 of 60/.test(document.querySelector('.list-code header')?.innerText ?? ''), { what: '"1 of 60" over the code' });
    });
    check('with the keys: down, up, left, right, Enter', async (p) => {
      await calls(p, MAIN);
      const all = await tree(p);
      await p.click(line('main'));
      await p.js(() => document.querySelector('.list').focus());
      for (let i = 0; i < all.indexOf('  total'); i++) await p.press('ArrowDown');
      assert.equal(await picked(p), 'total');
      await p.press('ArrowLeft');
      assert.equal((await tree(p)).length, all.length - 1);
      await p.press('ArrowRight');
      assert.equal((await tree(p)).length, all.length);
      await p.press('ArrowRight');
      assert.equal(await picked(p), 'money');
      await p.press('ArrowLeft');
      assert.equal(await picked(p), 'total');
      await p.press('ArrowLeft', { times: 2 });
      assert.equal(await picked(p), 'main');
      await p.press('End');
      assert.equal(await picked(p), all.at(-1).trim());
      await p.press('Enter');
      await p.see('.page-tab.on :: Code map');
    });
    check('a right click: start again from there, and the menu of every list', async (p) => {
      await calls(p, MAIN);
      await p.click(line('total'), { button: 'right' });
      assert.deepEqual((await menu(p)).slice(0, 4), ['Start Again from Here', '-', 'Show on the Code Map', 'Show Calls']);
      await choose(p, 'Start Again from Here');
      await p.see('.page-h-text :: What total calls');
      await p.click(line('total'), { button: 'right' });
      assert.equal((await menu(p))[0], 'Show on the Code Map');
    });
    check('a click on a file at the left shows the calls of that one', async (p) => {
      await calls(p, MAIN);
      await p.click(`.tr[data-id="${INDEX_TS}"]`);
      await p.see('.page-h-text :: What index.ts calls');
      await p.until(() => [...document.querySelectorAll('.page-note')].some((e) => /lay found no calls from index\.ts/.test(e.innerText)), { what: 'the answer about index.ts' });
      assert.match(await p.text('.page-note'), /lay found no calls from index\.ts to anything else\. Calls go from function to function: pick one that is inside it\./);
    });
    check('what was picked and is folded away: "Start at" it', async (p) => {
      await calls(p, MAIN);
      await p.click(line('money'));
      await p.see('.details h3 :: money');
      await p.click('.page-h [aria-label="Collapse All"]');
      await p.click('.page-h .text-link :: Start at money');
      await p.see('.page-h-text :: What money calls');
    });
    check('a folder has no code to show: nothing under the list, and no error', async (p) => {
      await calls(p, WEBSITE);
      await wait(p, 500);
      const words = await p.js(() => document.querySelector('.list-code')?.innerText ?? '');
      assert.ok(!words, words);
    });
    check('long names and a low, narrow window: nothing falls off, and the list can be scrolled', async (p) => {
      await calls(p, LONG_TS.replace('file:', 'sym:') + `#${LONG_NAME}`);
      for (const [w, h] of [[1400, 900], [620, 900], [900, 420]]) {
        await p.size(w, h);
        await wait(p, 100);
        assert.deepEqual(await p.cutOff(), [], `${w} by ${h}`);
        const out = await p.js(() => { const room = document.querySelector('.page-h'); return room.scrollWidth - room.clientWidth; });
        assert.ok(out <= 0, `the head is ${out} dots too wide at ${w}`);
        const text = await p.js(() => { const e = document.querySelector('.list-code header'); const t = e.querySelector('.row-text'); return t ? t.scrollHeight - e.clientHeight : 0; });
        assert.ok(text <= 0, `the path over the code is ${text} dots higher than its line at ${w}`);
      }
    });
  });

  group('About this', () => {
    const about = async (p, sel) => { await p.goto(at('summary', { sel })); await p.see('.about-page h1'); };
    const part = (p, name) => p.js((name) => { const s = [...document.querySelectorAll('.about-page section')].find((e) => e.querySelector('h2').innerText.replace(/\s*\d+$/, '').trim() === name); return s && [...s.querySelectorAll('.row')].map((e) => e.innerText.replace(/\s+/g, ' ').trim()); }, name);
    check('with nothing picked it is about the whole project, and says so', async (p) => {
      await about(p);
      assert.match(await p.text('.about-page'), /This is the whole project\. Pick a folder, a file or a class to read about that\./);
      assert.match(await p.text('.about-page'), /\d+ files, \d+ lines\. Inside: .*2 components, 1 hook/);
      assert.ok((await part(p, 'Used most'))[0].startsWith('Cart '));
      assert.equal((await part(p, 'Import cycles')).length, 6);
    });
    check('it does not list the same packages twice', async (p) => {
      await about(p);
      const [needs, outside] = [await part(p, 'Needs'), await part(p, 'Outside packages')];
      assert.notDeepEqual((needs ?? []).map((t) => t.split(' ')[0]), (outside ?? []).map((t) => t.split(' ')[0]));
    });
    check('a folder: what others use of it, what it needs, and who needs it', async (p) => {
      await about(p, CART);
      assert.equal(await p.text('.about-page h1'), 'cart');
      assert.ok((await part(p, 'Used from outside')).some((t) => t.startsWith('Cart ')));
      assert.ok((await part(p, 'Needs')).length && (await part(p, 'Needed by')).length);
      assert.ok((await part(p, 'Exported but not used')).some((t) => t.startsWith('Size')));
    });
    check('where it starts, in plain words, and a file that starts something', async (p) => {
      await about(p, STORE);
      assert.ok((await part(p, 'Where it starts')).some((t) => t.startsWith('index.ts')));
    });
    check('the words for links are plain: no "1 implements" and no "1 extends"', async (p) => {
      await about(p, CLASS);
      const words = (await part(p, 'Needs')).join('\n');
      assert.ok(!/\d+ (implements|extends|renders)\b/.test(words), words);
    });
    check('a list of more than 12 shows all after a click, and fewer again', async (p) => {
      await about(p, NAMES);
      assert.equal((await part(p, 'Exported but not used')).length, 12);
      await p.click('.about-page .some-more');
      assert.ok((await part(p, 'Exported but not used')).length > 40);
      await p.click('.about-page .some-more :: Show Fewer');
      assert.equal((await part(p, 'Exported but not used')).length, 12);
    });
    check('a click on a name goes to the page about that one, and Back returns', async (p) => {
      await about(p, CART);
      await p.click('.about-page .row-name :: Cart');
      await p.see('.about-page h1 :: Cart');
      await p.press('Alt+ArrowLeft');
      await p.see('.about-page h1 :: cart');
    });
    check('a double click goes to it on the code map', async (p) => {
      await about(p, CART);
      await p.click('.about-page .row-name :: Cart', { times: 2 });
      await p.see('.page-tab.on :: Code map');
      assert.match(await hash(p), /#Cart/);
    });
    check('a right click opens the menu of that name', async (p) => {
      await about(p, CART);
      await p.click('.about-page .row-name :: Cart', { button: 'right' });
      await choose(p, 'Copy Name');
      assert.equal(await p.copied(), 'Cart');
    });
    check('a cycle goes to the page of the import cycles', async (p) => {
      await about(p);
      await p.click('.about-page .row-text :: ring-1-left.ts, ring-1-right.ts');
      await p.see('.page-tab.on :: Import cycles');
    });
    check('it can be scrolled to its end, and at another thing it starts at the top', async (p) => {
      await p.size(1400, 420);
      await about(p);
      const box = await p.js(() => { let e = document.querySelector('.about-page'); while (e && !['auto', 'scroll'].includes(getComputedStyle(e).overflowY)) e = e.parentElement; if (!e) return; e.dataset.scrolls = '1'; return true; });
      assert.ok(box, 'it cannot be scrolled');
      assert.ok(await wheelToEnd(p, '[data-scrolls]', '.about-page .row'));
      await p.click(`.tr[data-id="chunk:apps"]`);
      await p.see('.about-page h1 :: apps');
      await wait(p, 100);
      assert.equal(await p.js(() => document.querySelector('.about-page h1').getBoundingClientRect().top > document.querySelector('.main').getBoundingClientRect().top), true, 'the heading is out of sight');
    });
    check('a very long name breaks and is not cut off, also in a narrow window', async (p) => {
      for (const w of [1400, 620]) {
        await p.size(w, 700);
        await about(p, LONG_TS);
        const out = await p.js(() => { const h = document.querySelector('.about-page h1'); const r = h.getBoundingClientRect(); return [h.scrollWidth - h.clientWidth, r.right - document.querySelector('.main').getBoundingClientRect().right]; });
        assert.ok(out[0] <= 0 && out[1] <= 0, `${out} dots too wide at ${w}`);
        assert.equal(await p.text('.about-page h1'), `${LONG_FILE}.ts`);
      }
    });
    check('something that is not there says so in plain words', async (p) => {
      p.expects('/api/summary', '/api/entity');
      await p.goto(at('summary', { sel: 'file:apps/not-there.ts' }));
      await p.until(() => /not/.test([...document.querySelectorAll('.main .error-box, .main [role=alert], .main .page-note')].map((e) => e.innerText).join()));
      const words = await p.js(() => [...document.querySelectorAll('.main .error-box, .main [role=alert], .main .page-note')].map((e) => e.innerText).join());
      assert.ok(!/entity|unknown id|404/i.test(words), words);
    });
  });

  group('Import cycles', () => {
    const cycles = async (p) => { await p.goto(at('cycles')); await p.see('.list .tree-row'); };
    const heads = (p) => p.js(() => [...document.querySelectorAll('.list .tree-row[aria-level="1"]')].map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
    const FIND = '[aria-label="Filter the cycles"]';
    check('every circle with its files, the largest first, and how many there are', async (p) => {
      await cycles(p);
      assert.equal((await heads(p)).length, 8);
      assert.match((await heads(p))[0], /^Cycle 1 .*cart\.ts.*printer\.ts 5$/);
      assert.equal(await p.text('.page-h > .dim'), '8 cycles, 19 files');
    });
    check('a circle of five files lists the way round through all five', async (p) => {
      await cycles(p);
      const steps = await p.js(() => { const rows = [...document.querySelectorAll('.list .tree-row')]; const end = rows.findIndex((e, i) => i > 0 && e.getAttribute('aria-level') === '1'); return rows.slice(1, end).map((e) => e.innerText.replace(/\s+/g, ' ')); });
      const said = steps.join(' ');
      for (const name of ['cart.ts', 'price.ts', 'order.ts', 'label.ts', 'printer.ts']) assert.ok(said.includes(name), `${name} is in the heading, and not in its ${steps.length} steps`);
    });
    check('a click on a circle folds it, and it stays folded when you come back', async (p) => {
      await cycles(p);
      const all = await p.count('.list .tree-row');
      await p.click('.list .tree-row :: Cycle 2');
      assert.equal(await p.count('.list .tree-row'), all - 2);
      await p.click('.side-bar button :: All code');
      await p.see('.code-table');
      await p.click('.side-bar button :: Import cycles');
      await p.see('.list .tree-row');
      assert.equal(await p.count('.list .tree-row'), all - 2);
      await p.click('.list .tree-row :: Cycle 2');
      assert.equal(await p.count('.list .tree-row'), all);
    });
    check('a click on a step shows the import, and picks the file', async (p) => {
      await cycles(p);
      await p.click('.list .row-name :: ring-1-left.ts');
      await p.see('.list-code .sv-src-hl');
      assert.match(await p.text('.list-code .sv-src-hl'), /import \{ right1 \} from/);
      await p.see('.details h3 :: ring-1-left.ts');
      await p.click('.list-code [aria-label="Close"]');
      await p.gone('.list-code');
    });
    check('a double click on a step goes to the code map, a right click opens its menu', async (p) => {
      await cycles(p);
      await p.click('.list .row-name :: ring-1-left.ts', { button: 'right' });
      await choose(p, 'Copy Path');
      assert.match(await p.copied(), /^apps\/store\/src\/rings\/ring-1-left\.ts(:1)?$/);
      await p.dblclick('.list .row-name :: ring-1-left.ts');
      await p.see('.page-tab.on :: Code map');
    });
    check('a right click on a heading does not open the menu of the browser', async (p) => {
      await cycles(p);
      const kept = await p.js(() => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); document.querySelector('.list .tree-row').dispatchEvent(e); return e.defaultPrevented; });
      assert.equal(kept, true);
    });
    check('the filter keeps the circles with a file of that name, and says when there is none', async (p) => {
      await cycles(p);
      await p.fill(FIND, 'RING-3');
      assert.equal((await heads(p)).length, 1);
      assert.equal(await p.text('.page-h > .dim'), '1 of 8 cycles');
      await p.fill(FIND, 'zzz');
      await p.see('.page-note :: No cycle has a file with this in its name.');
      await p.press('Escape');
      assert.equal((await heads(p)).length, 8);
    });
    check('with the keys: down, up, left goes to the heading and folds, right opens, Enter', async (p) => {
      await cycles(p);
      const all = await p.count('.list .tree-row');
      await p.js(() => document.querySelector('.list').focus());
      await p.press('ArrowDown', { times: 2 });
      await p.see('.list-code');
      await p.press('ArrowLeft');
      assert.match(await p.text('.list .tree-row.at'), /^Cycle 1/);
      await p.press('ArrowLeft');
      assert.ok((await p.count('.list .tree-row')) < all);
      await p.press('ArrowRight');
      assert.equal(await p.count('.list .tree-row'), all);
      await p.press('ArrowRight');
      assert.match(await p.text('.list .tree-row.at'), /^cart\.ts/, 'Right on an open heading goes into it, as in every tree');
    });
    check('without circles it says so', async (p) => {
      await p.before(NET);
      await p.goto(at('table'));
      await net(p, '/api/cycles', { json: [] });
      await p.goto(at('cycles'));
      await p.see('.page-note :: No files import each other in a circle.');
    });
    check('nothing is cut off at any size, and the list can be scrolled to its end', async (p) => {
      for (const [w, h] of [[1400, 900], [900, 700], [620, 420]]) {
        await p.size(w, h);
        await cycles(p);
        assert.deepEqual(await p.cutOff(), []);
        assert.deepEqual(await p.nameless(), []);
        assert.ok(await wheelToEnd(p, '.list', '.list .tree-row'), `${w} by ${h}`);
      }
    });
  });
}
