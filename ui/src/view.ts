/**
 * Things that run only while they are of use. A browser allows six connections to one address, for all its tabs
 * together, and an event stream holds one for as long as it is open: a tab nobody looks at must not hold any.
 */

const inView = (): boolean => typeof document === 'undefined' || document.visibilityState !== 'hidden';

/** Runs `start` while the browser tab is in view, and what it returned when the tab is hidden. Returns the end of it. */
export function whileInView(start: () => () => void): () => void {
  let stop: (() => void) | undefined;
  const look = () => {
    if (inView()) stop ??= start();
    else if (stop) {
      stop();
      stop = undefined;
    }
  };
  look();
  if (typeof document === 'undefined') return () => stop?.();
  document.addEventListener('visibilitychange', look);
  return () => {
    document.removeEventListener('visibilitychange', look);
    stop?.();
    stop = undefined;
  };
}

/** One thing for all who use it: the first one starts it, the last one stops it. */
export function shared(start: () => () => void): () => () => void {
  let users = 0;
  let stop: (() => void) | undefined;
  return () => {
    if (!users++) stop = start();
    let using = true;
    return () => {
      if (!using) return;
      using = false;
      if (!--users) stop?.();
    };
  };
}
