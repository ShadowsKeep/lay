/** The problems: the page, its side bar and the panel. The shop of code.mjs has some of every kind. */
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sleep } from './lib/browser.mjs';
import { serve } from './lib/start.mjs';
import { told } from './rest.mjs';
import { CART, INDEX_TS, NAMES, NET, at, choose, hash, menu, net, shop, still, tick, ticked, wait, wheelToEnd } from './code.mjs';

export const title = 'The problems';
export const project = { folder: 'examples/system-demo', prepare: shop, args: ['--typecheck', 'on'] };

const MAIN = '.main .list';
const PANEL = '.panel .list';
const FILTER = '.side-bar [aria-label="Filter the problems"]';
/** Until the bar at the left counts the problems of the parts too: lay reads the parts after it has started. */
const counted = (p, ms) => p.until(() => /^Problems, 31/.test(document.querySelector('.icon-item[aria-label^="Problems"]')?.getAttribute('aria-label') ?? ''), { ms, what: 'the number with the problems of the parts' });
/** Opens it, and waits for both halves of its list: until then its rows move. */
const problems = async (p, sel) => { await p.goto(at('broken', { sel })); await p.see(`${MAIN} .tree-row`); await counted(p); await p.gone('.main .page-note[role="status"]'); };
/** Every row that is drawn: "1 cart.ts" for a file, "2 Cannot find …" for a problem in it. */
const rows = (p, list = MAIN) => p.js((list) => [...document.querySelectorAll(`${list} .tree-row`)].map((e) => `${e.getAttribute('aria-level')} ${e.innerText.replace(/\s+/g, ' ').trim()}`), list);
const total = (p) => p.text('.main .page-h');
const problem = (text) => `${MAIN} .row-text :: ${text}`;
const MISSING = "Cannot find module './missing-file'";
const NOTHING = "Module './cart/price' has no exported member 'nothingHere'";
const code = (p, room = '.main') => p.text(`${room} .list-code .sv-src-hl`);
/** The same for the panel. */
const panel = async (p) => { await p.press('Ctrl+Shift+M'); await p.see(`${PANEL} .tree-row`); await p.gone('.panel .panel-note[role="status"]'); };

