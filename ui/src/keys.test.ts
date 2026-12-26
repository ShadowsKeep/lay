import { describe, expect, it } from 'vitest';
import { keyResult, keyText, keysShown, pressesOf, type Bound, type Press } from './keys';

const LIST: Bound[] = [
  { id: 'open', keys: ['Ctrl+P', '/'] },
  { id: 'commands', keys: ['Ctrl+Shift+P', 'F1'] },
  { id: 'close', keys: ['Escape'], always: true },
  { id: 'back', keys: ['Alt+LeftArrow', '['] },
  { id: 'fit', keys: ['f'] },
  { id: 'settings', keys: ['Ctrl+,'] },
  { id: 'keys', keys: ['Ctrl+K Ctrl+S'] },
  { id: 'shut', keys: ['Ctrl+K F'] },
  { id: 'none' },
];

const press = (text: string): Press => pressesOf(text)[0];
const on = (key: string | Press, at: Partial<Parameters<typeof keyResult>[2]> = {}) => {
  const e = typeof key === 'string' ? press(key) : key;
  return keyResult(LIST, e, { typing: false, over: false, inEditor: false, ...at });
};

describe('a key as it is written', () => {
  it('is read as one press or two', () => {
    expect(pressesOf('Ctrl+Shift+P')).toEqual([{ key: 'p', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true }]);
    expect(pressesOf('Ctrl+K Ctrl+S').map((p) => p.key)).toEqual(['k', 's']);
    expect(pressesOf('Alt+LeftArrow')[0]).toMatchObject({ key: 'ArrowLeft', altKey: true });
    expect(pressesOf('Ctrl+,')[0]).toMatchObject({ key: ',', ctrlKey: true });
    expect(pressesOf('/')[0]).toMatchObject({ key: '/', ctrlKey: false });
    expect(pressesOf('Ctrl++')[0]).toMatchObject({ key: '+', ctrlKey: true });
  });

  it('is written back the same way', () => {
    for (const text of ['Ctrl+Shift+P', 'F1', 'Alt+LeftArrow', 'Ctrl+,', '/', 'f', 'Escape', 'Ctrl+Alt+B']) expect(keyText(press(text)), text).toBe(text);
  });
});

describe('a key press', () => {
  it('does what the list says', () => {
    expect(on('Ctrl+P')).toEqual({ run: 'open' });
    expect(on('/')).toEqual({ run: 'open' });
    expect(on('Ctrl+Shift+P')).toEqual({ run: 'commands' });
    expect(on('F1')).toEqual({ run: 'commands' });
    expect(on('Alt+LeftArrow')).toEqual({ run: 'back' });
    expect(on('Ctrl+,')).toEqual({ run: 'settings' });
    // Cmd on a Mac counts as Ctrl
    expect(on({ ...press('Ctrl+P'), ctrlKey: false, metaKey: true })).toEqual({ run: 'open' });
    // a keyboard where / needs Shift, and a caps lock
    expect(on({ ...press('/'), shiftKey: true })).toEqual({ run: 'open' });
    expect(on({ ...press('f'), key: 'F' })).toEqual({ run: 'fit' });
  });

  it('that is in no list is left alone', () => {
    for (const key of ['Ctrl+C', 'Ctrl+F', 'a', 'Enter', 'Alt+F', 'Ctrl+Alt+P', 'Ctrl+/', 'Ctrl+Shift+,', 'Shift+F1']) expect(on(key), key).toBeUndefined();
  });

  it('does not get in the way of typing', () => {
    for (const key of ['/', '[', 'f']) expect(on(key, { typing: true }), key).toBeUndefined();
    expect(on('Ctrl+P', { typing: true })).toEqual({ run: 'open' });
    expect(on('Escape', { typing: true })).toEqual({ run: 'close' });
  });

  it('does nothing to the page behind an open box, unless it has Ctrl', () => {
    for (const key of ['/', '[', 'f']) expect(on(key, { over: true }), key).toBeUndefined();
    expect(on('Escape', { over: true })).toEqual({ run: 'close' });
    expect(on('Ctrl+Shift+P', { over: true })).toEqual({ run: 'commands' });
  });

  it('with Ctrl, Alt or an F key is VS Code\'s own inside VS Code', () => {
    for (const key of ['Ctrl+P', 'F1', 'Alt+LeftArrow', 'Ctrl+,', 'Ctrl+K']) expect(on(key, { inEditor: true }), key).toBeUndefined();
    expect([on('/', { inEditor: true }), on('[', { inEditor: true }), on('Escape', { inEditor: true })]).toEqual([{ run: 'open' }, { run: 'back' }, { run: 'close' }]);
  });
});

