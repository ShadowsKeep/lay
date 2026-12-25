/** Every menu and every item of it. The other lists called menus-… take what they need from here. */
import assert from 'node:assert/strict';
import { sleep } from './lib/browser.mjs';

export const title = 'Menus: every item, and moving in them';
export const project = { folder: 'examples/system-demo' };

export const RECENT = ['C:\\work\\shop', 'C:\\work\\old'];
/** Opens a page and waits until the project, and on the map its parts, were read. */
export async function open(p, tab = 'system') {
  await p.goto(`#tab=${tab}`);
  await p.until(`/ (part|function)/.test(document.querySelector('.status-item[data-id=counts]')?.textContent ?? '') && !document.querySelector('.status-item[data-id=parts]')`, { what: 'the counts of the parts' });
  if (tab === 'system') await p.see('.sv-svg .sn');
}
/** A menu, and rows in it that lead further. */
export async function menu(p, first, ...rest) {
  await p.click(`.menu-button :: ${first}`);
  await into(p, ...rest);
}
export async function into(p, ...names) {
  for (const name of names) await p.click(`.menu-list .menu-text :: ${name}`);
}
/** Escape, until no menu is open. */
export async function shut(p) {
  for (let i = 0; i < 4 && (await p.count('.menu-list')); i++) await p.press('Escape');
}
/** The rows of the menu that was opened last: "✓ Panel (Ctrl+J)", "Theme >", "Back (Alt+LeftArrow) off". */
export const rows = (p) =>
  p.js(() => {
    const list = [...document.querySelectorAll('.menu-list')].at(-1);
    if (!list) return [];
    return [...list.children].map((child) => {
      if (child.matches('.menu-rule')) return '-';
      const row = child.firstElementChild;
      const hint = row.querySelector('.menu-hint');
      return `${row.querySelector('.menu-check').innerText ? '✓ ' : ''}${row.querySelector('.menu-text').innerText}${hint ? ` (${hint.innerText})` : ''}${row.getAttribute('aria-haspopup') ? ' >' : ''}${row.getAttribute('aria-disabled') ? ' off' : ''}`;
    });
  });
export const shown = (p) => p.text('.tab-strip [role=tab][aria-selected=true]');
export const tabs = (p) => p.texts('.tab-strip [role=tab]');
export const asked = (p) => p.asked.filter((a) => !a.startsWith('lay:keep'));
export const theme = (p) => p.js('document.documentElement.dataset.theme');
export const focus = (p) => p.js(() => { const e = document.activeElement; return e.querySelector?.('.menu-text')?.innerText ?? e.getAttribute('aria-label') ?? e.innerText ?? e.tagName; });
export const requests = (p, part) => [...p.running.values()].filter((r) => r.includes(part)).length;
export const panel = async (p) => ((await p.count('.panel')) ? (await p.text('.panel-tab.on')).split('\n')[0] : 'closed');
export const parts = (p) => p.count('.sv-svg .sn');
export const zoom = (p) => p.text('.sv-zoom-n');
/** Every open menu is inside the window, and the window has not grown. */
export async function inside(p) {
  const at = await p.js(() => ({
    lists: [...document.querySelectorAll('.menu-list')].map((e) => { const r = e.getBoundingClientRect(); return { name: e.getAttribute('aria-label'), left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), scrolls: ['auto', 'scroll'].includes(getComputedStyle(e).overflowY) }; }),
    window: [innerWidth, innerHeight],
    page: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
  }));
  assert.ok(at.lists.length, 'no menu is open');
  for (const l of at.lists) assert.ok(l.left >= 0 && l.top >= 0 && l.right <= at.window[0] && l.bottom <= at.window[1], `"${l.name}" goes from ${l.left},${l.top} to ${l.right},${l.bottom} in a window of ${at.window.join(' by ')}`);
  assert.deepEqual(at.page, at.window, 'the window can be scrolled');
}
/** Answers of the server that are changed on their way. `change` runs in the page. */
export const answers = (p, part, change) =>
  p.before(`(() => { const real = window.fetch; const change = ${change}; window.fetch = async (...a) => { const answer = await real(...a); if (!String(a[0]).includes(${JSON.stringify(part)})) return answer; const said = await answer.json(); return new Response(JSON.stringify(change(said) ?? said), { status: 200, headers: { 'content-type': 'application/json' } }); }; })()`);

