/** The window around the pages: tabs, icon bar and side bar. window-2.mjs has its sizes, window-3.mjs the server, VS Code and the keyboard, window-4.mjs the rest of its bars. */
import assert from 'node:assert/strict';

export const title = 'The window: tabs, back and forward, icon bar, side bar';
export const project = { folder: 'examples/system-demo' };

export const tabs = (p) => p.texts('.tab-strip [role=tab]');
export const shown = (p) => p.text('.tab-strip [role=tab][aria-selected=true]');
/** What the page asked of lay's own window, without what it only saves there. */
export const asked = (p) => p.asked.filter((a) => !a.startsWith('lay:keep'));
export const has = (p, target) => p.count(target).then((n) => n > 0);
/** Left, top, width and height of the first one that is drawn. */
export const box = (p, css) => p.js((css) => { const e = [...document.querySelectorAll(css)].find((x) => x.getClientRects().length); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }, css);
export const row = (p, name) => p.click(`.side-bar .rows .row :: ${name}`);
const italic = (p) => p.js(() => [...document.querySelectorAll('.page-tab')].filter((t) => getComputedStyle(t.querySelector('.page-tab-text')).fontStyle === 'italic').map((t) => t.innerText.trim()));
const place = (p) => p.text('.side-title');
const free = async (p) => (await p.js(() => [...document.querySelectorAll('.menu-free .menu-item')].map((e) => [e.querySelector('.menu-text').innerText, e.getAttribute('aria-disabled') === 'true' ? 'off' : e.getAttribute('aria-checked')])));
const inMenu = (p, text) => p.click(`.menu-free .menu-text :: ${text}`);

