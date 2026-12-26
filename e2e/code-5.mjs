/** The changes: the shop of code.mjs, compared with an older version of itself. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { APPS, LONG_FILE, NET, SRC, STORE, at, choose, hash, menu, net, shop, still, tick, wait, wheelToEnd } from './code.mjs';

export const title = 'The changes';

/** The shop as it was is saved with Git, and then the files are changed: some of everything. */
function changed(project) {
  const { file } = shop(project);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=none', ...args], { cwd: project, stdio: 'ignore', windowsHide: true });
  git('init', '--template=', '--initial-branch=main');
  git('add', '--all');
  git('commit', '--message', 'The shop as it was');
  const edit = (name, from, to) => {
    const at = path.join(project, name);
    const text = readFileSync(at, 'utf8');
    if (!text.includes(from)) throw new Error(`${name} has no ${from}`);
    writeFileSync(at, text.replace(from, to));
  };
  rmSync(path.join(project, 'apps/store/src/alone.ts'));
  file('apps/store/src/cart/gift.ts', "import { money } from './price';", '', 'export const gift = (cents: number): number => money(cents) / 2;');
  file('apps/store/src/missing-file.ts', 'export const gone = 1;');
  edit('apps/store/src/cart/price.ts', 'emptyCart(): Cart {', 'emptyCart(name?: string): Cart {');
  edit('apps/store/src/screens/page.tsx', "import { Button } from './button';", "import { Button } from './button';\nimport { ship } from '../orders/order';\nimport { nowhere } from './nowhere';\n\nexport const sent = (): string => ship(nowhere);");
  edit('apps/store/src/orders/order.ts', "import { emptyCart } from '../cart/price';\n", '');
  edit('apps/store/src/orders/order.ts', '`${cost} of ${emptyCart().size()}`', '`${cost}`');
  edit(`apps/store/src/names/${LONG_FILE}.ts`, 'theFirstOfItsManyArguments: number,', 'theFirstOfItsManyArguments: number, oneArgumentMoreThanItHadBefore: boolean,');
}

export const project = { folder: 'examples/system-demo', prepare: changed, args: ['--diff', 'HEAD', '--typecheck', 'on'] };
const LIST = '.main .list';
const changes = async (p) => { await p.goto(at('diff')); await p.see(`${LIST} .tree-row`, { ms: 20000 }); await wait(p, 150); };
const name = (text) => `${LIST} .row-name :: ${text}`;
const head = (text) => `${LIST} .tree-row[aria-level="1"] span :: ${text}`;
const code = (p) => p.js(() => document.querySelector('.main .list-code')?.innerText.replace(/\s+/g, ' ') ?? '');
/** All rows, from the top to the end of the list: "2 gift.ts apps/store/src/cart A". */
async function rows(p) {
  const all = new Map();
  await p.js(() => { document.querySelector('.main .list').scrollTop = 0; });
  for (let y = 0; y < 2000; y += 300) {
    await p.js((y) => { document.querySelector('.main .list').scrollTop = y; }, y);
    await wait(p, 40);
    for (const [id, text] of await p.js(() => [...document.querySelectorAll('.main .tree-row')].map((r) => [r.id, `${r.getAttribute('aria-level')} ${r.innerText.replace(/\s+/g, ' ').trim()}`]))) all.set(id, text);
  }
  await p.js(() => { document.querySelector('.main .list').scrollTop = 0; });
  await wait(p, 40);
  return [...all.values()];
}

