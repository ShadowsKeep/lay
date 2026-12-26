/** The Code map: opening boxes, picking, moving about, and what it shows. code-2.mjs has the files and the details, code-3.mjs the lists, code-4.mjs the problems, code-5.mjs the changes, code-6.mjs a big project. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const title = 'The Code map';

const two = (n) => String(n).padStart(2, '0');
export const LONG_FILE = 'a-file-with-a-very-long-name-that-goes-on-and-on-and-does-not-fit-in-any-side-bar-or-box';
export const LONG_NAME = 'theFunctionWithAVeryLongNameThatGoesOnAndOnAndDoesNotFitInAnyListOrInAnyBoxOnTheMap';

/** A shop with everything that code can have: circles, broken imports, long names, deep folders. */
export function shop(project) {
  const file = (at, ...lines) => {
    mkdirSync(path.dirname(path.join(project, at)), { recursive: true });
    writeFileSync(path.join(project, at), `${lines.join('\n')}\n`);
  };
  const settings = JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', jsx: 'preserve', strict: true, noEmit: true }, include: ['src', 'test'] });
  file('apps/store/package.json', JSON.stringify({ name: 'store', version: '1.0.0', main: 'src/index.ts', dependencies: { 'left-pad': '1.3.0' } }));
  file('apps/store/tsconfig.json', settings);
  file(
    'apps/store/src/index.ts',
    "import pad from 'left-pad';",
    "import dayjs from 'dayjs';",
    "import { readFileSync } from 'node:fs';",
    "import { Cart } from './cart/cart';",
    "import { nothingHere, total } from './cart/price';",
    "import { gone } from './missing-file';",
    "import { stepOne } from './steps';",
    "export { total } from './cart/price';",
    '',
    '/** Starts the store: reads the settings, fills a cart and says what it costs. */',
    'export async function main(): Promise<void> {',
    "  const cart = new Cart(JSON.parse(readFileSync('cart.json', 'utf8')));",
    "  const { coupon } = await import('./cart/coupon');",
    '  console.log(pad(total(cart.items), 8), dayjs(), coupon(cart), gone, nothingHere, stepOne());',
    '}',
  );
  file(
    'apps/store/src/cart/price.ts',
    "import type { Item } from './item';",
    "import { Cart } from './cart';",
    '',
    '/** What it all costs together, in cents. */',
    'export function total(items: readonly Item[]): number {',
    '  return items.reduce((sum, item) => sum + money(item.price) * item.count, 0);',
    '}',
    '',
    'export const money = (cents: number): number => Math.round(cents);',
    '',
    'export function emptyCart(): Cart {',
    '  return new Cart([]);',
    '}',
  );
  file(
    'apps/store/src/cart/item.ts',
    'export interface Item {',
    '  name: string;',
    '  price: number;',
    '  count: number;',
    '}',
    '',
    'export interface Priced {',
    '  cost(): number;',
    '}',
    '',
    "export type Size = 'small' | 'large';",
    '',
    'export enum Colour {',
    '  Red,',
    '  Green,',
    '}',
  );
  file(
    'apps/store/src/cart/cart.ts',
    "import type { Item, Priced } from './item';",
    "import { ship } from '../orders/order';",
    "import { money, total } from './price';",
    '',
    'export class Basket {',
    '  constructor(readonly items: Item[]) {}',
    '',
    '  size(): number {',
    '    return this.items.length;',
    '  }',
    '}',
    '',
    '/** What a customer is about to buy. */',
    'export class Cart extends Basket implements Priced {',
    '  add(item: Item): void {',
    '    this.items.push(item);',
    '  }',
    '',
    '  cost(): number {',
    '    return money(total(this.items));',
    '  }',
    '',
    '  send(): string {',
    '    return ship(this.cost());',
    '  }',
    '}',
  );
  file('apps/store/src/cart/coupon.ts', "import type { Cart } from './cart';", '', 'export const coupon = (cart: Cart): number => cart.size() * 10;');
  file(
    'apps/store/src/orders/order.ts',
    "import { emptyCart } from '../cart/price';",
    "import { label } from './label';",
    '',
    'export function ship(cost: number): string {',
    '  return label(`${cost} of ${emptyCart().size()}`);',
    '}',
  );
  file('apps/store/src/orders/label.ts', "import { print } from './printer';", '', 'export const label = (text: string): string => print(text);');
  file('apps/store/src/orders/printer.ts', "import { ship } from './order';", '', 'export function print(text: string): string {', '  return text ? text : ship(0);', '}');
  file('apps/store/src/steps.ts', ...['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'].map((n, i, all) => `export function step${n}(): number {\n  return ${all[i + 1] ? `step${all[i + 1]}() + 1` : 'walk(3)'};\n}\n`), 'export function walk(n: number): number {', '  return n > 0 ? walk(n - 1) : 0;', '}');
  file('apps/store/src/alone.ts', 'export const nobodyUsesThis = 1;', '', 'export function norThis(): number {', '  return nobodyUsesThis;', '}');
  file(
    `apps/store/src/names/${LONG_FILE}.ts`,
    "import { money } from '../cart/price';",
    '',
    `export function ${LONG_NAME}(theFirstOfItsManyArguments: number, theSecondOfItsManyArguments: string, theThirdOfItsManyArguments: Record<string, number>): number {`,
    '  return money(theFirstOfItsManyArguments) + theSecondOfItsManyArguments.length + Object.keys(theThirdOfItsManyArguments).length;',
    '}',
  );
  file('apps/store/src/names/often.ts', "import { money } from '../cart/price';", '', 'export function often(): number {', '  let sum = 0;', ...Array.from({ length: 60 }, (_, i) => `  sum += money(${i + 1});`), '  return sum;', '}');
  file('apps/store/src/names/holds-many.ts', ...Array.from({ length: 45 }, (_, i) => `export const colour${two(i + 1)} = '#0000${two(i + 1)}';`));
  file('apps/store/src/names/lacks-many.ts', ...Array.from({ length: 24 }, (_, i) => `import { thing${two(i + 1)} } from './not-there-${two(i + 1)}';`), '', `export const things = [${Array.from({ length: 24 }, (_, i) => `thing${two(i + 1)}`).join(', ')}];`);
  file('apps/store/src/deep/north/south/east/west/up/down/bottom.ts', "import { money } from '../../../../../../../cart/price';", '', 'export const bottom = (): number => money(7);');
  file('apps/store/src/deep/north/top.ts', "import { bottom } from './south/east/west/up/down/bottom';", '', 'export const top = (): number => bottom();');
  file('apps/store/src/screens/button.tsx', 'export function Button({ text }: { text: string }) {', '  return <button>{text}</button>;', '}');
  file('apps/store/src/screens/use-cart.ts', "import { emptyCart } from '../cart/price';", '', 'export function useCart() {', '  return emptyCart();', '}');
  file('apps/store/src/screens/page.tsx', "import { Button } from './button';", "import { useCart } from './use-cart';", '', 'export function Page() {', '  const cart = useCart();', '  return <Button text={String(cart.cost())} />;', '}');
  file('apps/store/src/wrong-types.ts', "import { Cart } from './cart/cart';", '', 'export function wrong(cart: Cart): number {', '  cart.wrap();', "  cart.add('a book');", '  return unknownName;', '}');
  for (let i = 1; i <= 7; i++) {
    file(`apps/store/src/rings/ring-${i}-left.ts`, `import { right${i} } from './ring-${i}-right';`, `export const left${i} = (): number => right${i}();`);
    file(`apps/store/src/rings/ring-${i}-right.ts`, `import { left${i} } from './ring-${i}-left';`, `export const right${i} = (): number => left${i}();`);
  }
  file('apps/store/test/cart.test.ts', "import { Cart } from '../src/cart/cart';", "import { total } from '../src/cart/price';", '', 'export function testCart(): boolean {', '  return new Cart([]).cost() === total([]);', '}');
  file('lay.rules.json', JSON.stringify({ rules: [{ name: 'the cart knows no orders', from: 'apps/store/src/cart/**', to: 'apps/store/src/orders/**', severity: 'error' }, { name: 'half a rule', from: 'apps/store/**' }] }, null, 2));
  return { file, settings };
}

