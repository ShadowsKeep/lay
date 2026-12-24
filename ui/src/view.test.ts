import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shared, whileInView } from './view';

let hidden: boolean;
let on: Set<() => void>;
const turn = (h: boolean) => {
  hidden = h;
  for (const f of [...on]) f();
};

beforeEach(() => {
  hidden = false;
  on = new Set();
  vi.stubGlobal('document', {
    get visibilityState() {
      return hidden ? 'hidden' : 'visible';
    },
    addEventListener: (_: string, f: () => void) => on.add(f),
    removeEventListener: (_: string, f: () => void) => on.delete(f),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('something that only runs while the browser tab is in view', () => {
  it('stops when the tab is hidden and starts again when it is back', () => {
    const log: string[] = [];
    const end = whileInView(() => {
      log.push('start');
      return () => log.push('stop');
    });
    turn(false);
    expect(log).toEqual(['start']);
    turn(true);
    turn(true);
    expect(log).toEqual(['start', 'stop']);
    turn(false);
    end();
    turn(true);
    turn(false);
    expect(log).toEqual(['start', 'stop', 'start', 'stop']);
    expect(on.size).toBe(0);
  });

  it('waits when the tab was opened behind another one', () => {
    hidden = true;
    const start = vi.fn(() => () => undefined);
    const end = whileInView(start);
    expect(start).not.toHaveBeenCalled();
    turn(false);
    expect(start).toHaveBeenCalledTimes(1);
    end();
  });
});

describe('something that several places use', () => {
  it('runs once, until the last of them is done', () => {
    const log: string[] = [];
    const use = shared(() => {
      log.push('start');
      return () => log.push('stop');
    });
    const one = use();
    const two = use();
    one();
    one();
    expect(log).toEqual(['start']);
    two();
    expect(log).toEqual(['start', 'stop']);
    use()();
    expect(log).toEqual(['start', 'stop', 'start', 'stop']);
  });
});
