/** The System map of a small project, every part at once: picking, opening, moving about, finding, folding and filtering. */
import assert from 'node:assert/strict';

export const title = 'The System map with every part';
export const project = { folder: 'examples/system-demo' };

export const WEBSITE = 'compose:service:website';
export const SERVER = 'compose:service:server';
export const DB = 'compose:datastore:db';
export const REDIS = 'compose:datastore:redis';
export const COMPOSE = 'compose:system:.';
export const ENV = 'env:config:.env.example';
export const COMPOSE_FILE = 'env:config:docker-compose.yml';
export const SHIPPO = 'http:external:shippo';
export const STRIPE = 'http:external:stripe';
export const SHOP = 'map:file:lay.ts';
export const TWENTY = 'twenty:system:runtime';
export const DATA = 'twenty:system:data';
export const SHIPPING = 'twenty:app:shop-shipping';
export const ROUTE = 'twenty:endpoint:shop-shipping/POST /s/shippo/webhook';
export const LABEL = 'twenty:function:shop-shipping/label-on-parcel';
export const SWEEP = 'twenty:function:shop-shipping/nightly-sweep';
export const WEBHOOK = 'twenty:function:shop-shipping/parcel-webhook';
export const CRON = 'twenty:scheduler:cron';
export const PARCEL = 'twenty:object:parcel';
export const TASK = 'twenty:object:task';
export const ALL = [COMPOSE, TWENTY, SHIPPING, DATA, DB, REDIS, SERVER, WEBSITE, ENV, COMPOSE_FILE, SHIPPO, STRIPE, SHOP, ROUTE, LABEL, SWEEP, WEBHOOK, CRON, PARCEL, TASK];

/** Where the map is: how far moved, and how large. */
export const view = (p) =>
  p.js(() => {
    const [x, y, k] = (document.querySelector('.sv-svg > g')?.getAttribute('transform') ?? '0 0 1').match(/-?[\d.]+/g).map(Number);
    return { x, y, k };
  });
/** Waits until the map is drawn and stands still. */
export async function still(p) {
  await p.see('g.sn');
  const where = () => p.js(() => (document.querySelector('.sv-progress') ? '' : JSON.stringify([...document.querySelectorAll('g.sn .sn-box')].map((e) => e.getBoundingClientRect()))));
  for (let i = 0, last = ''; i < 80; i++) {
    const now = await where();
    if (now && now === last) return;
    last = now;
    await p.js(() => new Promise((done) => setTimeout(done, 90)));
    await p.settle();
  }
  throw new Error('The map does not stand still');
}
export async function open(p, hash = '#tab=system') {
  await p.goto(hash);
  await still(p);
}
/** A point on a box of the map that is really that box: for one that holds others, its title. */
export const part = (p, id) =>
  p.steady(
    (id) => {
      const g = [...document.querySelectorAll('g.sn')].find((e) => e.dataset.nid === id);
      const r = g?.querySelector('.sn-box').getBoundingClientRect();
      if (!r) return false;
      for (const [x, y] of [[r.left + r.width / 2, r.top + 8], [r.left + 14, r.top + 6], [r.right - 34, r.top + 8]])
        if (document.elementFromPoint(x, y)?.closest('g.sn') === g) return { x, y };
      return false;
    },
    { args: [id], what: `the box of ${id} on the map` },
  );
/** A point on a line of the map where nothing lies over it. */
export const line = (p, key) =>
  p.steady(
    (key) => {
      const g = [...document.querySelectorAll('g.se')].find((e) => e.dataset.ekey === key);
      const path = g?.querySelector('.se-hit');
      if (!path) return false;
      const at = path.getScreenCTM();
      const long = path.getTotalLength();
      for (const part of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.45, 0.55, 0.35, 0.65, 0.25, 0.75, 0.15, 0.85, 0.1, 0.9]) {
        const { x, y } = path.getPointAtLength(long * part).matrixTransform(at);
        if (document.elementFromPoint(x, y)?.closest('g.se') === g) return { x, y };
      }
      return false;
    },
    { args: [key], what: `the line ${key} on the map` },
  );
