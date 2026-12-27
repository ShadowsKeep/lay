/** The diagram on the page of a function, in a shop that is made up for it: picking, the keys, zoom, and its lines. */
import assert from 'node:assert/strict';
import { answer, wait } from './system.mjs';

export const title = 'The diagram of a function';
export const project = { folder: 'examples/system-demo' };

/** Three records are changed, three functions are woken by that, eight others use them, `more` more read an order. */
const shop = (more = 0) => `(m) => {
  const node = (kind, name, rest = {}) => ({ id: 'shop:' + kind + ':' + name, kind, name, pack: 'shop', ...rest });
  const how = (d) => ({ detail: [JSON.stringify({ file: 'src/shop.ts', line: 12, ...d })] });
  const nodes = {}, links = [];
  const f = (name) => (nodes[name] ??= node('function', name, { file: 'src/' + name + '.ts', line: 3 }));
  const o = (name) => (nodes[name] ??= node('object', name));
  const link = (a, kind, b, attrs) => links.push({ id: a.id + '|' + kind + '|' + b.id, from: a.id, to: b.id, kind, pack: 'shop', confidence: 'declared', evidence: [{ file: 'src/shop.ts', line: 12, col: 1, text: '' }], ...(attrs ? { attrs } : {}) });
  const reads = (name, what, d) => link(f(name), 'reads', o(what), d && how({ op: 'find', ...d }));
  const writes = (name, what, d) => link(f(name), 'writes', o(what), d && how({ op: 'update', ...d }));
  const wakes = (what, name) => link(o(what), 'triggers', f(name), { event: [what + '.updated'] });
  nodes.post = node('endpoint', 'POST /orders/import');
  nodes.get = node('endpoint', 'GET /orders');
  nodes.courier = node('external', 'courier.example.com');
  link(nodes.post, 'webhook', f('fill-numbers'));
  reads('fill-numbers', 'customer', { fields: ['email'] });
  reads('fill-numbers', 'stock', { fields: ['count'] });
  for (const what of ['order', 'invoice', 'parcel']) writes('fill-numbers', what, { fields: ['number'] });
  link(f('fill-numbers'), 'http', nodes.courier);
  wakes('order', 'print-label'), wakes('order', 'send-mail'), wakes('invoice', 'add-up');
  reads('print-label', 'order', { fields: ['number'] }), writes('print-label', 'parcel', { fields: ['number'] }), writes('send-mail', 'note', { fields: ['text'] }), reads('send-mail', 'invoice', { fields: ['number'] });
  writes('add-up', 'invoice', { fields: ['number'] }), writes('add-up', 'customer', { fields: ['total'] });
  for (const name of ['refund', 'report', 'export']) for (const what of ['order', 'invoice']) reads(name, what, { where: ['number'], fields: ['number'] });
  writes('refund', 'order', { fields: ['number'] }), writes('sync', 'order'), reads('clean-up', 'parcel'), reads('remind', 'invoice'), link(nodes.get, 'reads', o('order'), how({ op: 'find', fields: ['number'] }));
  for (let i = 1; i <= ${more}; i++) reads('reader-' + i, 'order', { fields: ['number'] });
  reads('alone', 'stock', { fields: ['count'] });
  return { ...m, nodes: Object.values(nodes), links, issues: [] };
}`;

