/** What closing tabs leads to, the Welcome page of an open project, and the Details that could not be scrolled. */
import assert from 'node:assert/strict';

export const title = 'Closing tabs, the Welcome page, and scrolling the details';
export const project = { folder: 'examples/system-demo' };

const tabs = (p) => p.texts('[role=tab]');
const RECENT = ['C:\\work\\shop', 'C:\\work\\old'];

export default function ({ group, check }) {
  group('Closing tabs', () => {
    check('the x of the last tab goes to Welcome, and the project stays open', async (p) => {
      await p.app({ recent: RECENT });
      await p.goto('#tab=system');
      await p.click('.page-tab-close');
      await p.see('h1 :: lay');
      assert.deepEqual(await tabs(p), ['Welcome']);
      assert.equal(await p.text('.wel-card b'), 'system-demo');
      assert.deepEqual(await p.texts('.wel-recent .text-link'), ['shop', 'old']);
      await p.see('.side-title :: System');
      assert.deepEqual(p.asked.filter((a) => !a.startsWith('lay:keep')), []);
    });
    check('Close All goes to Welcome too', async (p) => {
      await p.goto('#tab=system');
      await p.press('2');
      await p.press('Ctrl+K Ctrl+W');
      assert.deepEqual(await tabs(p), ['Welcome']);
    });
    check('the x of Welcome leaves an empty window with shortcuts, that lead back', async (p) => {
      await p.app({ recent: RECENT });
      await p.goto('#tab=welcome');
      await p.click('.page-tab-close');
      await p.see('.empty-mark');
      assert.equal(await p.count('[role=tab]'), 0);
      await p.click('.empty-keys button :: Close Folder');
      assert.ok(p.asked.includes('lay:close-folder'));
      await p.click('.empty-keys button :: Show the System Map');
      assert.deepEqual(await tabs(p), ['System map']);
    });
  });
  group('Welcome', () => {
    check('every row does what it says', async (p) => {
      await p.app({ recent: RECENT });
      await p.goto('#tab=welcome');
      for (const [row, action] of [['Open Folder...', 'lay:open'], ['Open Folder with a Settings File...', 'lay:open-with'], ['Close Folder', 'lay:close-folder'], ['shop', 'lay:recent/0'], ['old', 'lay:recent/1']]) {
        await p.click(`.welcome .text-link :: ${row}`);
        assert.equal(p.asked.at(-1), action, row);
      }
      for (const [row, tab] of [['Show the System Map', 'System map'], ['Show the Code Map', 'Code map'], ['Show Problems', 'Problems'], ['Show Known Problems of Packages', 'Security']]) {
        await p.goto('#tab=welcome');
        await p.click(`.welcome .text-link :: ${row}`);
        assert.equal(await p.text('[role=tab][aria-selected=true]'), tab);
      }
    });
    check('in a browser has no rows that need the app', async (p) => {
      await p.goto('#tab=welcome');
      assert.deepEqual(await p.texts('.wel-start .text-link'), ['Show the System Map', 'Show the Code Map', 'Show Problems', 'Show Known Problems of Packages']);
      assert.equal(await p.count('.wel-again'), 0);
    });
  });
  group('The browser tab', () => {
    check('has the icon of lay', async (p) => {
      await p.goto('');
      const icon = await p.js(async () => {
        const answer = await fetch(document.querySelector('link[rel=icon]').href);
        return [answer.status, answer.headers.get('content-type'), (await answer.text()).slice(0, 4)];
      });
      assert.deepEqual(icon, [200, 'image/svg+xml', '<svg']);
    });
  });
  group('Details', () => {
    check('of the code scroll with the wheel to their last line', async (p) => {
      await p.size(1400, 420);
      await p.goto('#tab=map');
      await p.click('.tr[title^="lay.ts"]');
      await p.see('.code-details .thing-h');
      const room = await p.js(() => { const e = document.querySelector('.code-details'); return [e.scrollHeight, e.clientHeight]; });
      assert.ok(room[0] > room[1], `nothing to scroll: ${room}`);
      await p.wheel('.code-details', 5000);
      const [top, height, all] = await p.js(() => { const e = document.querySelector('.code-details'); return [e.scrollTop, e.clientHeight, e.scrollHeight]; });
      assert.ok(top > 0 && Math.abs(top + height - all) < 2, `it stands at ${top} of ${all - height}`);
    });
  });
}