/** The same with a warehouse of 600 files. */
export function bigShop(project) {
  const { file, settings } = shop(project);
  file('apps/warehouse/package.json', JSON.stringify({ name: 'warehouse', version: '1.0.0' }));
  file('apps/warehouse/tsconfig.json', settings);
  file('apps/warehouse/src/weigh.ts', 'export const weigh = (kilos: number): number => kilos * 2;');
  for (let hall = 1; hall <= 20; hall++)
    for (let shelf = 1; shelf <= 30; shelf++)
      file(`apps/warehouse/src/hall-${two(hall)}/shelf-${two(shelf)}.ts`, "import { weigh } from '../weigh';", `export const shelf${two(hall)}x${two(shelf)} = (): number => weigh(${shelf});`);
}

export const project = { folder: 'examples/system-demo', prepare: shop };


export const WEBSITE = 'package:website';
export const APPS = 'chunk:apps';
export const SHIPPING = 'package:apps/shipping';
export const STORE = 'package:apps/store';
export const SRC = 'chunk:apps/store/src';
export const TESTS = 'chunk:apps/store/test';
export const CART = 'chunk:apps/store/src/cart';
export const NAMES = 'chunk:apps/store/src/names';
export const ORDERS = 'chunk:apps/store/src/orders';
export const RINGS = 'chunk:apps/store/src/rings';
export const SCREENS = 'chunk:apps/store/src/screens';
export const DEEP = 'chunk:apps/store/src/deep/north';
export const CART_TS = 'file:apps/store/src/cart/cart.ts';
export const PRICE_TS = 'file:apps/store/src/cart/price.ts';
export const INDEX_TS = 'file:apps/store/src/index.ts';
export const LONG_TS = `file:apps/store/src/names/${LONG_FILE}.ts`;
export const CLASS = 'sym:apps/store/src/cart/cart.ts#Cart';
export const MONEY = 'sym:apps/store/src/cart/price.ts#money';
export const TOTAL = 'sym:apps/store/src/cart/price.ts#total';
export const MAIN = 'sym:apps/store/src/index.ts#main';
/** What is open to see the files of the shop. */
export const TO_SRC = [APPS, STORE, SRC];

const part = (id) => encodeURIComponent(id);
/** The address of a page: which boxes are open, and what is picked. */
export const at = (tab, { open = [], sel, edge, more = '' } = {}) => `#tab=${tab}${sel ? `&sel=${part(sel)}` : ''}${edge ? `&edge=${edge.map(part).join(',')}` : ''}${open.length ? `&x=${open.map(part).join(',')}` : ''}${more}`;
export const hash = (p) => p.js(() => decodeURIComponent(location.hash));
export const wait = (p, ms) => p.js((ms) => new Promise((done) => setTimeout(done, ms)), ms);