describe('a key press on a Mac', () => {
  const mac = { mac: true };
  it('with Option and an arrow goes a word further in a field, and back a page outside of it', () => {
    expect(on('Alt+LeftArrow', { ...mac, typing: true })).toBeUndefined();
    expect(on('Alt+LeftArrow', mac)).toEqual({ run: 'back' });
    expect(keyResult([{ id: 'menus', keys: ['Alt+F10'] }], press('Alt+F10'), { typing: true, over: false, inEditor: false, ...mac })).toEqual({ run: 'menus' });
    // elsewhere it is Back in a field too, as in VS Code
    expect(on('Alt+LeftArrow', { typing: true })).toEqual({ run: 'back' });
    expect(on({ ...press('Ctrl+P'), ctrlKey: false, metaKey: true }, { ...mac, typing: true })).toEqual({ run: 'open' });
  });

  it('is known by the key when Option makes another sign of it, and only there', () => {
    const list: Bound[] = [{ id: 'second', keys: ['Ctrl+Alt+B'] }];
    const e: Press = { key: '\u222b', code: 'KeyB', ctrlKey: false, metaKey: true, altKey: true, shiftKey: false };
    const at = { typing: false, over: false, inEditor: false };
    expect(keyResult(list, e, { ...at, ...mac })).toEqual({ run: 'second' });
    // AltGr with a letter types a sign on many keyboards, and is Ctrl and Alt together
    expect(keyResult(list, { ...e, key: '\u201d', ctrlKey: true, metaKey: false }, at)).toBeUndefined();
  });
});

describe('the keys that are named', () => {
  const close: Bound = { id: 'close', keys: ['Ctrl+F4', 'Ctrl+W'] };
  it('leave out those that a browser keeps for itself, also as the second of two', () => {
    expect(keysShown(close, { inEditor: false, inApp: false })).toEqual([]);
    expect(keysShown({ id: 'theme', keys: ['Ctrl+K Ctrl+T'] }, { inEditor: false, inApp: false })).toEqual([]);
    expect(keysShown({ id: 'next', keys: ['Ctrl+PageDown', 'n'] }, { inEditor: false, inApp: false })).toEqual(['n']);
    expect(keysShown({ id: 'open', keys: ['Ctrl+P', 'Ctrl+Shift+E'] }, { inEditor: false, inApp: false })).toEqual(['Ctrl+P', 'Ctrl+Shift+E']);
  });
  it('are all there in the window of lay, and only the plain ones inside VS Code', () => {
    expect(keysShown(close, { inEditor: false, inApp: true })).toEqual(['Ctrl+F4', 'Ctrl+W']);
    expect(keysShown({ id: 'open', keys: ['Ctrl+P', '/'] }, { inEditor: true, inApp: false })).toEqual(['/']);
  });
});

describe('two keys after each other', () => {
  it('wait for the second one', () => {
    expect(on('Ctrl+K')).toEqual({ wait: 'Ctrl+K' });
    expect(on('Ctrl+S', { waiting: 'Ctrl+K' })).toEqual({ run: 'keys' });
    expect(on('f', { waiting: 'Ctrl+K' })).toEqual({ run: 'shut' });
    // as in VS Code, Ctrl may still be held down
    expect(on('Ctrl+K', { typing: true })).toEqual({ wait: 'Ctrl+K' });
    expect(on('f', { waiting: 'Ctrl+K', typing: true })).toEqual({ run: 'shut' });
  });

  it('say so when they are no command, and do nothing else', () => {
    expect(on('Ctrl+P', { waiting: 'Ctrl+K' })).toEqual({ none: 'Ctrl+K Ctrl+P' });
    expect(on('Escape', { waiting: 'Ctrl+K' })).toEqual({ none: undefined });
  });

  it('do not end because Ctrl or Shift goes down for the second one', () => {
    for (const key of ['Control', 'Shift', 'Alt', 'Meta']) {
      const down = { key, ctrlKey: key === 'Control', metaKey: false, altKey: false, shiftKey: false };
      expect(keyResult(LIST, down, { typing: false, over: false, inEditor: false, waiting: 'Ctrl+K' }), key).toBeUndefined();
    }
  });

  it('reads a real key event, whose parts are not its own properties', () => {
    class Event {
      get key() { return 'k'; }
      get ctrlKey() { return true; }
      get metaKey() { return false; }
      get altKey() { return false; }
      get shiftKey() { return false; }
    }
    const list = [{ id: 'keys', keys: ['Ctrl+K Ctrl+S'] }];
    expect(keyResult(list, new Event(), { typing: false, over: false, inEditor: false })).toEqual({ wait: 'Ctrl+K' });
    expect(keyResult(list, new Event(), { typing: false, over: false, inEditor: false, waiting: 'Ctrl+K' })).toEqual({ none: 'Ctrl+K Ctrl+K' });
  });
});
