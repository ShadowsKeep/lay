/** The window in every size, from a large screen down to the smallest window that lay's own can have. */
import assert from 'node:assert/strict';
import { sleep } from './lib/browser.mjs';
import { box, has, row, shown } from './window.mjs';

export const title = 'The window: sizes, colours, every page, a narrow window';
export const project = { folder: 'examples/system-demo' };

/** What a person cannot get at: buttons, links and fields outside the window, without size or under something else, and text cut at its side without "…". */
export const reach = (p, ...within) =>
  p.js((within) => {
    const out = [];
    const name = (e) => `${e.tagName.toLowerCase()}.${String(e.className?.baseVal ?? e.className).trim().replace(/\s+/g, '.')} "${(e.getAttribute('aria-label') || e.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 40)}"`;
    /** The nearest box that scrolls: what is out of sight in it can be scrolled to, when a person can see that. */
    const scroller = (e) => {
      for (let b = e.parentElement; b; b = b.parentElement) {
        const s = getComputedStyle(b);
        if ((['auto', 'scroll'].includes(s.overflowY) && b.scrollHeight > b.clientHeight + 1) || (['auto', 'scroll'].includes(s.overflowX) && b.scrollWidth > b.clientWidth + 1)) return s.scrollbarWidth === 'none' ? undefined : b;
      }
    };
    for (const root of within.flatMap((css) => [...document.querySelectorAll(css)])) {
      for (const e of root.querySelectorAll('button, a[href], input, select, [role=tab]')) {
        if (getComputedStyle(e).visibility === 'hidden' || !e.getClientRects().length || e.closest('[inert], .tab-strip') || scroller(e)) continue;
        const r = e.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) out.push(`${name(e)} has no size`);
        else if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) out.push(`${name(e)} is outside the window: ${[r.left, r.top, r.right, r.bottom].map(Math.round)}`);
        else {
          const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          if (top && !e.contains(top) && !top.contains(e) && !e.closest('label')?.contains(top)) out.push(`${name(e)} is under ${name(top)}`);
        }
      }
      for (const e of [root, ...root.querySelectorAll('*')]) {
        if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || !e.getClientRects().length || e.closest('.sr, svg, [aria-hidden=true], [inert], .tab-strip') || scroller(e)) continue;
        const range = document.createRange();
        range.selectNodeContents(e);
        const r = range.getBoundingClientRect();
        for (let b = e; b && b !== document.documentElement; b = b.parentElement) {
          const s = getComputedStyle(b);
          const c = b.getBoundingClientRect();
          if (s.overflowX === 'visible' || (r.right <= c.right + 1 && r.left >= c.left - 1)) continue;
          // a line below the box is left out as a whole, and the text of a flex box gets no "…"
          if ((s.textOverflow !== 'ellipsis' || s.display.includes('flex')) && r.top < c.bottom - 2) out.push(`"${e.textContent.trim().slice(0, 40)}" is cut at its side by ${name(b)}`);
          break;
        }
      }
    }
    return [...new Set(out)];
  }, within);
/** The rows and columns of the window, and whether they lie over each other or outside it. */
export const layout = (p) =>
  p.js(() => {
    const out = [];
    const boxes = ['.title-row', '.icon-bar', '.side-bar', '.main', '.panel-place', '.details', '.status-bar'].flatMap((css) => {
      const e = document.querySelector(css);
      if (!e?.getClientRects().length) return [];
      const r = e.getBoundingClientRect();
      if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) out.push(`${css} is outside the window: ${[r.left, r.top, r.right, r.bottom].map(Math.round)} of ${innerWidth} x ${innerHeight}`);
      return [{ css, r }];
    });
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1)) if (a.r.left < b.r.right - 1 && b.r.left < a.r.right - 1 && a.r.top < b.r.bottom - 1 && b.r.top < a.r.bottom - 1) out.push(`${b.css} lies over ${a.css}`);
    const { scrollWidth: w, scrollHeight: h } = document.documentElement;
    if (w > innerWidth || h > innerHeight) out.push(`the whole window scrolls: ${w} x ${h} in ${innerWidth} x ${innerHeight}`);
    return out;
  });