/** Waits until the map is drawn and stands still. */
export async function still(p, least = 1) {
  await p.settle();
  const where = () => p.js((least) => (document.querySelector('.map .sv-progress') || document.querySelectorAll('.map .n').length < least ? '' : JSON.stringify([...document.querySelectorAll('.map .n-box')].map((e) => e.getBoundingClientRect()))), least);
  for (let i = 0, last = ''; i < 80; i++) {
    const now = await where();
    if (now && now === last) return;
    last = now;
    await wait(p, 90);
    await p.settle();
  }
  throw new Error('The map does not stand still');
}
export async function openMap(p, what) {
  await p.goto(at('map', what));
  await still(p, what?.open?.length ? 4 : 1);
}
/** The boxes on the map. */
export const drawn = (p) => p.js(() => [...document.querySelectorAll('.map .n')].map((e) => e.dataset.nid).sort());
export const having = (p, cls) => p.js((cls) => [...document.querySelectorAll(`.map .n.${cls}`)].map((e) => e.dataset.nid).sort(), cls);
/** A point on a box that is really that box: for an open one, its title. */
export const box = (p, id) =>
  p.steady(
    (id) => {
      const g = [...document.querySelectorAll('.map .n')].find((e) => e.dataset.nid === id);
      const r = (g?.querySelector('.n-head') ?? g?.querySelector('.n-box'))?.getBoundingClientRect();
      if (!r) return false;
      for (const part of [0.5, 0.35, 0.65, 0.2, 0.8]) {
        const [x, y] = [r.left + r.width * part, r.top + r.height / 2];
        if (document.elementFromPoint(x, y)?.closest('.n') === g) return { x, y };
      }
      return false;
    },
    { args: [id], what: `the box of ${id} on the map` },
  );
/** A point on a line of the map where nothing lies over it. */
export const line = (p, from, to) =>
  p.steady(
    (from, to) => {
      const g = [...document.querySelectorAll('.map .e')].find((e) => e.dataset.ekey.includes(from) && e.dataset.ekey.includes(to) && e.dataset.ekey.indexOf(from) < e.dataset.ekey.lastIndexOf(to));
      const path = g?.querySelector('.e-hit');
      if (!path) return false;
      const screen = path.getScreenCTM();
      const long = path.getTotalLength();
      for (let part = 0.03; part < 1; part += 0.03) {
        const { x, y } = path.getPointAtLength(long * part).matrixTransform(screen);
        if (document.elementFromPoint(x, y)?.closest('.e') === g) return { x, y };
      }
      return false;
    },
    { args: [from, to], what: `the line from ${from} to ${to} on the map` },
  );
export const pick = async (p, id, options) => p.click(await box(p, id), options);
export const percent = async (p) => Number.parseInt(await p.text('.map .sv-zoom-n'));
export const view = (p) =>
  p.js(() => {
    const [x, y, k] = document.querySelector('.map-svg > g').getAttribute('transform').match(/-?[\d.]+/g).map(Number);
    return { x, y, k };
  });
/** The rows of the menu that is open: "Copy Name", "-" for a line between them. */
export const menu = (p) => p.js(() => [...([...document.querySelectorAll('.menu-list')].at(-1)?.children ?? [])].map((row) => (row.matches('.menu-rule') ? '-' : `${row.querySelector('.menu-text').innerText}${row.querySelector('[aria-disabled=true]') ? ' off' : ''}`)));
export const choose = (p, text) => p.click(`.menu-list .menu-text :: ${text}`);
/** The row of a file or a folder in the list at the left. */
export const row = (id) => `.tr[data-id="${id}"]`;
export const unfoldPane = async (p, name) => {
  if ((await p.attr(`.side-pane-h :: ${name}`, 'aria-expanded')) !== 'true') await p.click(`.side-pane-h :: ${name}`);
};
export const tick = (p, name) => p.click(`.check-row :: ${name}`);
export const ticked = (p, name) =>
  p.js((name) => [...document.querySelectorAll('.check-row')].find((e) => e.querySelector('.row-text').innerText === name)?.querySelector('input').checked, name);
