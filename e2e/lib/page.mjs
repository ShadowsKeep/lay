/** One page as a person uses it: a real mouse, real keys and the wheel. What goes wrong in it meanwhile is kept in `problems`. */
import { writeFileSync } from 'node:fs';
import { sleep } from './browser.mjs';

const KEYS = { Escape: 27, Enter: 13, Tab: 9, Backspace: 8, Delete: 46, Space: 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, PageUp: 33, PageDown: 34, End: 35, Home: 36, Insert: 45, ContextMenu: 93 };
for (let i = 1; i <= 12; i++) KEYS[`F${i}`] = 111 + i;
const SIGNS = { ',': ['Comma', 188], '.': ['Period', 190], '/': ['Slash', 191], '[': ['BracketLeft', 219], ']': ['BracketRight', 221], '-': ['Minus', 189], '=': ['Equal', 187], '`': ['Backquote', 192], ';': ['Semicolon', 186], "'": ['Quote', 222], '\\': ['Backslash', 220] };
const MODIFIERS = { Alt: 1, Ctrl: 2, Meta: 4, Shift: 8 };

/** Runs in the page: the elements that a target names. `css`, `css :: text`, or `:: text`. */
const FIND = `(target) => {
  const [css, text] = target.includes('::') ? target.split('::').map((s) => s.trim()) : [target, undefined];
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const all = [...document.querySelectorAll(css || 'body *')].filter(seen);
  if (text === undefined) return all;
  const is = (e) => { const t = (e.innerText ?? e.textContent ?? '').trim(); return [t, t.split('\\n')[0].trim(), e.getAttribute('aria-label'), e.getAttribute('title')].includes(text); };
  const found = all.filter(is);
  return css ? found : found.filter((e) => ![...e.children].some((c) => found.includes(c)));
}`;

export class Page {
  /** Exceptions, console errors, and requests that failed. A check fails when there is one that it did not expect. */
  problems = [];
  /** Addresses the page tried to go to that are no page of the server: `lay:open`, `vscode://file/…`. */
  asked = [];
  /** Pages it wanted to open in a new tab. */
  opened = [];
  expected = [];
  running = new Map();
  at = { x: 0, y: 0 };

  constructor(browser, session, context, options = {}) {
    Object.assign(this, { browser, session, context, url: options.url, ready: options.ready });
  }

  send(method, params) {
    return this.browser.send(method, params, this.session);
  }

  listen() {
    return Promise.all(['Page.enable', 'Runtime.enable', 'Network.enable', 'Log.enable'].map((m) => this.send(m)));
  }

