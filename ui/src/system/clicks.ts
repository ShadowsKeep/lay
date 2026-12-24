/** What a double click on a box of the System map opens. Pure (unit tested). */
import type { SystemNode } from '../../../src/system/types';
import type { PageRef } from '../pages';
import type { Place } from './focus';

export type Opens =
  | { page: PageRef }
  /** One step deeper on the map. */
  | { place: Place }
  /** The rest of a list that was cut. */
  | { unfold: string }
  /** The parts a box stands for, in the panel. */
  | { list: { title: string; ids: string[] } }
  /** A box that holds others: open or closed. */
  | { fold: string };

/** `box`: what a box of the overview stands for. `holds`: a box of the whole map that has others in it. */
export function opens(node: SystemNode, box?: { go?: Place; more?: string; list?: string[]; title?: string }, holds = false): Opens | undefined {
  if (box?.more) return { unfold: box.more };
  if (box?.list) return { list: { title: box.title ?? node.name, ids: box.list } };
  if (holds) return { fold: node.id };
  if (node.kind === 'function' || node.kind === 'endpoint') return { page: { kind: 'function', id: node.id } };
  if (node.kind === 'object') return { page: { kind: 'fields', id: node.id } };
  return box?.go ? { place: box.go } : undefined;
}