/** Texts with less contrast than 4.5 to 1 with what is behind them. What is off may be paler. */
const pale = (p) =>
  p.js(() => {
    const parts = (c) => { const m = c.match(/[\d.]+/g).map(Number); const k = c.startsWith('color(srgb') ? 255 : 1; return [m[0] * k, m[1] * k, m[2] * k, m[3] ?? 1]; };
    const over = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1);
    const light = (c) => c.slice(0, 3).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const out = new Set();
    for (const e of document.querySelectorAll('body *')) {
      if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || !e.getClientRects().length || e.closest('[disabled], [aria-disabled=true], .sr')) continue;
      const behind = [];
      let seen = 1;
      for (let b = e; b && behind.at(-1)?.[3] !== 1; b = b.parentElement) {
        const s = getComputedStyle(b);
        seen *= Number(s.opacity);
        if (parts(s.backgroundColor)[3]) behind.push(parts(s.backgroundColor));
      }
      const back = behind.reverse().reduce((under, layer) => over(layer, under), [255, 255, 255, 1]);
      const text = parts(getComputedStyle(e).color);
      text[3] *= seen;
      const [a, b] = [light(over(text, back)), light(back)];
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (ratio < 4.5) out.add(`${e.tagName.toLowerCase()}.${e.className} "${e.textContent.trim().slice(0, 30)}" ${ratio.toFixed(1)}`);
    }
    return [...out];
  });
const FRAME = ['.title-row', '.icon-bar', '.main-top', '.path-bar', '.status-bar', '.panel-h'];
export const pagesHigh = async (p) => (await box(p, '.pages')).h;

export const PAGES = {
  system: 'System map', map: 'Code map', broken: 'Problems', table: 'All code', flow: 'Calls', summary: 'About this project', cycles: 'Import cycles', function: 'Functions and routes',
  timers: 'Timers', checks: 'Your map', security: 'Security', diff: 'Changes', packs: 'Packs', ai: 'Connect AI', settings: 'Settings', welcome: 'Welcome',
};