/** The command list: rows and the marked one. */
export const names = (p) => p.texts('.pal-row .pal-name');
export const marked = (p) => p.text('.pal-row.on .pal-name');
export async function runCommand(p, name) {
  await p.press('Ctrl+Shift+P');
  await p.type(name);
  assert.equal(await marked(p), name);
  await p.press('Enter');
}

const PREFERENCES = ['Settings (Ctrl+,)', 'Packs (Ctrl+Shift+X)', 'Keyboard Shortcuts (Ctrl+K Ctrl+S)', 'Theme >'];
const PLACES = ['System (Ctrl+Shift+E)', 'Code (2)', 'Problems Page (3)', 'Security (4)', 'Changes (Ctrl+Shift+G)', 'Packs (Ctrl+Shift+X)'];
const LISTS = ['Details', 'Problems (Ctrl+Shift+M)', 'Live Calls', 'Messages of the Scan'];
const LONG = Array.from({ length: 30 }, (_, i) => `C:\\work\\customers\\a long folder name that goes on\\and another one in it\\project number ${i}`);

export default function ({ group, check }) {
  group('Menus', () => {
    check('File in a browser: its rows, and Preferences and Theme beside it', async (p) => {
      await open(p);
      await menu(p, 'File');
      assert.deepEqual(await rows(p), ['Reload', '-', 'Preferences >', '-', 'Close Editor', 'Close All Editors']);
      await into(p, 'Preferences');
      assert.deepEqual(await rows(p), PREFERENCES);
      await into(p, 'Theme');
      assert.deepEqual(await rows(p), ['Dark', 'Light', '✓ Same as the Computer']);
      await inside(p);
    });
    check('View: its rows, and Appearance beside it', async (p) => {
      await open(p);
      await menu(p, 'View');
      assert.deepEqual(await rows(p), ['Command Palette... (Ctrl+Shift+P)', '-', 'Appearance >', '-', ...PLACES, '-', ...LISTS, '-', 'Fit to Window (F)', 'Zoom In (=)', 'Zoom Out (-)', 'Show Every Part off', 'Show Overview', 'Expand All (Ctrl+K Ctrl+J)', 'Collapse All (Ctrl+K Ctrl+0)']);
      await into(p, 'Appearance');
      const look = await rows(p);
      assert.deepEqual(look.filter((r) => !r.includes('Secondary')), ['✓ Primary Side Bar (Ctrl+B)', 'Panel (Ctrl+J)', '-', 'Reset Sizes', '-', 'Dark', 'Light', '✓ Same as the Computer']);
      assert.ok(look[1].endsWith('Secondary Side Bar (Ctrl+Alt+B) off'), look[1]);
      await inside(p);
    });
    check('Go and Help: their rows, with a tick at the page that is shown', async (p) => {
      await open(p, 'timers');
      await menu(p, 'Go');
      assert.deepEqual(await rows(p), ['Back (Alt+LeftArrow) off', 'Forward (Alt+RightArrow) off', '-', 'Go to Part, File or Code... (Ctrl+P)', 'Find on the Map (Ctrl+F) off', '-', 'Functions and Routes', '✓ Timers', 'Your Map', '-', 'All Code', 'Calls', 'About This Project', 'Import Cycles']);
      await p.press('Escape');
      await menu(p, 'Help');
      const help = await rows(p);
      assert.deepEqual(help.slice(0, -1), ['Welcome', 'Show All Commands (Ctrl+Shift+P)', '-', 'Keyboard Shortcuts Reference', 'Guide on GitHub', '-', 'Connect AI', '-']);
      assert.match(help.at(-1), /^lay \d+\.\d+\.\d+ off$/);
    });
    check('View on a page about code: what belongs to the System map is off', async (p) => {
      await open(p, 'map');
      await menu(p, 'View');
      assert.deepEqual((await rows(p)).slice(-7), ['Fit to Window (F)', 'Zoom In (=)', 'Zoom Out (-)', 'Show Every Part off', 'Show Overview off', 'Expand One Level', 'Collapse All (Ctrl+K Ctrl+0) off']);
      await into(p, 'Appearance');
      assert.equal((await rows(p))[1], '✓ Secondary Side Bar (Ctrl+Alt+B)');
    });
    check('View > Appearance shows no tick at a second side bar that the page does not have', async (p) => {
      await open(p);
      await menu(p, 'View', 'Appearance');
      assert.equal((await rows(p))[1], 'Secondary Side Bar (Ctrl+Alt+B) off');
    });
    check('with every tab closed, what needs a page is off', async (p) => {
      await open(p, 'welcome');
      await p.click('.page-tab-close');
      await menu(p, 'File');
      assert.deepEqual((await rows(p)).slice(-2), ['Close Editor off', 'Close All Editors off']);
      await p.press('Escape');
      await menu(p, 'View');
      assert.deepEqual((await rows(p)).slice(-5).filter((r) => !r.endsWith(' off')), []);
    });
    check('File > Reload asks the server again', async (p) => {
      await open(p);
      const before = requests(p, '/api/meta');
      await menu(p, 'File', 'Reload');
      assert.equal(requests(p, '/api/meta'), before + 1);
      assert.equal(await p.count('.menu-list'), 0);
    });
    check('File > Preferences: Settings, Packs, Keyboard Shortcuts, and each theme', async (p) => {
      await open(p);
      await menu(p, 'File', 'Preferences', 'Settings');
      await p.see('.box[aria-label=Settings]');
      await p.press('Escape');
      await menu(p, 'File', 'Preferences', 'Keyboard Shortcuts');
      await p.see('.box[aria-label="Keyboard Shortcuts"]');
      await p.press('Escape');
      for (const [name, is] of [['Light', 'light'], ['Dark', 'dark'], ['Same as the Computer', 'dark']]) {
        await menu(p, 'File', 'Preferences', 'Theme', name);
        assert.equal(await theme(p), is, name);
        await menu(p, 'File', 'Preferences', 'Theme');
        assert.ok((await rows(p)).includes(`✓ ${name}`), name);
        await shut(p);
      }
      await menu(p, 'File', 'Preferences', 'Packs');
      assert.equal(await shown(p), 'Packs');
    });
    check('File > Close Editor and Close All Editors: after the last tab comes Welcome', async (p) => {
      await open(p);
      await menu(p, 'File', 'Close Editor');
      assert.deepEqual(await tabs(p), ['Welcome']);
      await p.press('1');
      await p.press('2');
      await menu(p, 'File', 'Close All Editors');
      assert.deepEqual(await tabs(p), ['Welcome']);
    });
    check('View: each place', async (p) => {
      p.expects('/api/diff');
      await open(p, 'ai');
      for (const [name, tab] of [['System', 'System map'], ['Code', 'Code map'], ['Problems Page', 'Problems'], ['Security', 'Security'], ['Changes', 'Changes'], ['Packs', 'Packs']]) {
        await menu(p, 'View', name);
        assert.equal(await shown(p), tab);
      }
    });
    check('View > Details, Problems and Live Calls open the panel with their list, and close it again', async (p) => {
      await open(p);
      for (const [name, tab] of [['Details', 'Details'], ['Problems', 'Problems'], ['Live Calls', 'Live Calls']]) {
        await menu(p, 'View', name);
        assert.equal(await panel(p), tab);
        await menu(p, 'View', name);
        assert.equal(await panel(p), 'closed');
      }
      await menu(p, 'View', 'Problems');
      await menu(p, 'View', 'Live Calls');
      assert.equal(await panel(p), 'Live Calls');
    });
    check('View > Details on a page about code shows the details, not the problems', async (p) => {
      await open(p, 'map');
      await p.press('Ctrl+Alt+B');
      await p.gone('.details');
      await menu(p, 'View', 'Details');
      assert.deepEqual([await p.count('.details'), await panel(p)], [1, 'closed']);
    });
    check('View > Messages of the Scan opens them; with the keys it has a tick then, and closes them', async (p) => {
      await open(p);
      await menu(p, 'View', 'Messages of the Scan');
      assert.equal(await p.count('.message'), 2);
      await p.js(() => document.querySelectorAll('.menu-button')[1].focus());
      await p.press('ArrowDown');
      assert.ok((await rows(p)).includes('✓ Messages of the Scan'));
      await p.press('m');
      await p.press('Enter');
      assert.equal(await p.count('.messages'), 0);
    });
    check('View > Messages of the Scan closes them with the mouse too', async (p) => {
      await open(p);
      await menu(p, 'View', 'Messages of the Scan');
      await menu(p, 'View');
      assert.ok((await rows(p)).includes('✓ Messages of the Scan'), 'the tick is gone, because the click on View closed them');
      await into(p, 'Messages of the Scan');
      assert.equal(await p.count('.messages'), 0);
    });
    check('View > Fit to Window, Collapse All, Expand All, Show Overview and Show Every Part change the map', async (p) => {
      await open(p);
      await p.until(() => document.querySelector('.sv-zoom-n').innerText !== '100%');
      const [fit, all] = [await zoom(p), await parts(p)];
      await p.click('.sv-zoom [aria-label="Zoom In"]', { times: 3 });
      await p.until((was) => document.querySelector('.sv-zoom-n').innerText !== was, { args: [fit] });
      await menu(p, 'View', 'Fit to Window');
      await p.until((was) => document.querySelector('.sv-zoom-n').innerText === was, { args: [fit] });
      await menu(p, 'View', 'Collapse All');
      await p.until((n) => document.querySelectorAll('.sv-svg .sn').length < n, { args: [all] });
      await menu(p, 'View', 'Expand All');
      await p.until((n) => document.querySelectorAll('.sv-svg .sn').length === n, { args: [all] });
      await menu(p, 'View', 'Show Overview');
      await p.until((n) => document.querySelectorAll('.sv-svg .sn').length < n, { args: [all] });
      await menu(p, 'View');
      assert.deepEqual((await rows(p)).slice(-4), ['Show Every Part', 'Show Overview off', 'Expand All (Ctrl+K Ctrl+J) off', 'Collapse All (Ctrl+K Ctrl+0) off']);
      await into(p, 'Show Every Part');
      await p.until((n) => document.querySelectorAll('.sv-svg .sn').length === n, { args: [all] });
    });
    check('View > Appearance: the bars, the sizes and the themes', async (p) => {
      await open(p, 'map');
      for (const [name, css] of [['Primary Side Bar', '.side-bar'], ['Secondary Side Bar', '.details'], ['Panel', '.panel']]) {
        const was = await p.count(css);
        await menu(p, 'View', 'Appearance', name);
        assert.equal(await p.count(css), 1 - was, name);
        await menu(p, 'View', 'Appearance');
        assert.equal((await rows(p)).some((r) => r.startsWith(`✓ ${name}`)), !was, `the tick at ${name}`);
        await p.press('Escape');
      }
      await menu(p, 'View', 'Appearance', 'Reset Sizes');
      assert.equal(await p.count('.side-bar'), 1);
      assert.equal(await p.count('.details'), 1);
      for (const [name, is] of [['Light', 'light'], ['Dark', 'dark'], ['Same as the Computer', 'dark']]) {
        await menu(p, 'View', 'Appearance', name);
        assert.equal(await theme(p), is);
      }
    });
    check('View > Appearance > Reset Sizes leaves an open panel open', async (p) => {
      await open(p);
      await p.press('Ctrl+J');
      await menu(p, 'View', 'Appearance', 'Reset Sizes');
      assert.equal(await panel(p), 'Details');
    });
    check('Go: Back, Forward, and each page', async (p) => {
      await open(p);
      for (const [name, tab] of [['Functions and Routes', 'Functions and routes'], ['Timers', 'Timers'], ['Your Map', 'Your map'], ['All Code', 'All code'], ['Calls', 'Calls'], ['About This Project', 'About this project'], ['Import Cycles', 'Import cycles']]) {
        await menu(p, 'Go', name);
        assert.equal(await shown(p), tab);
        await menu(p, 'Go');
        assert.deepEqual((await rows(p)).filter((r) => r.startsWith('✓')), [`✓ ${name}`]);
        await p.press('Escape');
      }
      await menu(p, 'Go', 'Back');
      assert.equal(await shown(p), 'About this project');
      await menu(p, 'Go', 'Forward');
      assert.equal(await shown(p), 'Import cycles');
    });
    check('Go > Go to Part, File or Code, and Find on the Map', async (p) => {
      await open(p);
      await menu(p, 'Go', 'Go to Part, File or Code...');
      assert.equal(await p.attr('.pal-in input', '.value'), '');
      await p.press('Escape');
      await menu(p, 'Go', 'Find on the Map');
      await p.see('.find-box');
      assert.equal(await focus(p), 'Find on the map');
    });
    check('Go calls it "Find on the Map" only where there is a map', async (p) => {
      await open(p, 'table');
      await menu(p, 'Go');
      assert.ok(!(await rows(p)).includes('Find on the Map (Ctrl+F)'), 'All Code has no map');
    });
    check('Help: Welcome, Show All Commands, Keyboard Shortcuts Reference, Connect AI', async (p) => {
      await open(p);
      await menu(p, 'Help', 'Welcome');
      assert.equal(await shown(p), 'Welcome');
      await menu(p, 'Help', 'Show All Commands');
      assert.equal(await p.attr('.pal-in input', '.value'), '>');
      await p.press('Escape');
      await menu(p, 'Help', 'Keyboard Shortcuts Reference');
      await p.see('.box[aria-label="Keyboard Shortcuts"]');
      await p.press('Escape');
      await menu(p, 'Help', 'Connect AI');
      assert.equal(await shown(p), 'Connect AI');
    });
    check('Help > Guide on GitHub is a link in a tab of its own, and the version cannot be picked', async (p) => {
      await open(p);
      await menu(p, 'Help');
      assert.deepEqual([await p.attr('a.menu-item', 'href'), await p.attr('a.menu-item', 'target')], ['https://github.com/ShadowsKeep/lay#readme', '_blank']);
      await p.click('.menu-item[aria-disabled]');
      assert.equal(await p.count('.menu-list'), 1);
    });
  });

  group('Menus of the desktop app', () => {
    check('File: its rows, and the folders that were open', async (p) => {
      await p.app({ recent: RECENT });
      await open(p);
      await menu(p, 'File');
      assert.deepEqual(await rows(p), ['Open Folder... (Ctrl+K Ctrl+O)', 'Open Recent >', '-', 'Open Folder with a Settings File...', 'Scan Again', 'Open in Browser', '-', 'Preferences >', '-', 'Close Editor (Ctrl+F4)', 'Close All Editors (Ctrl+K Ctrl+W)', 'Close Folder (Ctrl+K F)', '-', 'Exit']);
      await into(p, 'Open Recent');
      assert.deepEqual(await rows(p), RECENT);
    });
    check('File: each row asks the window for what it says', async (p) => {
      await p.app({ recent: RECENT });
      await open(p);
      for (const [names, action] of [[['Open Folder...'], 'open'], [['Open Recent', RECENT[0]], 'recent/0'], [['Open Recent', RECENT[1]], 'recent/1'], [['Open Folder with a Settings File...'], 'open-with'], [['Scan Again'], 'rescan'], [['Open in Browser'], 'browser'], [['Close Folder'], 'close-folder'], [['Exit'], 'exit']]) {
        await menu(p, 'File', ...names);
        assert.equal(asked(p).at(-1), `lay:${action}`, names.join(' > '));
      }
      assert.equal(asked(p).length, 8);
    });
    check('Open Recent is off while no folder was open before', async (p) => {
      await p.app({ recent: [] });
      await open(p);
      await menu(p, 'File');
      assert.ok((await rows(p)).includes('Open Recent > off'));
      await p.hover('.menu-text :: Open Recent');
      await p.click('.menu-text :: Open Recent');
      await sleep(250);
      assert.equal(await p.count('.menu-list'), 1);
    });
    check('Open Recent with thirty folders is inside a window of 1400 by 900', async (p) => {
      await p.app({ recent: LONG });
      await open(p);
      await menu(p, 'File', 'Open Recent');
      assert.equal((await rows(p)).length, 30);
      await inside(p);
    });
    check('Open Recent with thirty folders is inside a low window, or scrolls', async (p) => {
      await p.app({ recent: LONG });
      await p.size(1400, 420);
      await open(p);
      await menu(p, 'File', 'Open Recent');
      await inside(p);
    });
    check('Open Recent with long names can be read in a narrow window', async (p) => {
      await p.app({ recent: LONG.slice(0, 3) });
      await p.size(620, 900);
      await open(p);
      await menu(p, 'File', 'Open Recent');
      await inside(p);
    });
  });

  group('Moving in a menu', () => {
    check('a click opens it, a second click on its name closes it, a click beside it closes it', async (p) => {
      await open(p);
      await menu(p, 'File');
      assert.equal(await p.attr('.menu-button :: File', 'aria-expanded'), 'true');
      await p.click('.menu-button :: File');
      assert.equal(await p.count('.menu-list'), 0);
      await menu(p, 'File');
      await p.click('.path-bar', { covered: true });
      assert.equal(await p.count('.menu-list'), 0);
    });
    check('with one open, the mouse opens the next one', async (p) => {
      await open(p);
      await p.hover('.menu-button :: View');
      assert.equal(await p.count('.menu-list'), 0);
      await menu(p, 'File');
      for (const name of ['View', 'Go', 'Help', 'File']) {
        await p.hover(`.menu-button :: ${name}`);
        assert.deepEqual(await p.js(() => [...document.querySelectorAll('.menu-list')].map((e) => e.getAttribute('aria-label'))), [name]);
      }
    });
    check('left and right go round the menus, open or not', async (p) => {
      await open(p);
      await p.js(() => document.querySelector('.menu-button').focus());
      const seen = [];
      for (const key of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft']) {
        await p.press(key);
        seen.push(await focus(p));
      }
      assert.deepEqual(seen, ['View', 'Go', 'Help', 'File', 'Help']);
      await p.press('ArrowDown');
      const lists = [];
      for (const key of ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowLeft']) {
        await p.press(key);
        lists.push(await p.attr('.menu-list', 'aria-label'));
      }
      assert.deepEqual(lists, ['File', 'View', 'File', 'Help']);
    });
    check('up and down go round the rows and pass the ones that are off; Home and End', async (p) => {
      await open(p, 'timers');
      await menu(p, 'Go');
      const go = async (key) => (await p.press(key), focus(p));
      assert.equal(await focus(p), 'Go to Part, File or Code...');
      assert.equal(await go('ArrowDown'), 'Functions and Routes');
      assert.equal(await go('ArrowUp'), 'Go to Part, File or Code...');
      assert.equal(await go('ArrowUp'), 'Import Cycles');
      assert.equal(await go('ArrowDown'), 'Go to Part, File or Code...');
      assert.equal(await go('End'), 'Import Cycles');
      assert.equal(await go('Home'), 'Go to Part, File or Code...');
    });
    check('a letter goes to the next row that starts with it', async (p) => {
      await open(p);
      await menu(p, 'View');
      const seen = [];
      for (const key of ['p', 'p', 'p', 'l', 'q']) {
        await p.press(key);
        seen.push(await focus(p));
      }
      assert.deepEqual(seen, ['Problems Page', 'Packs', 'Problems', 'Live Calls', 'Live Calls']);
    });
    check('Enter and Space do what the row says, and Escape gives the focus back', async (p) => {
      await open(p);
      await menu(p, 'Go');
      await p.press('End');
      await p.press('Enter');
      assert.equal(await shown(p), 'Import cycles');
      await menu(p, 'Help');
      await p.press('Space');
      assert.equal(await shown(p), 'Welcome');
      await menu(p, 'File');
      await p.press('Escape');
      assert.deepEqual([await p.count('.menu-list'), await focus(p)], [0, 'File']);
    });
    check('a menu in a menu: right opens it, left and Escape go back one step', async (p) => {
      await open(p);
      await menu(p, 'File');
      await p.press('ArrowDown ArrowRight');
      assert.deepEqual([await p.count('.menu-list'), await focus(p)], [2, 'Settings']);
      await p.press('End');
      await p.press('ArrowRight');
      assert.deepEqual([await p.count('.menu-list'), await focus(p)], [3, 'Dark']);
      await p.press('ArrowLeft');
      assert.deepEqual([await p.count('.menu-list'), await focus(p)], [2, 'Theme']);
      await p.press('Escape');
      assert.deepEqual([await p.count('.menu-list'), await focus(p)], [1, 'Preferences']);
      await p.press('Escape');
      assert.equal(await p.count('.menu-list'), 0);
    });
    check('the mouse opens a menu in a menu, and another row closes it', async (p) => {
      await open(p);
      await menu(p, 'File');
      await p.hover('.menu-text :: Preferences');
      await p.until(() => document.querySelectorAll('.menu-list').length === 2);
      await p.hover('.menu-text :: Theme');
      await p.until(() => document.querySelectorAll('.menu-list').length === 3);
      await p.hover('.menu-text :: Close Editor');
      await p.until(() => document.querySelectorAll('.menu-list').length === 1);
    });
    check('only one row is marked, also when the mouse is on another than the keys', async (p) => {
      await open(p);
      await menu(p, 'File');
      await p.hover('.menu-text :: Close All Editors');
      await sleep(250);
      const lit = await p.js(() => [...document.querySelectorAll('.menu-item')].filter((e) => getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)').map((e) => e.querySelector('.menu-text').innerText));
      assert.deepEqual(lit, ['Close All Editors']);
    });
    check('after the mouse, the arrow keys go on from the row it is on', async (p) => {
      await open(p, 'timers');
      await menu(p, 'Go');
      await p.hover('.menu-text :: All Code');
      await p.press('ArrowDown');
      assert.equal(await focus(p), 'Calls');
    });
    check('a row that is off does nothing, and the menu stays', async (p) => {
      await open(p);
      await menu(p, 'Go');
      await p.click('.menu-item[aria-disabled]');
      assert.deepEqual([await p.count('.menu-list'), await shown(p)], [1, 'System map']);
    });
    check('keys of the page do nothing while a menu is open', async (p) => {
      await open(p);
      await menu(p, 'File');
      await p.press('2');
      assert.deepEqual([await p.count('.menu-list'), await shown(p)], [1, 'System map']);
    });
    check('a double click on a name leaves no menu behind, and one on a row does it once', async (p) => {
      await p.app({ recent: RECENT });
      await open(p);
      await p.dblclick('.menu-button :: View');
      assert.equal(await p.count('.menu-list'), 0);
      await menu(p, 'File');
      await p.dblclick('.menu-text :: Scan Again');
      assert.deepEqual(asked(p), ['lay:rescan']);
    });
    check('every menu is inside a narrow window', async (p) => {
      await p.size(620, 900);
      await p.app({ recent: RECENT });
      await open(p);
      for (const [name, more] of [['File', 'Preferences'], ['View', 'Appearance'], ['Go'], ['Help']]) {
        await menu(p, name, ...(more ? [more] : []));
        await inside(p);
        await shut(p);
      }
    });
    check('View is inside a low window, or scrolls to its last row', async (p) => {
      await p.size(1400, 420);
      await open(p);
      await menu(p, 'View');
      await inside(p);
    });
    check('File, Go and Help are inside a low window', async (p) => {
      await p.size(1400, 420);
      await open(p);
      for (const name of ['File', 'Go', 'Help']) {
        await menu(p, name);
        await inside(p);
        await p.press('Escape');
      }
    });
  });

  group('The wheel and "..."', () => {
    check('the wheel: its rows, inside a low window too', async (p) => {
      await p.size(1400, 420);
      await open(p);
      await p.click('[aria-label=Manage]');
      assert.deepEqual(await rows(p), ['Command Palette... (Ctrl+Shift+P)', '-', ...PREFERENCES, '-', 'Guide on GitHub']);
      await into(p, 'Theme');
      await inside(p);
    });
    check('the wheel: each row does what it says', async (p) => {
      await p.before('window.open = (url) => void (window.__opened = url)');
      await open(p);
      const pick = async (...names) => (await p.click('[aria-label=Manage]'), into(p, ...names));
      await pick('Command Palette...');
      assert.equal(await p.attr('.pal-in input', '.value'), '>');
      await p.press('Escape');
      await pick('Settings');
      await p.see('.box[aria-label=Settings]');
      await p.press('Escape');
      await pick('Keyboard Shortcuts');
      await p.see('.box[aria-label="Keyboard Shortcuts"]');
      await p.press('Escape');
      await pick('Theme', 'Light');
      assert.equal(await theme(p), 'light');
      await pick('Packs');
      assert.equal(await shown(p), 'Packs');
      await pick('Guide on GitHub');
      assert.equal(await p.js('window.__opened'), 'https://github.com/ShadowsKeep/lay#readme');
    });
    check('"More Actions..." on the System map: its rows and what they do', async (p) => {
      await open(p);
      const more = async (...names) => (await p.click('.tab-actions [aria-label="More Actions..."]'), into(p, ...names));
      const all = await parts(p);
      await more();
      assert.deepEqual(await rows(p), ['Fold as at the Start', 'Show Only Parts with Problems', 'Hide Worked Out Links', 'Clear All Filters off', '✓ Live Traffic', '-', 'Close All', '-', '✓ Enable Preview Editors']);
      await inside(p);
      await into(p, 'Show Only Parts with Problems');
      await p.until((n) => document.querySelectorAll('.sv-svg .sn').length < n, { args: [all] });
      await more();
      assert.deepEqual((await rows(p)).slice(1, 4), ['✓ Show Only Parts with Problems', 'Hide Worked Out Links', 'Clear All Filters']);
      await into(p, 'Clear All Filters');
      await p.until((n) => document.querySelectorAll('.sv-svg .sn').length === n, { args: [all] });
      const workedOut = (n) => p.until((n) => document.querySelectorAll('.sv-svg .se-inferred').length === n, { args: [n] });
      await workedOut(1);
      await more('Hide Worked Out Links');
      await workedOut(0);
      await more();
      assert.ok((await rows(p)).includes('✓ Hide Worked Out Links'));
      await into(p, 'Hide Worked Out Links');
      await workedOut(1);
      await p.press('Ctrl+K Ctrl+0');
      await p.until((n) => document.querySelectorAll('.sv-svg .sn').length < n, { args: [all] });
      await more('Fold as at the Start');
      await p.until((n) => document.querySelectorAll('.sv-svg .sn').length === n, { args: [all] });
    });
    check('"More Actions...": Live Traffic, Enable Preview Editors and Close All', async (p) => {
      await open(p);
      const more = async (...names) => (await p.click('.tab-actions [aria-label="More Actions..."]'), into(p, ...names));
      for (const name of ['Live Traffic', 'Enable Preview Editors']) {
        await more(name);
        await more();
        assert.ok((await rows(p)).includes(name), `${name} has no tick now`);
        await into(p, name);
        await more();
        assert.ok((await rows(p)).includes(`✓ ${name}`), `${name} has its tick again`);
        await p.press('Escape');
      }
      await more('Close All');
      assert.deepEqual(await tabs(p), ['Welcome']);
    });
    check('"More Actions..." on the other pages has Close All and Enable Preview Editors, and stays inside a narrow window', async (p) => {
      await p.size(620, 420);
      for (const tab of ['map', 'timers', 'settings', 'welcome']) {
        await open(p, tab);
        await p.click('.tab-actions [aria-label="More Actions..."]');
        assert.deepEqual(await rows(p), ['Close All', '-', '✓ Enable Preview Editors'], tab);
        await inside(p);
        await p.press('Escape');
      }
    });
  });
}
