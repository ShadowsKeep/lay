/** The files at the left and the details at the right: opening, keys, menus, every fact, link and place in the code. The shop is made in code.mjs. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { APPS, CART, CART_TS, CLASS, DEEP, INDEX_TS, LONG_FILE, LONG_NAME, LONG_TS, MAIN, MONEY, NAMES, NET, ORDERS, PRICE_TS, SCREENS, SRC, STORE, TESTS, TOTAL, TO_SRC, WEBSITE, at, choose, drawn, hash, having, menu, net, row, shop, still, wait, wheelToEnd } from './code.mjs';

export const title = 'The files and the details of the code';
export const project = { folder: 'examples/system-demo', prepare: shop, args: ['--typecheck', 'on'] };

/** The rows of the list of files: "store", with the ids asked for. */
const files = (p) => p.texts('.tr .tr-name');
const ids = (p) => p.js(() => [...document.querySelectorAll('.tr[data-id]')].map((e) => e.dataset.id));
const caret = (id) => `${row(id)} .tr-caret`;
/** Opens the list of files with something picked, on a page that is quick to draw. */
const open = async (p, sel, tab = 'table') => {
  await p.goto(at(tab, { sel }));
  await p.see(sel ? `${row(sel)}.sel` : '.tr');
  if (sel) await p.see('.details h3');
};
const facts = (p) => p.js(() => Object.fromEntries([...document.querySelectorAll('.details .fact')].map((e) => [e.querySelector('dt').innerText.trim(), e.querySelector('dd').innerText.trim()])));
const pane = (name) => `.details .side-pane-h :: ${name}`;
/** The rows under a heading of the details. */
const under = (p, name) =>
  p.js((name) => {
    const head = [...document.querySelectorAll('.details .side-pane-h, .details-under .side-pane-h')].find((e) => e.innerText.trim().split('\n')[0] === name);
    return [...(head?.closest('.side-pane')?.querySelectorAll('.row') ?? [])].map((e) => e.querySelector('.row-name, .row-text').innerText);
  }, name);
const cursor = (p) => p.attr('.tr.cur', 'data-id');
const focusList = async (p, id) => {
  await p.click(row(id));
  await p.js(() => document.querySelector('.tree-list').focus());
};

