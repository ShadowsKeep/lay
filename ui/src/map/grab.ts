/** Both maps are moved and zoomed by hand in the same way: one pointer moves the map, two fingers that part make it larger. */
import type { RefObject } from 'preact';
import { useRef } from 'preact/hooks';

export interface Transform {
  x: number;
  y: number;
  k: number;
}

interface Point {
  x: number;
  y: number;
}

/** The middle of the fingers, and how far apart they are: 0 for one. */
export interface Grip extends Point {
  gap: number;
}

export function gripOf([a, b = a]: readonly Point[]): Grip {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.hypot(a.x - b.x, a.y - b.y) };
}

/** Where the map is after the fingers went from one place to another: what was between them stays between them. */
export function followed(t: Transform, from: Grip, to: Grip, min: number, max: number): Transform {
  const k = from.gap && to.gap ? Math.min(max, Math.max(min, (t.k * to.gap) / from.gap)) : t.k;
  return { k, x: to.x - (from.x - t.x) * (k / t.k), y: to.y - (from.y - t.y) * (k / t.k) };
}

export interface Grab {
  svg: RefObject<SVGSVGElement | null>;
  /** Where the map is now. */
  tf: { readonly current: Transform };
  moveTo: (next: Transform) => void;
  min: number;
  max: number;
  /** The class of the map while it moves. */
  moving: string;
}

/** Moves the map only after a few pixels, and swallows the click that ends a move. */
export function useGrab({ svg, tf, moveTo, min, max, moving }: Grab) {
  const fingers = useRef(new Map<number, Point>());
  const start = useRef<{ tf: Transform; grip: Grip } | null>(null);
  const moved = useRef(false);
  const swallow = useRef(false);
  /** As the map sees it: from its own corner. */
  const grip = (): Grip => {
    const { left, top } = svg.current!.getBoundingClientRect();
    const g = gripOf([...fingers.current.values()]);
    return { ...g, x: g.x - left, y: g.y - top };
  };
  const begin = () => (start.current = fingers.current.size ? { tf: tf.current, grip: grip() } : null);
  const end = (e: PointerEvent) => {
    if (!fingers.current.delete(e.pointerId)) return;
    begin();
    if (fingers.current.size) return;
    swallow.current = moved.current;
    moved.current = false;
    svg.current?.classList.remove(moving);
  };
  const on = {
    onPointerDown: (e: PointerEvent) => {
      if (e.button !== 0 || fingers.current.size === 2) return;
      if (e.isPrimary) fingers.current.clear();
      swallow.current = false;
      fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      begin();
    },
    onPointerMove: (e: PointerEvent) => {
      const s = start.current;
      if (!s || !fingers.current.has(e.pointerId)) return;
      fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const now = grip();
      if (!moved.current && Math.abs(now.x - s.grip.x) + Math.abs(now.y - s.grip.y) + Math.abs(now.gap - s.grip.gap) > 4) {
        moved.current = true;
        svg.current?.classList.add(moving);
      }
      if (!moved.current) return;
      try {
        svg.current?.setPointerCapture(e.pointerId);
      } catch {
        /* the pointer is gone already */
      }
      moveTo(followed(s.tf, s.grip, now, min, max));
    },
    onPointerUp: end,
    onPointerCancel: end,
    onClickCapture: (e: MouseEvent) => {
      if (!swallow.current) return;
      swallow.current = false;
      e.stopPropagation();
      e.preventDefault();
    },
  };
  return { on, moved };
}
