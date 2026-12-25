/** Typing the start of a name in a list goes to the row with that name, as in VS Code. Pure (unit tested). */

const PAUSE = 800;

/** Puts together what is typed without a pause. Empty: this key is not part of a name. */
export function createTyped(): (key: string, now: number) => string {
  let text = '';
  let last = 0;
  return (key, now) => {
    if (now - last > PAUSE) text = '';
    last = now;
    if ([...key].length !== 1 || (key === ' ' && !text)) return (text = '');
    return (text += key);
  };
}

/** The row to go to, round the end when needed; -1 when there is none. The same letter again and again goes from one to the next. */
export function typedTo(names: readonly string[], at: number, typed: string): number {
  const text = typed.toLowerCase();
  const same = [...text].every((c) => c === text[0]);
  const wanted = same ? text.slice(0, 1) : text;
  for (let i = 0; i < names.length; i++) {
    const to = (Math.max(at, -1) + (same ? 1 : 0) + i + names.length) % names.length;
    if (names[to].toLowerCase().startsWith(wanted)) return to;
  }
  return -1;
}