export default function ({ group, check }) {
  group('The page', () => {
    // the first line of this list: it needs a lay that nobody has asked for the parts yet
    check('the bar at the left counts the same before and after the page was opened', async (p) => {
      const badge = () => p.js(() => document.querySelector('.icon-item[aria-label^="Problems"]').getAttribute('aria-label'));
      await p.goto(at('map'));
      await still(p);
      await counted(p, 20000);
      const before = await badge();
      await problems(p);
      assert.equal(before, await badge());
    });
    check('by file, the files with an error first, and how many there are', async (p) => {
      await problems(p);
      assert.equal(await total(p), '31 errors, 10 warnings');
      assert.equal((await rows(p))[0], '1 cart.ts apps/store/src/cart 3');
      const heads = (await rows(p)).filter((r) => r.startsWith('1 '));
      assert.ok(heads.findIndex((r) => r.includes('wrong-types.ts')) < heads.findIndex((r) => r.includes('ring-1-left.ts')));
    });
    check('every problem has its sign, its text, its rule and its line', async (p) => {
      await problems(p);
      const row = await p.js((text) => { const r = [...document.querySelectorAll('.main .tree-row')].find((e) => e.innerText.includes(text)); return { sign: !!r.querySelector('.icon'), tone: r.className, text: r.innerText.replace(/\s+/g, ' ') }; }, MISSING);
      assert.ok(row.sign && row.tone.includes('tone-error'));
      assert.match(row.text, /unresolved-import \[Ln 6, Col 22\]/);
    });
    check('Group by Kind and Group by File', async (p) => {
      await problems(p);
      await p.click('[aria-label="Group by Kind"]');
      await p.see(`${MAIN} .tree-row[aria-level="1"] span :: Against your rules`);
      assert.ok((await rows(p)).some((r) => r.startsWith('1 Import not found')));
      assert.ok((await rows(p)).some((r) => /missing-file.*apps\/store\/src\/index\.ts:6/.test(r)));
      assert.equal(await p.attr('[aria-label="Group by Kind"]', 'aria-pressed'), 'true');
      await p.click('[aria-label="Group by File"]');
      await p.until(() => document.querySelector('.main .tree-row').innerText.includes('cart.ts'));
    });
    check('a click on a file folds it, and again opens it', async (p) => {
      await problems(p);
      const all = (await rows(p)).length;
      await p.click(`${MAIN} .tree-row`);
      assert.equal(await p.attr(`${MAIN} .tree-row`, 'aria-expanded'), 'false');
      assert.equal((await rows(p))[1], '1 index.ts apps/store/src 3');
      await p.click(`${MAIN} .tree-row`);
      assert.equal((await rows(p)).length, all);
    });
    check('a click on a problem shows its line under the list, and the file at the right', async (p) => {
      await problems(p);
      await p.click(problem(MISSING));
      await p.see('.main .list-code .sv-src-hl');
      assert.match(await code(p), /missing-file/);
      assert.match(await p.text('.main .list-code header'), /apps\/store\/src\/index\.ts:6/);
      await p.see('.details h3 :: index.ts');
      assert.equal(await p.count(`${MAIN} .tree-row.on`), 1);
      await p.click('.main .list-code [aria-label="Close"]');
      await p.gone('.main .list-code');
    });
    check('the row that is picked stays in sight when its code opens under the list', async (p) => {
      await p.size(1400, 700);
      await problems(p);
      await p.click(problem("Cannot find module './not-there-12'"));
      await p.see('.main .list-code .sv-src-hl');
      await wait(p, 200);
      const seen = await p.js(() => { const r = document.querySelector('.main .tree-row.at')?.getBoundingClientRect(); const room = document.querySelector('.main .list').getBoundingClientRect(); return !!r && r.top >= room.top - 1 && r.bottom <= room.bottom + 1; });
      assert.ok(seen, 'the code lies over the row that was clicked');
    });
    check('a double click goes to the code, as in VS Code', async (p) => {
      await problems(p);
      await p.dblclick(problem(NOTHING));
      await p.see('.page-tab.on :: Code map');
      assert.match(await hash(p), /index\.ts/);
    });
    check('the arrow keys go from one to the next, and the code and the details follow', async (p) => {
      await problems(p);
      await p.click(problem(NOTHING));
      await p.see('.details h3 :: index.ts');
      await p.press('ArrowDown');
      await p.until(() => /missing-file/.test(document.querySelector('.main .list-code .sv-src-hl')?.innerText ?? ''));
      await p.press('ArrowDown', { times: 3 });
      await p.until(() => /not-there-01/.test(document.querySelector('.main .list-code .sv-src-hl')?.innerText ?? ''));
      await p.see('.details h3 :: lacks-many.ts');
    });
    check('Left goes to the file and folds it, Right opens it and goes in, Enter goes to the code', async (p) => {
      await problems(p);
      await p.click(problem(NOTHING));
      await p.press('ArrowLeft');
      assert.match(await p.text(`${MAIN} .tree-row.at`), /^index\.ts/);
      await p.press('ArrowLeft');
      assert.equal(await p.attr(`${MAIN} .tree-row.at`, 'aria-expanded'), 'false');
      await p.press('ArrowRight');
      assert.equal(await p.attr(`${MAIN} .tree-row.at`, 'aria-expanded'), 'true');
      await p.press('ArrowDown');
      await p.press('Enter');
      await p.see('.page-tab.on :: Code map');
    });
    check('Right on an open file goes to its first problem', async (p) => {
      await problems(p);
      await p.js(() => document.querySelector('.main .list').focus());
      await p.press('ArrowDown');
      assert.match(await p.text(`${MAIN} .tree-row.at`), /^cart\.ts/);
      await p.press('ArrowRight');
      assert.match(await p.text(`${MAIN} .tree-row.at`), /^Rule/);
    });
    check('Home, End, PageDown and PageUp', async (p) => {
      await problems(p);
      await p.js(() => document.querySelector('.main .list').focus());
      await p.press('End');
      await wait(p, 100);
      assert.match(await p.text(`${MAIN} .tree-row.at`), /Import cycle \(2 files\).*ring-7/);
      await p.press('Home');
      await wait(p, 100);
      assert.match(await p.text(`${MAIN} .tree-row.at`), /^cart\.ts/);
      await p.press('PageDown');
      await wait(p, 100);
      assert.doesNotMatch(await p.text(`${MAIN} .tree-row.at`), /^cart\.ts/);
      await p.press('PageUp', { times: 2 });
      await wait(p, 100);
      assert.match(await p.text(`${MAIN} .tree-row.at`), /^cart\.ts/);
    });
    check('a right click: the maps, the editor and copying', async (p) => {
      await problems(p);
      await p.click(problem(NOTHING), { button: 'right' });
      assert.deepEqual(await menu(p), ['Show on the Code Map', 'Show price.ts on the Code Map', 'Open in Editor', '-', 'Copy', 'Copy Message']);
      await choose(p, 'Copy Message');
      assert.equal(await p.copied(), NOTHING);
      await p.click(problem(NOTHING), { button: 'right' });
      await choose(p, 'Copy');
      assert.equal(await p.copied(), `apps/store/src/index.ts:5:10 missing-export: ${NOTHING}`);
      await p.click(problem(NOTHING), { button: 'right' });
      await choose(p, 'Show price.ts on the Code Map');
      await p.see('.page-tab.on :: Code map');
      assert.match(await hash(p), /price\.ts/);
    });
    check('Open in Editor in the menu opens the file at its line', async (p) => {
      await problems(p);
      await p.click(problem(NOTHING), { button: 'right' });
      await choose(p, 'Open in Editor');
      await wait(p, 200);
      assert.match(decodeURIComponent(p.asked.at(-1) ?? ''), /index\.ts:5:10/);
    });
    check('Open in Editor over the code opens the file at its line', async (p) => {
      await problems(p);
      await p.click(problem(MISSING));
      await p.click('.main .list-code [aria-label="Open in Editor"]');
      await wait(p, 200);
      assert.match(decodeURIComponent(p.asked.at(-1) ?? ''), /index\.ts:6:22/);
    });
    check('a problem of the System map can be shown there', async (p) => {
      await problems(p);
      await p.click(`${MAIN} .row-text :: Unknown node "hooks.slack.com": nothing detected has that id, name or key`, { button: 'right' });
      assert.deepEqual((await menu(p)).slice(0, 3), ['Show on the System Map', 'Show on the Code Map', 'Open in Editor']);
      await choose(p, 'Show on the System Map');
      await p.see('.page-tab.on :: System map');
    });
    check('a right click on the row of a file offers something, and never the menu of the browser', async (p) => {
      await problems(p);
      const kept = await p.js(() => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); document.querySelector('.main .tree-row').dispatchEvent(e); return e.defaultPrevented; });
      assert.equal(kept, true);
    });
    check('notes are not shown at first: it says how many, and "Show Notes" shows them', async (p) => {
      await problems(p);
      await wheelToEnd(p, MAIN, '.main .list .page-note');
      assert.match(await p.text(`${MAIN} .page-note`), /76 notes are not shown\. Show Notes/);
      await p.click(`${MAIN} .page-note .text-link :: Show Notes`);
      await p.until(() => /76 notes/.test(document.querySelector('.main .page-h').innerText));
      assert.equal(await ticked(p, 'Notes'), true);
    });
    check('a wrong rule in lay.rules.json is told once, in plain words', async (p) => {
      await problems(p);
      await wheelToEnd(p, MAIN, '.main .list .page-note');
      const words = await p.text(`${MAIN} .page-note`);
      assert.match(words, /half a rule/);
      assert.ok(!/lay\.rules\.json: lay\.rules\.json/.test(words), words);
    });
    check('a cycle of five files does not name two of them as the whole way round', async (p) => {
      await problems(p);
      const text = await p.attr(`${MAIN} .tree-row[title^="Import cycle (5 files)"]`, 'title');
      for (const name of ['order.ts', 'label.ts', 'printer.ts']) assert.ok(text.includes(name), `${name} is not in: ${text}`);
    });
    check('the count of the bar at the left and of the status bar are those of the page', async (p) => {
      await problems(p);
      const n = await p.js(() => [document.querySelector('.icon-item[aria-label^="Problems"]').innerText.trim(), document.querySelector('.status-bar').innerText.replace(/\s+/g, ' ').trim().slice(0, 5)]);
      assert.equal(n[0], '31');
      assert.equal(n[1], '31 10');
    });
    check('the list can be scrolled to its end, also with the code under it, in a low and in a narrow window', async (p) => {
      for (const [w, h] of [[1400, 900], [1400, 420], [620, 700]]) {
        await p.size(w, h);
        await problems(p);
        assert.ok(await wheelToEnd(p, MAIN, '.main .list .page-note'), `${w} by ${h}`);
        await p.js(() => { document.querySelector('.main .list').scrollTop = 0; });
      }
      await p.size(1400, 700);
      await problems(p);
      await p.click(problem(MISSING));
      await p.see('.main .list-code');
      assert.ok(await wheelToEnd(p, MAIN, '.main .list .page-note'), 'with the code under it');
    });
    check('nothing is cut off or nameless, dark, light and narrow', async (p) => {
      for (const how of ['dark', 'light']) {
        await p.scheme(how);
        for (const [w, h] of [[1400, 900], [900, 700], [620, 900]]) {
          await p.size(w, h);
          await problems(p);
          assert.deepEqual(await p.cutOff(), [], `${how} ${w}`);
          assert.deepEqual(await p.nameless(), [], `${how} ${w}`);
        }
      }
    });
    check('without problems it says so', async (p) => {
      // both answers without what was found: when one of them cannot be read, nobody knows that there are none
      await p.before(`(() => { const ask = window.fetch; window.fetch = async (...a) => { const r = await ask(...a); if (!/\\/api\\/(issues|system)(\\?|$)/.test(String(a[0]?.url ?? a[0]))) return r; return Response.json({ ...(await r.json()), issues: [], total: 0 }, { status: r.status }); }; })()`);
      await p.goto(at('broken'));
      await p.see('.main .page-note :: No errors or warnings have been found.');
      assert.equal(await total(p), 'No problems');
    });
    check('without an answer it says what is wrong in plain words, and offers to read it again', async (p) => {
      await p.before(NET);
      await p.before("addEventListener('DOMContentLoaded', () => { window.__net('/api/issues', 'fail'); window.__net('/api/system', 'fail'); })");
      p.expects('/api/issues', '/api/system');
      await p.goto(at('broken'));
      await p.see('.main [role=alert]', { ms: 4000 });
      const words = await p.js(() => document.querySelector('.main').innerText);
      assert.ok(!/fetch|network error/i.test(words), words);
      await net(p, '/api/issues');
      await net(p, '/api/system');
      assert.ok((await p.texts('.main .page-list button, .main .page button')).some((t) => /again/i.test(t)) || (await p.count('.main [role=alert] button')), 'there is no button to read it again');
    });
  });

  group('The side bar', () => {
    check('how bad: each can be switched off and on, with how many there are', async (p) => {
      await problems(p);
      await tick(p, 'Errors');
      await p.until(() => document.querySelector('.main .page-h').innerText === '10 warnings');
      await tick(p, 'Warnings');
      await p.gone(`${MAIN} .tree-row`);
      await tick(p, 'Errors');
      await p.until(() => document.querySelector('.main .page-h').innerText === '31 errors');
    });
    check('with all three off, it says that they are off, and not that there are no problems', async (p) => {
      await problems(p);
      await tick(p, 'Errors');
      await tick(p, 'Warnings');
      await p.gone(`${MAIN} .tree-row`);
      const words = await p.js(() => document.querySelector('.main .page-list').innerText);
      assert.match(words, /all switched off/, words);
    });
    check('with all three off, it still says how to get them back', async (p) => {
      await problems(p);
      await tick(p, 'Errors');
      await tick(p, 'Warnings');
      await wait(p, 200);
      const ways = await p.texts('.main .text-link');
      assert.ok(ways.includes('Clear All Filters'), ways.join());
    });
    check('the kinds: a tick takes one away, and the count beside it stays', async (p) => {
      await problems(p);
      await tick(p, 'Import not found');
      await p.until(() => /^6 errors/.test(document.querySelector('.main .page-h').innerText));
      assert.ok(!(await rows(p)).some((r) => r.includes('Cannot find module')));
      const side = await p.js(() => [...document.querySelectorAll('.side-checks label')].map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
      assert.ok(side.includes('Import not found 25'), side.join());
      assert.ok(side.includes('Errors 6'), side.join());
    });
    check('a kind that has only hidden notes does not say 0', async (p) => {
      await problems(p);
      const side = await p.js(() => [...document.querySelectorAll('.side-checks label')].map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
      assert.ok(side.includes('Notes 76'));
      assert.ok(!side.includes('Unused export 0'), 'there are more than 70 of them, hidden with the notes: 0 says there are none');
    });
    check('the filter: a word, two words, a word that must not be there, and how many are left out', async (p) => {
      await problems(p);
      await p.fill(FILTER, 'cannot index');
      await p.until(() => document.querySelector('.main .page-h').innerText === '1 error');
      assert.ok((await rows(p))[1].includes('missing-file'));
      await p.fill(FILTER, 'cannot !not-there');
      await p.until(() => document.querySelector('.main .page-h').innerText === '2 errors');
      assert.match(await p.text(`${MAIN} .page-note`), /are left out by the filters/);
      await p.click(`${MAIN} .page-note .text-link :: Clear All Filters`);
      await p.until(() => document.querySelector('.main .page-h').innerText === '31 errors, 10 warnings');
      assert.equal(await p.attr(FILTER, '.value'), '');
    });
    check('when the filter finds nothing it says so, and not that there are no problems', async (p) => {
      await problems(p);
      await p.fill(FILTER, 'zzzzz');
      await p.gone(`${MAIN} .tree-row`);
      const words = await p.js(() => document.querySelector('.main .page-list').innerText);
      assert.match(words, /left out by the filters/);
      assert.ok(!/No problems/.test(words), words);
    });
    check('Escape empties the filter, and Ctrl+F goes to it', async (p) => {
      await problems(p);
      await p.press('Ctrl+F');
      assert.equal(await p.js(() => document.activeElement.getAttribute('aria-label')), 'Filter the problems');
      await p.type('dayjs');
      await p.until(() => document.querySelector('.main .page-h').innerText === '1 warning');
      await p.press('Escape');
      await p.until(() => document.querySelector('.main .page-h').innerText === '31 errors, 10 warnings');
    });
    check('Only: inside the folder or file that is picked, and "Clear All Filters"', async (p) => {
      await problems(p, NAMES);
      await tick(p, 'Inside names');
      await p.until(() => document.querySelector('.main .page-h').innerText.startsWith('24 errors'));
      assert.match(await total(p), /inside names/);
      await p.click('.side-bar button :: Clear All Filters');
      await p.until(() => document.querySelector('.main .page-h').innerText === '31 errors, 10 warnings');
      await p.gone('.side-bar button :: Clear All Filters');
    });
    check('Only: a folder with errors and a warning, by its kinds', async (p) => {
      await problems(p, CART);
      await tick(p, 'Inside cart');
      await p.until(() => document.querySelector('.main .page-h').innerText.startsWith('2 errors, 1 warning'));
    });
    check('the filters stay when you go to another page and back', async (p) => {
      await problems(p);
      await tick(p, 'Warnings');
      await p.fill(FILTER, 'missing');
      await wait(p, 200);
      const now = await total(p);
      await p.goto(at('table'));
      await p.see('.code-table tbody tr');
      await p.goto(at('broken'));
      await p.see('.main .page-h');
      await wait(p, 200);
      assert.equal(await p.attr(FILTER, '.value'), 'missing');
      assert.equal(await total(p), now);
    });
    check('in a low window every tick can be reached', async (p) => {
      await p.size(1400, 420);
      await problems(p, INDEX_TS);
      const box = await p.js(() => { let e = document.querySelector('.side-checks'); while (e && !['auto', 'scroll'].includes(getComputedStyle(e).overflowY)) e = e.parentElement; if (e) e.dataset.scrolls = 'side'; return !!e; });
      assert.ok(box, 'the ticks cannot be scrolled');
      assert.ok(await wheelToEnd(p, '[data-scrolls="side"]', '.side-checks label'));
    });
    check('in a low window the ticks take the whole side bar before they have to be scrolled', async (p) => {
      await p.size(1400, 420);
      await problems(p);
      const free = await p.js(() => { const ticks = document.querySelector('.side-checks'); return ticks.scrollHeight > ticks.clientHeight + 1 ? document.querySelector('.side-bar').getBoundingClientRect().bottom - ticks.getBoundingClientRect().bottom : 0; });
      assert.ok(free < 12, `they are cut off with ${Math.round(free)} empty dots under them`);
    });
    check('after a filter the marked row is the one that was picked, or none', async (p) => {
      await problems(p);
      await p.click(problem(NOTHING));
      await p.fill(FILTER, 'cannot');
      await wait(p, 300);
      const marked = await p.texts(`${MAIN} .tree-row.at`);
      assert.ok(!marked.length || marked[0].includes('nothingHere'), `marked now: ${marked}`);
    });
  });

  group('The panel', () => {
    check('Ctrl+Shift+M opens it on the problems of the whole project, with how many', async (p) => {
      await p.goto(at('map'));
      await panel(p);
      await p.until(() => document.querySelector('.panel .panel-tab.on .badge')?.innerText === '117');
      assert.equal((await rows(p, PANEL))[0], '1 cart.ts apps/store/src/cart 3');
      await p.press('Ctrl+Shift+M');
      await p.gone('.panel', { ms: 2000 });
    });
    check('a click shows the line beside the list, and picks the code at the right', async (p) => {
      await p.goto(at('map'));
      await panel(p);
      await p.click(`${PANEL} .row-text :: ${NOTHING}`);
      await p.see('.panel .list-code .sv-src-hl');
      assert.match(await code(p, '.panel'), /nothingHere/);
      await p.see('.details h3 :: index.ts');
      await p.click('.panel .list-code [aria-label="Close"]');
      await p.gone('.panel .list-code');
    });
    check('after a change in the file the code beside the list stays, and is that of the file now', async (p, server) => {
      const file = path.join(server.project, 'apps/store/src/index.ts');
      const was = readFileSync(file, 'utf8');
      try {
        await p.goto(at('map'));
        await panel(p);
        await p.click(`${PANEL} .row-text :: ${NOTHING}`);
        await p.see('.panel .list-code .sv-src-hl');
        assert.match(await code(p, '.panel'), /nothingHere/);
        // read further down in a low panel: it stays there too
        await p.drag('.edge-panel', 0, 190);
        const far = () => p.js(() => document.querySelector('.panel .list-code .sv-src').scrollTop);
        await p.js(() => (document.querySelector('.panel .list-code .sv-src').scrollTop = 9999));
        const end = await far();
        assert.ok(end > 100, `the line is still in sight at ${end}`);
        // the same problem on the same line, and other words behind it
        writeFileSync(file, was.replace(/^(.*nothingHere.*?);?$/m, '$1; // changed meanwhile'));
        await p.click('.status-item :: Reload');
        await p.until(() => /changed meanwhile/.test(document.querySelector('.panel .list-code .sv-src-hl')?.innerText));
        assert.match(await code(p, '.panel'), /nothingHere/);
        assert.equal(await far(), end);
      } finally {
        writeFileSync(file, was);
        await p.click('.status-item :: Reload');
      }
    });
    check('a problem that is gone takes its code with it, which does not open by itself when the problem comes back', async (p) => {
      await told(p, '/issues', { change: (m) => (window.__repaired ? { ...m, issues: m.issues.filter((i) => !i.message.includes('nothingHere')) } : m) });
      const again = async (repaired) => { await p.js((yes) => (window.__repaired = yes), repaired); await p.click('.status-item :: Reload'); };
      const row = `${PANEL} .row-text :: ${NOTHING}`;
      await p.goto(at('map'));
      await panel(p);
      await p.click(row);
      await p.see('.panel .list-code');
      await again(true);
      await p.gone(row);
      await p.gone('.panel .list-code');
      await again(false);
      await p.see(row);
      assert.equal(await p.count('.panel .list-code'), 0);
      await p.click(row);
      await p.see('.panel .list-code .sv-src-hl');
    });
    check('a click that comes at once after the code was closed opens the code of its row', async (p) => {
      await p.goto(at('map'));
      await panel(p);
      await p.click(`${PANEL} .row-text :: ${NOTHING}`);
      await p.see('.panel .list-code');
      // before the next picture is drawn, as on a busy computer
      const other = await p.js(async () => {
        const row = document.querySelector('.panel .list [aria-level="2"]:not(.on)');
        [...document.querySelectorAll('.panel .list-code header button')].at(-1).click();
        for (let i = 0; i < 5; i++) await Promise.resolve();
        if (document.querySelector('.panel .list-code')) return 'still open';
        row.click();
        return row.innerText;
      });
      assert.notEqual(other, 'still open');
      await p.see('.panel .list-code');
    });
    check('a filter that hides the picked problem for a moment gives its code back', async (p) => {
      await p.goto(at('map'));
      await panel(p);
      await p.click(`${PANEL} .row-text :: ${NOTHING}`);
      await p.see('.panel .list-code');
      await p.fill('.panel-filter', '!nothingHere');
      await p.gone(`${PANEL} .row-text :: ${NOTHING}`);
      await p.gone('.panel .list-code');
      await p.fill('.panel-filter', '');
      await p.see(`${PANEL} .row-text :: ${NOTHING}`);
      await p.see('.panel .list-code');
      assert.match(await code(p, '.panel'), /nothingHere/);
    });
    // the first is code too, the second is read for the parts alone
    for (const [name, of, mark] of [['lay.ts', 'hooks.slack', '//'], ['docker-compose.yml', 'mail-box', '#']])
      check(`the code of a problem between the parts in ${name} is that of the file now, also when the parts stay the same`, async (p) => {
        const own = await serve({ ...project, args: ['--watch'], prepare: async (to) => { await shop(to); appendFileSync(path.join(to, 'docker-compose.yml'), '  mail:\n    image: mail:1\n    depends_on: [mail-box]\n    # the end\n'); } });
        try {
          await p.goto(`${own.url}#tab=map`);
          await panel(p);
          await p.fill('.panel-filter', of);
          await p.click(`${PANEL} [aria-level="2"] .row-text`);
          await p.see('.panel .list-code .sv-src-hl');
          const file = path.join(own.project, name);
          const lines = readFileSync(file, 'utf8').split('\n');
          lines[await p.js(() => Number(document.querySelector('.panel .list-code .sv-src-hl .sv-src-n').innerText))] += ` ${mark} changed meanwhile`;
          writeFileSync(file, lines.join('\n'));
          await p.until(() => /changed meanwhile/.test(document.querySelector('.panel .list-code')?.innerText));
          assert.ok((await p.text('.panel .list-code .sv-src-hl')).includes(of));
        } finally {
          p.serverStops();
          await own.stop();
        }
      });
    check('without --watch too the code of a problem between the parts is that of the file after Reload', async (p, server) => {
      const file = path.join(server.project, 'lay.ts');
      const was = readFileSync(file, 'utf8');
      try {
        await p.goto(at('map'));
        await panel(p);
        await p.fill('.panel-filter', 'hooks.slack');
        await p.click(`${PANEL} [aria-level="2"] .row-text`);
        await p.see('.panel .list-code .sv-src-hl');
        writeFileSync(file, was.replace(/^(.*hooks\.slack\.com.*)$/m, '$1 // changed meanwhile'));
        await p.click('.status-item :: Reload');
        await p.until(() => /changed meanwhile/.test(document.querySelector('.panel .list-code .sv-src-hl')?.innerText));
      } finally {
        writeFileSync(file, was);
        await p.click('.status-item :: Reload');
      }
    });
    check('while the parts cannot be read again, the code of a problem between them stays with its line', async (p) => {
      const place = mkdtempSync(path.join(tmpdir(), 'lay-page-'));
      const config = path.join(place, 'mine.json');
      writeFileSync(config, '{}');
      const own = await serve({ ...project, args: ['--watch', '--config', config] });
      try {
        await p.goto(`${own.url}#tab=map`);
        await panel(p);
        await p.fill('.panel-filter', 'hooks.slack');
        await p.click(`${PANEL} [aria-level="2"] .row-text`);
        await p.see('.panel .list-code .sv-src-hl');
        writeFileSync(config, '{');
        const file = path.join(own.project, 'lay.ts');
        writeFileSync(file, `\n${readFileSync(file, 'utf8')}`);
        await p.see('.status-item :: Old parts', { ms: 15000 });
        // time for an answer that should not come
        await sleep(500);
        assert.match(await p.text('.panel .list-code .sv-src-hl'), /hooks\.slack\.com/);
      } finally {
        p.serverStops();
        await own.stop();
        rmSync(place, { recursive: true, force: true });
      }
    });
    check('on the page All code a click picks its row, and a double click goes to the map', async (p) => {
      await p.goto(at('table'));
      await p.see('.code-table tbody tr');
      await panel(p);
      await p.dblclick(`${PANEL} .row-text :: ${NOTHING}`);
      await p.see('.page-tab.on :: Code map');
      assert.match(await hash(p), /index\.ts/);
    });
    check('the filter and the three signs, and "Clear Filters"', async (p) => {
      await p.goto(at('map'));
      await panel(p);
      await p.fill('.panel .panel-filter', 'missing');
      await p.until(() => document.querySelectorAll('.panel .tree-row').length === 5);
      await p.fill('.panel .panel-filter', '');
      for (const name of ['Show Errors', 'Show Warnings', 'Show Notes']) {
        assert.equal(await p.attr(`.panel [aria-label="${name}"]`, 'aria-pressed'), 'true');
        await p.click(`.panel [aria-label="${name}"]`);
      }
      await p.see('.panel .panel-note');
      assert.match(await p.text('.panel .panel-note'), /No results found with the filter\. Clear Filters/);
      await p.click('.panel .text-link :: Clear Filters');
      await p.see(`${PANEL} .tree-row`);
    });
    check('Escape empties its filter', async (p) => {
      await p.goto(at('map'));
      await panel(p);
      await p.fill('.panel .panel-filter', 'missing');
      await p.press('Escape');
      assert.equal(await p.attr('.panel .panel-filter', '.value'), '');
      assert.equal(await p.count('.panel'), 1);
    });
    check('the filter stays when the panel is closed and opened again', async (p) => {
      await p.goto(at('map'));
      await panel(p);
      await p.fill('.panel .panel-filter', 'missing');
      await p.click('.panel [aria-label="Hide Panel"]');
      await p.gone('.panel');
      await p.press('Ctrl+J');
      await p.see('.panel .panel-filter');
      assert.equal(await p.attr('.panel .panel-filter', '.value'), 'missing');
    });
    check('a file that is folded in the panel stays open on the page', async (p) => {
      await problems(p);
      await panel(p);
      await p.click(`${PANEL} .tree-row`);
      assert.equal(await p.attr(`${PANEL} .tree-row`, 'aria-expanded'), 'false');
      await p.click('.page-tab.on');
      await p.click('[aria-label="Group by Kind"]');
      await p.click('[aria-label="Group by File"]');
      await wait(p, 200);
      assert.equal(await p.attr(`${MAIN} .tree-row`, 'aria-expanded'), 'true');
    });
    check('its lists: a click on the name, and Left and Right', async (p) => {
      await p.goto(at('map'));
      await panel(p);
      assert.deepEqual((await p.texts('.panel .panel-tab')).map((t) => t.split('\n')[0]), ['Problems', 'Live Calls']);
      await p.click('.panel .panel-tab :: Live Calls');
      await p.see('.panel .panel-tab.on :: Live Calls');
      assert.equal(await p.count('.panel .panel-filter'), 0);
      await p.press('ArrowRight');
      await p.see(`${PANEL} .tree-row`);
      await p.press('ArrowLeft');
      await p.see('.panel .panel-tab.on :: Live Calls');
    });
    check('a right click on a problem in the panel opens the same menu', async (p) => {
      await p.goto(at('map'));
      await panel(p);
      await p.click(`${PANEL} .row-text :: ${NOTHING}`, { button: 'right' });
      assert.deepEqual(await menu(p), ['Show on the Code Map', 'Show price.ts on the Code Map', 'Open in Editor', '-', 'Copy', 'Copy Message']);
      await choose(p, 'Copy Message');
      assert.equal(await p.copied(), NOTHING);
    });
    check('its edge can be dragged, and it keeps that height', async (p) => {
      await p.goto(at('map'));
      await panel(p);
      const before = (await p.box('.panel')).h;
      await p.drag('.panel [aria-label="Panel size"]', 0, -120);
      assert.ok(Math.abs((await p.box('.panel')).h - before - 120) < 12);
      await p.press('Ctrl+Shift+M');
      await p.gone('.panel');
      await panel(p);
      assert.ok(Math.abs((await p.box('.panel')).h - before - 120) < 12);
    });
    check('with the code beside it the text of a problem can still be read, also in a narrow window', async (p) => {
      for (const w of [1400, 620]) {
        await p.size(w, 700);
        await p.goto(at('map'));
        await p.see('.map');
        if (!(await p.count('.panel'))) await panel(p);
        await p.click(`${PANEL} .row-text :: ${MISSING}`);
        await p.see('.panel .list-code .sv-src-hl');
        const room = (await p.box(`${PANEL} .tree-row.at .row-text`)).w;
        assert.ok(room >= 150, `at ${w} there are ${Math.round(room)} dots for the text: every row reads "Cannot find ..."`);
      }
    });
    check('Maximize Panel Size and Restore Panel Size', async (p) => {
      await p.goto(at('map'));
      await panel(p);
      const high = async () => (await p.box('.panel')).h;
      const before = await high();
      await p.click('.panel [aria-label="Maximize Panel Size"]');
      await p.see('.panel [aria-label="Restore Panel Size"]');
      const most = await high();
      assert.ok(most > before + 200, `from ${before} to ${most} dots`);
      await p.click('.panel [aria-label="Restore Panel Size"]');
      await p.see('.panel [aria-label="Maximize Panel Size"]');
      assert.ok(Math.abs((await high()) - before) < 3);
    });
    check('the list of the panel can be scrolled to its end, and the code beside it too', async (p) => {
      await p.size(1400, 700);
      await p.goto(at('map'));
      await panel(p);
      const last = await p.js(() => { const l = document.querySelector('.panel .list'); return l.scrollHeight > l.clientHeight; });
      assert.ok(last);
      await p.click(`${PANEL} .row-text :: ${NOTHING}`);
      await p.see('.panel .list-code .sv-src-hl');
      await p.js(() => document.querySelector('.panel .list').focus());
      await p.press('End');
      await wait(p, 200);
      const seen = await p.js(() => { const at = document.querySelector('.panel .tree-row.at').getBoundingClientRect(); const room = document.querySelector('.panel .list').getBoundingClientRect(); return at.bottom <= room.bottom + 1 && at.top >= room.top - 1; });
      assert.ok(seen, 'the last row is not in sight');
    });
    check('in a low window the page above it can still be read', async (p) => {
      await p.size(620, 420);
      await problems(p);
      await panel(p);
      const over = await p.js(() => { const main = document.querySelector('.main'); const h = document.querySelector('.main .page-h').getBoundingClientRect(); return { page: Math.round(document.querySelector('.main .with-code, .main .page-list')?.getBoundingClientRect().height ?? 0), top: document.elementFromPoint(h.left + 14, h.top + h.height / 2)?.closest('.page-h') !== null, main: Math.round(main.getBoundingClientRect().height) }; });
      assert.ok(over.top, 'something lies over the head of the page');
      assert.ok(over.main >= 100, `the page is ${over.main} dots high`);
    });
  });
}
