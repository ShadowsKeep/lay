/**
 * A yes and a snooze are the answer to what a person has read, and that may be older than what stands there now. So the
 * mark is taken when something is first shown, and every press sends that one. Another takes its place only after lay has
 * refused it: that of the next answer, which the person sees together with the refusal.
 */
import { useMemo } from 'preact/hooks';
import type { SecurityAnswer } from '../../../src/security/types';
import { isComing, securityData, type Pressed, type SecurityButton, type SecuritySource } from './data';

/** `markIn`: the mark of what is to be read, where an answer has it. */
type MarkIn = (answer: SecurityAnswer) => string | undefined;

export interface Read {
  /** To be called whenever the page is drawn. */
  see(): void;
  press(button: SecurityButton, body: (mark: string) => Pressed): Promise<boolean>;
}

export function createRead(source: SecuritySource, markIn: MarkIn): Read {
  let mark: string | undefined;
  /** The refusal that was there before, or has given its mark already. */
  let old = source.get().refused;
  const start = (): void => {
    const { answer, refused } = source.get();
    mark = answer && markIn(answer);
    old = refused;
  };
  return {
    see() {
      const { refused } = source.get();
      if (mark === undefined) return start();
      if (!refused?.next || refused === old || refused.unread !== mark) return;
      mark = markIn(refused.next) ?? mark;
      old = refused;
    },
    async press(button, body) {
      if (mark === undefined || isComing(source.get())) return false;
      const done = await source.press(button, body(mark), mark);
      if (done) start();
      return done;
    },
  };
}

export function useRead(markIn: MarkIn): Read {
  const read = useMemo(() => createRead(securityData, markIn), []);
  read.see();
  return read;
}

/** The second click of a double click, or Enter held down, would be the answer to what came after the first: it does nothing. */
export function onePress(e: MouseEvent | KeyboardEvent): void {
  if ('repeat' in e ? !e.repeat || e.key !== 'Enter' : e.detail < 2) return;
  e.preventDefault();
  e.stopPropagation();
}
