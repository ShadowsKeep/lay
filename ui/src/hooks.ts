import { useEffect, useRef, useState } from 'preact/hooks';
import { ApiRequestError } from './api';
import { errorMessage } from './util';

export interface AsyncState<T> {
  data: T | undefined;
  error: string | null;
  /** The answer was an error with this status. 0: there was no answer. */
  status?: number;
  loading: boolean;
}

interface Slot<T> extends AsyncState<T> {
  key: string;
}

/**
 * Fetch keyed data. `key` identifies the request (a different key clears old data);
 * `refresh` re-runs the same request but keeps showing the previous data while loading
 * (used for live model updates). `fn` returning null means "nothing to fetch".
 * Stale responses (superseded key/refresh, or unmounted) are ignored.
 */
export function useAsync<T>(fn: () => Promise<T> | null, key: string, refresh: number | string = 0): AsyncState<T> {
  const [slot, setSlot] = useState<Slot<T>>({ key, data: undefined, error: null, loading: true });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    let alive = true;
    const p = fnRef.current();
    if (!p) {
      setSlot({ key, data: undefined, error: null, loading: false });
      return () => {
        alive = false;
      };
    }
    setSlot((prev) =>
      prev.key === key
        ? { key, data: prev.data, error: null, loading: true }
        : { key, data: undefined, error: null, loading: true },
    );
    p.then(
      (data) => {
        if (alive) setSlot({ key, data, error: null, loading: false });
      },
      (e: unknown) => {
        if (alive) setSlot({ key, data: undefined, error: errorMessage(e), status: e instanceof ApiRequestError ? e.status : undefined, loading: false });
      },
    );
    return () => {
      alive = false;
    };
  }, [key, refresh]);
  if (slot.key !== key) return { data: undefined, error: null, loading: true };
  return slot;
}

/** Value that follows `value` after `ms` of quiet. */
export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * Freeze a refresh counter while a view is inactive, so hidden projections do not refetch
 * on every live update; when it becomes active again the latest value flows through.
 */
export function useActiveRev(rev: number, active: boolean): number {
  const ref = useRef(rev);
  if (active) ref.current = rev;
  return ref.current;
}
