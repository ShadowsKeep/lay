/** What the server says about the security check: asked for once, shared by the icon, the side bar and the pages, and answered anew by every button. */
import { useEffect, useReducer } from 'preact/hooks';
import type { SecurityAnswer } from '../../../src/security/types';
import { ApiRequestError, api } from '../api';
import { errorMessage } from '../util';

export type SecurityButton = 'check' | 'snooze' | 'unsnooze' | 'settings';
/** What a button sends. `row`: the package it is about. */
export type Pressed = { row?: string; [field: string]: unknown };

export interface SecurityData {
  answer?: SecurityAnswer;
  loading: boolean;
  /** Why the last question had no answer. What is shown is then from before. */
  error?: string;
  /** The button that waits for its answer. */
  waits?: SecurityButton;
  /**
   * The last button did nothing, and why. `row`: it was about this package alone. `unread`: the mark it sent, when lay
   * said no because something else is true now. `next`: the first answer after it, which is shown together with `why`.
   */
  refused?: { button: SecurityButton; row?: string; why: string; unread?: string; next?: SecurityAnswer };
}

/** lay has said that something else is true now, and what that is has not come yet. */
export const isComing = ({ loading, refused }: SecurityData): boolean => loading && refused?.unread !== undefined && !refused.next;

export interface SecuritySource {
  get(): SecurityData;
  subscribe(on: () => void): () => void;
  /** Asks once, however often it is called. */
  need(): void;
  /** Asks again, when it was needed before. */
  refresh(): void;
  /** Whether it did what it is for. `mark`: that of what it is the answer to. */
  press(button: SecurityButton, body: Pressed, mark?: string): Promise<boolean>;
  /** The page that shows why a button did nothing is left. */
  forget(): void;
}

/** How often the page asks how a check goes. */
export const POLL_MS = 2000;

/** `ask`: '' to read, or the path of a button with what it sends. */
export function createSecurityData(ask: (path: '' | `/${SecurityButton}`, body?: object) => Promise<SecurityAnswer>): SecuritySource {
  const listeners = new Set<() => void>();
  let data: SecurityData = { loading: false };
  let needed = false;
  /** Only the answer to the newest question counts. */
  let newest = 0;
  /** Something changed while a button was waiting. */
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const set = (next: SecurityData): void => {
    data = next;
    for (const on of [...listeners]) on();
    pollIfBusy();
  };
  const pollIfBusy = (): void => {
    clearTimeout(timer);
    if (data.answer?.busy && !data.loading && !data.waits && listeners.size > 0) timer = setTimeout(read, POLL_MS);
  };
  const read = (): void => {
    needed = true;
    if (data.waits) {
      again = true;
      return;
    }
    const mine = ++newest;
    set({ ...data, loading: true });
    ask('').then(
      (answer) => mine === newest && set({ answer, loading: false, refused: !data.refused || data.refused.next ? data.refused : { ...data.refused, next: answer } }),
      (e: unknown) => mine === newest && set({ ...data, loading: false, error: errorMessage(e) }),
    );
  };
  return {
    get: () => data,
    subscribe(on) {
      listeners.add(on);
      pollIfBusy();
      return () => {
        listeners.delete(on);
        if (listeners.size === 0) clearTimeout(timer);
      };
    },
    need: () => needed || read(),
    refresh: () => needed && read(),
    async press(button, body, mark) {
      if (data.waits) return false;
      newest++;
      set({ answer: data.answer, loading: false, waits: button });
      try {
        const answer = await ask(`/${button}`, body);
        set({ answer, loading: false });
        return true;
      } catch (e) {
        // what the person saw is not what is true now, or it could not be sent at all
        again = needed;
        const unread = e instanceof ApiRequestError && e.status === 409 ? mark : undefined;
        set({ answer: data.answer, loading: false, refused: { button, ...(body.row !== undefined && { row: body.row }), why: errorMessage(e), ...(unread !== undefined && { unread }) } });
        return false;
      } finally {
        if (again) read();
        again = false;
      }
    },
    forget() {
      const { refused, ...rest } = data;
      if (refused) set(rest);
    },
  };
}

export const securityData = createSecurityData((path, body) => api.security(path, body));

/** For a page that shows `Messages`: what it said about a button is not said again on the next page. */
export const useForget = (id?: string): void => useEffect(() => securityData.forget, [id]);

/** The answer, and a new drawing when it changes. With `need` false it only looks: nothing is asked for. */
export function useSecurity(need = true): SecurityData {
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const shown = securityData.get();
  useEffect(() => {
    const off = securityData.subscribe(() => draw(0));
    if (need) securityData.need();
    if (securityData.get() !== shown) draw(0);
    return off;
  }, [need]);
  return securityData.get();
}
