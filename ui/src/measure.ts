/** How wide a text is in the page's own font. In tests, without a page, a fixed table gives the same answer everywhere. */

const FONT = '"Segoe WPC", "Segoe UI", system-ui, -apple-system, "Ubuntu", "Droid Sans", sans-serif';

/** Parts of the size of the letters, near those of Segoe UI. */
function about(ch: string): number {
  if (/[ijl.,:;'|!()[\]\s]/.test(ch)) return 0.28;
  if (/[ftr/\-"]/.test(ch)) return 0.37;
  if (/[mwMW@%]/.test(ch)) return 0.88;
  if (/[A-Z&]/.test(ch)) return 0.64;
  return ch.charCodeAt(0) < 0x2e80 ? 0.55 : 1;
}

let pen: CanvasRenderingContext2D | null | undefined;
const known = new Map<string, number>();

export function textWidth(text: string, size = 13): number {
  pen ??= typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (!pen) return [...text].reduce((w, ch) => w + about(ch) * size, 0);
  const key = `${size} ${text}`;
  let w = known.get(key);
  if (w === undefined) {
    pen.font = `${size}px ${FONT}`;
    w = pen.measureText(text).width;
    if (known.size > 20_000) known.clear();
    known.set(key, w);
  }
  return w;
}

/** The text, or as much of it as fits with "…" behind it. */
export function cutTo(text: string, room: number, size = 13): string {
  if (textWidth(text, size) <= room) return text;
  const signs = [...text];
  let [from, to] = [0, signs.length];
  while (from < to) {
    const mid = Math.ceil((from + to) / 2);
    if (textWidth(`${signs.slice(0, mid).join('')}…`, size) <= room) from = mid;
    else to = mid - 1;
  }
  return `${signs.slice(0, from).join('')}…`;
}
