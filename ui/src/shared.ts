/** What lay is asked for once and more than one place of the page shows: a list, its filters and its counts. */
import { useEffect, useReducer } from 'preact/hooks';
import { useStore } from './state';
import { errorMessage } from './util';

export interface Shared<T> {
  /** While it is asked for again, and when that fails, what was there stays. */
  data?: T;
  error?: string;
  loading: boolean;
}

export function shared<T>(load: () => Promise<T>): () => Shared<T> {
  let now: Shared<T> = { loading: true };
  let asked: number | undefined;
  const watchers = new Set<(change: void) => void>();
  const set = (next: Shared<T>) => {
    now = next;
    for (const w of watchers) w();
  };
  const ask = (rev: number) => {
    if (asked === rev) return;
    asked = rev;
    set({ data: now.data, loading: true });
    load().then(
      (data) => asked === rev && set({ data, loading: false }),
      (e: unknown) => asked === rev && set({ data: now.data, error: errorMessage(e), loading: false }),
    );
  };
  return () => {
    const rev = useStore((s) => s.dataRev);
    const [, draw] = useReducer<number, void>((n) => n + 1, 0);
    useEffect(() => {
      watchers.add(draw);
      draw();
      return () => void watchers.delete(draw);
    }, []);
    useEffect(() => ask(rev), [rev]);
    return now;
  };
}
