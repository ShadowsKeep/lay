/**
 * What the System map shows now, for everything around it: the side bar, the icons beside the tabs, the path, the
 * panel, the status bar and the commands. The map itself (SystemView) owns all of it and puts it here.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useReducer } from 'preact/hooks';
import type { LiveHandle } from '../live/useLive';
import type { Facts, Place } from './focus';
import type { Selection, SysFilters, ViewGraph } from './graph';

export interface SystemScreen {
  /** The map is the page that is shown. */
  active: boolean;
  /** Every part at once, not the overview with one step at a time. */
  whole: boolean;
  /** Undefined while there is nothing to draw. */
  view?: ViewGraph;
  /** For the overview. */
  facts?: Facts;
  trail: readonly Place[];
  picked?: Selection;
  filters: SysFilters;
  /** Filters that were changed by hand. */
  filtered: boolean;
  finding: boolean;
  live: LiveHandle;
  /** Changes when the details are about something else. */
  subject: string;
  details: () => ComponentChildren;
  act: {
    fit(): void;
    escape(): void;
    step(at: number): void;
    /** Shows a part and picks it. */
    goNode(id: string): void;
    goLink(id: string): void;
    setFilters(next: SysFilters): void;
    resetFilters(): void;
    toWhole(): void;
    toOverview(): void;
    expandAll(): void;
    collapseAll(): void;
    foldAgain(): void;
    find(on: boolean): void;
    nextMatch(by: 1 | -1): void;
  };
}

let now: SystemScreen | undefined;
const listeners = new Set<() => void>();

export const screen = {
  get: (): SystemScreen | undefined => now,
  set(next: SystemScreen | undefined): void {
    now = next;
    for (const on of [...listeners]) on();
  },
};

/** The part of it that `pick` takes, and a new drawing when that changes. */
export function useScreen<T>(pick: (s: SystemScreen | undefined) => T): T {
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const value = pick(now);
  useEffect(() => {
    let last = value;
    const on = () => {
      const next = pick(now);
      if (Object.is(next, last)) return;
      last = next;
      draw(0);
    };
    on();
    listeners.add(on);
    return () => void listeners.delete(on);
  });
  return value;
}
