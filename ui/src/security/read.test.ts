import { describe, expect, it } from 'vitest';
import type { ReportRow, SecurityAnswer } from '../../../src/security/types';
import { ApiRequestError } from '../api';
import { createSecurityData, isComing, type SecurityButton } from './data';
import { createRead, onePress } from './read';
import { packageAt } from './view';

const KEY = 'npm/@acme/ui@1.0.0';
const settled = () => new Promise((r) => setTimeout(r));

/** What is there to be read: a question on the overview, or the row a snooze is about. */
const kinds = {
  question: {
    button: 'check',
    body: (yes: string) => ({ yes }),
    markIn: (answer: SecurityAnswer) => answer.offer?.mark,
    shows: (mark?: string) => ({ groups: [], ...(mark && { offer: { mark } }) }),
  },
  snooze: {
    button: 'snooze',
    body: (mark: string) => ({ row: KEY, mark, until: '2027-01-01', reason: 'why' }),
    markIn: (answer: SecurityAnswer) => packageAt(answer, KEY)?.row?.mark,
    shows: (mark?: string) => ({ groups: mark ? [{ id: 'used', title: 'USED', rows: [{ key: KEY, mark } as ReportRow] }] : [] }),
  },
} as const;

describe('one press', () => {
  const stopped = (event: object): boolean => {
    const done: string[] = [];
    onePress({ preventDefault: () => done.push('prevented'), stopPropagation: () => done.push('stopped'), ...event } as unknown as MouseEvent);
    expect([0, 2]).toContain(done.length);
    return done.length > 0;
  };

  it('is a double click, or Enter held down: only its start counts', () => {
    // 0: from the keyboard or a screen reader
    expect([0, 1, 2, 3].map((detail) => stopped({ detail }))).toEqual([false, false, true, true]);
    expect([{ key: 'Enter', repeat: false }, { key: 'Enter', repeat: true }, { key: 'a', repeat: true }].map(stopped)).toEqual([false, true, false]);
  });
});