export default function ({ group, check }) {
  group('The list of files', () => {
    check('at first the folders and files at the top, closed, with the number of errors in them', async (p) => {
      await open(p);
      assert.deepEqual(await files(p), ['shop-website', 'apps', 'lay.ts']);
      assert.match(await p.text(`${row(APPS)} .tr-count`), /^\d+$/);
      assert.equal(await p.count(`${row(WEBSITE)} .tr-count`), 0);
    });
    check('the arrow opens and closes a folder, and picks nothing', async (p) => {
      await open(p);
      await p.click(caret(APPS));
      await p.see(row(STORE));
      assert.equal(await p.count('.tr.sel'), 0);
      await p.click(caret(APPS));
      await p.gone(row(STORE));
    });
    check('a double click opens and closes a folder', async (p) => {
      await open(p);
      await p.dblclick(row(APPS));
      await p.see(row(STORE));
      await p.dblclick(row(APPS));
      await p.gone(row(STORE));
    });
    check('a click on a folder opens it, as in the list of files of VS Code', async (p) => {
      await open(p);
      await p.click(row(APPS));
      await p.see(row(STORE));
    });
    check('a click picks: its details, its way in the path above the page, and one row marked', async (p) => {
      await open(p);
      await p.click(row(APPS));
      await p.see('.details h3 :: apps');
      await p.see('.path-here :: apps');
      assert.equal(await p.count('.tr.sel'), 1);
      assert.equal(await p.attr(row(APPS), 'aria-selected'), 'true');
    });
    check('a double click on a file and on a function goes to it on the code map', async (p) => {
      await open(p, PRICE_TS);
      await p.dblclick(row(PRICE_TS));
      await p.see('.page-tab.on :: Code map');
      await still(p, 8);
      assert.deepEqual(await having(p, 'sel'), [PRICE_TS]);
      await p.click(caret(PRICE_TS));
      await p.dblclick(row(MONEY));
      await p.until((id) => [...document.querySelectorAll('.map .n.sel')].some((e) => e.dataset.nid === id), { args: [MONEY] });
    });
    check('folders come first, then files, both by name; a folder with one folder in it is one row', async (p) => {
      await open(p, SRC);
      await p.click(caret(SRC));
      await p.see(row(CART));
      const all = (await ids(p)).filter((id) => id.startsWith('chunk:apps/store/src/') || /^file:apps\/store\/src\/[^/]+$/.test(id));
      assert.deepEqual(all, [CART, DEEP, NAMES, ORDERS, 'chunk:apps/store/src/rings', SCREENS, ...['alone', 'index', 'steps', 'wrong-types'].map((n) => `file:apps/store/src/${n}.ts`)]);
    });
    check('a file opens into what is in it, in the order of the code, and something without anything inside has no arrow', async (p) => {
      await open(p, PRICE_TS);
      await p.click(caret(PRICE_TS));
      await p.see(row(MONEY));
      assert.deepEqual((await ids(p)).filter((id) => id.includes('price.ts#')), [TOTAL, MONEY, 'sym:apps/store/src/cart/price.ts#emptyCart']);
      assert.equal(await p.attr(row(MONEY), 'aria-expanded'), null);
      assert.equal(await p.attr(row(PRICE_TS), 'aria-expanded'), 'true');
    });
    check('what is picked elsewhere is opened to and comes into sight', async (p) => {
      await p.size(1400, 420);
      await open(p, 'file:apps/store/test/cart.test.ts');
      const seen = await p.js((id) => { const r = document.querySelector(`.tr[data-id="${id}"]`).getBoundingClientRect(); const room = document.querySelector('.tree').getBoundingClientRect(); return r.top >= room.top - 1 && r.bottom <= Math.min(room.bottom, innerHeight) + 1; }, 'file:apps/store/test/cart.test.ts');
      assert.ok(seen);
    });
    check('the red number of a row opens the problems that are in it', async (p) => {
      await open(p, NAMES);
      await p.click(`${row(NAMES)} .tr-count`);
      await p.see('.page-tab.on :: Problems');
      await p.see('.side-bar .row-text :: Inside names');
      await p.until(() => document.querySelectorAll('.main .list .tree-row[aria-level="1"]').length === 1, { what: 'the one file with problems in it' });
      assert.equal(await p.count('.list .tree-row[aria-level="1"]'), 1);
    });
    check('a file that starts something is called "entry"', async (p) => {
      await open(p, INDEX_TS);
      assert.match(await p.text(row(INDEX_TS)), /entry/);
    });
    check('the words at a row: where it is, how many files and lines', async (p) => {
      await open(p, SRC);
      assert.match(await p.attr(row(SRC), 'title'), /^apps\/store\/src\n\d+ files, \d+ lines/);
      await open(p, INDEX_TS);
      assert.match(await p.attr(row(INDEX_TS), 'title'), /^apps\/store\/src\/index.ts\n\d+ lines/);
    });
    check('what was opened stays open after a look at another place and with the side bar closed', async (p) => {
      await open(p);
      await p.click(caret(APPS));
      await p.click(caret(STORE));
      await p.see(row(SRC));
      const before = await ids(p);
      await p.press('3');
      await p.gone('.tr');
      await p.press('2');
      await p.see('.tr');
      assert.deepEqual(await ids(p), before);
      await p.press('Ctrl+B');
      await p.gone('.tr');
      await p.press('Ctrl+B');
      await p.see('.tr');
      assert.deepEqual(await ids(p), before);
    });
    check('the heading "Files" folds the list', async (p) => {
      await open(p);
      await p.click('.side-pane-h :: Files');
      await p.gone('.tr');
      await p.click('.side-pane-h :: Files');
      await p.see('.tr');
    });
  });

  group('The list of files with the keys', () => {
    check('Down and Up, Home and End move, and the page stays as it was', async (p) => {
      await open(p, STORE);
      await focusList(p, STORE);
      // the click has opened it: what is in it comes between the rows
      await p.see(row(SRC));
      await p.press('ArrowDown');
      const next = await cursor(p);
      assert.notEqual(next, STORE);
      await p.press('ArrowUp');
      assert.equal(await cursor(p), STORE);
      await p.press('End');
      assert.equal(await cursor(p), (await ids(p)).at(-1));
      await p.press('Home');
      assert.equal(await cursor(p), WEBSITE);
      await p.press('ArrowUp');
      assert.equal(await cursor(p), WEBSITE);
    });
    check('Right opens a folder and goes into it, Left closes it and goes out of it', async (p) => {
      await open(p, STORE);
      await focusList(p, STORE);
      if ((await p.attr(row(STORE), 'aria-expanded')) === 'true') await p.press('ArrowLeft');
      await p.gone(row(SRC));
      await p.press('ArrowRight');
      await p.see(row(SRC));
      assert.equal(await cursor(p), STORE);
      await p.press('ArrowRight');
      assert.equal(await cursor(p), SRC);
      await p.press('ArrowLeft');
      assert.equal(await cursor(p), STORE);
      await p.press('ArrowLeft');
      await p.gone(row(SRC));
      await p.press('ArrowLeft');
      assert.equal(await cursor(p), APPS);
    });
    check('Enter and Space pick the row', async (p) => {
      await open(p, STORE);
      await focusList(p, STORE);
      await p.press('ArrowUp');
      await p.press('Enter');
      await p.see('.details h3 :: shop-shipping');
      await p.press('Home');
      await p.press('Space');
      await p.see('.details h3 :: shop-website');
    });
    check('PageDown and PageUp go a page further, as in VS Code', async (p) => {
      await p.size(1400, 420);
      await open(p, PRICE_TS);
      await p.js(() => document.querySelector('.tree-list').focus());
      await p.press('Home');
      await p.press('PageDown');
      const far = (await ids(p)).indexOf(await cursor(p));
      assert.ok(far > 2, `the row with number ${far}`);
      await p.press('PageUp');
      assert.equal((await ids(p)).indexOf(await cursor(p)), 0);
    });
    check('typing the start of a name goes to that row, as in VS Code', async (p) => {
      await open(p);
      await focusList(p, WEBSITE);
      await p.press('l');
      assert.equal(await cursor(p), 'file:lay.ts');
    });
    check('the keys are where they went, also when the details of the row before come in late', async (p) => {
      await p.before(NET);
      await open(p);
      await net(p, '/api/entity', 'hold');
      await focusList(p, WEBSITE);
      await p.press('l');
      assert.equal(await cursor(p), 'file:lay.ts');
      await net(p, '/api/entity');
      await p.see('.details h3 :: shop-website');
      await wait(p, 200);
      assert.equal(await cursor(p), 'file:lay.ts');
    });
    check('Alt+Left goes back, also with the list in use', async (p) => {
      await open(p, STORE);
      await p.click(row(APPS));
      await p.see('.details h3 :: apps');
      await p.js(() => document.querySelector('.tree-list').focus());
      await p.press('Alt+ArrowLeft');
      await p.see('.details h3 :: store');
    });
    check('the row that the keys are on is told to a screen reader, and how deep each row is', async (p) => {
      await open(p, STORE);
      await focusList(p, STORE);
      assert.ok(await p.attr('.tree-list', 'aria-activedescendant'), 'the list does not say which row it is on');
      assert.ok(await p.attr(row(STORE), 'aria-level'), 'the row does not say how deep it is');
    });
  });

  group('The menu of a file', () => {
    check('on a folder: its rows, and no "Open in Editor"', async (p) => {
      await open(p, SRC);
      await p.click(row(SRC), { button: 'right' });
      assert.deepEqual(await menu(p), ['Show on the Code Map', 'Show Calls', 'About This', '-', 'Copy Name', 'Copy Path']);
      await p.press('Escape');
      await p.gone('.menu-list');
    });
    check('a folder has a path to copy, as in VS Code', async (p) => {
      await open(p, SRC);
      await p.click(row(SRC), { button: 'right' });
      await choose(p, 'Copy Path');
      assert.equal(await p.copied(), 'apps/store/src');
    });
    check('on a file: its rows, and what they copy', async (p) => {
      await open(p, PRICE_TS);
      await p.click(row(PRICE_TS), { button: 'right' });
      assert.deepEqual(await menu(p), ['Show on the Code Map', 'Show Calls', 'About This', '-', 'Open in Editor', '-', 'Copy Name', 'Copy Path']);
      await choose(p, 'Copy Name');
      assert.equal(await p.copied(), 'price.ts');
      await p.click(row(PRICE_TS), { button: 'right' });
      await choose(p, 'Copy Path');
      assert.equal(await p.copied(), 'apps/store/src/cart/price.ts');
    });
    check('"Open in Editor" on a function opens the file at its line', async (p, server) => {
      await open(p, PRICE_TS);
      await p.click(caret(PRICE_TS));
      await p.click(row(MONEY), { button: 'right' });
      await choose(p, 'Open in Editor');
      await wait(p, 300);
      assert.match(decodeURIComponent(p.asked.at(-1) ?? ''), new RegExp(`${path.basename(server.project)}/apps/store/src/cart/price\\.ts:9`));
    });
    check('Show on the Code Map, Show Calls and About This open that page for it', async (p) => {
      for (const [text, tab, sign] of [['Show Calls', 'Calls', '.page-h :: What total calls'], ['About This', 'About total', '.about-page h1 :: total'], ['Show on the Code Map', 'Code map', `.map .n[data-nid="${TOTAL}"].sel`]]) {
        await open(p, TOTAL);
        await p.click(row(TOTAL), { button: 'right' });
        await choose(p, text);
        await p.see(`.page-tab.on :: ${tab}`);
        await p.see(sign);
      }
    });
    check('a right click beside the rows does not open the menu of the browser', async (p) => {
      await open(p);
      const kept = await p.js(() => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); document.querySelector('.tree').dispatchEvent(e); return e.defaultPrevented; });
      assert.equal(kept, true);
    });
  });

  group('The details of one thing', () => {
    check('with nothing picked it says what to do', async (p) => {
      await open(p);
      await p.see('.details .side-note :: Pick a file, a class or a function to see its details here.');
    });
    check('a class: its kind, file, lines, numbers, how it is written and what is said above it', async (p) => {
      await open(p, CLASS);
      const all = await facts(p);
      assert.equal(all.Kind, 'class, exported');
      assert.equal(all.File, 'apps/store/src/cart/cart.ts:14');
      assert.equal(all.Lines, '13');
      assert.equal(await p.text('.details .signature'), 'export class Cart extends Basket implements Priced');
      assert.equal(await p.text('.details .doc-text'), 'What a customer is about to buy.');
    });
    check('"Uses" of a class counts what it builds on: its links say it uses 2', async (p) => {
      await open(p, CLASS);
      assert.match(await p.text('.details .links-h'), /2 from it/);
      assert.notEqual((await facts(p)).Uses, '0');
    });
    check('a folder says what uses it and what it uses, and is not without links', async (p) => {
      await open(p, CART);
      const all = await facts(p);
      assert.equal(all.Kind, 'folder');
      assert.equal(all.Folder, 'apps/store/src/cart');
      assert.notDeepEqual([all['Used by'], all.Uses, await p.text('.details .links-h .dim')], ['0', '0', 'none']);
    });
    check('how a short function is written ends in no "=>"', async (p) => {
      await open(p, MONEY);
      assert.equal(await p.text('.details .signature'), 'export const money = (cents: number): number');
    });
    check('a hook, a component, an interface, a type and an enum say what they are', async (p) => {
      for (const [id, kind] of [['screens/use-cart.ts#useCart', 'hook'], ['screens/page.tsx#Page', 'component'], ['cart/item.ts#Item', 'interface'], ['cart/item.ts#Size', 'type'], ['cart/item.ts#Colour', 'enum']]) {
        await open(p, `sym:apps/store/src/${id}`);
        await p.see(`.details h3 :: ${id.split('#')[1]}`);
        assert.equal((await facts(p)).Kind, `${kind}, exported`);
      }
    });
    check('a click on its file shows the code around it with its line marked, and again hides it', async (p) => {
      await open(p, MONEY);
      await p.click('.details .fact .text-link');
      await p.see('.details .sv-src-hl');
      assert.match(await p.text('.details .sv-src-hl'), /export const money/);
      assert.equal(await p.attr('.details .fact .text-link', 'aria-expanded'), 'true');
      await p.click('.details .fact .text-link');
      await p.gone('.details .sv-src');
    });
    check('the sign beside its file opens the editor at the line', async (p) => {
      await open(p, MONEY);
      await p.click('.details .fact [aria-label="Open in Editor"]');
      await wait(p, 200);
      assert.match(decodeURIComponent(p.asked.at(-1) ?? ''), /apps\/store\/src\/cart\/price\.ts:9/);
    });
    check('the three buttons under it: the map, the calls, and about it', async (p) => {
      for (const [text, tab] of [['Show on the Code Map', 'Code map'], ['Show Calls', 'Calls'], ['About This', 'About total']]) {
        await open(p, TOTAL);
        await p.click(`.details .btn :: ${text}`);
        await p.see(`.page-tab.on :: ${tab}`);
        assert.match(await hash(p), /price.ts#total/);
      }
    });
    check('More Actions: the same menu as in the list, and the id to copy', async (p) => {
      await open(p, MONEY);
      await p.click('.details .thing-h [aria-label="More Actions..."]');
      assert.deepEqual(await menu(p), ['Show on the Code Map', 'Show Calls', 'About This', '-', 'Open in Editor', '-', 'Copy Name', 'Copy Path', 'Copy Id']);
      await choose(p, 'Copy Path');
      assert.equal(await p.copied(), 'apps/store/src/cart/price.ts:9');
      await p.click('.details .thing-h [aria-label="More Actions..."]');
      await choose(p, 'Copy Id');
      assert.equal(await p.copied(), MONEY);
    });
    check('Inside: a click on what is in it picks that', async (p) => {
      await open(p, CLASS);
      assert.deepEqual(await under(p, 'Inside'), ['Cart.add', 'Cart.cost', 'Cart.send']);
      await p.click('.details .row-name :: Cart.cost');
      await p.see('.details h3 :: Cart.cost');
      await p.press('Alt+ArrowLeft');
      await p.see('.details h3 :: Cart');
    });
    check('a long list inside shows the first 40, then all, and fewer again', async (p) => {
      await open(p, 'file:apps/store/src/names/holds-many.ts');
      assert.equal((await under(p, 'Inside')).length, 40);
      await p.click('.details .some-more :: Show All 45');
      assert.equal((await under(p, 'Inside')).length, 45);
      await p.click('.details .some-more :: Show Fewer');
      assert.equal((await under(p, 'Inside')).length, 40);
    });
    check('Problems: the first 20, all of them, and the way to the Problems page', async (p) => {
      await open(p, 'file:apps/store/src/names/lacks-many.ts');
      assert.equal((await under(p, 'Problems')).length, 20);
      await p.click('.details .some-more');
      assert.ok((await under(p, 'Problems')).length >= 24);
      await p.click('.details .text-link :: Show in the Problems Page');
      await p.see('.page-tab.on :: Problems');
      await p.see('.side-bar .row-text :: Inside lacks-many.ts');
    });
    check('a problem opens to its whole text and the code, and what it is about can be picked', async (p) => {
      await open(p, CART_TS);
      await p.click('.details .row-text :: Rule "the cart knows no orders": apps/store/src/cart/cart.ts calls ship (apps/store/src/orders/order.ts)');
      await p.see('.details .site-code .sv-src-hl');
      assert.match(await p.text('.details .site-code .sv-src-hl'), /return ship/);
      await p.click('.details .site-code .row-name :: ship');
      await p.see('.details h3 :: ship');
    });
    check('a double click on a problem opens the editor at its line', async (p) => {
      await open(p, INDEX_TS);
      await p.click('.details .row-text :: Cannot find module \'./missing-file\'', { times: 2 });
      await wait(p, 200);
      assert.match(decodeURIComponent(p.asked.at(-1) ?? ''), /index\.ts:6/);
    });
    check('every heading folds, and stays folded for the next thing', async (p) => {
      await open(p, CLASS);
      await p.click(pane('Inside'));
      assert.deepEqual(await under(p, 'Inside'), []);
      await p.click(row(CART_TS));
      await p.see('.details h3 :: cart.ts');
      assert.equal(await p.attr(pane('Inside'), 'aria-expanded'), 'false');
      await p.click(pane('Inside'));
      assert.ok((await under(p, 'Inside')).length > 0);
    });
    check('an outside package: who uses it, and nothing about a map that does not show it', async (p) => {
      await p.goto(at('table', { sel: 'ext:left-pad' }));
      await p.see('.details h3 :: left-pad');
      assert.equal((await facts(p)).Kind, 'outside package');
      assert.equal(await p.count('.details .btn :: Show on the Code Map'), 0);
      await p.click('.details .thing-h [aria-label="More Actions..."]');
      assert.ok(!(await menu(p)).includes('Show on the Code Map'), 'the menu offers what the buttons leave out');
    });
    check('something that is not there says so in plain words', async (p) => {
      p.expects('/api/entity');
      await p.goto(at('table', { sel: 'file:apps/store/src/not-there.ts' }));
      await p.until(() => /no longer in the scan/.test(document.querySelector('.details')?.innerText ?? ''));
    });
  });

  group('The links in the details', () => {
    check('for each kind a heading in words, with who and where', async (p) => {
      await open(p, CLASS);
      const heads = await p.js(() => [...document.querySelectorAll('.details .side-pane-h')].map((e) => e.innerText.trim().split('\n')[0]));
      for (const name of ['Problems', 'Inside', 'Exported by', 'Called by', 'Referenced by', 'Extends', 'Implements']) assert.ok(heads.includes(name), `${name} is not in ${heads}`);
      assert.deepEqual(await under(p, 'Extends'), ['Basket']);
    });
    check('imports of only types, that run later, and that pass on, say so', async (p) => {
      await open(p, INDEX_TS);
      const words = await p.text('.details');
      assert.match(words, /when it runs/);
      assert.match(words, /passed on/);
      await open(p, PRICE_TS);
      await p.until(() => /types only/.test(document.querySelector('.details').innerText));
    });
    check('a click on one picks it, and a double click shows that one on the code map', async (p) => {
      await open(p, CLASS);
      await p.click('.details .row-name :: emptyCart');
      await p.see('.details h3 :: emptyCart');
      await open(p, CLASS);
      await p.click('.details .row-name :: emptyCart', { times: 2 });
      await p.see('.page-tab.on :: Code map');
      assert.match(await hash(p), /sel=sym:apps\/store\/src\/cart\/price.ts#emptyCart/);
    });
    check('a right click on one opens the menu for that one', async (p) => {
      await open(p, CLASS);
      await p.click('.details .row-name :: emptyCart', { button: 'right' });
      await choose(p, 'Copy Path');
      assert.equal(await p.copied(), 'apps/store/src/cart/price.ts:11');
      await p.see('.details h3 :: Cart');
    });
    check('"Code Lines under Links": none, the first, and all', async (p) => {
      await open(p, MONEY);
      const set = async (text) => { await p.click('.details [aria-label="Code Lines under Links"]'); await choose(p, text); };
      const often = () => p.js(() => [...document.querySelectorAll('.details .rows > div')].find((e) => e.querySelector('.row-name')?.innerText === 'often').querySelectorAll('.site').length);
      assert.equal(await often(), 1);
      await set('No Code Lines');
      assert.equal(await p.count('.details .site'), 0);
      await p.see('.details .some-more :: 60 places in the code');
      await set('First Code Line of Each');
      assert.equal(await often(), 1);
      await p.click('.details [aria-label="Code Lines under Links"]');
      assert.equal(await p.js(() => document.querySelector('.menu-list [aria-checked=true] .menu-text, .menu-list [aria-checked=true].menu-text')?.innerText ?? [...document.querySelectorAll('.menu-list [aria-checked=true]')].map((e) => e.innerText.trim())[0]), 'First Code Line of Each');
    });
    check('"All Code Lines" shows all of them, not the first five', async (p) => {
      await open(p, MONEY);
      await p.click('.details [aria-label="Code Lines under Links"]');
      await choose(p, 'All Code Lines');
      await p.until(() => [...document.querySelectorAll('.details .rows > div')].find((e) => e.querySelector('.row-name')?.innerText === 'often').querySelectorAll('.site').length === 60, { what: 'the 60 places of "often"' });
    });
    check('"Show 59 More Places" reads and shows the rest', async (p) => {
      await open(p, MONEY);
      await p.click('.details .some-more :: Show 59 More Places');
      await p.until(() => document.querySelectorAll('.details .site').length >= 60);
    });
    check('a place opens to the code around it, and the sign beside it opens the editor', async (p) => {
      await open(p, MONEY);
      await p.click('.details .site-line', { nth: 2 });
      await p.see('.details .site-code .sv-src-hl');
      await p.click('.details .site .icon-button', { nth: 0 });
      await wait(p, 200);
      assert.match(decodeURIComponent(p.asked.at(-1) ?? ''), /price\.ts:9/);
    });
    check('a right click on a place: open it, or copy where it is', async (p) => {
      await open(p, MONEY);
      await p.click('.details .site-line', { button: 'right' });
      assert.deepEqual(await menu(p), ['Open in Editor', 'Copy Path']);
      await choose(p, 'Copy Path');
      assert.equal(await p.copied(), 'apps/store/src/cart/price.ts:9');
    });
    check('many links of one kind: the first 30, and all after a click', async (p) => {
      await open(p, 'file:apps/store/src/names/holds-many.ts');
      assert.equal((await under(p, 'Exports')).length, 30);
      await p.click('.details .some-more :: Show All 45', { nth: -1 });
      assert.equal((await under(p, 'Exports')).length, 45);
    });
    check('code that cannot be read says so in plain words', async (p) => {
      await p.before(NET);
      await open(p, MONEY);
      await net(p, '/api/source', { status: 404, json: { error: 'file not found: apps/store/src/cart/price.ts' } });
      await p.click('.details .fact .text-link');
      await p.until(() => /not found/i.test(document.querySelector('.details .sv-src-msg')?.innerText ?? ''));
      const words = await p.text('.details .thing-h .system-view');
      assert.ok(!/excerpt/.test(words), words);
    });
  });

  group('The details of a line of the map', () => {
    const edge = [CART_TS, PRICE_TS];
    const show = async (p, pair = edge) => { await p.goto(at('map', { open: [...TO_SRC, CART], edge: pair })); await p.see('.details .link-down'); };
    check('it stays there, without a blink, while a folder on the map is opened or closed', async (p) => {
      await show(p);
      await wait(p, 600);
      await p.js(() => { window.gone = 0; const look = () => { if (!document.querySelector('.details .link-down')) window.gone++; requestAnimationFrame(look); }; look(); });
      const before = await p.count('.map .n');
      await p.click('.map .n:not(.open) .n-toggle');
      await p.until((n) => document.querySelectorAll('.map .n').length !== n, { args: [before], what: 'the folder to open' });
      await wait(p, 500);
      assert.equal(await p.js('window.gone'), 0);
    });
    check('its two ends, how many links, and where each is in the code', async (p) => {
      await show(p);
      assert.deepEqual((await p.texts('.details .thing-h .row-name')), ['cart.ts', 'price.ts']);
      assert.equal(await p.text('.details .link-down'), '1 import, 2 calls');
      assert.match(await p.text('.details .thing-h'), /3 links in 3 places in the code\./);
      assert.deepEqual(await under(p, 'Calls'), ['Cart.cost', 'Cart.cost']);
    });
    check('"Show the Other Direction", and back', async (p) => {
      await show(p);
      await p.click('.details .btn :: Show the Other Direction');
      await p.until(() => document.querySelector('.details .thing-h .row-name')?.innerText === 'price.ts');
      await p.click('.details .btn :: Show the Other Direction');
      await p.until(() => document.querySelector('.details .thing-h .row-name')?.innerText === 'cart.ts');
    });
    check('when nothing goes the other way it says so, and the way back is still there', async (p) => {
      p.expects('/api/edge');
      await show(p, [CART_TS, 'file:apps/store/src/cart/item.ts']);
      await p.click('.details .btn :: Show the Other Direction');
      // it is gone from the click until the answer
      await p.see('.details .btn :: Show the Other Direction');
      assert.match(await p.text('.details'), /Nothing links|no links/i);
    });
    check('an end that is clicked is picked', async (p) => {
      await show(p);
      await p.click('.details .thing-h .row-name :: price.ts');
      await p.see('.details h3 :: price.ts');
    });
  });

  group('How the details and the files look', () => {
    check('with the close sign they go, and come back with their key and their button', async (p) => {
      await open(p, CLASS);
      await p.click('.details [aria-label^="Hide the details"]');
      await p.gone('.details');
      await p.press('Ctrl+Alt+B');
      await p.see('.details');
    });
    check('in a narrower window they stand under the page: they open and close with a click on their heading', async (p) => {
      await p.size(900, 700);
      await p.goto(at('table', { sel: CLASS }));
      await p.see('.details-under > .side-pane-h');
      assert.equal(await p.count('.details-under .code-details'), 0);
      await p.click('.details-under > .side-pane-h');
      await p.see('.details-under h3 :: Cart');
      await p.click('.details-under > .side-pane-h');
      await p.gone('.details-under .code-details');
    });
    check('long details can be scrolled to their end, beside the page and under it, also in a low window', async (p) => {
      await open(p, CLASS);
      await p.size(1400, 420);
      assert.ok(await wheelToEnd(p, '.details .code-details', '.details .code-details .row, .details .code-details .site'), 'beside the page');
      await p.size(900, 420);
      await p.see('.details-under > .side-pane-h');
      if (!(await p.count('.details-under .code-details'))) await p.click('.details-under > .side-pane-h');
      await p.see('.details-under .code-details .row');
      assert.ok(await wheelToEnd(p, '.details-under .code-details', '.details-under .code-details .row, .details-under .code-details .site'), 'under the page');
    });
    check('a long list of files can be scrolled to its end, also in a low window', async (p) => {
      await p.size(1400, 420);
      await open(p, PRICE_TS);
      assert.ok(await wheelToEnd(p, '.tree', '.tr'));
    });
    for (const sel of [LONG_TS, `${LONG_TS.replace('file:', 'sym:')}#${LONG_NAME}`])
      check(`a very long name (${sel.startsWith('file') ? 'a file' : 'a function'}): nothing is pushed out, and the whole name can be read`, async (p) => {
        for (const w of [1400, 620]) {
          await p.size(w, 700);
          await p.goto(at('table', { sel }));
          const box = w === 1400 ? '.details' : '.details-under';
          await p.see(w === 1400 ? '.details h3' : '.details-under > .side-pane-h');
          if (w === 620 && !(await p.count('.details-under h3'))) await p.click('.details-under > .side-pane-h');
          await p.see(`${box} h3`);
          assert.deepEqual(await p.cutOff(), []);
          const out = await p.js((box) => { const room = document.querySelector(`${box} .code-details`); return room.scrollWidth - room.clientWidth; }, box);
          assert.ok(out <= 0, `${out} dots wider than there is room`);
          const name = sel.includes('#') ? LONG_NAME : `${LONG_FILE}.ts`;
          const said = await p.js((box) => { const e = document.querySelector(`${box} h3 .row-text`); return e.scrollWidth <= e.clientWidth ? e.innerText : e.title; }, box);
          assert.equal(said, name);
        }
      });
    check('eight folders deep the name can still be read', async (p) => {
      await open(p, 'sym:apps/store/src/deep/north/south/east/west/up/down/bottom.ts#bottom');
      const wide = await p.js(() => document.querySelector('.tr.sel .tr-name').getBoundingClientRect().width);
      assert.ok(wide > 30, `${wide} dots`);
    });
  });

  group('When something goes wrong', () => {
    check('while a folder is read it says so under it, and an error says what is wrong in plain words', async (p) => {
      await p.before(NET);
      await open(p);
      await net(p, '/api/tree', 'hold');
      await p.click(caret(APPS));
      await p.see('.tr-status :: Reading…');
      await net(p, '/api/tree');
      await p.see(row(STORE));
      await net(p, '/api/tree', 'fail');
      await p.click(caret(STORE));
      await p.see('.tr-status');
      await p.until(() => /Could not be read/.test(document.querySelector('.tr-status')?.innerText ?? ''));
      const words = await p.text('.tr-status');
      assert.ok(!/fetch|network error/i.test(words), words);
      await net(p, '/api/tree');
      await p.click(caret(STORE));
      await p.click(caret(STORE));
      await p.see(row(SRC));
    });
    check('without any files it says so', async (p) => {
      await p.before(NET);
      await p.before(`addEventListener('DOMContentLoaded', () => window.__net('/api/tree', { json: [] }))`);
      await p.goto(at('table'));
      await p.see('.tree :: No files were found.');
    });
    check('details that cannot be read say what is wrong, and can be asked again', async (p) => {
      await p.before(NET);
      await open(p);
      await net(p, '/api/entity', 'fail');
      await p.click(row(APPS));
      await p.see('.details [role=alert], .details .error-box');
      const words = await p.text('.details .code-details');
      assert.ok(!/fetch|network error/i.test(words), words);
      await net(p, '/api/entity');
      await p.click('.details button :: Try Again');
      await p.see('.details h3 :: apps');
    });
    check('many quick clicks end at the last one', async (p) => {
      await open(p, MONEY);
      for (const id of [PRICE_TS, MONEY, TOTAL, PRICE_TS, TOTAL]) await p.click(row(id));
      await p.see('.details h3 :: total');
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.tr.sel')].map((e) => e.dataset.id)), [TOTAL]);
    });
    check('"Show on the Code Map" shows a test too when the tests are not drawn', async (p) => {
      await p.before(`localStorage.setItem('lay.settings', JSON.stringify({ 'codeMap.hideTests': true }))`);
      await p.goto(at('table', { sel: 'file:apps/store/test/cart.test.ts' }));
      await p.see('.details h3 :: cart.test.ts');
      await p.click('.details button :: Show on the Code Map');
      await p.see('.page-tab.on :: Code map');
      await p.until(
        () => {
          const there = [...document.querySelectorAll('.map .n')].some((e) => e.dataset.nid === 'file:apps/store/test/cart.test.ts');
          return there || /test/i.test([...document.querySelectorAll('.map .page-note, .map [role=status], .notice, .toast')].map((e) => e.innerText).join());
        },
        { what: 'the test on the map, or a word about why it is not there' },
      );
    });
    check('the whole project has no button to show it on the map, where it has no box', async (p) => {
      await p.goto(at('table', { sel: 'project:.' }));
      await p.see('.details h3 :: system-demo');
      assert.ok(!(await p.texts('.details button')).includes('Show on the Code Map'));
    });
  });
}