  async begin() {
    await this.listen();
    await this.size(1400, 900);
    await this.scheme('dark');
    if (process.env.PAGE_SLOW) await this.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.PAGE_SLOW) });
    if (process.env.PAGE_FONT) await this.font(process.env.PAGE_FONT);
    if (process.env.PAGE_LATE) await this.late(Number(process.env.PAGE_LATE));
    // An address of another program (`lay:open`, `vscode:`) is kept, and does not leave the page: where the browser knows
    // such a program, and on Linux always, it would ask the person first, and that takes the focus, the keys and the clicks.
    await this.send('Runtime.addBinding', { name: '__goes' });
    await this.before(`navigation.addEventListener('navigate', (e) => { if (/^https?:/.test(e.destination.url)) return; e.preventDefault(); window.__goes(e.destination.url); })`);
    // what is copied is kept, and nothing asks for leave
    await this.before(`(() => { const kept = []; window.__copied = kept; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => void kept.push(String(t)), readText: async () => kept.at(-1) ?? '' } }); })()`);
  }

  heard(method, p) {
    if (method === 'Runtime.exceptionThrown') this.problems.push(`exception: ${p.exceptionDetails.exception?.description ?? p.exceptionDetails.text}`);
    else if (method === 'Runtime.consoleAPICalled' && (p.type === 'error' || p.type === 'assert')) this.problems.push(`console: ${p.args.map((a) => a.value ?? a.description).join(' ')}`);
    else if (method === 'Network.requestWillBeSent') this.running.set(p.requestId, `${p.request.method} ${p.request.url}`);
    else if (method === 'Network.responseReceived' && p.response.status >= 400) this.problems.push(`answer ${p.response.status}: ${this.running.get(p.requestId) ?? p.response.url}`);
    else if (method === 'Network.loadingFailed' && !p.canceled && p.type !== 'EventSource' && !/ERR_ABORTED/.test(p.errorText)) this.problems.push(`failed (${p.errorText}): ${this.running.get(p.requestId)}`);
    else if (method === 'Page.frameRequestedNavigation' && !/^https?:/.test(p.url)) this.asked.push(p.url);
    else if (method === 'Runtime.bindingCalled' && p.name === '__goes') this.asked.push(p.payload);
    else if (method === 'Page.windowOpen') this.opened.push(p.url);
    else if (method === 'Page.javascriptDialogOpening') {
      this.dialogs = [...(this.dialogs ?? []), p.message];
      void this.send('Page.handleJavaScriptDialog', { accept: this.accept ?? true }).catch(() => {});
    }
  }

  /** A problem that belongs to what is checked: a part of its text, or a pattern. */
  expects(...patterns) {
    this.expected.push(...patterns);
  }
  /** Its server stops now, and the page may still ask it something: from here on a question without an answer is no fault. */
  serverStops() {
    this.stopsAt ??= this.problems.length;
  }
  get unexpected() {
    return this.problems.filter((text, i) => !(i >= this.stopsAt && /net::ERR_|Failed to load resource/.test(text)) && !this.expected.some((e) => (typeof e === 'string' ? text.includes(e) : e.test(text))));
  }

  /** Code that runs in the page before its own. */
  before(code) {
    return this.send('Page.addScriptToEvaluateOnNewDocument', { source: code });
  }

  /** Another font than lay's, as on a computer that does not have it: 'Verdana, "DejaVu Sans"' is a wide one. */
  font(names) {
    const css = `body, button, input, select, textarea { font-family: ${names} !important }`;
    return this.before(`document.addEventListener('DOMContentLoaded', () => document.head.append(Object.assign(document.createElement('style'), { textContent: ${JSON.stringify(css)} })))`);
  }

  /** The page draws, does what it put off and gets its answers so many ms later: a computer that has much else to do. */
  late(ms) {
    return this.before(`{
      const [frame, wait, stop, ask] = [requestAnimationFrame, setTimeout, clearTimeout, fetch].map((f) => f.bind(window));
      window.setTimeout = (run, after, ...more) => wait(run, Math.max(after || 0, ${ms}), ...more);
      window.requestAnimationFrame = (run) => wait(() => frame(run), ${ms});
      window.cancelAnimationFrame = stop;
      window.fetch = (...what) => new Promise((go) => wait(go, ${ms})).then(() => ask(...what));
    }`);
  }

  /**
   * Until the page has drawn what it was asked, and has done what it puts off until then: Preact does that one frame later,
   * and may draw once more for it. A pause of so many ms is too short on a computer that has much else to do.
   * What waits for an answer of the server is not in this: `see` and `until` are for that.
   */
  async settle() {
    const drawn = this.js(() => new Promise((done) => {
      const frame = (more) => requestAnimationFrame(() => setTimeout(() => (more ? frame(more - 1) : done())));
      frame(1);
    }));
    // a page that is just left does not answer
    await Promise.race([drawn.catch(() => {}), sleep(3000)]);
  }

  /** The page is in lay's own window: `window.layDesktop`. */
  app({ recent = [], bare = true, maximized = false } = {}) {
    return this.before(`window.layDesktop = ${JSON.stringify({ recent, bare, maximized })};`);
  }

  /** Opens the page at an address after the server's own, and waits until it is there. */
  async goto(rest = '', { ready = this.ready } = {}) {
    const to = new URL(rest, this.url).href;
    const same = (await this.js('location.href')).split('#')[0] === to.split('#')[0];
    if (same) await this.js(`location.hash = ${JSON.stringify(new URL(to).hash)}`);
    else {
      const { errorText } = await this.send('Page.navigate', { url: to });
      if (errorText) throw new Error(`${to}: ${errorText}`);
    }
    if (ready) await this.until(ready, { what: 'the page' });
    await this.settle();
  }
  async reload() {
    // the answer comes before the new page is there: the old one looks ready too
    await this.js('window.__old = true');
    await this.send('Page.reload');
    await this.until(`!window.__old && document.readyState !== 'loading'`, { what: 'the page after the reload' });
    if (this.ready) await this.until(this.ready, { what: 'the page' });
    await this.settle();
  }

  /** A function (with what it is given), or an expression. */
  async js(code, ...args) {
    const expression = typeof code === 'function' ? `(${code})(${args.map((a) => JSON.stringify(a)).join(', ')})` : code;
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  /** Waits for a function or an expression to say yes, and gives back what it said. */
  async until(code, { ms = 8000, what = String(code).slice(0, 160), args = [] } = {}) {
    const end = Date.now() + ms;
    for (;;) {
      const said = await this.js(code, ...args).catch(() => undefined);
      if (said) return await this.settle(), said;
      if (Date.now() > end) throw new Error(`Waited ${ms} ms for ${what}`);
      await sleep(40);
    }
  }

  /** As `until`, and until it says the same twice, drawn anew in between: where something is that may still move. */
  async steady(code, options) {
    for (let i = 0, last; i < 60; i++) {
      const said = await this.until(code, options);
      if (JSON.stringify(said) === last) return said;
      last = JSON.stringify(said);
    }
    throw new Error(`It does not stand still: ${options?.what ?? String(code).slice(0, 160)}`);
  }

  /** Waits for a target to be there (or gone). */
  see(target, options) {
    return this.until(`(${FIND})(${JSON.stringify(target)}).length > 0`, { what: `"${target}" to be there`, ...options });
  }
  gone(target, options) {
    return this.until(`(${FIND})(${JSON.stringify(target)}).length === 0`, { what: `"${target}" to be gone`, ...options });
  }
  count(target) {
    return this.js(`(${FIND})(${JSON.stringify(target)}).length`);
  }
  /** The text of every element that a target names. */
  texts(target) {
    return this.js(`(${FIND})(${JSON.stringify(target)}).map((e) => (e.innerText ?? e.textContent ?? '').trim())`);
  }
  async text(target) {
    return (await this.texts(target))[0];
  }
  /** An attribute, or a property with a dot before it: `.value`. */
  attr(target, name) {
    return this.js(`(() => { const e = (${FIND})(${JSON.stringify(target)})[0]; return e ? ${name.startsWith('.') ? `e${name}` : `e.getAttribute(${JSON.stringify(name)})`} : undefined; })()`);
  }

  /** Where it is, scrolled into view. `nth`: which one, from 0; -1 is the last. */
  async box(target, nth = 0) {
    if (typeof target === 'object') return { ...target, w: 0, h: 0 };
    await this.see(target);
    const box = await this.js(`(() => { const e = (${FIND})(${JSON.stringify(target)}).at(${nth}); if (!e) return; e.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, w: r.width, h: r.height, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!box) throw new Error(`There is no number ${nth} of "${target}"`);
    return box;
  }

  mouse(type, x, y, more = {}) {
    this.at = { x, y };
    return this.send('Input.dispatchMouseEvent', { type, x, y, button: 'none', ...more });
  }

  /** `button`: left, right or middle. `keys`: 'Ctrl', 'Shift'. `dx`, `dy`: from its middle. `quick`: what comes next does not wait for the page. */
  async click(target, { button = 'left', times = 1, keys = '', nth = 0, dx = 0, dy = 0, covered = false, quick = false } = {}) {
    const box = await this.box(target, nth);
    const [x, y] = [box.x + dx, box.y + dy];
    if (typeof target === 'string' && !covered) {
      const over = await this.js(`(() => { const e = (${FIND})(${JSON.stringify(target)}).at(${nth}); const top = document.elementFromPoint(${x}, ${y}); if (!top) return 'nothing: it is outside the window'; return e.contains(top) || top.contains(e) || e.closest('label')?.contains(top) ? '' : top.outerHTML.slice(0, 160); })()`);
      if (over) throw new Error(`"${target}" cannot be clicked: over it is ${over}`);
    }
    const modifiers = keys.split('+').reduce((sum, k) => sum | (MODIFIERS[k] ?? 0), 0);
    await this.mouse('mouseMoved', x, y, { modifiers });
    const sent = [];
    for (let i = 1; i <= times; i++)
      for (const type of ['mousePressed', 'mouseReleased']) {
        sent.push(this.mouse(type, x, y, { button, clickCount: i, modifiers }));
        // a double click goes in one go: its second half has to come soon after the first
        if (times === 1) await sent.at(-1);
      }
    await Promise.all(sent);
    if (!quick) await this.settle();
    return box;
  }
  dblclick(target, options) {
    return this.click(target, { ...options, times: 2 });
  }
  async hover(target, { nth = 0 } = {}) {
    const { x, y } = await this.box(target, nth);
    await this.mouse('mouseMoved', x, y);
    await this.settle();
  }
  /** From a target or a point, by so much. */
  async drag(target, dx, dy, { nth = 0, button = 'left', steps = 8, keys = '' } = {}) {
    const { x, y } = await this.box(target, nth);
    const modifiers = keys.split('+').reduce((sum, k) => sum | (MODIFIERS[k] ?? 0), 0);
    const buttons = { left: 1, right: 2, middle: 4 }[button];
    await this.mouse('mouseMoved', x, y);
    await this.mouse('mousePressed', x, y, { button, clickCount: 1, modifiers });
    for (let i = 1; i <= steps; i++) await this.mouse('mouseMoved', x + (dx * i) / steps, y + (dy * i) / steps, { button, buttons, modifiers });
    await this.mouse('mouseReleased', x + dx, y + dy, { button, clickCount: 1, modifiers });
    await this.settle();
  }
  async wheel(target, dy, { dx = 0, keys = '', nth = 0 } = {}) {
    const { x, y } = await this.box(target, nth);
    const modifiers = keys.split('+').reduce((sum, k) => sum | (MODIFIERS[k] ?? 0), 0);
    await this.mouse('mouseWheel', x, y, { deltaX: dx, deltaY: dy, modifiers });
    // the browser starts a moment later, and scrolls bit by bit
    await sleep(200);
    await this.steady(`(() => { let far = 1; for (let e = document.elementFromPoint(${x}, ${y}); e; e = e.parentElement) far += e.scrollTop + e.scrollLeft; return far; })()`, { what: 'the end of the scrolling' });
  }

  /** 'Escape', 'Ctrl+Shift+P', or two after each other: 'Ctrl+K Ctrl+W'. */
  async press(keys, { times = 1 } = {}) {
    for (let i = 0; i < times; i++)
      for (const chord of keys.split(' ')) {
        const parts = chord.split(/\+(?=.)/);
        const name = parts.pop();
        const modifiers = parts.reduce((sum, k) => sum | (MODIFIERS[k] ?? 0), 0);
        const [code, vk] = KEYS[name] ? [name, KEYS[name]] : SIGNS[name] ?? (/^\d$/.test(name) ? [`Digit${name}`, name.charCodeAt(0)] : [`Key${name.toUpperCase()}`, name.toUpperCase().charCodeAt(0)]);
        const key = name === 'Space' ? ' ' : name.length === 1 ? (modifiers & 8 ? name.toUpperCase() : name.toLowerCase()) : name;
        const text = modifiers & 7 ? undefined : name === 'Enter' ? '\r' : key.length === 1 ? key : undefined;
        await this.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers, text });
        await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
        await this.settle();
      }
  }
  /** Into the field that has the focus. */
  async type(text) {
    await this.send('Input.insertText', { text });
    await this.settle();
  }
  /** Puts a text in a field in place of what is there. */
  async fill(target, text) {
    await this.click(target, { times: 3 });
    await this.press('Ctrl+A');
    if (text) await this.type(text);
    else await this.press('Delete');
  }

  size(width, height) {
    return this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
      .then(() => sleep(80))
      // the page has drawn itself anew at this size
      .then(() => this.settle());
  }
  /** What the computer is set to: 'dark' or 'light'. */
  scheme(value) {
    return this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
  }
  copied() {
    return this.js('window.__copied.at(-1)');
  }

  /**
   * What cannot be read because it is cut off: the text of a box that hides what does not fit and cannot be scrolled,
   * and what lies outside the window. A line that ends in "…" on purpose is not one.
   */
  cutOff(root = 'body') {
    return this.js(
      (within) => {
        const out = [];
        const name = (e) => `${e.tagName.toLowerCase()}${typeof e.className === 'string' && e.className ? `.${e.className.trim().split(/\s+/).join('.')}` : ''}`;
        const scrolls = (e) => ['auto', 'scroll'].includes(getComputedStyle(e).overflowY);
        for (const text of document.querySelector(within).querySelectorAll('*')) {
          if (![...text.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
          const style = getComputedStyle(text);
          if (style.visibility === 'hidden' || text.closest('.sr, svg, [aria-hidden="true"]')) continue;
          const r = text.getBoundingClientRect();
          if (r.width < 3 || r.height < 3) continue;
          for (let box = text; box && box !== document.documentElement; box = box.parentElement) {
            if (box !== text && scrolls(box)) break;
            const s = getComputedStyle(box);
            const b = box.getBoundingClientRect();
            // the status bar shows a text whole or not at all
            if (box.matches('.status-group') && r.top >= b.bottom - 1) break;
            if (['hidden', 'clip'].includes(s.overflowY) && r.bottom > b.bottom + 2 && r.top >= b.top - 2) {
              out.push(`${name(text)} "${text.textContent.trim().slice(0, 50)}" is cut off at the bottom by ${name(box)}`);
              break;
            }
          }
        }
        return [...new Set(out)];
      },
      root,
    );
  }

  /** Buttons, links and fields that a screen reader has no name for. */
  nameless() {
    return this.js(() =>
      [...document.querySelectorAll('button, a[href], input, select, textarea, [role="button"], [role="tab"], [role="menuitem"]')]
        .filter((e) => e.getClientRects().length && !(e.getAttribute('aria-label') || e.getAttribute('title') || e.getAttribute('aria-labelledby') || (e.innerText ?? '').trim() || e.labels?.length || e.getAttribute('placeholder')))
        .map((e) => e.outerHTML.slice(0, 140)),
    );
  }

  async shot(file) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(file, Buffer.from(data, 'base64'));
  }

  async close() {
    this.browser.listeners.delete(this.session);
    await this.browser.send('Target.disposeBrowserContext', { browserContextId: this.context }).catch(() => {});
  }
}