export const pick = async (p, id, options) => p.click(await part(p, id), options);
export const pickLine = async (p, key, options) => p.click(await line(p, key), options);
/** The names of the parts that have a class. */
export const having = (p, cls) => p.js((cls) => [...document.querySelectorAll(`g.sn.${cls}`)].map((e) => e.dataset.nid).sort(), cls);
export const drawn = (p) => p.js(() => [...document.querySelectorAll('g.sn')].map((e) => e.dataset.nid).sort());
export const lines = (p) => p.js(() => [...document.querySelectorAll('g.se')].map((e) => e.dataset.ekey).sort());
export const heading = (p) => p.text('.panel .sv-title-name');
export const hash = (p) => p.js(() => decodeURIComponent(location.hash));
/** The rows of the menu that is open: "Copy Name", "-" for a line between them. */
export const menu = (p) => p.js(() => [...([...document.querySelectorAll('.menu-list')].at(-1)?.children ?? [])].map((row) => (row.matches('.menu-rule') ? '-' : `${row.querySelector('.menu-text').innerText}${row.querySelector('[aria-disabled=true]') ? ' off' : ''}`)));
export const choose = (p, text) => p.click(`.menu-list .menu-text :: ${text}`);
export const wait = (p, ms) => p.js((ms) => new Promise((done) => setTimeout(done, ms)), ms);
/** Keeps what a button says from now on: a word that stands for a moment only can be gone before the first look. */
export async function listen(p, css) {
  await p.see(css);
  await p.js((css) => {
    const button = document.querySelector(css);
    window.__said = [];
    new MutationObserver(() => window.__said.push(button.innerText.trim())).observe(button, { childList: true, characterData: true, subtree: true });
  }, css);
}
export const said = (p, text) => p.until((text) => window.__said.includes(text), { args: [text], what: `the button to say "${text}"` });
/** The box to tick in a row of "Shown on the Map". */
export async function tick(p, name) {
  await p.see(`.check-row :: ${name}`);
  await p.click(
    await p.js((name) => {
      const row = [...document.querySelectorAll('.check-row')].find((e) => e.querySelector('.row-text').innerText === name);
      row.scrollIntoView({ block: 'center' });
      const r = row.querySelector('.check').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, name),
  );
}
/** Of a row there: ticked, "some" of it, or not. */
export const ticked = (p, name) =>
  p.js((name) => {
    const box = [...document.querySelectorAll('.check-row')].find((e) => e.querySelector('.row-text').innerText === name)?.querySelector('input');
    return box && (box.indeterminate ? 'some' : box.checked);
  }, name);
export const empty = { x: 700, y: 180 };

export const link = (kind, from, to) => `${kind}|${from}|${to}`;

/**
 * Changes the answer about the parts before the page sees it. `change` is a function of the page that gets
 * the answer as it is; it returns another one, or { status, error }, or a promise.
 */
export const answer = (p, change) =>
  p.before(`{
    const real = window.fetch;
    const change = ${change};
    window.fetch = async (input, init) => {
      const url = String(input?.url ?? input);
      const res = await real(input, init);
      if (!/\\/api\\/system\\?/.test(url)) return res;
      const said = await change(await res.json());
      return new Response(JSON.stringify(said.status ? { error: said.error } : said), { status: said.status ?? 200, headers: { 'content-type': 'application/json' } });
    };
  }`);

export default function ({ group, check }) {
  group('Picking on the map', () => {
    check('a click on a part picks it, lights what it connects to, and shows its details', async (p) => {
      await open(p);
      await pick(p, WEBSITE);
      await p.see('.panel .sv-title-name :: website');
      assert.deepEqual(await having(p, 'sn-sel'), [WEBSITE]);
      assert.deepEqual((await having(p, 'sn-nb')).filter((id) => ALL.includes(id) && ![COMPOSE, TWENTY, SHIPPING].includes(id)), [SERVER, ENV, STRIPE, ROUTE].sort());
      assert.ok((await having(p, 'sn-dim')).includes(CRON));
      assert.match(await hash(p), /sys=compose:service:website/);
      assert.equal(await p.text('.panel [role=tab][aria-selected=true]'), 'Details');
    });
    check('a click beside the parts takes the choice back, and the panel stays', async (p) => {
      await open(p);
      await pick(p, WEBSITE);
      await p.see('.panel .sv-title-name :: website');
      await still(p);
      await p.click(empty);
      assert.deepEqual(await having(p, 'sn-sel'), []);
      assert.deepEqual(await having(p, 'sn-dim'), []);
      await p.see('.panel .sv-title-name :: system-demo');
      assert.equal(await hash(p), '#tab=system');
    });
    check('Escape takes the choice back', async (p) => {
      await open(p);
      await pick(p, DB);
      await p.see('.panel .sv-title-name :: db');
      await p.press('Escape');
      assert.deepEqual(await having(p, 'sn-sel'), []);
      assert.equal(await hash(p), '#tab=system');
    });
    check('one after another: only the last is picked, and the details follow', async (p) => {
      await open(p);
      for (const [id, name] of [[DB, 'db'], [STRIPE, 'Stripe'], [CRON, 'cron'], [SHOP, 'shop'], [TASK, 'task']]) {
        await still(p);
        await pick(p, id);
        await p.see(`.panel .sv-title-name :: ${name}`);
        assert.deepEqual(await having(p, 'sn-sel'), [id]);
      }
    });
    check('a part that holds others is picked by its title', async (p) => {
      await open(p);
      await pick(p, SHIPPING);
      await p.see('.panel .sv-title-name :: Shipping');
      assert.deepEqual(await having(p, 'sn-sel'), [SHIPPING]);
    });
    check('a click on a line picks the link, lights its two ends, and shows where it is in the code', async (p) => {
      await open(p);
      await pickLine(p, link('http', WEBSITE, STRIPE));
      await p.see('.panel .sv-ends');
      assert.deepEqual(await p.texts('.panel .sv-ends .sv-name'), ['website', 'Stripe']);
      assert.deepEqual((await having(p, 'sn-nb')).filter((id) => [WEBSITE, STRIPE].includes(id)), [WEBSITE, STRIPE].sort());
      assert.equal(await p.count('g.se.se-sel'), 1);
      await p.see('.panel .sv-ev-row');
    });
    check('the picked part is remembered in the address, and is picked again after a reload', async (p) => {
      await open(p);
      await pick(p, PARCEL);
      await p.see('.panel .sv-title-name :: parcel');
      await p.reload();
      await still(p);
      await p.see('.panel .sv-title-name :: parcel');
      assert.deepEqual(await having(p, 'sn-sel'), [PARCEL]);
    });
    check('opened at a picked part, the map stands in the window and is not cut off at one side', async (p) => {
      await open(p, `#tab=system&sys=${encodeURIComponent(PARCEL)}`);
      await p.see('g.sn-sel');
      const map = await p.js(() => {
        const all = [...document.querySelectorAll('g.sn .sn-box')].map((e) => e.getBoundingClientRect());
        const room = document.querySelector('.sv-canvas').getBoundingClientRect();
        return { left: Math.min(...all.map((r) => r.left)) - room.left, right: room.right - Math.max(...all.map((r) => r.right)), top: Math.min(...all.map((r) => r.top)) - room.top, bottom: room.bottom - Math.max(...all.map((r) => r.bottom)) };
      });
      assert.ok(Object.values(map).every((v) => v >= 0), `outside the window: ${JSON.stringify(map)}`);
    });
    check('Back and Forward go through what was picked', async (p) => {
      await open(p);
      await pick(p, DB);
      await p.see('.panel .sv-title-name :: db');
      await still(p);
      await pick(p, STRIPE);
      await p.see('.panel .sv-title-name :: Stripe');
      await p.press('Alt+ArrowLeft');
      await p.see('.panel .sv-title-name :: db');
      assert.deepEqual(await having(p, 'sn-sel'), [DB]);
      await p.press('Alt+ArrowRight');
      await p.see('.panel .sv-title-name :: Stripe');
    });
    check('an address with a part that is not there shows the map without a choice', async (p) => {
      await open(p, `#tab=system&sys=${encodeURIComponent('compose:service:gone')}`);
      assert.deepEqual(await having(p, 'sn-sel'), []);
      assert.equal((await drawn(p)).length, ALL.length);
    });
    check('with "Open on pick" off a click picks and leaves the panel closed', async (p) => {
      await p.before(`localStorage.setItem('lay.settings', JSON.stringify({ 'workbench.panel.openOnPick': false }))`);
      await open(p);
      await pick(p, DB);
      await p.js(() => new Promise((done) => setTimeout(done, 450)));
      assert.deepEqual(await having(p, 'sn-sel'), [DB]);
      assert.equal(await p.count('.panel .sv-title-name'), 0);
    });
  });

  group('Opening from the map', () => {
    check('a double click on a function opens its page', async (p) => {
      await open(p);
      await pick(p, SWEEP, { times: 2 });
      await p.see('h1 :: nightly-sweep');
      assert.deepEqual(await p.texts('[role=tablist][aria-label="Open pages"] [role=tab]'), ['System map', 'nightly-sweep']);
    });
    check('a double click on a route opens its page', async (p) => {
      await open(p);
      await pick(p, ROUTE, { times: 2 });
      await p.see('h1 :: POST /s/shippo/webhook');
    });
    check('a double click on a record opens its fields', async (p) => {
      await open(p);
      await pick(p, PARCEL, { times: 2 });
      await p.see('h1 :: Fields of parcel');
    });
    check('a double click on a part that holds others folds it, and again opens it', async (p) => {
      await open(p);
      await pick(p, SHIPPING, { times: 2 });
      await p.until((id) => ![...document.querySelectorAll('g.sn')].some((e) => e.dataset.nid === id), { args: [SWEEP], what: 'its parts to go' });
      await still(p);
      assert.ok((await having(p, 'sn-collapsed')).includes(SHIPPING));
      await pick(p, SHIPPING, { times: 2 });
      await part(p, SWEEP);
    });
    for (const [what, id, name] of [['a service', WEBSITE, 'website'], ['a store', DB, 'db'], ['an outside service', STRIPE, 'Stripe'], ['a file with settings', ENV, '.env.example'], ['a timer', CRON, 'cron']])
      check(`a double click on ${what} shows its details at least`, async (p) => {
        await open(p);
        await pick(p, id, { times: 2 });
        await p.see(`.panel .sv-title-name :: ${name}`);
      });
    check('a double click on a line shows its details at least', async (p) => {
      await open(p);
      await pickLine(p, link('http', WEBSITE, STRIPE), { times: 2 });
      await p.see('.panel .sv-ends');
    });
  });

  group('Moving about on the map', () => {
    const percent = async (p) => Number.parseInt(await p.text('.sv-zoom-n'));
    check('at first the whole map is in the window', async (p) => {
      await open(p);
      const out = await p.js(() => {
        const room = document.querySelector('.sv-canvas').getBoundingClientRect();
        return [...document.querySelectorAll('g.sn')].filter((e) => { const r = e.querySelector('.sn-box').getBoundingClientRect(); return r.left < room.left || r.right > room.right || r.top < room.top || r.bottom > room.bottom; }).length;
      });
      assert.equal(out, 0);
    });
    check('the wheel makes it larger and smaller, around the pointer', async (p) => {
      await open(p);
      const from = await part(p, DB);
      const before = await percent(p);
      await p.wheel(from, -300);
      assert.ok((await percent(p)) > before);
      const at = await p.js(([x, y]) => document.elementFromPoint(x, y)?.closest('g.sn')?.dataset.nid, [from.x, from.y]);
      assert.equal(at, DB);
      await p.wheel(from, 300);
      assert.ok(Math.abs((await percent(p)) - before) <= 1);
    });
    check('it stops at the smallest and the largest size', async (p) => {
      await open(p);
      for (let i = 0; i < 12; i++) await p.wheel(empty, -900);
      assert.equal(await percent(p), 300);
      for (let i = 0; i < 12; i++) await p.wheel(empty, 900);
      assert.equal(await percent(p), 4);
      await p.press('f');
      await still(p);
      assert.ok((await percent(p)) > 40);
    });
    check('the buttons: Zoom In, Zoom Out, and Fit to Window', async (p) => {
      await open(p);
      const start = await percent(p);
      await p.click('.sv-zoom [aria-label="Zoom In"]');
      const larger = await percent(p);
      assert.ok(larger > start);
      await p.click('.sv-zoom [aria-label="Zoom Out"]', { times: 1 });
      await p.click('.sv-zoom [aria-label="Zoom Out"]', { times: 1 });
      assert.ok((await percent(p)) < start);
      await p.click('.sv-zoom [aria-label="Fit to Window (f)"], .sv-zoom [aria-label="Fit to Window"]');
      assert.equal(await percent(p), start);
    });
    check('dragging moves it, and the end of a drag picks nothing', async (p) => {
      await open(p);
      const a = await view(p);
      await p.drag(await part(p, WEBSITE), 120, -60);
      const b = await view(p);
      assert.ok(Math.abs(b.x - a.x - 120) < 2 && Math.abs(b.y - a.y + 60) < 2, JSON.stringify([a, b]));
      await wait(p, 350);
      assert.deepEqual(await having(p, 'sn-sel'), []);
      await pick(p, WEBSITE);
      assert.deepEqual(await having(p, 'sn-sel'), [WEBSITE]);
    });
    check('a hand that shakes a little (3 dots) still picks', async (p) => {
      await open(p);
      await p.drag(await part(p, WEBSITE), 2, 1);
      assert.deepEqual(await having(p, 'sn-sel'), [WEBSITE]);
    });
    check('f and "Fit to Window" beside the tabs bring everything back after moving away', async (p) => {
      await open(p);
      const start = await view(p);
      for (const back of [() => p.press('f'), () => p.click('.tab-actions [aria-label="Fit to Window"]')]) {
        await p.drag(empty, 500, 300);
        await p.wheel(empty, -400);
        await back();
        await still(p);
        assert.deepEqual(await view(p), start);
      }
    });
    check('the map stays fitted when the window changes its size', async (p) => {
      await open(p);
      await p.size(900, 700);
      await still(p);
      const a = await view(p);
      await p.press('f');
      await still(p);
      assert.deepEqual(await view(p), a);
    });
    check('opening the panel does not push what is picked out of sight', async (p) => {
      await p.size(1200, 620);
      await open(p);
      await pick(p, STRIPE);
      await p.see('.panel .sv-title-name :: Stripe');
      await still(p);
      await part(p, STRIPE);
    });
    check('pointing at a line says in words what it is, and away from it the words go', async (p) => {
      await open(p);
      await p.click(await line(p, link('http', WEBSITE, STRIPE)), { button: 'middle' });
      await p.see('.sv-tip');
      assert.match(await p.text('.sv-tip'), /http/);
      await p.mouse('mouseMoved', empty.x, empty.y);
      await p.gone('.sv-tip');
    });
    check('the words at a worked out line are the words of the key: "Worked out"', async (p) => {
      await open(p);
      const { x, y } = await line(p, link('webhook', SHIPPO, ROUTE));
      await p.mouse('mouseMoved', x, y);
      await p.see('.sv-tip');
      assert.match(await p.text('.sv-tip'), /worked out/i);
      assert.doesNotMatch(await p.text('.sv-tip'), /inferred/);
    });
    check('the key names only the lines that are on the map now', async (p) => {
      await open(p);
      const named = await p.texts('.sv-legend > span');
      assert.deepEqual(named, ['Seen in the code', 'Worked out', '✓\nIn your map, found']);
    });
    check('every sign in the key looks different', async (p) => {
      await open(p);
      const looks = await p.js(() => [...document.querySelectorAll('.sv-legend i')].map((e) => { const s = getComputedStyle(e); return `${s.borderTopStyle} ${s.borderTopWidth} ${s.borderTopColor} ${s.opacity} ${s.backgroundColor} ${e.textContent}`; }));
      assert.equal(new Set(looks).size, looks.length, looks.join('\n'));
    });
    check('the key goes with the setting for it', async (p) => {
      await p.before(`localStorage.setItem('lay.settings', JSON.stringify({ 'systemMap.showKey': false }))`);
      await open(p);
      assert.equal(await p.count('.sv-legend'), 0);
    });
  });

  group('Folding on the map', () => {
    check('the arrow of a box folds it into one part with the number of what is in it, and opens it again', async (p) => {
      await open(p);
      const arrow = (p) => p.js((id) => { const r = [...document.querySelectorAll('g.sn')].find((e) => e.dataset.nid === id).querySelector('.sn-toggle').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, SHIPPING);
      await p.click(await arrow(p));
      await still(p);
      const now = await drawn(p);
      assert.ok(now.includes(SHIPPING) && !now.includes(LABEL) && !now.includes(ROUTE));
      assert.equal(await p.js((id) => [...document.querySelectorAll('g.sn')].find((e) => e.dataset.nid === id).querySelector('.sn-more')?.textContent, SHIPPING), '+4');
      await p.click(await arrow(p));
      await still(p);
      assert.equal((await drawn(p)).length, ALL.length);
      assert.deepEqual(await having(p, 'sn-sel'), []);
    });
    check('the links of what is in a folded box go to the box, and a line shows all of them', async (p) => {
      await open(p);
      await pick(p, SHIPPING, { times: 2 });
      await still(p);
      const key = link('http', SHIPPING, SHIPPO);
      assert.ok((await lines(p)).includes(key));
      await pickLine(p, key);
      await p.see('.panel .sv-sub :: 2 links');
      assert.equal(await p.count('.panel .sv-lr'), 2);
      await p.click('.panel .sv-lr-h', { dx: 200 });
      await p.see('.panel .sv-crumb :: Back').catch(() => p.see('.panel .sv-ends'));
    });
    check('Collapse All and Expand All, with the keys and the icons beside the tabs', async (p) => {
      await open(p);
      for (const [fold, unfold] of [[() => p.press('Ctrl+K Ctrl+0'), () => p.press('Ctrl+K Ctrl+J')], [() => p.click('.tab-actions [aria-label^="Collapse All"]'), () => p.click('.tab-actions [aria-label^="Expand All"]')]]) {
        await fold();
        await still(p);
        assert.deepEqual(await drawn(p), [COMPOSE, ENV, COMPOSE_FILE, SHIPPO, STRIPE, SHOP, TWENTY].sort());
        await unfold();
        await still(p);
        assert.equal((await drawn(p)).length, ALL.length);
      }
    });
    check('"Fold as at the Start" folds back to how the map opened', async (p) => {
      await open(p);
      await p.press('Ctrl+K Ctrl+0');
      await still(p);
      await p.click('.tab-actions [aria-label="More Actions..."]');
      await choose(p, 'Fold as at the Start');
      await still(p);
      assert.equal((await drawn(p)).length, ALL.length);
    });
    check('a part that is picked in the tree is shown, also when its box was folded', async (p) => {
      await open(p);
      await p.press('Ctrl+K Ctrl+0');
      await still(p);
      await p.click('.tree-row :: nightly-sweep');
      await part(p, SWEEP);
      assert.deepEqual(await having(p, 'sn-sel'), [SWEEP]);
    });
    check('folding and unfolding while the map is still being drawn ends right', async (p) => {
      await open(p);
      for (const keys of ['Ctrl+K Ctrl+0', 'Ctrl+K Ctrl+J', 'Ctrl+K Ctrl+0', 'Ctrl+K Ctrl+J']) await p.press(keys);
      await still(p);
      assert.equal((await drawn(p)).length, ALL.length);
      await p.press('Ctrl+K Ctrl+J Ctrl+K Ctrl+0');
      await still(p);
      assert.equal((await drawn(p)).length, 7);
    });
  });
}
