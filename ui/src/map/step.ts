/** Going from box to box on a map with the arrow keys. Pure (unit tested). */
export interface StepBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const WAY: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** Where the name of a box stands: an open one has its name at the top. */
const nameOf = (b: StepBox) => ({ x: b.x + Math.min(b.w, 160) / 2, y: b.y + Math.min(b.h, 28) / 2 });

/** The box to go to: the nearest on that side, or the one at the top left when none is picked. */
export function nextBox(boxes: readonly StepBox[], from: string | null | undefined, key: string): string | undefined {
  const [dx, dy] = WAY[key] ?? [0, 0];
  const start = boxes.find((b) => b.id === from);
  if (!start) return [...boxes].sort((a, b) => a.x + a.y - (b.x + b.y) || b.w * b.h - a.w * a.h)[0]?.id;
  const at = nameOf(start);
  let best = start.id;
  let least = Infinity;
  for (const b of boxes) {
    const to = nameOf(b);
    const [x, y] = [to.x - at.x, to.y - at.y];
    const ahead = x * dx + y * dy;
    if (b === start || ahead < 4) continue;
    // what lies aside counts double: straight on comes first
    const far = ahead + 2 * Math.abs(x * dy + y * dx);
    if (far < least) [best, least] = [b.id, far];
  }
  return best;
}

export const isStep = (key: string): boolean => key in WAY;