export default function ({ group, check }) {
  group('The list', () => {
    check('seven sections, each with how much is in it: new notes are not called broken', async (p) => {
      await changes(p);
      assert.deepEqual((await rows(p)).filter((r) => r.startsWith('1 ')), ['1 Newly Broken 1 problem', '1 New Notes 3 notes', '1 Fixed 3 problems', '1 Links between Folders 1 added, 1 removed', '1 Files and Folders 2 added, 1 removed, 4 changed', '1 Functions and Types 3 added, 2 removed, 3 changed', '1 Links in the Code 9 added, 6 removed']);
    });
    check('what is new, changed and gone has the letter of Git', async (p) => {
      await changes(p);
      const all = await rows(p);
      for (const row of ['2 gift.ts apps/store/src/cart A', '2 alone.ts apps/store/src D', '2 price.ts apps/store/src/cart M', '2 emptyCart signature and code M', '2 screens orders 2 links A', '2 orders cart 3 links before D', '2 gift money calls A']) assert.ok(all.includes(row), `"${row}" is not in the list`);
      assert.equal(await p.attr(`${LIST} .mark-A`, 'title'), 'Added');
      assert.match(await p.js(() => getComputedStyle([...document.querySelectorAll('.main .row-name')].find((e) => e.innerText === 'alone.ts')).textDecorationLine), /line-through/);
    });
    check('the names of the two versions are plain words', async (p) => {
      await changes(p);
      const words = await p.text('.main .page-h');
      assert.match(words, /your files now/);
      assert.ok(!/git:/.test(words), words);
    });
    check('the signs of the problems have their colour, as in the list of problems', async (p) => {
      await changes(p);
      const [red, green] = await p.js(() => getComputedStyle(document.querySelector('.main .tree-row.tone-error .icon')).color.match(/\d+/g).map(Number));
      assert.ok(red > green + 40, 'the sign of an error is grey');
    });
    check('the signs of the problems stand on the line of their text', async (p) => {
      await changes(p);
      const off = await p.js(() => {
        const row = document.querySelector('.main .tree-row.tone-error');
        const mid = (e) => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; };
        return Math.abs(mid(row.querySelector('.icon')) - mid(row));
      });
      assert.ok(off < 1.5, `${off} dots too high`);
    });
    check('a circle that was made smaller is not called newly broken', async (p) => {
      await changes(p);
      const all = await rows(p);
      const broken = all.slice(1, all.findIndex((r) => r.startsWith('1 Fixed')));
      assert.deepEqual(broken.filter((r) => r.includes('Import cycle')), [], 'the circle of five was cut in two smaller ones: nothing new is broken');
    });
    check('a click on a section folds it, and again opens it; it stays folded when you come back', async (p) => {
      await changes(p);
      await p.click(head('Newly Broken'));
      assert.equal(await p.attr(`${LIST} .tree-row`, 'aria-expanded'), 'false');
      assert.match((await p.texts(`${LIST} .tree-row`))[1], /^New Notes/);
      await p.goto(at('table'));
      await p.see('.code-table');
      await changes(p);
      assert.equal(await p.attr(`${LIST} .tree-row`, 'aria-expanded'), 'false');
      await p.click(head('Newly Broken'));
      assert.equal(await p.attr(`${LIST} .tree-row`, 'aria-expanded'), 'true');
    });
    check('a changed function: how it was and how it is, its code, and its details', async (p) => {
      await changes(p);
      await p.click(name('emptyCart'));
      await p.see('.main .list-code .sv-src-hl');
      assert.match(await code(p), /- export function emptyCart\(\): Cart \+ export function emptyCart\(name\?: string\): Cart/);
      await p.see('.details h3 :: emptyCart');
      await p.click('.main .list-code [aria-label="Close"]');
      await p.gone('.main .list-code');
    });
    check('the row that is picked stays in sight when its code opens under the list', async (p) => {
      await changes(p);
      await p.click(name('emptyCart'));
      await p.see('.main .list-code .sv-src-hl');
      await wait(p, 200);
      const seen = await p.js(() => { const r = document.querySelector('.main .tree-row.at')?.getBoundingClientRect(); const room = document.querySelector('.main .list').getBoundingClientRect(); return !!r && r.top >= room.top - 1 && r.bottom <= room.bottom + 1; });
      assert.ok(seen, 'the code lies over the row that was clicked');
    });
    check('a new problem shows its line, a fixed one where it was', async (p) => {
      await changes(p);
      await p.click(`${LIST} .row-name :: Cannot find module './nowhere'`);
      await p.see('.main .list-code .sv-src-hl');
      assert.match(await p.text('.main .list-code .sv-src-hl'), /nowhere/);
      await p.click(`${LIST} .row-name :: Cannot find module './missing-file'`);
      await p.until(() => /It was here in the older version: apps\/store\/src\/index\.ts:6/.test(document.querySelector('.main .list-code')?.innerText.replace(/\s+/g, ' ') ?? ''));
    });
    check('a link that is gone shows where it was, a new one its line', async (p) => {
      await changes(p);
      await wheelToEnd(p, LIST, '.main .list .tree-row');
      await p.click(`${LIST} .tree-row[title^="order.ts imports price.ts"]`);
      await p.until(() => /older version/.test(document.querySelector('.main .list-code')?.innerText ?? ''));
      assert.match(await code(p), /order\.ts:1 import \{ emptyCart \} from/);
    });
    check('a file that is gone answers a click', async (p) => {
      await changes(p);
      await p.click(name('price.ts'));
      await p.see('.details h3 :: price.ts');
      await p.click(name('alone.ts'));
      await wait(p, 300);
      const [under, beside] = [await code(p), await p.text('.details h3')];
      assert.ok(under || beside === 'alone.ts', `nothing is shown about alone.ts, and the details are still those of ${beside}`);
    });
    check('a double click goes to it on the code map', async (p) => {
      await changes(p);
      await p.dblclick(name('gift.ts'));
      await p.see('.page-tab.on :: Code map');
      assert.match(await hash(p), /gift\.ts/);
    });
    check('a right click opens the menu of the code', async (p) => {
      await changes(p);
      await p.click(name('gift.ts'), { button: 'right' });
      assert.deepEqual(await menu(p), ['Show on the Code Map', 'Show Calls', 'About This', '-', 'Open in Editor', '-', 'Copy Name', 'Copy Path']);
      await choose(p, 'Copy Path');
      assert.match(await p.copied(), /^apps\/store\/src\/cart\/gift\.ts/);
    });
    check('a right click on what is gone: its name and path can still be copied', async (p) => {
      await changes(p);
      await p.click(name('alone.ts'), { button: 'right' });
      await p.see('.menu-list', { ms: 1500 });
      await choose(p, 'Copy Path');
      assert.match(await p.copied(), /alone\.ts/);
    });
    check('with the keys: down, up, left, right, Enter', async (p) => {
      await changes(p);
      await p.click(name("Cannot find module './nowhere'"));
      await p.press('ArrowUp');
      assert.match(await p.text(`${LIST} .tree-row.at`), /^Newly Broken/);
      await p.press('ArrowLeft');
      assert.equal(await p.attr(`${LIST} .tree-row.at`, 'aria-expanded'), 'false');
      await p.press('ArrowRight');
      assert.equal(await p.attr(`${LIST} .tree-row.at`, 'aria-expanded'), 'true');
      await p.press('ArrowDown');
      await p.press('ArrowLeft');
      assert.match(await p.text(`${LIST} .tree-row.at`), /^Newly Broken/);
      await p.press('ArrowDown');
      await p.press('Enter');
      await p.see('.page-tab.on :: Code map');
    });
    check('it can be scrolled to its end, also in a low and in a narrow window', async (p) => {
      for (const [w, h] of [[1400, 900], [1400, 420], [620, 700]]) {
        await p.size(w, h);
        await changes(p);
        assert.ok(await wheelToEnd(p, LIST, '.main .list .tree-row'), `${w} by ${h}`);
      }
    });
    check('nothing is cut off or nameless, dark, light and narrow', async (p) => {
      for (const how of ['dark', 'light']) {
        await p.scheme(how);
        for (const w of [1400, 620]) {
          await p.size(w, 900);
          await changes(p);
          await p.click(name('emptyCart'));
          await p.see('.main .list-code .sv-src-hl');
          assert.deepEqual(await p.cutOff(), [], `${how} ${w}`);
          assert.deepEqual(await p.nameless(), [], `${how} ${w}`);
        }
      }
    });
  });

  group('The side bar', () => {
    check('a section with how many are in it; a click goes there, also when it was folded', async (p) => {
      await p.size(1400, 420);
      await changes(p);
      assert.deepEqual((await p.texts('.side-bar .rows .row')).map((t) => t.replace(/\s+/g, ' ')), ['Newly Broken 1', 'New Notes 3', 'Fixed 3', 'Links between Folders 2', 'Files and Folders 7', 'Functions and Types 8', 'Links in the Code 15']);
      // the click marks the last row at first, and a frame later the section
      const marked = (name) => p.until((name) => document.querySelector('.main .list .tree-row.at')?.innerText.trim().startsWith(name), { args: [name], what: `"${name}" to be the marked row` });
      await p.click(head('Fixed'));
      await p.click('.side-bar .rows .row-text :: Fixed');
      await marked('Fixed');
      assert.equal(await p.attr(`${LIST} .tree-row.at`, 'aria-expanded'), 'true');
      await p.click('.side-bar .rows .row-text :: Functions and Types');
      await marked('Functions and Types');
      const top = (await p.steady(() => 1 + Math.abs(document.querySelector('.main .tree-row.at').getBoundingClientRect().top - document.querySelector('.main .list').getBoundingClientRect().top))) - 1;
      assert.match(await p.text(`${LIST} .tree-row.at`), /^Functions and Types/);
      assert.ok(top < 3, `the section stands ${top} dots from the top`);
      assert.match(await p.js(() => document.activeElement.className), /list/);
    });
    check('the bar at the left and Ctrl+Shift+G open it', async (p) => {
      await p.goto(at('table'));
      await p.see('.code-table');
      await p.click('.icon-item[aria-label^="Changes"]');
      await p.see('.page-tab.on :: Changes');
      await p.goto(at('table'));
      await p.see('.page-tab.on :: All code');
      await p.press('Ctrl+Shift+G');
      await p.see('.page-tab.on :: Changes', { ms: 2000 });
    });
  });

  group('On the map', () => {
    const OPEN = [APPS, STORE, SRC, 'chunk:apps/store/src/cart', 'chunk:apps/store/src/orders'];
    const paint = (p, id) => p.js((id) => [...document.querySelectorAll('.map .n')].find((e) => e.dataset.nid === id)?.getAttribute('class').match(/d-\w+/)?.[0], id);
    check('"Show on the Code Map" colours what is new and changed', async (p) => {
      await changes(p);
      await p.click('.main .page-h .btn :: Show on the Code Map');
      await p.see('.page-tab.on :: Code map');
      await p.goto(at('map', { open: OPEN }));
      await still(p, 8);
      await p.until(() => document.querySelector('.map .d-added'));
      // the boxes have their colour at once, but the line that is gone needs a new drawing
      await p.see('.map .e.d-removed');
      await still(p, 8);
      assert.equal(await paint(p, 'file:apps/store/src/cart/gift.ts'), 'd-added');
      assert.equal(await paint(p, 'file:apps/store/src/cart/price.ts'), 'd-changed');
      assert.equal(await p.count('.map .e.d-removed'), 1);
    });
    check('a closed folder with changes in it shows that, as the files of VS Code do', async (p) => {
      await changes(p);
      await p.click('.main .page-h .btn :: Show on the Code Map');
      await p.see('.page-tab.on :: Code map');
      await still(p);
      await p.until((id) => [...document.querySelectorAll('.map .n')].find((e) => e.dataset.nid === id)?.matches('.d-added, .d-changed'), { args: [APPS], what: 'the colour of the closed folder' });
      assert.ok(await paint(p, APPS), 'the map has three closed boxes, and none of them says that something in it has changed');
    });
    check('under the map stands what each colour means, also of what has changed', async (p) => {
      await changes(p);
      await p.click('.main .page-h .btn :: Show on the Code Map');
      await p.goto(at('map', { open: OPEN }));
      await still(p, 8);
      const words = await p.js(() => [...document.querySelectorAll('.map *')].filter((e) => /legend/.test(e.getAttribute('class') ?? '')).map((e) => e.innerText).join(' '));
      assert.match(words, /Added/);
      assert.match(words, /Removed/);
      assert.match(words, /Changed/, words.replace(/\s+/g, ' '));
    });
    check('it can be switched off and on in the side bar', async (p) => {
      await changes(p);
      await p.click('.main .page-h .btn :: Show on the Code Map');
      await p.goto(at('map', { open: OPEN }));
      await still(p, 8);
      await p.see('.map .d-added');
      await p.click('.side-bar button :: Shown on the Map');
      await tick(p, 'Colour what changed');
      await p.gone('.map .d-added');
      await tick(p, 'Colour what changed');
      await p.see('.map .d-added');
    });
    check('the words at a changed box and at a line that is gone are plain', async (p) => {
      await changes(p);
      await p.click('.main .page-h .btn :: Show on the Code Map');
      await p.goto(at('map', { open: OPEN }));
      await still(p, 8);
      await p.see('.map .d-added');
      const words = await p.js(() => [...document.querySelectorAll('.map .d-changed, .map .d-added, .map .d-removed')].map((e) => e.querySelector('title')?.textContent ?? '').join('\n'));
      assert.ok(!/baseline|diff:|evidence|weight/i.test(words), words.slice(0, 400));
    });
  });

  group('When something goes wrong', () => {
    check('without an answer it says so in plain words', async (p) => {
      await p.before(NET);
      await p.goto(at('table'));
      await p.see('.code-table tbody tr');
      await net(p, '/api/diff', 'fail');
      await p.goto(at('diff'));
      await p.see('.main .page:not(.hidden) [role=alert], .main [role=alert]');
      const words = await p.text('.main [role=alert]');
      assert.ok(!/fetch|network error/i.test(words), words);
    });
    check('while it compares it says so', async (p) => {
      await p.before(NET);
      await p.goto(at('table'));
      await p.see('.code-table tbody tr');
      await net(p, '/api/diff', 'hold');
      await p.goto(at('diff'));
      await p.see('.main .page-note :: Comparing…');
      assert.equal(await p.text('.side-bar .side-note'), 'Comparing…');
      await net(p, '/api/diff');
    });
    check('when nothing has changed it says so', async (p) => {
      await p.before(NET);
      await p.goto(at('table'));
      await p.see('.code-table tbody tr');
      await net(p, '/api/diff', { json: { base: { source: 'main' }, head: { source: 'working tree' }, entities: { added: [], removed: [], changed: [] }, relations: { added: [], removed: [] }, issues: { added: [], removed: [] }, structureEdges: [] } });
      await p.goto(at('diff'));
      await p.see('.main .page-note :: Nothing that lay knows of has changed.');
      assert.equal(await p.js(() => [...document.querySelectorAll('.side-bar .rows .row')].every((e) => e.disabled)), true);
    });
    check('without a version to compare with it says how to start, and the line can be copied', async (p) => {
      await p.before(NET);
      await p.goto(at('table'));
      await p.see('.code-table tbody tr');
      p.expects('/api/diff');
      await net(p, '/api/diff', { json: { error: 'no baseline' }, status: 404 });
      await p.goto(at('diff'));
      await p.see('.main code :: lay serve --diff main');
      assert.equal(await p.text('.side-bar .side-note'), 'There is nothing to compare with yet.');
      await p.click('.main .copy-line button');
      assert.equal(await p.copied(), 'lay serve --diff main');
    });
  });
}