export default function ({ group, check }) {
  group('Sizes', () => {
    for (const [w, h] of [[1900, 1000], [1400, 900], [1100, 700], [1099, 700], [900, 600], [720, 500], [719, 500], [620, 420], [500, 420], [400, 420], [400, 270]])
      check(`${w} x ${h}: the rows and columns fit in the window, and every button of them can be clicked`, async (p) => {
        await p.app({ bare: true });
        await p.size(w, h);
        await p.goto('#tab=map');
        assert.deepEqual([...(await layout(p)), ...(await reach(p, ...FRAME, '.side-bar'))], []);
      });
    check('a window that is made smaller and larger again divides itself anew each time', async (p) => {
      await p.goto('#tab=map');
      const first = [await box(p, '.side-bar'), await box(p, '.main'), await box(p, '.details')];
      const wrong = [];
      for (const [w, h] of [[1100, 900], [1000, 900], [719, 900], [600, 500], [500, 300], [800, 300], [1100, 600]]) {
        await p.size(w, h);
        wrong.push(...(await layout(p)).map((t) => `${w} x ${h}: ${t}`));
      }
      assert.deepEqual(wrong, []);
      await p.size(1400, 900);
      assert.deepEqual([await box(p, '.side-bar'), await box(p, '.main'), await box(p, '.details')], first);
    });
    check('a high panel makes room when the window is made lower', async (p) => {
      await p.goto('#tab=system');
      await p.press('Ctrl+J');
      await p.drag('.edge-panel', 0, -500);
      await p.size(1400, 420);
      assert.deepEqual(await layout(p), []);
      assert.ok((await pagesHigh(p)) > 40, `the page is ${await pagesHigh(p)} high`);
    });
    check('400 x 270 with the panel open: something is left of the page, and the panel can be closed', async (p) => {
      await p.size(400, 270);
      await p.goto('#tab=system');
      await p.press('Ctrl+J');
      assert.deepEqual([...(await layout(p)), ...(await reach(p, '.main-top', '.panel-h'))], []);
      assert.ok((await pagesHigh(p)) > 20, `the page is ${await pagesHigh(p)} high`);
    });
    check('900 x 420 with the panel and the details under the page open: something is left of each', async (p) => {
      await p.size(900, 420);
      await p.goto('#tab=map');
      await p.click('.details-under .side-pane-h');
      await p.press('Ctrl+J');
      const [page, details] = [await pagesHigh(p), (await box(p, '.details-under')).h];
      assert.ok(page > 40 && details > 60, `the page is ${page} high, the details ${details}`);
    });
    for (const [h, open] of [[600, true], [420, true], [420, false], [270, false]])
      check(`the parts of the side bar do not lie over each other in a window ${h} high${open ? ', with "Shown on the Map" open' : ''}`, async (p) => {
        await p.size(1400, h);
        await p.goto('#tab=system');
        await p.see('.tree-row');
        if (open) await p.click('.side-pane-h :: Shown on the Map');
        assert.deepEqual([...(await reach(p, '.side-bar')), ...(await p.cutOff('.side-bar'))], []);
      });
    check('400 x 270: there is a sign that more places are out of sight in the icon bar', async (p) => {
      await p.size(400, 270);
      await p.goto('#tab=system');
      const bar = await p.js(() => { const b = document.querySelector('.icon-bar'); return { more: b.scrollHeight - b.clientHeight, hidden: getComputedStyle(b).scrollbarWidth === 'none' }; });
      assert.ok(!bar.more || !bar.hidden, `${bar.more} px are out of sight, and no scroll bar shows it`);
    });
    check('400 x 270: the wheel over the icon bar brings its last icons in sight', async (p) => {
      await p.size(400, 270);
      await p.goto('#tab=system');
      await p.wheel('.icon-bar', 400);
      await p.until(() => document.querySelector('.icon-bar [aria-label="Manage"]').getBoundingClientRect().bottom <= document.querySelector('.icon-bar').getBoundingClientRect().bottom + 1, { what: 'the gear in sight', ms: 2000 });
    });
    for (const name of ['File', 'View', 'Go', 'Help'])
      check(`the menu ${name} can be read to its last row in a window 270 high, and the window does not move for it`, async (p) => {
        await p.size(1000, 270);
        await p.goto('#tab=system');
        await p.click(`.menu-button :: ${name}`);
        await p.press('End');
        const last = await p.js(() => { const r = [...document.querySelectorAll('.menu-list .menu-item')].at(-1).getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), high: innerHeight, moved: document.documentElement.scrollTop }; });
        assert.ok(last.top >= 0 && last.bottom <= last.high && !last.moved, `the last row is at ${last.top} to ${last.bottom} of ${last.high}${last.moved ? `, and the window moved up by ${last.moved}` : ''}`);
      });
    check('after a menu that is too high is closed the window is back in its place', async (p) => {
      await p.size(1000, 270);
      await p.goto('#tab=system');
      await p.click('.menu-button :: View');
      await p.press('End');
      await p.press('Escape');
      assert.equal(await p.js('document.documentElement.scrollTop'), 0);
      assert.deepEqual(await layout(p), []);
    });
    check('the menus of the gear and of a tab stay in a window of 400 x 270', async (p) => {
      await p.size(400, 270);
      await p.goto('#tab=system');
      for (const open of [() => p.click('.icon-bar [aria-label="Manage"]'), () => p.click('.page-tab', { button: 'right', dx: 20 })]) {
        await open();
        const r = await box(p, '.menu-list');
        assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 400 && r.y + r.h <= 270, JSON.stringify(r));
        await p.press('Escape');
      }
    });
    check('the search opens inside a window of 400 x 270', async (p) => {
      await p.size(400, 270);
      await p.goto('#tab=system');
      await p.press('Ctrl+P');
      await p.type('a');
      await p.see('.pal-row');
      const r = await box(p, '.pal');
      assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 400 && r.y + r.h <= 270, JSON.stringify(r));
    });
    check('720 to 1099 wide: the edge of the side bar can be dragged, or is not there', async (p) => {
      await p.size(900, 600);
      await p.goto('#tab=system');
      if (!(await has(p, '.edge-side'))) return;
      const before = (await box(p, '.side-bar')).w;
      await p.drag('.edge-side', 40, 0);
      assert.notEqual((await box(p, '.side-bar')).w, before, 'the side bar did not move with its edge');
    });
    check('720 to 1099 wide: the icon of the second side bar does something, or is not there', async (p) => {
      await p.size(900, 600);
      await p.goto('#tab=map');
      if (!(await has(p, '[aria-label="Toggle Secondary Side Bar"]'))) return;
      const look = () => p.js(() => [...document.querySelectorAll('.details, .details-under')].map((e) => `${e.className} ${Math.round(e.getBoundingClientRect().height)}`).join());
      const before = await look();
      await p.click('[aria-label="Toggle Secondary Side Bar"]');
      assert.notEqual(await look(), before, 'nothing changed');
    });
    check('the key of the System map keeps clear of the zoom buttons in every width', async (p) => {
      await p.goto('#tab=system');
      await p.see('.sv-legend');
      const wrong = [];
      for (const w of [1400, 900, 720, 620, 500, 400]) {
        await p.size(w, 500);
        await sleep(150);
        const over = await p.js(() => {
          const zoom = document.querySelector('.sv-zoom').getBoundingClientRect();
          return [...document.querySelectorAll('.sv-legend > *')].filter((e) => { const r = e.getBoundingClientRect(); const box = e.parentElement.getBoundingClientRect(); return r.top < box.bottom - 2 && ((r.right > zoom.left && r.bottom > zoom.top) || r.right > innerWidth); }).map((e) => e.textContent);
        });
        wrong.push(...over.map((t) => `${w}: ${t}`));
      }
      assert.deepEqual(wrong, []);
    });
    check('the status bar leaves out what does not fit, and never cuts a word', async (p) => {
      await p.goto('#tab=system');
      const wrong = [];
      for (const w of [1400, 1000, 720, 620, 500, 400]) {
        await p.size(w, 500);
        const cut = await p.js(() => {
          const bar = document.querySelector('.status-bar').getBoundingClientRect();
          return [...document.querySelectorAll('.status-item')].filter((e) => { const r = e.getBoundingClientRect(); const g = e.parentElement.getBoundingClientRect(); return r.top < bar.bottom - 4 && (r.right > g.right + 1 || r.right > bar.right + 1); }).map((e) => e.textContent.trim());
        });
        wrong.push(...cut.map((t) => `${w}: ${t}`));
        assert.ok((await p.count('.status-item[data-id=problems]')) && (await p.count('.status-item[data-id=messages]')), `${w}: the counts are gone`);
      }
      assert.deepEqual(wrong, []);
    });
  });

  group('Colours', () => {
    for (const theme of ['dark', 'light'])
      check(`${theme}: every text of the bars and the pages stands out from what is behind it`, async (p) => {
        await p.scheme(theme);
        const wrong = [];
        for (const kind of ['system', 'map', 'broken', 'table', 'packs', 'ai', 'welcome']) {
          await p.goto(`#tab=${kind}`);
          if (kind === 'system') await p.press('Ctrl+Shift+M');
          await sleep(200);
          wrong.push(...(await pale(p)).map((t) => `${kind}: ${t}`));
        }
        assert.deepEqual(wrong, []);
      });
    check('the theme follows the computer while the page is open', async (p) => {
      await p.goto('#tab=system');
      const back = () => p.js(() => getComputedStyle(document.querySelector('.main')).backgroundColor);
      const dark = await back();
      await p.scheme('light');
      await p.until((was) => getComputedStyle(document.querySelector('.main')).backgroundColor !== was, { args: [dark], what: 'the light colours' });
      await p.scheme('dark');
      await p.until((was) => getComputedStyle(document.querySelector('.main')).backgroundColor === was, { args: [dark], what: 'the dark colours' });
    });
  });

  group('Every page', () => {
    for (const [kind, title] of Object.entries(PAGES))
      check(`${title} can be read and used in 1100, 620 and 400 px, and 270 px high`, async (p) => {
        p.expects('/api/diff');
        await p.app({ bare: true, recent: ['C:\\work\\shop'] });
        await p.goto(`#tab=${kind}`);
        await sleep(150);
        const wrong = [];
        for (const [w, h] of [[1100, 600], [620, 420], [400, 420], [400, 270]]) {
          await p.size(w, h);
          await sleep(120);
          // the key of the map has a line of its own
          const found = [...(await reach(p, '.pages')), ...(await p.cutOff('.pages')), ...(await p.nameless())].filter((t) => !/"(Seen in the code|Worked out|In your map, found|Live traffic|✓)/.test(t));
          const under = await p.js(() => {
            const page = [...document.querySelectorAll('.pages > .page')].find((e) => e.getClientRects().length);
            if (!page || ['auto', 'scroll'].includes(getComputedStyle(page).overflowY)) return [];
            const { bottom } = document.querySelector('.pages').getBoundingClientRect();
            return [...page.children].filter((e) => e.getBoundingClientRect().bottom > bottom + 2 && getComputedStyle(e).position !== 'absolute').map((e) => `${Math.round(e.getBoundingClientRect().bottom - bottom)} px of the page are under its end and cannot be scrolled to`);
          });
          wrong.push(...[...found, ...under].map((t) => `${w} x ${h}: ${t}`));
        }
        assert.deepEqual(wrong, []);
      });
    check('at 1100 px All code still shows where a function is: the column File is no "a..."', async (p) => {
      await p.size(1100, 600);
      await p.goto('#tab=table');
      await p.see('.pages * :: APP_ID');
      const w = await p.js(() => [...document.querySelectorAll('.pages th')].find((e) => e.innerText.trim() === 'File').getBoundingClientRect().width);
      assert.ok(w >= 80, `the column is ${Math.round(w)} px wide`);
    });
  });

  group('Narrow window', () => {
    check('the side bar starts hidden, and Ctrl+B and its icon lay it over the page', async (p) => {
      await p.size(620, 600);
      await p.goto('#tab=system');
      assert.equal(await p.count('.side-bar'), 0);
      await p.press('Ctrl+B');
      const [bar, main] = [await box(p, '.side-bar'), await box(p, '.main')];
      assert.ok(bar.x < main.x + main.w && bar.x + bar.w > main.x + 50, JSON.stringify([bar, main]));
      await p.press('Ctrl+B');
      assert.equal(await p.count('.side-bar'), 0);
      await p.click('[aria-label="Toggle Primary Side Bar"]');
      assert.equal(await p.count('.side-bar'), 1);
    });
    for (const [how, close] of Object.entries({
      'a click beside it': (p) => p.click({ x: 560, y: 300 }),
      Escape: (p) => p.press('Escape'),
      'a page of its list': (p) => row(p, 'Timers'),
    }))
      check(`${how} closes the side bar over the page`, async (p) => {
        await p.size(620, 600);
        await p.goto('#tab=system');
        await p.press('Ctrl+B');
        await p.see('.side-bar');
        await close(p);
        assert.equal(await p.count('.side-bar'), 0);
      });
    check('with the side bar over the page one click on another icon shows its place', async (p) => {
      await p.size(620, 600);
      await p.goto('#tab=system');
      await p.press('Ctrl+B');
      await p.click('.icon-item[aria-label="Code"]', { covered: true });
      assert.equal(await shown(p), 'Code map');
    });
    check('a part that is picked in the list over the page is picked on the map', async (p) => {
      await p.size(620, 600);
      await p.goto('#tab=system');
      await p.press('Ctrl+B');
      await p.click('.tree-row :: parcel-webhook');
      await p.until(() => location.hash.includes('parcel-webhook'), { what: 'the part in the address' });
    });
    check('the side bar stays inside a window of 400 x 270 and leaves a strip to click beside it', async (p) => {
      await p.size(400, 270);
      await p.goto('#tab=system');
      await p.press('Ctrl+B');
      const bar = await box(p, '.side-bar');
      assert.ok(bar.x >= 0 && bar.x + bar.w <= 380 && bar.y + bar.h <= 270, JSON.stringify(bar));
    });
    check('the details are under the page, folded, and open and fold with a click', async (p) => {
      await p.size(620, 600);
      await p.goto('#tab=map');
      assert.equal(await p.count('.details'), 0);
      const folded = (await box(p, '.details-under')).h;
      await p.click('.details-under .side-pane-h');
      await p.see('.details-under * :: Pick a file, a class or a function to see its details here.');
      assert.ok((await box(p, '.details-under')).h > folded + 40);
      await p.click('.details-under .side-pane-h');
      assert.equal((await box(p, '.details-under')).h, folded);
    });
    check('there is no icon for a second side bar, and Ctrl+Alt+B breaks nothing', async (p) => {
      await p.size(620, 600);
      await p.goto('#tab=map');
      assert.equal(await p.count('[aria-label="Toggle Secondary Side Bar"]'), 0);
      await p.press('Ctrl+Alt+B');
      assert.deepEqual(await layout(p), []);
    });
  });
}