describe.each(['question', 'snooze'] as const)('a press is the answer to the %s that was read', (kind) => {
  const { button, body, markIn, shows } = kinds[kind];

  /** lay, with what it would ask or show now. It does what a press is for only when the mark is that of now. */
  function lay(mark?: string) {
    const server = { mark, fails: undefined as ApiRequestError | undefined, readFails: false, slow: undefined as Promise<void> | undefined, accepted: [] as unknown[], pressed: 0 };
    const answer = () => ({ snoozed: { rows: [] }, gone: { rows: [] }, ...shows(server.mark) }) as unknown as SecurityAnswer;
    const ask = async (path: '' | `/${SecurityButton}`, sent?: { yes?: string; mark?: string }) => {
      if (path) server.pressed++;
      else await server.slow;
      if (path ? server.fails : server.readFails) throw server.fails ?? new ApiRequestError(0, 'lay does not answer');
      if (path === `/${button}`) {
        const given = sent?.yes ?? sent?.mark;
        if (given === undefined || given !== server.mark) throw new ApiRequestError(409, 'it has changed, so read it again');
        server.accepted.push(given);
        server.mark = undefined;
      }
      return answer();
    };
    return { server, ask };
  }
  /** A page that shows it, drawn anew with every answer. */
  async function open({ ask }: Pick<ReturnType<typeof lay>, 'ask'>) {
    const data = createSecurityData(ask);
    data.need();
    await settled();
    const read = createRead(data, markIn);
    data.subscribe(read.see);
    read.see();
    return {
      data,
      press: () => read.press(button, body),
      /** What a live update does. */
      async hears() {
        data.refresh();
        await settled();
      },
    };
  }
  async function start(mark?: string) {
    const { server, ask } = lay(mark);
    const page = await open({ ask });
    const press = async () => {
      const done = await page.press();
      await settled();
      return done;
    };
    const changes = async (to?: string) => {
      server.mark = to;
      await page.hears();
    };
    return { page, data: page.data, server, ask, press, changes };
  }

  it('and does what it is for when nothing has changed', async () => {
    const { press, server } = await start('one');
    expect(await press()).toBe(true);
    expect(server.accepted).toEqual(['one']);
  });

  it('is refused when it changed since, on the screen or not, and the next one is the answer to what is shown with the refusal', async () => {
    for (const heard of [true, false]) {
      const { press, changes, server, data } = await start('one');
      if (heard) await changes('two');
      server.mark = 'two';
      expect(await press()).toBe(false);
      expect(data.get().refused?.why).toBe('it has changed, so read it again');
      expect(server.accepted).toEqual([]);
      expect(await press()).toBe(true);
      expect(server.accepted).toEqual(['two']);
    }
  });

  it.each([
    ['lay did not answer', 0],
    ['something went wrong in lay', 500],
    ['the request was wrong', 400],
  ])('stays the answer to the old one after a press when %s', async (_what, status) => {
    const { press, changes, server } = await start('one');
    server.fails = new ApiRequestError(status, 'no');
    expect(await press()).toBe(false);
    server.fails = undefined;
    await changes('two');
    expect(await press()).toBe(false);
    expect(server.accepted).toEqual([]);
    expect(await press()).toBe(true);
    expect(server.accepted).toEqual(['two']);
  });

  it('works at the second try when lay did not answer and nothing has changed', async () => {
    const { press, server } = await start('one');
    server.fails = new ApiRequestError(0, 'lay does not answer');
    await press();
    server.fails = undefined;
    expect(await press()).toBe(true);
    expect(server.accepted).toEqual(['one']);
  });

  it('is refused again when it changes once more after a refusal', async () => {
    const { press, changes, server } = await start('one');
    server.mark = 'two';
    expect(await press()).toBe(false);
    for (const [next, after] of [['three', 'four'], ['five', 'six']]) {
      await changes(next);
      expect(await press()).toBe(false);
      await changes(after);
      expect(await press()).toBe(false);
    }
    expect(server.accepted).toEqual([]);
    expect(await press()).toBe(true);
    expect(server.accepted).toEqual(['six']);
  });

  it('stays the answer to the old one while the new one cannot be read', async () => {
    const { press, changes, server, data } = await start('one');
    server.mark = 'two';
    server.readFails = true;
    expect(await press()).toBe(false);
    expect(data.get().error).toBe('lay does not answer');
    expect(await press()).toBe(false);
    server.readFails = false;
    // the first answer after the refusal is the one that is shown with it, however late it comes
    await changes('three');
    await changes('four');
    expect(await press()).toBe(false);
    expect(server.accepted).toEqual([]);
    expect(await press()).toBe(true);
    expect(server.accepted).toEqual(['four']);
  });

  it('cannot be given while the answer that says what has changed is on its way', async () => {
    const { page, server, changes, press } = await start('one');
    server.mark = 'two';
    expect(isComing(page.data.get())).toBe(false);
    let come = (): void => {};
    server.slow = new Promise((r) => (come = r));
    expect(await page.press()).toBe(false);
    expect([page.data.get().refused?.why, isComing(page.data.get())]).toEqual(['it has changed, so read it again', true]);
    expect(await page.press()).toBe(false);
    expect(server.pressed).toBe(1);
    come();
    await settled();
    expect(isComing(page.data.get())).toBe(false);
    // when it does not come either, the button can be pressed again
    await changes('three');
    server.readFails = true;
    expect(await press()).toBe(false);
    expect(isComing(page.data.get())).toBe(false);
    expect(server.accepted).toEqual([]);
  });

  it('is sent once, however fast it is pressed again, and the second press changes nothing', async () => {
    const { press, changes, server } = await start('one');
    server.fails = new ApiRequestError(0, 'lay does not answer');
    expect(await Promise.all([press(), press(), press()])).toEqual([false, false, false]);
    expect(server.pressed).toBe(1);
    server.fails = undefined;
    await changes('two');
    expect(await press()).toBe(false);
    expect(server.accepted).toEqual([]);
  });

  it('is not the answer to a new one because another button was pressed, refused or not', async () => {
    const { press, server, data } = await start('one');
    server.mark = 'two';
    await data.press('settings', { daily: true });
    expect(await press()).toBe(false);
    expect(server.accepted).toEqual([]);
    server.mark = 'three';
    // "Check Now" of the header and of the commands has read nothing
    await data.press(button, { row: KEY });
    await settled();
    expect(data.get().refused?.why).toBeDefined();
    expect(await press()).toBe(false);
    expect(server.accepted).toEqual([]);
  });

  it('is refused also when it was away for a moment and came back as another one', async () => {
    const { press, changes, server } = await start('one');
    await changes(undefined);
    await changes('two');
    expect(await press()).toBe(false);
    expect(server.accepted).toEqual([]);
    expect(await press()).toBe(true);
  });

  it('is refused when there is nothing any more, and what comes after that has to be read first', async () => {
    const { press, changes, server } = await start('one');
    server.mark = undefined;
    expect(await press()).toBe(false);
    await changes('two');
    expect(await press()).toBe(false);
    expect(server.accepted).toEqual([]);
    expect(await press()).toBe(true);
  });

  it('does nothing while there was nothing to read yet, and what comes then is read for the first time', async () => {
    const { press, changes, server } = await start();
    expect(await press()).toBe(false);
    expect(server.pressed).toBe(0);
    await changes('one');
    expect(await press()).toBe(true);
    // the same after a yes: the next question is a new one
    await changes('two');
    expect(await press()).toBe(true);
    expect(server.accepted).toEqual(['one', 'two']);
  });

  it('in a second window counts for what that one shows', async () => {
    const { press, server, ask } = await start('one');
    const other = await open({ ask });
    server.mark = 'two';
    expect(await press()).toBe(false);
    expect(await other.press()).toBe(false);
    await settled();
    expect(server.accepted).toEqual([]);
    expect(await press()).toBe(true);
    expect(await other.press()).toBe(false);
    expect(server.accepted).toEqual(['two']);
  });

  it('is the answer to what is there when the page is opened again', async () => {
    const { press, changes, server, data } = await start('one');
    server.mark = 'two';
    await press();
    data.forget();
    await changes('three');
    const again = createRead(data, markIn);
    again.see();
    expect(await again.press(button, body)).toBe(true);
    expect(server.accepted).toEqual(['three']);
  });
});