/** What stands in a box is all in sight or can be scrolled to: with the wheel over it, the end of `last` comes into the box. */
export async function wheelToEnd(p, target, last, { over = target } = {}) {
  const end = () =>
    p.js(
      (target, last) => {
        const room = document.querySelector(target).getBoundingClientRect();
        const r = [...document.querySelectorAll(last)].at(-1)?.getBoundingClientRect();
        return !!r && r.height > 0 && r.bottom <= Math.min(room.bottom, innerHeight) + 1 && r.top >= room.top - 1;
      },
      target,
      last,
    );
  const from = await p.js((over) => {
    const r = document.querySelector(over).getBoundingClientRect();
    return { x: r.left + r.width / 2, y: (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2 };
  }, over);
  for (let i = 0; i < 30; i++) {
    if (await end()) return true;
    await p.wheel(from, 900);
  }
  return end();
}
/** Answers of the server that a check keeps back, or makes wrong: `net(p, '/api/tree', 'hold')`, `'fail'`, `{ json }`, or nothing. */
export const NET = `(() => {
  const real = window.fetch.bind(window);
  const rules = {};
  let held = [];
  window.__net = (path, how) => { if (how === undefined) { delete rules[path]; const go = held; held = []; go.forEach((f) => f()); } else rules[path] = how; };
  window.fetch = async (url, init) => {
    const path = Object.keys(rules).find((k) => String(url).includes(k));
    const how = path && rules[path];
    if (how === 'hold') await new Promise((go) => held.push(go));
    else if (how === 'fail') throw new TypeError('Failed to fetch');
    else if (how?.json !== undefined) return new Response(JSON.stringify(how.json), { status: how.status ?? 200, headers: { 'content-type': 'application/json' } });
    return real(url, init);
  };
})()`;
export const net = (p, path, how) => p.js((path, how) => window.__net(path, how), path, how);

/** A point of the map where nothing is. */
const EMPTY = { x: 380, y: 800 };

export default function ({ group, check }) {
  group('Opening and closing boxes', () => {
    check('at first it shows the folders and files at the top, all of them in the window', async (p) => {
      await openMap(p);
      assert.deepEqual(await drawn(p), [APPS, 'file:lay.ts', WEBSITE]);
      const out = await p.js(() => { const room = document.querySelector('.map-canvas').getBoundingClientRect(); return [...document.querySelectorAll('.n-box')].filter((e) => { const r = e.getBoundingClientRect(); return r.left < room.left || r.right > room.right || r.top < room.top || r.bottom > room.bottom; }).length; });
      assert.equal(out, 0);
    });
    check('a double click opens a folder, and again closes it', async (p) => {
      await openMap(p);
      await pick(p, APPS, { times: 2 });
      await still(p, 5);
      assert.ok((await drawn(p)).includes(STORE));
      await pick(p, APPS, { times: 2 });
      await p.until(() => document.querySelectorAll('.map .n').length === 3);
    });
    check('a click on the arrow of a box opens it, and on the arrow of an open one closes it', async (p) => {
      await openMap(p);
      const arrow = () => p.js(() => { const r = [...document.querySelectorAll('.map .n')].find((e) => e.dataset.nid === 'chunk:apps').querySelector('.n-toggle').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await p.click(await arrow());
      await p.until((id) => [...document.querySelectorAll('.map .n')].some((e) => e.dataset.nid === id), { args: [STORE], ms: 2500, what: 'what is in the folder' });
      await still(p, 5);
      await p.click(await arrow());
      await p.until(() => document.querySelectorAll('.map .n').length === 3, { ms: 2500 });
    });
    check('a file opens into its classes and functions, and a class into its methods', async (p) => {
      await openMap(p, { open: [...TO_SRC, CART] });
      await pick(p, CART_TS, { times: 2 });
      await p.until((id) => [...document.querySelectorAll('.map .n')].some((e) => e.dataset.nid === id), { args: [CLASS] });
      await still(p);
      await pick(p, CLASS, { times: 2 });
      await p.until((id) => [...document.querySelectorAll('.map .n')].some((e) => e.dataset.nid === id), { args: [`${CLASS}.cost`] });
    });
    check('a double click on something without anything inside changes nothing', async (p) => {
      await openMap(p, { open: [...TO_SRC, CART, PRICE_TS] });
      const before = await drawn(p);
      await pick(p, MONEY, { times: 2 });
      await wait(p, 300);
      await still(p);
      assert.deepEqual(await drawn(p), before);
    });
    check('closing a folder also closes what was open inside', async (p) => {
      await openMap(p, { open: [...TO_SRC, CART] });
      await pick(p, STORE, { times: 2 });
      await p.until((id) => ![...document.querySelectorAll('.map .n')].some((e) => e.dataset.nid === id), { args: [SRC] });
      await still(p);
      await pick(p, STORE, { times: 2 });
      await still(p, 6);
      assert.ok(!(await drawn(p)).includes(CART));
    });
    check('"Expand One Level" opens every closed box, with the icon beside the tabs and with its command', async (p) => {
      await openMap(p);
      await p.click('.tab-actions [aria-label^="Expand One Level"]');
      await still(p, 6);
      assert.ok((await drawn(p)).includes(STORE));
      assert.ok(!(await drawn(p)).includes(SRC));
      await p.press('Ctrl+Shift+P');
      await p.type('Expand One Level');
      await p.press('Enter');
      await still(p, 8);
      assert.ok((await drawn(p)).includes(SRC));
    });
    check('"Collapse All" closes every box, with the icon and with Ctrl+K Ctrl+0', async (p) => {
      for (const close of [() => p.click('.tab-actions [aria-label^="Collapse All"]'), () => p.press('Ctrl+K Ctrl+0')]) {
        await openMap(p, { open: TO_SRC });
        await close();
        await p.until(() => document.querySelectorAll('.map .n').length === 3);
      }
    });
    check('which boxes are open is kept in the address, and comes back after a reload', async (p) => {
      await openMap(p);
      await pick(p, APPS, { times: 2 });
      await still(p, 5);
      assert.match(await hash(p), /x=chunk:apps/);
      await p.reload();
      await still(p, 5);
      assert.ok((await drawn(p)).includes(STORE));
    });
    check('it is the same map after a look at another page', async (p) => {
      await openMap(p, { open: TO_SRC });
      await p.wheel(await box(p, STORE), -300);
      const before = [await drawn(p), await view(p)];
      await p.click('.side-bar button :: All code');
      await p.see('.code-table');
      await p.click('.side-bar button :: Code map');
      await still(p);
      assert.deepEqual([await drawn(p), await view(p)], before);
    });
    check('two quick double clicks on two boxes both count', async (p) => {
      await openMap(p, { open: [APPS] });
      const [a, b] = [await box(p, SHIPPING), await box(p, WEBSITE)];
      await p.click(a, { times: 2, quick: true });
      await p.click(b, { times: 2 });
      await wait(p, 300);
      await still(p, 6);
      const open = await hash(p);
      assert.match(open, /package:apps\/shipping/);
    });
    check('opening a box keeps the map where it is when you had moved it', async (p) => {
      await openMap(p, { open: TO_SRC });
      await p.wheel(await box(p, CART), -400);
      const before = await percent(p);
      await pick(p, CART, { times: 2 });
      await p.until((id) => [...document.querySelectorAll('.map .n')].some((e) => e.dataset.nid === id), { args: [PRICE_TS] });
      await still(p);
      assert.ok(Math.abs((await percent(p)) - before) < 3, `the size went from ${before}% to ${await percent(p)}%`);
    });
  });

  group('Picking', () => {
    check('a click picks a box, shows its details, and marks it in the list of files', async (p) => {
      await openMap(p, { open: TO_SRC });
      await pick(p, CART);
      assert.deepEqual(await having(p, 'sel'), [CART]);
      await p.see('.details h3 :: cart');
      await p.see(`${row(CART)}.sel`);
      assert.match(await hash(p), /sel=chunk:apps\/store\/src\/cart/);
    });
    check('an open box is picked by its title', async (p) => {
      await openMap(p, { open: TO_SRC });
      await pick(p, STORE);
      assert.deepEqual(await having(p, 'sel'), [STORE]);
    });
    check('a click beside the boxes takes the choice back, as on the System map', async (p) => {
      await openMap(p);
      await pick(p, APPS);
      await p.see('.details h3 :: apps');
      await p.click(EMPTY);
      await wait(p, 200);
      assert.deepEqual(await having(p, 'sel'), []);
    });
    check('Escape takes the choice back, as on the System map', async (p) => {
      await openMap(p);
      await pick(p, APPS);
      await p.see('.details h3 :: apps');
      await p.press('Escape');
      await wait(p, 200);
      assert.deepEqual(await having(p, 'sel'), []);
    });
    check('Back and Forward go through what was picked', async (p) => {
      await openMap(p, { open: TO_SRC });
      await pick(p, CART);
      await pick(p, ORDERS);
      await p.press('Alt+ArrowLeft');
      await p.see('.details h3 :: cart');
      assert.deepEqual(await having(p, 'sel'), [CART]);
      await p.press('Alt+ArrowRight');
      await p.see('.details h3 :: orders');
    });
    check('what is picked elsewhere and has no box yet lights the closed box that holds it', async (p) => {
      await openMap(p, { sel: MONEY, open: [APPS] });
      await p.until(() => document.querySelector('.map .n.sel-anc'));
      assert.deepEqual(await having(p, 'sel-anc'), [STORE]);
    });
    check('a click on a line picks the link and shows its places in the code', async (p) => {
      await openMap(p, { open: [...TO_SRC, CART] });
      await p.click(await line(p, CART_TS, PRICE_TS));
      await p.see('.map .e.sel');
      assert.match(await hash(p), /edge=file:apps\/store\/src\/cart\/cart.ts,file:apps\/store\/src\/cart\/price.ts/);
      await p.see('.details .code-details');
    });
    check('pointing at a box lights its links and dims the rest, and away from it that goes', async (p) => {
      await openMap(p, { open: [...TO_SRC, CART] });
      const from = await box(p, PRICE_TS);
      await p.hover(from);
      await p.see('.map-svg.hovering');
      const lit = await having(p, 'hl');
      assert.ok(lit.includes(PRICE_TS) && lit.includes(CART_TS) && !lit.includes(RINGS), lit.join());
      await p.hover(EMPTY);
      await p.gone('.map-svg.hovering');
    });
    check('pointing at a line lights its two ends', async (p) => {
      await openMap(p, { open: [...TO_SRC, CART] });
      await p.hover(await line(p, CART_TS, PRICE_TS));
      assert.deepEqual(await having(p, 'hl'), [CART_TS, PRICE_TS].sort());
    });
    check('the words at a box and at a line are plain ones, for a person', async (p) => {
      await openMap(p, { open: [...TO_SRC, CART] });
      const words = await p.js(() => [...document.querySelectorAll('.map title')].map((e) => e.textContent).join('\n'));
      const bad = ['evidence', 'weight ', 'inspect', '(not an entity)', 'baseline', /\b1 files\b/, /\b1 symbols\b/, /\b1 lines\b/, /\d warn\b/].filter((w) => (typeof w === 'string' ? words.includes(w) : w.test(words))).map(String);
      assert.deepEqual(bad, []);
    });
    check('the red number on a box opens the problems that are in it', async (p) => {
      await openMap(p, { open: TO_SRC });
      await p.click(`.map .n[data-nid="${CART}"] .n-ib`);
      await p.see('.page-tab.on :: Problems');
      await p.see('.list .row');
      assert.ok((await p.texts('.list .tree-row')).every((t) => !t.includes('lacks-many')));
    });
    check('the map can be reached and used with the keyboard', async (p) => {
      await openMap(p);
      const can = await p.js(() => [...document.querySelectorAll('.map-canvas, .map-svg, .map .n')].some((e) => e.tabIndex >= 0));
      assert.ok(can, 'nothing on the map can have the focus');
      await p.js(() => document.querySelector('.map-svg').focus());
      const picked = () => p.js(() => document.querySelector('.map .n.sel')?.dataset.nid);
      await p.press('ArrowDown');
      const first = await picked();
      assert.ok(first, 'the first arrow key picks a box');
      const seen = new Set([first]);
      for (const key of ['ArrowRight', 'ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft']) { await p.press(key); seen.add(await picked()); }
      assert.ok(seen.size > 1, 'the arrow keys stay on one box');
      const before = await p.count('.map .n');
      for (let i = 0; i < 8 && !(await p.js(() => document.querySelector('.map .n.sel .n-toggle'))); i++) await p.press(i % 2 ? 'ArrowDown' : 'ArrowLeft');
      await p.press('Enter');
      await p.until((n) => document.querySelectorAll('.map .n').length !== n, { args: [before], what: 'the box to open' });
    });
  });

  group('Moving about', () => {
    check('the wheel makes it larger and smaller around the pointer, and the number follows', async (p) => {
      await openMap(p);
      const from = await box(p, APPS);
      const before = await percent(p);
      await p.wheel(from, -300);
      assert.ok((await percent(p)) > before);
      assert.equal(await p.js((x, y) => document.elementFromPoint(x, y)?.closest('.n')?.dataset.nid, from.x, from.y), APPS);
      await p.wheel(from, 300);
      assert.ok(Math.abs((await percent(p)) - before) <= 1);
    });
    check('it stops at the smallest and the largest size', async (p) => {
      await openMap(p);
      for (let i = 0; i < 8; i++) await p.wheel(EMPTY, -900);
      assert.equal(await percent(p), 400);
      for (let i = 0; i < 9; i++) await p.wheel(EMPTY, 900);
      assert.equal(await percent(p), 3);
    });
    check('the map is at its place and size from the moment that it is drawn', async (p) => {
      await p.before(`new MutationObserver((_, me) => { const g = document.querySelector('.map .n')?.closest('.map-svg > g'); if (g) me.disconnect(), (window.__first = g.getAttribute('transform')); }).observe(document, { childList: true, subtree: true })`);
      await openMap(p);
      assert.equal(await p.js('window.__first'), await p.attr('.map-svg > g', 'transform'));
    });
    check('the buttons: Zoom In, Zoom Out and Fit to Window', async (p) => {
      await openMap(p);
      const start = await percent(p);
      await p.click('.map .sv-zoom [aria-label="Zoom In"]');
      assert.ok((await percent(p)) > start);
      await p.click('.map .sv-zoom [aria-label="Zoom Out"]');
      await p.click('.map .sv-zoom [aria-label="Zoom Out"]');
      assert.ok((await percent(p)) < start);
      await p.click('.map .sv-zoom [aria-label^="Fit to Window"]');
      assert.equal(await percent(p), start);
    });
    check('F, and "Fit to Window" beside the tabs, bring everything back', async (p) => {
      await openMap(p);
      const start = await view(p);
      for (const back of [() => p.press('f'), () => p.click('.tab-actions [aria-label^="Fit to Window"]')]) {
        await p.drag(EMPTY, 300, -300);
        await p.wheel(EMPTY, -400);
        await back();
        assert.deepEqual(await view(p), start);
      }
    });
    check('dragging moves it, and the end of a drag picks nothing', async (p) => {
      await openMap(p);
      const a = await view(p);
      await p.drag(await box(p, APPS), 90, -60);
      const b = await view(p);
      assert.ok(Math.abs(b.x - a.x - 90) < 2 && Math.abs(b.y - a.y + 60) < 2, JSON.stringify([a, b]));
      assert.deepEqual(await having(p, 'sel'), []);
      await pick(p, APPS);
      assert.deepEqual(await having(p, 'sel'), [APPS]);
    });
    check('a hand that shakes a little still picks', async (p) => {
      await openMap(p);
      await p.drag(await box(p, APPS), 2, 1);
      assert.deepEqual(await having(p, 'sel'), [APPS]);
    });
    check('it stays fitted when the window changes its size, and not after you moved it', async (p) => {
      await openMap(p);
      await p.size(900, 600);
      await still(p);
      const a = await view(p);
      await p.press('f');
      assert.deepEqual(await view(p), a);
      await p.drag(EMPTY, 0, -200).catch(() => {});
      await p.drag(await box(p, APPS), 40, 40);
      const b = await view(p);
      await p.size(1400, 900);
      await wait(p, 200);
      assert.deepEqual(await view(p), b);
    });
    check('"Show on the Code Map" brings the box into the window, also when the map was moved away', async (p) => {
      await openMap(p, { open: [...TO_SRC, CART], sel: PRICE_TS });
      await p.see('.details h3 :: price.ts');
      await p.wheel(await box(p, WEBSITE), -900);
      const inSight = () => p.js((id) => { const room = document.querySelector('.map-canvas').getBoundingClientRect(); const r = [...document.querySelectorAll('.map .n')].find((e) => e.dataset.nid === id).getBoundingClientRect(); return r.right > room.left && r.left < room.right && r.bottom > room.top && r.top < room.bottom; }, PRICE_TS);
      assert.equal(await inSight(), false);
      await p.click('.details .btn :: Show on the Code Map');
      await wait(p, 500);
      assert.equal(await inSight(), true, 'the box is still outside the window');
    });
  });

  group('The menu of a box', () => {
    check('a right click on a folder: what can be done with it, and it is picked', async (p) => {
      await openMap(p);
      await pick(p, APPS, { button: 'right' });
      assert.deepEqual(await menu(p), ['Expand', '-', 'Show on the Code Map', 'Show Calls', 'About This', '-', 'Copy Name', 'Copy Path']);
      assert.deepEqual(await having(p, 'sel'), [APPS]);
      await choose(p, 'Expand');
      await still(p, 5);
      await pick(p, APPS, { button: 'right' });
      assert.equal((await menu(p))[0], 'Collapse');
      await choose(p, 'Collapse');
      await p.until(() => document.querySelectorAll('.map .n').length === 3);
    });
    check('on a file: also Open in Editor and Copy Path', async (p, server) => {
      await openMap(p, { open: TO_SRC });
      await pick(p, INDEX_TS, { button: 'right' });
      assert.deepEqual(await menu(p), ['Expand', '-', 'Show on the Code Map', 'Show Calls', 'About This', '-', 'Open in Editor', '-', 'Copy Name', 'Copy Path']);
      await choose(p, 'Copy Path');
      assert.equal(await p.copied(), 'apps/store/src/index.ts');
      await pick(p, INDEX_TS, { button: 'right' });
      await choose(p, 'Copy Name');
      assert.equal(await p.copied(), 'index.ts');
      await pick(p, INDEX_TS, { button: 'right' });
      await choose(p, 'Open in Editor');
      await wait(p, 200);
      assert.ok(p.asked.at(-1)?.startsWith('vscode://file/') && decodeURIComponent(p.asked.at(-1)).includes(`${path.basename(server.project)}/apps/store/src/index.ts`), p.asked.at(-1));
    });
    check('beside the boxes: what can be done with the map', async (p) => {
      await openMap(p, { open: [APPS] });
      await p.click(EMPTY, { button: 'right' });
      const rows = await menu(p);
      for (const name of ['Fit to Window', 'Expand One Level', 'Collapse All']) assert.ok(rows.includes(name), `${name} is not in ${rows}`);
      await choose(p, 'Collapse All');
      await p.until(() => document.querySelectorAll('.map .n').length === 3);
    });
    check('Escape closes the menu and leaves the choice', async (p) => {
      await openMap(p);
      await pick(p, APPS, { button: 'right' });
      await p.see('.menu-list');
      await p.press('Escape');
      await p.gone('.menu-list');
      assert.deepEqual(await having(p, 'sel'), [APPS]);
    });
  });

  group('What the map shows', () => {
    const lines = (p, kind) => p.count(`.map .e.e-${kind}`);
    check('"Shown on the Map" folds, and has a box to tick for every kind of link', async (p) => {
      await openMap(p);
      assert.equal(await p.count('.side-checks'), 0);
      await unfoldPane(p, 'Shown on the Map');
      await p.see('.side-checks');
      const names = ['Imports', 'Exports', 'Calls', 'References', 'Renders', 'Extends', 'Implements', 'Outside packages', 'Tests', 'Parts with problems'];
      assert.deepEqual(await Promise.all(names.map((n) => ticked(p, n))), [true, false, true, true, true, true, true, false, true, false]);
      await p.click('.side-pane-h :: Shown on the Map');
      await p.gone('.side-checks');
    });
    check('a kind of link that is not ticked is not drawn, and it is kept in the address', async (p) => {
      await openMap(p, { open: [...TO_SRC, SCREENS] });
      const all = await p.count('.map .e');
      await unfoldPane(p, 'Shown on the Map');
      for (const name of ['Imports', 'Calls', 'References', 'Extends', 'Implements']) await tick(p, name);
      await still(p, 6);
      const few = await p.count('.map .e');
      assert.ok(few > 0 && few < all, `${few} of ${all}`);
      assert.equal(await lines(p, 'renders'), few);
      assert.match(await hash(p), /k=renders/);
    });
    check('with every kind of link unticked no line is drawn, also after a reload', async (p) => {
      await openMap(p, { open: [...TO_SRC, SCREENS], more: '&k=renders' });
      await unfoldPane(p, 'Shown on the Map');
      await tick(p, 'Renders');
      await wait(p, 300);
      await still(p, 6);
      assert.match(await hash(p), /k=-/);
      assert.equal(await p.count('.map .e'), 0);
      await p.reload();
      await still(p, 6);
      assert.equal(await p.count('.map .e'), 0);
    });
    check('Outside packages: a box with the packages that the code uses, with lines to them', async (p) => {
      await openMap(p, { open: TO_SRC });
      await unfoldPane(p, 'Shown on the Map');
      await tick(p, 'Outside packages');
      await p.see('.map .n.synthetic, .map .n[data-nid^="ext:"]');
      await still(p, 6);
      const all = await drawn(p);
      for (const id of ['ext:left-pad', 'ext:dayjs']) assert.ok(all.includes(id), `${id} is not in ${all.filter((n) => n.startsWith('ext'))}`);
      assert.match(await hash(p), /ext=1/);
      await pick(p, 'ext:left-pad');
      await p.see('.details h3 :: left-pad');
      await tick(p, 'Outside packages');
      await p.gone('.map .n[data-nid="ext:left-pad"]');
    });
    check('the frame around the packages has a name that says what it is, and answers to a click', async (p) => {
      await openMap(p, { open: TO_SRC, more: '&ext=1' });
      const frame = await p.js(() => { const g = document.querySelector('.map .n.synthetic'); return { title: g.querySelector('.n-title').textContent, words: g.querySelector('title').textContent }; });
      assert.match(frame.title, /[Pp]ackages/);
      assert.ok(!frame.words.includes('entity'), frame.words);
    });
    check('Tests: without the tick they are not drawn', async (p) => {
      await openMap(p, { open: [APPS, STORE] });
      assert.ok((await drawn(p)).includes(TESTS));
      await unfoldPane(p, 'Shown on the Map');
      await tick(p, 'Tests');
      await p.gone(`.map .n[data-nid="${TESTS}"]`);
      assert.match(await hash(p), /nt=1/);
      await tick(p, 'Tests');
      await p.see(`.map .n[data-nid="${TESTS}"]`);
    });
    check('Parts with problems: the others are dimmed', async (p) => {
      await openMap(p, { open: TO_SRC });
      await unfoldPane(p, 'Shown on the Map');
      await tick(p, 'Parts with problems');
      await p.see('.map-svg.issues-only');
      const light = (id) => p.js((id) => Number(getComputedStyle([...document.querySelectorAll('.map .n')].find((e) => e.dataset.nid === id)).opacity), id);
      await wait(p, 250);
      assert.ok((await light(ORDERS)) < 0.6);
      assert.equal(await light(NAMES), 1);
      assert.match(await hash(p), /iss=1/);
    });
    check('two boxes that use each other: a line in another colour, and the word for it', async (p) => {
      await openMap(p, { open: TO_SRC });
      await p.see('.map .e.mutual');
      assert.equal(await p.text('.map-legend'), 'Both ways');
      await openMap(p);
      await p.gone('.map-legend');
    });
    check('with nothing left to draw it says why', async (p) => {
      await p.before(NET);
      await p.goto(at('system'));
      await p.js(() => window.__net('/api/aggregate', { json: { root: 'project:.', nodes: [], edges: [], hidden: 0 } }));
      await p.goto(at('map'));
      await p.see('.map :: There is nothing to draw with what is chosen under "Shown on the Map".');
    });
    check('the settings for the start: outside packages shown, and tests left out', async (p) => {
      await p.before(`localStorage.setItem('lay.settings', JSON.stringify({ 'codeMap.showOutsidePackages': true, 'codeMap.hideTests': true }))`);
      await openMap(p, { open: [APPS, STORE] });
      const all = await drawn(p);
      assert.ok(all.some((id) => id.startsWith('ext:')) && !all.includes(TESTS), all.join());
      await unfoldPane(p, 'Shown on the Map');
      assert.deepEqual([await ticked(p, 'Outside packages'), await ticked(p, 'Tests')], [true, false]);
    });
  });

  group('When something goes wrong', () => {
    check('while the code is read it says so, and draws when the answer comes', async (p) => {
      await p.before(NET);
      await p.goto(at('system'));
      await net(p, '/api/aggregate', 'hold');
      await p.goto(at('map'));
      await p.see('.map :: Reading the code…');
      await net(p, '/api/aggregate');
      await still(p);
    });
    check('without an answer it says what is wrong in plain words, and Try again draws it', async (p) => {
      await p.before(NET);
      await p.goto(at('system'));
      await net(p, '/api/aggregate', 'fail');
      await p.goto(at('map'));
      await p.see('.map [role=alert], .map .error-box');
      const words = await p.text('.map');
      assert.ok(!/fetch|network error/i.test(words), words);
      await net(p, '/api/aggregate');
      await p.click('.map button :: Try Again');
      await still(p);
    });
    check('an address with a box that is not there, or with rubbish in it, still draws the map', async (p) => {
      await p.goto('#tab=map&x=chunk:nowhere,%E0%A4%A&k=nonsense&nt=7');
      await still(p);
      assert.deepEqual(await drawn(p), [APPS, 'file:lay.ts', WEBSITE]);
    });
    check('something picked that is not in the project is said so, and the map stays', async (p) => {
      p.expects('/api/entity');
      await p.goto(at('map', { sel: 'file:apps/not-there.ts' }));
      await still(p);
      await p.see('.path-note :: no longer in the scan');
    });
  });

  group('How it looks', () => {
    for (const [w, h] of [[1400, 900], [900, 700], [620, 900], [1400, 420]])
      check(`at ${w} by ${h}: nothing is cut off, every button has a name, and the zoom buttons cover no box`, async (p) => {
        await p.size(w, h);
        await openMap(p, { open: [...TO_SRC, CART], more: '&ext=1' });
        assert.deepEqual(await p.cutOff(), []);
        assert.deepEqual(await p.nameless(), []);
        const under = await p.js(() => { const z = document.querySelector('.map .sv-zoom').getBoundingClientRect(); return [...document.querySelectorAll('.map .n-leaf .n-box')].filter((e) => { const r = e.getBoundingClientRect(); return r.right > z.left && r.left < z.right && r.bottom > z.top && r.top < z.bottom; }).map((e) => e.closest('.n').dataset.nid); });
        assert.deepEqual(under, []);
      });
    check('a long name is not wider than its box', async (p) => {
      await openMap(p, { open: [...TO_SRC, NAMES] });
      const wide = await p.js(() => [...document.querySelectorAll('.map .n')].filter((g) => g.querySelector('.n-title').getBoundingClientRect().right > g.querySelector('.n-box').getBoundingClientRect().right + 1).map((g) => g.dataset.nid));
      assert.deepEqual(wide, []);
    });
    check('the ticks of "Shown on the Map" can all be reached in a low window, and lie over nothing', async (p) => {
      await p.size(1400, 420);
      await openMap(p);
      await unfoldPane(p, 'Shown on the Map');
      await p.see('.side-checks');
      const heads = await p.js(() => [...document.querySelectorAll('.side-bar .side-pane-h')].map((e) => e.getBoundingClientRect()).map((r) => [r.top, r.bottom]));
      for (let i = 1; i < heads.length; i++) assert.ok(heads[i][0] >= heads[i - 1][1] - 1, 'two headings lie over each other');
      const low = await p.js(() => { const room = document.querySelector('.side-bar').getBoundingClientRect(); return document.querySelector('.side-checks').getBoundingClientRect().bottom > room.bottom + 1 && !['auto', 'scroll'].includes(getComputedStyle(document.querySelector('.side-checks')).overflowY) && ![...document.querySelectorAll('.side-panes')].length; });
      assert.equal(low, false, 'the ticks go on under the side bar');
    });
  });
}