export default function ({ group, check }) {
  group('Tabs', () => {
    check('a page from the side bar opens in italics, and the next one takes its place', async (p) => {
      await p.goto('#tab=system');
      assert.deepEqual([await tabs(p), await italic(p)], [['System map'], []]);
      await row(p, 'Timers');
      assert.deepEqual([await tabs(p), await italic(p)], [['System map', 'Timers'], ['Timers']]);
      await row(p, 'Your map');
      assert.deepEqual([await tabs(p), await italic(p), await shown(p)], [['System map', 'Your map'], ['Your map'], 'Your map']);
    });
    check('a double click on a row, on the tab, "Keep Open" and Ctrl+K Enter each keep it', async (p) => {
      await p.goto('#tab=system');
      await p.dblclick('.side-bar .row :: Timers');
      assert.deepEqual(await italic(p), []);
      await row(p, 'Your map');
      assert.deepEqual(await italic(p), ['Your map']);
      await p.dblclick('.page-tab :: Your map');
      assert.deepEqual(await italic(p), []);
      await row(p, 'Functions and routes');
      await p.click('.page-tab :: Functions and routes', { button: 'right' });
      await inMenu(p, 'Keep Open');
      assert.deepEqual(await italic(p), []);
      await p.click('.icon-item[aria-label="Connect AI"]');
      assert.deepEqual(await italic(p), ['Connect AI']);
      await p.press('Ctrl+K Enter');
      assert.deepEqual(await italic(p), []);
      assert.equal((await tabs(p)).length, 5);
    });
    check('a new tab comes to the right of the one that is shown', async (p) => {
      p.expects('/api/diff');
      await p.goto('#tab=system');
      await p.press('2');
      await p.press('3');
      await p.click('.page-tab :: System map');
      await p.press('5');
      assert.deepEqual(await tabs(p), ['System map', 'Changes', 'Code map', 'Problems']);
    });
    check('a click shows the page of a tab, and opens no second one', async (p) => {
      await p.goto('#tab=system');
      await p.press('2');
      await p.click('.page-tab :: System map');
      assert.equal(await shown(p), 'System map');
      await p.press('1');
      await p.press('2');
      assert.deepEqual(await tabs(p), ['System map', 'Code map']);
    });
    check('the x closes the shown tab, and the one used last is shown', async (p) => {
      p.expects('/api/diff');
      await p.goto('#tab=system');
      for (const key of ['2', '3', '5', '1']) await p.press(key);
      await p.click('.page-tab.on .page-tab-close');
      assert.deepEqual([await tabs(p), await shown(p)], [['Code map', 'Problems', 'Changes'], 'Changes']);
    });
    check('the x of another tab leaves the shown one alone', async (p) => {
      await p.goto('#tab=system');
      await p.press('2');
      await p.press('3');
      await p.hover('.page-tab :: System map');
      await p.click('[aria-label="Close System map"]');
      assert.deepEqual([await tabs(p), await shown(p)], [['Code map', 'Problems'], 'Problems']);
    });
    check('a middle click closes a tab, without showing it first', async (p) => {
      await p.goto('#tab=system');
      await p.press('2');
      await p.press('3');
      await p.click('.page-tab :: Code map', { button: 'middle' });
      assert.deepEqual([await tabs(p), await shown(p)], [['System map', 'Problems'], 'Problems']);
      assert.deepEqual(p.opened, []);
    });
    check('Ctrl+W and Ctrl+F4 close the shown one', async (p) => {
      await p.goto('#tab=system');
      await p.press('2');
      await p.press('3');
      await p.press('Ctrl+W');
      assert.deepEqual(await tabs(p), ['System map', 'Code map']);
      await p.press('Ctrl+F4');
      assert.deepEqual(await tabs(p), ['System map']);
    });
    check('arrows, Home and End move between them, Enter and Space show one, Delete closes it', async (p) => {
      await p.goto('#tab=system');
      await p.press('2');
      await p.press('3');
      const on = () => p.js(() => document.activeElement?.closest('.page-tab')?.innerText.trim() ?? '');
      await p.js(() => document.querySelector('.page-tab.on').focus());
      await p.press('ArrowRight');
      assert.equal(await on(), 'System map');
      await p.press('ArrowLeft');
      assert.equal(await on(), 'Problems');
      await p.press('Home');
      await p.press('ArrowRight');
      assert.deepEqual([await on(), await shown(p)], ['Code map', 'Problems']);
      await p.press('Enter');
      assert.equal(await shown(p), 'Code map');
      await p.press('End');
      await p.press('Space');
      assert.equal(await shown(p), 'Problems');
      await p.press('Delete');
      assert.deepEqual([await tabs(p), await on()], [['System map', 'Code map'], 'Code map']);
    });
    check('Ctrl+PageDown and Ctrl+PageUp go round', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+PageDown');
      assert.equal(await shown(p), 'System map');
      await p.press('2');
      await p.press('3');
      await p.press('Ctrl+PageDown');
      assert.equal(await shown(p), 'System map');
      await p.press('Ctrl+PageUp');
      assert.equal(await shown(p), 'Problems');
      await p.press('Ctrl+PageUp');
      assert.equal(await shown(p), 'Code map');
    });
    check('the right-click menu: Close, Close Others, Close to the Right, Close All', async (p) => {
      const open = async (at) => {
        await p.click(`.page-tab :: ${at}`, { button: 'right' });
        return free(p);
      };
      p.expects('/api/diff');
      await p.goto('#tab=system');
      assert.deepEqual(await open('System map'), [['Close', null], ['Close Others', 'off'], ['Close to the Right', 'off'], ['Close All', null]]);
      await p.press('Escape');
      assert.equal(await p.count('.menu-free'), 0);
      for (const key of ['2', '3', '5']) await p.press(key);
      await open('Code map');
      assert.equal(await shown(p), 'Changes');
      await inMenu(p, 'Close');
      assert.deepEqual([await tabs(p), await shown(p)], [['System map', 'Problems', 'Changes'], 'Changes']);
      await open('System map');
      await inMenu(p, 'Close to the Right');
      assert.deepEqual([await tabs(p), await shown(p)], [['System map'], 'System map']);
      await p.press('2');
      await p.press('3');
      await open('Code map');
      await inMenu(p, 'Close Others');
      assert.deepEqual([await tabs(p), await shown(p)], [['Code map'], 'Code map']);
      await p.press('1');
      await open('Code map');
      await inMenu(p, 'Close All');
      assert.deepEqual(await tabs(p), ['Welcome']);
    });
    check('an off row of the right-click menu does nothing, and a click beside the menu closes it', async (p) => {
      await p.goto('#tab=system');
      await p.click('.page-tab', { button: 'right' });
      await inMenu(p, 'Close Others');
      assert.deepEqual([await tabs(p), await has(p, '.menu-free')], [['System map'], true]);
      await p.click('.status-bar');
      assert.equal(await p.count('.menu-free'), 0);
    });
    for (const [how, close] of [
      ['a middle click on', (p) => p.click('.page-tab', { button: 'middle' })],
      ['Delete on', async (p) => { await p.js(() => document.querySelector('.page-tab').focus()); await p.press('Delete'); }],
      ['Ctrl+W on', (p) => p.press('Ctrl+W')],
      ['Ctrl+F4 on', (p) => p.press('Ctrl+F4')],
      ['Close in the right-click menu of', async (p) => { await p.click('.page-tab', { button: 'right' }); await inMenu(p, 'Close'); }],
      ['Close All in the right-click menu of', async (p) => { await p.click('.page-tab', { button: 'right' }); await inMenu(p, 'Close All'); }],
      ['Close All in the "..." menu beside', async (p) => { await p.click('[aria-label="More Actions..."]'); await p.click('.menu-text :: Close All'); }],
      ['File > Close Editor with', async (p) => { await p.click('.menu-button :: File'); await p.click('.menu-text :: Close Editor'); }],
      ['File > Close All Editors with', async (p) => { await p.click('.menu-button :: File'); await p.click('.menu-text :: Close All Editors'); }],
    ])
      check(`${how} the last tab goes to Welcome`, async (p) => {
        await p.goto('#tab=map');
        await close(p);
        assert.deepEqual([await tabs(p), await shown(p)], [['Welcome'], 'Welcome']);
        await p.see('.welcome h1 :: lay');
        assert.equal(await place(p), 'Code');
      });
    check('closing a tab that is shown in italics as the last one goes to Welcome too', async (p) => {
      await p.goto('#tab=system');
      await row(p, 'Timers');
      await p.click('[aria-label="Close System map"]', { covered: true });
      assert.deepEqual(await tabs(p), ['Timers']);
      await p.click('[aria-label="Close Timers"]');
      assert.deepEqual(await tabs(p), ['Welcome']);
    });
    check('Close All with a page and Welcome open leaves Welcome', async (p) => {
      await p.goto('#tab=welcome');
      await p.press('2');
      await p.press('Ctrl+K Ctrl+W');
      assert.deepEqual(await tabs(p), ['Welcome']);
    });
    check('Back shows the page again that was closed as the last one', async (p) => {
      await p.goto('#tab=map');
      await p.click('.page-tab-close');
      await p.click('[aria-label="Go Back"]');
      assert.equal(await shown(p), 'Code map');
    });
    check('many tabs scroll with the wheel, the shown one is in sight, and the icons at the right stay', async (p) => {
      await p.size(720, 500);
      await p.goto('#tab=system');
      p.expects('/api/diff');
      for (const text of ['Functions and routes', 'Timers', 'Your map']) await p.dblclick(`.side-bar .row :: ${text}`);
      for (const nth of [1, 2, 3]) await p.click('.icon-item', { nth });
      const strip = () => p.js(() => { const s = document.querySelector('.tab-strip'); const t = document.querySelector('.page-tab.on').getBoundingClientRect(); const r = s.getBoundingClientRect(); return { left: s.scrollLeft, most: s.scrollWidth - s.clientWidth, seen: t.left >= r.left - 1 && t.right <= r.right + 1 }; });
      const all = (await tabs(p)).length;
      assert.equal(all, 7);
      let now = await strip();
      assert.ok(now.most > 100, `they all fit: ${JSON.stringify(now)}`);
      assert.ok(now.seen, 'the shown tab is out of sight');
      await p.js(() => document.querySelector('.tab-strip').scrollTo(0, 0));
      await p.mouse('mouseMoved', 340, 55);
      await p.mouse('mouseWheel', 340, 55, { deltaX: 0, deltaY: 3000 });
      await p.until(() => { const s = document.querySelector('.tab-strip'); return s.scrollLeft >= s.scrollWidth - s.clientWidth - 2; }, { what: 'the end of the tabs' });
      now = await strip();
      assert.ok(Math.abs(now.left - now.most) < 2, `the wheel went to ${now.left} of ${now.most}`);
      await p.click('[aria-label="More Actions..."]');
      await p.see('.menu-list');
      await p.press('Escape');
      await p.click('.page-tab', { nth: 0 });
      assert.ok((await strip()).seen);
    });
    check('there is a sign that more tabs are out of sight, as the thin scroll bar of VS Code', async (p) => {
      await p.size(720, 500);
      await p.goto('#tab=system');
      for (const text of ['Functions and routes', 'Timers', 'Your map']) await p.dblclick(`.side-bar .row :: ${text}`);
      await p.hover('.page-tab.on');
      const [more, bar] = await p.js(() => { const s = document.querySelector('.tab-strip'); return [s.scrollWidth > s.clientWidth + 4, getComputedStyle(s).scrollbarWidth !== 'none' && getComputedStyle(s, '::-webkit-scrollbar').display !== 'none']; });
      assert.ok(more, 'all of them fit');
      assert.ok(bar, 'tabs are out of sight and nothing says so');
    });
    check('a long name ends in "..." and is whole in the tip', async (p) => {
      const name = `demo-${'very-long-'.repeat(9)}part`;
      await p.before(`(() => { const ask = window.fetch; window.fetch = async (...a) => { const r = await ask(...a); if (!String(a[0]).includes('/api/system')) return r; return new Response((await r.text()).replaceAll('"name":"label-on-parcel"', '"name":"${name}"'), { status: r.status, headers: r.headers }); }; })()`);
      await p.goto('#tab=system');
      await p.dblclick(`.tree-row :: ${name}`);
      await p.until((name) => document.querySelector('.page-tab.on').innerText.trim() === name, { args: [name] });
      const [width, cut, tip] = await p.js(() => { const t = document.querySelector('.page-tab.on'); const s = t.querySelector('.page-tab-text'); return [t.offsetWidth, s.scrollWidth > s.clientWidth && getComputedStyle(s).textOverflow, t.title]; });
      assert.deepEqual([width <= 260, cut, tip.split('\n')[0]], [true, 'ellipsis', name]);
      await p.click('.page-tab.on .page-tab-close');
      assert.deepEqual(await tabs(p), ['System map']);
    });
    check('a reload keeps the tabs, their order, the italics and the shown one', async (p) => {
      await p.goto('#tab=system');
      await p.press('2');
      await p.press('3');
      await p.click('.icon-item[aria-label="Connect AI"]');
      await p.click('.page-tab :: Code map');
      const before = [await tabs(p), await italic(p), await shown(p)];
      assert.deepEqual(before, [['System map', 'Code map', 'Problems', 'Connect AI'], ['Connect AI'], 'Code map']);
      await p.reload();
      assert.deepEqual([await tabs(p), await italic(p), await shown(p)], before);
    });
    check('a window without tabs starts with Welcome after a reload, as VS Code does', async (p) => {
      await p.goto('#tab=system');
      await p.click('.page-tab-close');
      await p.click('.page-tab-close');
      await p.see('.empty-mark');
      await p.reload();
      assert.deepEqual(await tabs(p), ['Welcome']);
    });
    check('"Enable Preview Editors" off: every page gets a tab of its own', async (p) => {
      await p.goto('#tab=system');
      await p.click('[aria-label="More Actions..."]');
      await p.click('.menu-item:has(.menu-text) .menu-text :: Enable Preview Editors');
      await row(p, 'Timers');
      await row(p, 'Your map');
      assert.deepEqual([await tabs(p), await italic(p)], [['System map', 'Timers', 'Your map'], []]);
    });
    check('the tip of a tab in italics says how to keep it', async (p) => {
      await p.goto('#tab=system');
      await row(p, 'Timers');
      assert.match(await p.attr('.page-tab.on', 'title'), /^Timers\nThe next page takes this tab over\. Double click to keep it\.$/);
      assert.equal(await p.attr('.page-tab:not(.on)', 'title'), 'System map');
    });
  });

  group('Back and Forward', () => {
    check('go through the pages, with the icons, Alt and the arrows, and [ ]', async (p) => {
      await p.goto('#tab=system');
      const off = async () => [await p.attr('[aria-label="Go Back"]', '.disabled'), await p.attr('[aria-label="Go Forward"]', '.disabled')];
      assert.deepEqual(await off(), [true, true]);
      await p.press('2');
      await p.press('3');
      assert.deepEqual(await off(), [false, true]);
      await p.click('[aria-label="Go Back"]');
      assert.deepEqual([await shown(p), await off()], ['Code map', [false, false]]);
      await p.press('Alt+ArrowLeft');
      assert.deepEqual([await shown(p), await off()], ['System map', [true, false]]);
      await p.press('Alt+ArrowRight');
      await p.press(']');
      assert.equal(await shown(p), 'Problems');
      await p.press('[');
      assert.equal(await shown(p), 'Code map');
      await p.click('[aria-label="Go Forward"]');
      assert.equal(await shown(p), 'Problems');
    });
    check('open a page again whose tab was closed', async (p) => {
      await p.goto('#tab=system');
      await p.press('2');
      await p.press('3');
      await p.click('[aria-label="Close Code map"]', { covered: true });
      await p.click('[aria-label="Go Back"]');
      assert.equal(await shown(p), 'Code map');
    });
    check('their tips name the key', async (p) => {
      await p.goto('#tab=system');
      assert.deepEqual([await p.attr('[aria-label="Go Back"]', 'title'), await p.attr('[aria-label="Go Forward"]', 'title')], ['Go Back (Alt+LeftArrow)', 'Go Forward (Alt+RightArrow)']);
    });
  });

  group('Icon bar', () => {
    check('every icon opens its place, with its side bar, and is marked', async (p) => {
      // without a saved starting point there is nothing to compare with, and the server says so with a 404
      p.expects('/api/diff');
      await p.goto('#tab=ai');
      for (const [icon, tab, side] of [['Code', 'Code map', 'Code'], ['Problems, 1 error', 'Problems', 'Problems'], ['Security', 'Security', 'Security'], ['Changes', 'Changes', 'Changes'], ['Packs', 'Packs', 'Packs'], ['System', 'System map', 'System']]) {
        await p.see(`.icon-item[aria-label="${icon}"]`);
        await p.click(`.icon-item[aria-label="${icon}"]`);
        assert.deepEqual([await shown(p), await place(p), await p.attr('.icon-item.on', 'aria-label')], [tab, side, icon]);
      }
    });
    check('the tips name the place and its key', async (p) => {
      await p.goto('#tab=system');
      await p.see('.icon-bar .count');
      assert.deepEqual(await p.js(() => [...document.querySelectorAll('.icon-bar button')].map((b) => b.title)), ['System (Ctrl+Shift+E)', 'Code (2)', 'Problems, 1 error (3)', 'Security (4)', 'Changes (Ctrl+Shift+G)', 'Packs (Ctrl+Shift+X)', 'Connect AI', 'Manage']);
    });
    check('the badge counts the errors', async (p) => {
      await p.goto('#tab=system');
      await p.see('.icon-item .count');
      assert.deepEqual(await p.texts('.icon-item .count'), ['1']);
      assert.equal((await p.text('.status-item[data-id=problems]')).replace(/\s+/g, ' '), '1 0');
    });
    check('a second click hides the side bar, a third one shows it, and the page stays', async (p) => {
      await p.goto('#tab=system');
      await p.click('.icon-item[aria-label=System]');
      assert.deepEqual([await has(p, '.side-bar'), await tabs(p)], [false, ['System map']]);
      await p.click('.icon-item[aria-label=System]');
      assert.equal(await has(p, '.side-bar'), true);
    });
    check('another icon shows the side bar when it was hidden', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+B');
      assert.equal(await has(p, '.side-bar'), false);
      await p.click('.icon-item[aria-label=Code]');
      assert.deepEqual([await place(p), await shown(p)], ['Code', 'Code map']);
    });
    check('on Connect AI the side bar stays, and the icon of its place opens that place, or hides it when its page is open', async (p) => {
      await p.goto('#tab=system');
      await p.click('.icon-item[aria-label="Connect AI"]');
      assert.deepEqual([await shown(p), await place(p)], ['Connect AI', 'System']);
      await p.click('[aria-label="Close System map"]', { covered: true });
      await p.click('.icon-item[aria-label=System]');
      assert.equal(await shown(p), 'System map');
      assert.equal(await has(p, '.side-bar'), true);
    });
    check('with every tab closed an icon opens its page', async (p) => {
      await p.goto('#tab=system');
      await p.click('.page-tab-close');
      await p.click('.page-tab-close');
      await p.click('.icon-item[aria-label=System]');
      assert.deepEqual([await tabs(p), await has(p, '.side-bar')], [['System map'], true]);
    });
    check('its right-click menu shows and hides the side bar, the panel and the second side bar', async (p) => {
      await p.goto('#tab=system');
      const open = async () => {
        await p.click('.icon-bar .icon-item', { button: 'right' });
        return free(p);
      };
      assert.deepEqual(await open(), [['Primary Side Bar', 'true'], ['Panel', 'false'], ['Secondary Side Bar', 'off']]);
      await inMenu(p, 'Primary Side Bar');
      assert.equal(await has(p, '.side-bar'), false);
      await open();
      await inMenu(p, 'Panel');
      assert.equal(await has(p, '.panel'), true);
      await p.press('2');
      assert.deepEqual(await open(), [['Primary Side Bar', 'false'], ['Panel', 'true'], ['Secondary Side Bar', 'true']]);
      await inMenu(p, 'Secondary Side Bar');
      assert.equal(await has(p, '.details'), false);
    });
    check('the wheel at the bottom opens its menu inside the window, and Escape closes it', async (p) => {
      await p.goto('#tab=system');
      await p.click('.icon-item[aria-label=Manage]');
      assert.deepEqual(await p.texts('.menu-list > .menu-row > .menu-item > .menu-text'), ['Command Palette...', 'Settings', 'Packs', 'Keyboard Shortcuts', 'Theme', 'Guide on GitHub']);
      const at = await box(p, '.menu-list');
      assert.ok(at.y >= 0 && at.y + at.h <= 900 && at.x >= 44, JSON.stringify(at));
      await p.hover('.menu-item :: Theme');
      await p.see('.menu-list .menu-list');
      const sub = await box(p, '.menu-list .menu-list');
      assert.ok(sub.y >= 0 && sub.y + sub.h <= 900, JSON.stringify(sub));
      await p.press('Escape');
      await p.press('Escape');
      assert.equal(await p.count('.menu-list'), 0);
      assert.equal(await p.js(() => document.activeElement.getAttribute('aria-label')), 'Manage');
    });
  });

  group('Side bar', () => {
    check('System: every page of the list opens and is marked', async (p) => {
      await p.goto('#tab=system');
      assert.deepEqual(await p.texts('.side-pane-h'), ['Pages', 'Parts', 'Shown on the Map']);
      for (const [text, tab] of [['Functions and routes', 'Functions and routes'], ['Timers', 'Timers'], ['Your map', 'Your map'], ['Map', 'System map']]) {
        await row(p, text);
        assert.deepEqual([await shown(p), await p.text('.side-bar .rows .row.on')], [tab, text]);
      }
    });
    check('Code: every page of the list opens and is marked', async (p) => {
      await p.goto('#tab=map');
      assert.deepEqual(await p.texts('.side-pane-h'), ['Pages', 'Files', 'Shown on the Map']);
      for (const text of ['All code', 'Calls', 'About this project', 'Import cycles', 'Code map']) {
        await row(p, text);
        assert.deepEqual([await shown(p), await p.text('.side-bar .rows .row.on')], [text, text]);
      }
    });
    check('Problems, Changes and Packs have a list of their own', async (p) => {
      p.expects('/api/diff');
      await p.goto('#tab=broken');
      assert.deepEqual([await place(p), await p.texts('.side-pane-h')], ['Problems', ['Shown in the List']]);
      await p.press('5');
      assert.equal(await place(p), 'Changes');
      await p.see('.side-note :: There is nothing to compare with yet.');
      await p.press('Ctrl+Shift+X');
      assert.equal(await place(p), 'Packs');
      await p.see('.pack-row');
    });
    check('a pane folds and opens with a click and with Enter, and stays so in another place and back', async (p) => {
      await p.goto('#tab=system');
      await p.click('.side-pane-h :: Pages');
      assert.equal(await p.count('.side-bar .rows'), 0);
      assert.equal(await p.attr('.side-pane-h :: Pages', 'aria-expanded'), 'false');
      await p.press('2');
      await p.see('.side-bar .rows');
      await p.press('1');
      assert.equal(await p.count('.side-bar .rows'), 0);
      await p.js(() => document.querySelector('.side-pane-h').focus());
      await p.press('Enter');
      assert.equal(await p.count('.side-bar .rows'), 1);
    });
    check('"Shown on the Map" opens at the bottom, and its boxes can all be reached', async (p) => {
      await p.goto('#tab=system');
      await p.see('.tree-row');
      await p.click('.side-pane-h :: Shown on the Map');
      await p.see('.side-checks .check-row');
      const room = await p.js(() => { const e = document.querySelector('.side-checks'); e.scrollTop = 1e5; const l = [...e.children].at(-1).getBoundingClientRect(); const b = document.querySelector('.side-bar').getBoundingClientRect(); return [l.bottom, b.bottom]; });
      assert.ok(room[0] <= room[1] + 1, `the last row ends at ${room[0]}, the side bar at ${room[1]}`);
    });
    check('the filter of the parts narrows them, says when there is none, and Escape and the x empty it', async (p) => {
      await p.goto('#tab=system');
      await p.see('.tree-row :: parcel-webhook');
      const all = (await p.texts('.tree-row')).length;
      await p.fill('[aria-label="Filter the parts"]', 'webhook');
      const hits = await p.texts('.tree-row.hit');
      assert.ok(hits.includes('POST /s/shippo/webhook') && hits.includes('parcel-webhook') && !hits.includes('redis'), hits.join(', '));
      await p.fill('[aria-label="Filter the parts"]', 'zzz');
      await p.see('.side-note :: No part has this in its name.');
      await p.press('Escape');
      assert.deepEqual([await p.attr('[aria-label="Filter the parts"]', '.value'), (await p.texts('.tree-row')).length], ['', all]);
      await p.type('db');
      await p.click('.side-tree [aria-label=Clear]');
      assert.equal(await p.attr('[aria-label="Filter the parts"]', '.value'), '');
    });
    check('the filter of the parts stays when another place is shown', async (p) => {
      await p.goto('#tab=system');
      await p.see('.tree-row');
      await p.fill('[aria-label="Filter the parts"]', 'web');
      await p.click('.icon-item[aria-label=Code]');
      await p.click('.icon-item[aria-label=System]');
      assert.equal(await p.attr('[aria-label="Filter the parts"]', '.value'), 'web');
    });
    check('"Collapse All" folds the groups of parts', async (p) => {
      await p.goto('#tab=system');
      await p.see('.tree-row :: parcel');
      await p.click('.side-tree [aria-label="Collapse All"]');
      assert.deepEqual((await p.texts('.tree-row .row-text')), ['Runs', 'Stores', 'Outside services', 'Apps and config files']);
    });
    check('the search of the packs narrows them and says when there is none', async (p) => {
      await p.goto('#tab=packs');
      await p.see('.pack-row');
      await p.fill('[aria-label="Search packs"]', 'compose');
      assert.ok((await p.texts('.pack-name')).some((t) => t.startsWith('compose')) && (await p.count('.pack-row')) < 6);
      await p.fill('[aria-label="Search packs"]', 'zzzz');
      await p.see('.side-note :: No packs found.');
      await p.click('.side-filter [aria-label=Clear]');
      assert.ok((await p.count('.pack-row')) > 5);
    });
    check('the arrow keys, Home and End go from pack to pack', async (p) => {
      await p.goto('#tab=packs');
      await p.see('.pack-row');
      const names = await p.texts('.pack-name');
      await p.js(() => document.querySelector('.pack-row').focus());
      const at = () => p.js(() => [...document.querySelectorAll('.pack-row')].indexOf(document.activeElement));
      const seen = [];
      for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'End', 'ArrowDown', 'Home']) {
        await p.press(key);
        seen.push(await at());
      }
      assert.deepEqual(seen, [1, 2, 1, names.length - 1, names.length - 1, 0]);
    });
    check('Escape empties the search of the packs, as it does the other filters', async (p) => {
      await p.goto('#tab=packs');
      await p.see('.pack-row');
      await p.fill('[aria-label="Search packs"]', 'zzzz');
      await p.press('Escape');
      assert.equal(await p.attr('[aria-label="Search packs"]', '.value'), '');
    });
    check('the search of the packs stays when another place is shown, as the filter of the parts does', async (p) => {
      await p.goto('#tab=packs');
      await p.see('.pack-row');
      await p.fill('[aria-label="Search packs"]', 'http');
      await p.click('.icon-item[aria-label=Code]');
      await p.click('.icon-item[aria-label=Packs]');
      assert.equal(await p.attr('[aria-label="Search packs"]', '.value'), 'http');
    });
    check('the filter of the problems and its boxes change the list, and "Clear All Filters" takes it back', async (p) => {
      await p.goto('#tab=broken');
      await p.see('.problem, .page-list .tree-row, .page-list .row');
      await p.fill('.side-bar [aria-label="Filter the problems"]', 'zzzz');
      await p.see('.side-reset');
      await p.press('Escape');
      assert.equal(await p.attr('.side-bar [aria-label="Filter the problems"]', '.value'), '');
      await p.click('.side-bar .check-row :: Errors', { covered: true }).catch(() => p.click('.side-bar .check-row'));
      await p.see('.side-reset');
      await p.click('.side-reset');
      assert.equal(await p.count('.side-reset'), 0);
    });
    check('its edge drags, stops at the smallest and largest size, and a double click resets it', async (p) => {
      await p.goto('#tab=system');
      const width = async () => (await box(p, '.side-bar')).w;
      assert.equal(await width(), 292);
      await p.drag('.edge-side', 100, 0);
      assert.equal(await width(), 392);
      await p.drag('.edge-side', 900, 0);
      assert.ok(Math.abs((await width()) - 1400 / 3) < 6, `${await width()}`);
      await p.drag('.edge-side', 100 - (await width()), 0);
      assert.equal(await width(), 170);
      assert.deepEqual(await p.cutOff('.side-bar'), []);
      await p.dblclick('.edge-side');
      assert.equal(await width(), 292);
    });
    check('its edge moves with the arrow keys, and the size stays after a reload', async (p) => {
      await p.goto('#tab=system');
      await p.js(() => document.querySelector('.edge-side').focus());
      await p.press('ArrowRight', { times: 3 });
      assert.equal((await box(p, '.side-bar')).w, 340);
      await p.press('ArrowLeft');
      assert.equal((await box(p, '.side-bar')).w, 324);
      assert.equal(await p.attr('.edge-side', 'aria-valuenow'), '324');
      await p.reload();
      assert.equal((await box(p, '.side-bar')).w, 324);
    });
    check('Ctrl+B and the icon at the top hide and show it, and a reload remembers it', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+B');
      assert.deepEqual([await has(p, '.side-bar'), await p.attr('[aria-label="Toggle Primary Side Bar"]', 'aria-pressed')], [false, 'false']);
      await p.reload();
      assert.equal(await has(p, '.side-bar'), false);
      await p.click('[aria-label="Toggle Primary Side Bar"]');
      assert.deepEqual([await has(p, '.side-bar'), await p.attr('[aria-label="Toggle Primary Side Bar"]', 'aria-pressed')], [true, 'true']);
    });
  });
}