const FN = 'shop:function:';
const ORDER = 'change:shop:object:order';
const LABEL = `off:${FN}print-label`;
const open = async (p, name = 'fill-numbers', more = 0) => {
  await answer(p, shop(more));
  await p.goto(`#tab=function&sys=${encodeURIComponent(FN + name)}`);
  await p.see('.rp-diagram g.sn');
  await wait(p, 120);
};
/** The middle of a box, where it is now. */
const at = (p, id) =>
  p.js((id) => {
    const e = [...document.querySelectorAll('.rp-diagram g.sn')].find((g) => g.dataset.nid === id);
    if (!e) throw new Error(`no box ${id}`);
    const r = e.querySelector('rect').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, id);
const pick = async (p, id, times = 1) => {
  // one that is outside the frame: all of the drawing is in sight then
  if (!(await p.js((id) => { const [room, r] = [document.querySelector('.rp-diagram svg'), [...document.querySelectorAll('.rp-diagram g.sn')].find((g) => g.dataset.nid === id)].map((e) => e.getBoundingClientRect()); return r.top >= room.top && r.bottom <= room.bottom && r.left >= room.left && r.right <= room.right; }, id))) await p.press('F');
  await p.click(await at(p, id), { times });
};
/** The names in the boxes with a class. */
const named = (p, css) => p.js((css) => [...document.querySelectorAll(`.rp-diagram g.sn${css}`)].map((e) => e.querySelector('title').textContent.split('\n')[0]).sort(), css);
const percent = async (p) => Number.parseInt(await p.text('.rp-diagram .sv-zoom-n'));
const shown = (p) => p.text('.tab-strip [role=tab][aria-selected=true]');
/** An empty place of the drawing: below its first two columns. */
const empty = (p) => p.js(() => { const r = document.querySelector('.rp-diagram svg').getBoundingClientRect(); return { x: r.left + 120, y: r.bottom - 60 }; });
const scrolled = (p) => p.js(() => document.querySelector('.pages .sv-page').scrollTop);
const allInSight = (p) => p.js(() => { const room = document.querySelector('.rp-diagram svg').getBoundingClientRect(); return [...document.querySelectorAll('.rp-diagram g.sn rect.sn-box')].every((e) => { const r = e.getBoundingClientRect(); return r.left >= room.left && r.right <= room.right && r.top >= room.top && r.bottom <= room.bottom; }); });

export default function ({ group, check }) {
  group('Picking', () => {
    check('one click lights up what leads to a box and what it leads to, and the page stays', async (p) => {
      await open(p);
      await pick(p, LABEL);
      assert.deepEqual(await named(p, '.sn-sel'), ['print-label']);
      assert.deepEqual(await named(p, '.sn-nb'), ['POST /orders/import', 'customer', 'fill-numbers', 'order', 'parcel', 'parcel', 'stock']);
      assert.equal(await shown(p), 'fill-numbers');
    });
    check('the rest goes dim: boxes, lines and words', async (p) => {
      await open(p);
      assert.equal(await p.count('.rp-diagram .sn-dim, .rp-diagram .se-dim'), 0);
      await pick(p, LABEL);
      const dim = await named(p, '.sn-dim');
      for (const name of ['invoice', 'send-mail', 'add-up', 'refund', 'courier.example.com']) assert.ok(dim.includes(name), name);
      assert.ok((await p.count('.rp-diagram .se-piece.se-dim')) > 5);
      const words = (css) => p.js((css) => [...document.querySelectorAll(`.rp-diagram .se-label${css}`)].map((e) => e.textContent).sort(), css);
      assert.deepEqual(await words('.se-lit'), ['reads', 'update', 'update', 'writes']);
      assert.equal((await words('.se-lit')).length + (await words('.se-dim')).length, (await words('')).length);
    });
    check('a line that is lit goes from box to box without a hole', async (p) => {
      await open(p);
      await pick(p, LABEL);
      const loose = await p.js(() => {
        const ends = [...document.querySelectorAll('.rp-diagram .se-piece.se-nb .se-line')].map((e) => { const far = e.getTotalLength(); return [e.getPointAtLength(0), e.getPointAtLength(far)].map((q) => ({ x: q.x, y: q.y })); });
        const boxes = [...document.querySelectorAll('.rp-diagram g.sn-nb, .rp-diagram g.sn-sel')].map((g) => { const [x, y] = g.getAttribute('transform').match(/[\d.]+/g).map(Number); const r = g.querySelector('.sn-box'); return { x, y, w: Number(r.getAttribute('width')), h: Number(r.getAttribute('height')) }; });
        const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < 6;
        const atBox = (q) => boxes.some((b) => q.y > b.y && q.y < b.y + b.h && (Math.abs(q.x - b.x) < 6 || Math.abs(q.x - b.x - b.w) < 1));
        return ends.flat().filter((q, i) => !atBox(q) && !ends.some((pair, n) => n !== Math.floor(i / 2) && pair.some((o) => near(o, q)))).length;
      });
      assert.equal(loose, 0);
    });
    check('another box takes its place; a click beside the boxes, and Escape, put all of it back', async (p) => {
      await open(p);
      await pick(p, LABEL);
      await pick(p, ORDER);
      assert.deepEqual(await named(p, '.sn-sel'), ['order']);
      await p.click(await empty(p));
      assert.equal(await p.count('.rp-diagram .sn-sel, .rp-diagram .sn-dim, .rp-picked'), 0);
      await pick(p, ORDER);
      await p.press('Escape');
      assert.equal(await p.count('.rp-diagram .sn-sel, .rp-diagram .sn-dim, .rp-picked'), 0);
      assert.equal(await shown(p), 'fill-numbers');
    });
    check('a double click on a function opens its page', async (p) => {
      await open(p);
      await pick(p, LABEL, 2);
      await p.see('h1 :: print-label');
    });
    check('a double click on a route opens its page, and on a record the page of its fields', async (p) => {
      await open(p);
      await pick(p, 'start:shop:endpoint:POST /orders/import', 2);
      await p.see('h1 :: POST /orders/import');
      await open(p);
      await pick(p, ORDER, 2);
      await p.see('h1 :: Fields of order');
    });
    check('a double click on the function itself, or on a service, opens nothing and leaves it picked', async (p) => {
      await open(p);
      for (const [id, name] of [[`${FN}fill-numbers`, 'fill-numbers'], ['send:shop:external:courier.example.com', 'courier.example.com']]) {
        await pick(p, id, 2);
        assert.equal(await shown(p), 'fill-numbers');
        assert.deepEqual(await named(p, '.sn-sel'), [name]);
      }
    });
    check('for a finger: the panel under the drawing has "Open"', async (p) => {
      await open(p);
      await pick(p, LABEL);
      await p.click('.rp-picked [aria-label="Open print-label"]');
      await p.see('h1 :: print-label');
    });
    check('"+ 5 more" shows them with one click, a double click counts once, and what is picked stays picked', async (p) => {
      await open(p, 'fill-numbers', 6);
      await pick(p, ORDER);
      const more = `more:users`;
      const before = await p.count('.rp-diagram g.sn');
      await pick(p, more, 2);
      await p.until((n) => document.querySelectorAll('.rp-diagram g.sn').length > n, { args: [before], what: 'the others' });
      assert.deepEqual(await named(p, '.sn-sel'), ['order']);
      assert.ok((await named(p, '')).includes('Show fewer'));
    });
    check('the first click of a double click does not move the drawing, also when a long panel under it goes', async (p) => {
      await open(p);
      await pick(p, ORDER);
      // the panel of a record is long: down to its end, with the drawing still in sight
      await p.js(() => { const e = document.querySelector('.pages .sv-page'); e.scrollTop = Math.min(e.scrollHeight, 420); });
      const from = await at(p, `off:${FN}add-up`);
      const low = await p.js(() => [...document.querySelectorAll('.rp-diagram g.sn')].map((g) => ({ id: g.dataset.nid, y: g.querySelector('rect').getBoundingClientRect() })).filter((b) => b.y.top > 120 && b.y.bottom < 700 && b.id.startsWith('user:shop:function')).at(0)?.id);
      assert.ok(low, `nothing to click in sight (${from.y})`);
      const was = await at(p, low);
      await p.click(was);
      const now = await at(p, low);
      assert.ok(Math.abs(now.y - was.y) < 1, `it moved ${now.y - was.y} px`);
      await wait(p, 600);
      await p.click(now, { times: 2 });
      await p.see(`h1 :: ${low.split(':').at(-1)}`);
    });
    check('what is picked in a long list is let go when the list is folded: the next Escape goes back', async (p) => {
      await open(p, 'fill-numbers', 6);
      await pick(p, 'more:users');
      await p.see('.rp-diagram g.sn[data-nid="user:shop:function:reader-6"]');
      await pick(p, `user:${FN}reader-6`);
      assert.deepEqual(await named(p, '.sn-sel'), ['reader-6']);
      await pick(p, 'more:users');
      await p.until(() => ![...document.querySelectorAll('.rp-diagram g.sn')].some((g) => g.dataset.nid.endsWith('reader-6')), { what: 'the folded list' });
      await pick(p, 'more:users');
      await p.see('.rp-diagram g.sn[data-nid="user:shop:function:reader-6"]');
      assert.equal(await p.count('.rp-diagram .sn-sel'), 0);
      await p.press('Escape');
      await p.until(() => !document.querySelector('.rp-diagram'), { what: 'the list of functions' });
    });
    check('on the page of a route its first box, a web request, can be picked', async (p) => {
      await answer(p, shop());
      await p.goto(`#tab=function&sys=${encodeURIComponent('shop:endpoint:GET /orders')}`);
      await p.see('.rp-diagram g.sn');
      await wait(p, 120);
      await pick(p, 'start:request');
      assert.deepEqual(await named(p, '.sn-sel'), ['request']);
      await p.see('.rp-picked :: a web request');
    });
    check('a box that says there is nothing cannot be picked', async (p) => {
      await open(p, 'clean-up');
      await pick(p, `${FN}clean-up`);
      await pick(p, 'note:changes', 2);
      assert.equal(await p.count('.rp-diagram .sn-sel, .rp-picked'), 0);
      assert.equal(await shown(p), 'clean-up');
    });
    check('the pointer on a line shows that one line, in colour, and a click on it does nothing', async (p) => {
      await open(p);
      const line = await p.js(() => { const e = document.querySelector('.rp-diagram .se-ways .se .se-hit'); const q = e.getPointAtLength(8); const m = e.getScreenCTM(); return { x: q.x * m.a + m.e, y: q.y * m.d + m.f }; });
      await p.hover(line);
      assert.equal(await p.js(() => [...document.querySelectorAll('.rp-diagram .se-ways .se-line')].filter((e) => getComputedStyle(e).opacity === '1').length), 1);
      await p.click(line);
      assert.equal(await p.count('.rp-diagram .sn-sel'), 0);
    });
    check('a drawing that was clicked has no frame around it, here and on the Code map', async (p) => {
      await open(p);
      await pick(p, ORDER);
      const frame = (css) => p.js((css) => { const e = document.querySelector(css); return [document.activeElement === e, getComputedStyle(e).outlineStyle]; }, css);
      assert.deepEqual(await frame('.rp-diagram svg'), [true, 'none']);
      await p.goto('#tab=map');
      await p.click('.map-svg .n');
      assert.deepEqual(await frame('.map-svg'), [true, 'none']);
    });
  });

  group('With the keys', () => {
    const toDrawing = async (p) => {
      for (let i = 0; i < 12 && !(await p.js(() => document.activeElement?.matches('.rp-diagram svg'))); i++) await p.press('Tab');
      assert.ok(await p.js(() => document.activeElement?.matches('.rp-diagram svg')), 'Tab does not come to the drawing');
    };
    const picked = async (p) => (await named(p, '.sn-sel'))[0];
    check('Tab comes to the drawing, the arrow keys go from box to box, Enter opens', async (p) => {
      await open(p);
      await toDrawing(p);
      await p.press('ArrowRight');
      assert.equal(await picked(p), 'POST /orders/import');
      for (const [key, name] of [['ArrowRight', 'fill-numbers'], ['ArrowRight', 'invoice'], ['ArrowDown', 'order'], ['ArrowRight', 'print-label']]) {
        await p.press(key);
        assert.equal(await picked(p), name);
      }
      await p.press('Enter');
      await p.see('h1 :: print-label');
    });
    check('it is said aloud what is picked, and how much comes before and after it', async (p) => {
      await open(p);
      await toDrawing(p);
      await p.press('ArrowRight');
      assert.equal(await p.js(() => document.querySelector('.sv-page [role=status]').textContent.trim()), 'POST /orders/import, calls it. 0 boxes before it, 19 after it.');
      assert.match(await p.attr('.rp-diagram svg', 'aria-label'), /arrow keys.*Enter/);
    });
    check('Space opens "+ 5 more" and does not move the page', async (p) => {
      await open(p, 'fill-numbers', 6);
      await toDrawing(p);
      await p.press('ArrowRight');
      for (let i = 0; i < 40 && !/more/.test((await picked(p)) ?? ''); i++) await p.press(i < 3 ? 'ArrowRight' : 'ArrowDown');
      assert.match(await picked(p), /^\+ \d+ more$/);
      const from = await scrolled(p);
      await p.press('Space');
      await p.until(() => [...document.querySelectorAll('.rp-diagram g.sn title')].some((e) => e.textContent.startsWith('Show fewer')), { what: 'the others' });
      assert.equal(await scrolled(p), from);
    });
    check('Space on "+ 5 more" in a high drawing leaves the box that is picked in sight', async (p) => {
      await open(p, 'fill-numbers', 6);
      await toDrawing(p);
      await p.press('ArrowRight');
      for (let i = 0; i < 40 && !/more/.test((await picked(p)) ?? ''); i++) await p.press(i < 3 ? 'ArrowRight' : 'ArrowDown');
      await p.press('Space');
      await p.until(() => document.querySelector('.rp-diagram .sn-sel title')?.textContent.startsWith('Show fewer'), { what: 'the others' });
      assert.ok(await p.js(() => { const [room, r] = ['.rp-diagram svg', '.rp-diagram .sn-sel .sn-box'].map((css) => document.querySelector(css).getBoundingClientRect()); return r.top >= room.top && r.bottom <= room.bottom; }));
    });
    check('a box that is out of sight comes into sight', async (p) => {
      await open(p);
      await toDrawing(p);
      for (let i = 0; i < 4; i++) await p.press('=');
      await p.press('ArrowRight');
      for (let i = 0; i < 4; i++) {
        await p.press('ArrowRight');
        assert.ok(await p.js(() => { const room = document.querySelector('.rp-diagram svg').getBoundingClientRect(); const r = document.querySelector('.rp-diagram .sn-sel .sn-box').getBoundingClientRect(); return r.left >= room.left && r.top >= room.top && (r.right <= room.right || r.width > room.width) && r.bottom <= room.bottom; }), await picked(p));
      }
    });
  });

  group('Zoom and move', () => {
    check('it opens so that its words can be read, from its first column', async (p) => {
      for (const [w, h] of [[1400, 900], [620, 700]]) {
        await p.size(w, h);
        await open(p);
        assert.ok((await percent(p)) >= 85, `${await percent(p)}% at ${w} px`);
        const first = await p.js(() => document.querySelector('.rp-diagram g.sn').getBoundingClientRect().left - document.querySelector('.rp-diagram').getBoundingClientRect().left);
        assert.ok(first >= 0 && first < 60, `the first box starts at ${first} px`);
        const free = await p.js(() => { const page = document.querySelector('.pages .sv-page'); return page.getBoundingClientRect().left + page.clientWidth - document.querySelector('.rp-diagram').getBoundingClientRect().right; });
        assert.ok(free < 30, `${free} px beside its frame are not used at ${w} px`);
      }
    });
    check('larger, smaller and all of it: with the buttons, with = - and F, and from the tab bar', async (p) => {
      await open(p);
      const opened = await percent(p);
      await p.click('.rp-diagram [aria-label^="Zoom In"]');
      const more = await percent(p);
      assert.ok(more > opened);
      await p.click('.rp-diagram [aria-label^="Zoom Out"]');
      assert.equal(await percent(p), opened);
      await p.press('=');
      assert.equal(await percent(p), more);
      await p.press('-');
      assert.equal(await percent(p), opened);
      for (const all of [() => p.click('.rp-diagram [aria-label^="Fit to Window"]'), () => p.press('F'), () => p.click('.tab-actions [aria-label^="Fit to Window"]')]) {
        for (let i = 0; i < 4; i++) await p.press('=');
        assert.equal(await allInSight(p), false);
        await all();
        assert.equal(await allInSight(p), true);
      }
    });
    check('Ctrl and the wheel make it larger around the pointer', async (p) => {
      await open(p);
      const [from, was] = [await at(p, ORDER), await percent(p)];
      await p.wheel(from, -300, { keys: 'Ctrl' });
      assert.ok((await percent(p)) > was);
      const to = await at(p, ORDER);
      assert.ok(Math.hypot(to.x - from.x, to.y - from.y) < 3, 'it went away from the pointer');
    });
    check('the wheel moves a high drawing to its end, and from there the page', async (p) => {
      await p.size(1400, 620);
      await open(p, 'fill-numbers', 6);
      const place = await empty(p);
      const box = async () => (await at(p, ORDER)).y + (await scrolled(p));
      const from = await box();
      await p.wheel(place, 100);
      assert.ok((await box()) < from - 50, 'the drawing did not move');
      assert.equal(await scrolled(p), 0);
      for (let i = 0; i < 12 && !(await scrolled(p)); i++) await p.wheel(place, 200);
      assert.ok((await scrolled(p)) > 0, 'the page did not move');
    });
    check('a drawing that is all in sight leaves the wheel to the page', async (p) => {
      await p.size(1400, 420);
      await open(p, 'alone');
      const from = await at(p, `${FN}alone`);
      await p.wheel(await empty(p), 60);
      assert.ok((await scrolled(p)) > 0);
      assert.ok(Math.abs((await at(p, `${FN}alone`)).y + (await scrolled(p)) - from.y) < 1);
    });
    check('it is dragged with the mouse, to its last column, and nothing is picked by that', async (p) => {
      await p.size(1000, 800);
      await open(p);
      const last = `after:shop:object:note`;
      const out = async () => (await at(p, last)).x > (await p.js(() => document.querySelector('.rp-diagram').getBoundingClientRect().right));
      assert.equal(await out(), true);
      for (let i = 0; i < 6 && (await out()); i++) await p.drag(await at(p, `${FN}fill-numbers`).then((q) => (q.x > 420 ? q : empty(p))), -250, 0);
      assert.equal(await out(), false);
      assert.equal(await p.count('.rp-diagram .sn-sel'), 0);
    });
    check('it is not moved out of sight', async (p) => {
      await open(p);
      for (let i = 0; i < 6; i++) await p.drag(await empty(p), 700, 0);
      const left = await p.js(() => Math.min(...[...document.querySelectorAll('.rp-diagram g.sn')].map((e) => e.getBoundingClientRect().left)) - document.querySelector('.rp-diagram').getBoundingClientRect().right);
      assert.ok(left < 0, 'nothing of it is left in the window');
    });
    check('the System map keeps its own size meanwhile', async (p) => {
      await answer(p, shop());
      await p.goto('#tab=system');
      await p.see('.sv-center .sv-zoom-n');
      await wait(p, 200);
      const map = () => p.text('.sv-center .sv-zoom-n');
      const was = await map();
      await p.goto(`#tab=function&sys=${encodeURIComponent(`${FN}fill-numbers`)}`);
      await p.see('.rp-diagram g.sn');
      for (let i = 0; i < 3; i++) await p.press('=');
      await p.goto('#tab=system');
      await p.see('.sv-center .sv-zoom-n');
      assert.equal(await map(), was);
    });
    check('it never fills the window: the page beside it can be scrolled, and its end is reached', async (p) => {
      for (const [w, h] of [[1400, 900], [1000, 480], [620, 700]]) {
        await p.size(w, h);
        await open(p, 'fill-numbers', 6);
        const high = await p.js(() => document.querySelector('.rp-diagram').getBoundingClientRect().height);
        const room = await p.js(() => document.querySelector('.pages .sv-page').clientHeight);
        assert.ok(high <= Math.max(240, room * 0.7) + 1, `${high} of ${room} px`);
        await p.wheel('.rp-foot', 3000);
        assert.ok(await p.js(() => document.querySelector('.rp-list summary').getBoundingClientRect().bottom <= window.innerHeight), `${w}x${h}`);
      }
    });
    check('with the panel at the bottom open, all of its frame and what a click shows under it are in sight', async (p) => {
      // the panel asks for a part of the project; the shop is made up
      p.expects('/api/system/node');
      await open(p, 'fill-numbers', 6);
      await p.press('Ctrl+J');
      await wait(p, 200);
      const [page, frame, zoom] = await p.js(() => ['.pages .sv-page', '.rp-diagram', '.rp-diagram .sv-zoom'].map((css) => { const r = document.querySelector(css).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, high: r.height }; }));
      assert.ok(page.high < 600, `the panel is not open: the page is ${page.high} px high`);
      assert.ok(frame.bottom <= page.bottom && zoom.bottom <= page.bottom, `the frame ends at ${frame.bottom}, the page at ${page.bottom}`);
      await p.press('F');
      assert.equal(await allInSight(p), true);
    });
    const others = (p) => p.until(() => [...document.querySelectorAll('.rp-diagram g.sn title')].some((e) => e.textContent.startsWith('Show fewer')), { what: 'the others' });
    check('fitted, all of it stays in sight when a long list is opened', async (p) => {
      await open(p, 'fill-numbers', 6);
      await p.press('F');
      const whole = await percent(p);
      await pick(p, 'more:users');
      await others(p);
      assert.equal(await allInSight(p), true);
      assert.ok((await percent(p)) < whole);
    });
    check('zoomed by hand, it keeps its size when a long list is opened', async (p) => {
      await open(p, 'fill-numbers', 6);
      await p.press('F');
      await p.press('-');
      const hand = await percent(p);
      await pick(p, 'more:users');
      await others(p);
      assert.equal(await percent(p), hand);
    });
  });

  group('Its lines', () => {
    for (const [name, more] of [['fill-numbers', 0], ['fill-numbers', 6], ['print-label', 0], ['add-up', 0]])
      check(`the words on them cover no other words and no box: ${name}${more ? ' with a long list' : ''}`, async (p) => {
        await open(p, name, more);
        const over = await p.js(() => {
          const all = (css, of) => [...document.querySelectorAll(`.rp-diagram ${css}`)].map((e) => [of(e), e.getBoundingClientRect()]);
          const words = all('.se-label', (e) => e.textContent);
          const boxes = all('g.sn', (e) => e.dataset.nid);
          const touch = (a, b) => a.right > b.left + 0.5 && a.left < b.right - 0.5 && a.bottom > b.top + 0.5 && a.top < b.bottom - 0.5;
          return words.flatMap(([text, r], i) => [...words.slice(i + 1), ...boxes].filter(([, b]) => touch(r, b)).map(([other]) => `"${text}" on ${other}`));
        });
        assert.deepEqual(over, []);
      });
    check('the words are inside their frame', async (p) => {
      await open(p);
      const out = await p.js(() => [...document.querySelectorAll('.rp-diagram .se-label')].filter((e) => { const [r, t] = [e.querySelector('rect'), e.querySelector('text')].map((x) => x.getBoundingClientRect()); return t.left < r.left || t.right > r.right; }).map((e) => e.textContent));
      assert.deepEqual(out, []);
    });
    check('the key under the drawing names only the kinds that are on it', async (p) => {
      await open(p);
      assert.deepEqual(await p.texts('.rp-diagram .sv-legend span'), ['Seen in the code', 'Saving starts it', 'Same record']);
      await open(p, 'alone');
      assert.deepEqual(await p.texts('.rp-diagram .sv-legend span'), ['Seen in the code']);
    });
  });
}
