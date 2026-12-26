/** Connect AI in a project: every line to copy. start-2.mjs has the same page in lay's own window. */
import assert from 'node:assert/strict';
import { holdCopied, timeIsUp } from './start.mjs';
import { open, wait } from './system.mjs';

export const title = 'Connect AI in a project';
export const project = { folder: 'examples/system-demo' };

const connect = async (p) => {
  await p.goto('#tab=ai');
  await p.see('h1 :: Connect AI');
};
const boxes = (p) => p.js(() => [...document.querySelectorAll('.copy-box pre')].map((e) => e.innerText));
const copyOf = (p, i) => p.js((i) => document.querySelectorAll('.copy-box button')[i].innerText.trim(), i);

export default function ({ group, check }) {
  group('Connect AI', () => {
    check('is opened by its icon, the Help menu and a command', async (p) => {
      await open(p);
      const ways = [
        async () => p.click('.icon-bar button :: Connect AI'),
        async () => {
          await p.click('.menu-button :: Help');
          await p.click('.menu-text :: Connect AI');
        },
        async () => {
          await p.press('Ctrl+Shift+P');
          await p.type('Connect AI');
          await wait(p, 200);
          await p.press('Enter');
        },
      ];
      for (const way of ways) {
        await way();
        await p.see('h1 :: Connect AI');
        assert.match(await p.js('location.hash'), /tab=ai/);
        await p.press('1');
        await p.gone('h1 :: Connect AI');
      }
    });
    check('has three ways, each with its lines and what to do with them', async (p) => {
      await connect(p);
      assert.deepEqual(await p.texts('.text-page h2'), ['Claude Code', 'Claude Code, by hand', 'Other tools']);
      const all = await boxes(p);
      assert.equal(all.length, 6);
      assert.match(all[4], /"--" node /);
      assert.deepEqual(Object.keys(JSON.parse(all[5]).mcpServers), ['lay']);
    });
    check('every Copy copies its own lines, all of them and nothing more, and says "Copied"', async (p) => {
      await holdCopied(p);
      await connect(p);
      const all = await boxes(p);
      for (let i = 0; i < all.length; i++) {
        await p.click('.copy-box button', { nth: i });
        await p.until((i) => document.querySelectorAll('.copy-box button')[i].innerText.trim() === 'Copied', { args: [i] });
        assert.equal((await p.copied()).replaceAll('\r', ''), all[i]);
      }
    });
    check('"Copied" is "Copy" again after a moment, and the button does not change its size', async (p) => {
      await holdCopied(p);
      await connect(p);
      const width = () => p.js(() => document.querySelector('.copy-box button').getBoundingClientRect().width);
      const before = await width();
      await p.click('.copy-box button');
      await p.see('.copy-box button :: Copied');
      const during = await width();
      await timeIsUp(p);
      await p.until(() => document.querySelector('.copy-box button').innerText.trim() === 'Copy');
      assert.ok(Math.abs(during - before) <= 1, `${before} px, then ${during} px`);
    });
    check('a second click while it says "Copied" copies again and keeps saying it', async (p) => {
      await holdCopied(p);
      await connect(p);
      await p.click('.copy-box button');
      await p.see('.copy-box button :: Copied');
      const [first] = await p.until(() => window.__held.size === 1 && [...window.__held.keys()], { what: 'the time of "Copied" to begin' });
      await p.click('.copy-box button');
      await p.until((first) => window.__held.size === 1 && !window.__held.has(first), { args: [first], what: 'the time of "Copied" to begin again' });
      assert.equal(await copyOf(p, 0), 'Copied');
      await timeIsUp(p);
      await p.until(() => document.querySelector('.copy-box button').innerText.trim() === 'Copy', { what: '"Copy" again' });
    });
    check('when the clipboard is closed to the page it says "Could not copy"', async (p) => {
      await p.before(`navigator.clipboard.writeText = () => Promise.reject(new Error('no')); document.execCommand = () => false;`);
      await connect(p);
      await p.click('.copy-box button');
      await p.see('.copy-box button :: Could not copy');
    });
    check('the keyboard gets to each Copy, and Enter copies', async (p) => {
      await holdCopied(p);
      await connect(p);
      await p.js(() => document.querySelectorAll('.copy-box button')[1].focus());
      await p.press('Tab');
      assert.equal(await p.js(() => [...document.querySelectorAll('.copy-box button')].indexOf(document.activeElement)), 2);
      await p.press('Enter');
      await p.until(() => document.activeElement.innerText.trim() === 'Copied');
      assert.equal(await p.copied(), (await boxes(p))[2]);
    });
    check('in the app the lines can be used as they are, as on the same page without a folder', async (p) => {
      await p.app({});
      await connect(p);
      assert.doesNotMatch((await boxes(p)).join('\n'), /\/path\/to\//);
    });
    for (const [name, size, scheme] of [['large and dark', [1400, 900], 'dark'], ['narrow and light', [620, 900], 'light'], ['low and dark', [1400, 420], 'dark'], ['small and light', [620, 420], 'light']])
      check(`${name}: all of it can be read and reached`, async (p) => {
        await p.scheme(scheme);
        await p.size(...size);
        await connect(p);
        assert.deepEqual(await p.cutOff(), []);
        assert.deepEqual(await p.nameless(), []);
        const outside = await p.js(() => {
          const page = document.querySelector('.text-page');
          return [...page.querySelectorAll('.copy-box, .copy-box button, h2')]
            .filter((e) => {
              e.scrollIntoView({ block: 'nearest' });
              const r = e.getBoundingClientRect();
              const f = page.closest('.page, .pages').getBoundingClientRect();
              return r.left < f.left - 1 || r.right > f.right + 1 || r.bottom > f.bottom + 1;
            })
            .map((e) => e.innerText.slice(0, 40));
        });
        assert.deepEqual(outside, []);
      });
  });
}
