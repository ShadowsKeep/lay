/** The model of the parts, asked for once and shared by every page, panel and list that shows some of it. */
import { useEffect, useReducer } from 'preact/hooks';
import { objectTable, rippleFor } from '../../../src/system/ripple';
import type { SystemModel } from '../../../src/system/types';
import type { PageRef } from '../pages';
import { SystemApiError, systemApi } from './api';
import { runChecks, type CheckReport } from './checks';
import { buildFacts, type Facts } from './focus';
import { buildIndex, type SysIndex } from './graph';

export interface SystemData {
  model?: SystemModel;
  /** Worked out from the model when first read. */
  readonly index?: SysIndex;
  readonly facts?: Facts;
  readonly report?: CheckReport;
  loading: boolean;
  /** Why the last question had no answer. The model, if there is one, is then from before. */
  error?: { status: number; message: string };
}

export interface SystemSource {
  get(): SystemData;
  subscribe(on: () => void): () => void;
  /** Asks once, however often it is called. */
  need(): void;
  /** Asks again, when it was needed before. */
  refresh(): void;
}

export function createSystemData(load: (signal: AbortSignal) => Promise<SystemModel>): SystemSource {
  const listeners = new Set<() => void>();
  const indexes = new WeakMap<SystemModel, SysIndex>();
  const facts = new WeakMap<SystemModel, Facts>();
  const reports = new WeakMap<SystemModel, CheckReport>();
  const once = <T,>(kept: WeakMap<SystemModel, T>, model: SystemModel, make: () => T): T => {
    let value = kept.get(model);
    if (!value) kept.set(model, (value = make()));
    return value;
  };
  const indexOf = (model: SystemModel) => once(indexes, model, () => buildIndex(model));
  const dataOf = (d: Pick<SystemData, 'model' | 'loading' | 'error'>): SystemData => ({
    ...d,
    get index() {
      return d.model && indexOf(d.model);
    },
    get facts() {
      const { model } = d;
      return model && once(facts, model, () => buildFacts(model, indexOf(model)));
    },
    get report() {
      const { model } = d;
      return model && once(reports, model, () => runChecks(model, indexOf(model)));
    },
  });

  let data = dataOf({ loading: false });
  let asking: AbortController | undefined;
  const set = (d: Pick<SystemData, 'model' | 'loading' | 'error'>) => {
    data = dataOf(d);
    for (const on of [...listeners]) on();
  };
  const ask = () => {
    asking?.abort();
    const mine = (asking = new AbortController());
    set({ model: data.model, loading: true });
    load(mine.signal).then(
      (model) => mine.signal.aborted || set({ model, loading: false }),
      (e: unknown) =>
        mine.signal.aborted ||
        set({ model: data.model, loading: false, error: { status: e instanceof SystemApiError ? e.status : 0, message: e instanceof Error ? e.message : String(e) } }),
    );
  };
  return {
    get: () => data,
    subscribe(on) {
      listeners.add(on);
      return () => listeners.delete(on);
    },
    need: () => asking || ask(),
    refresh: () => asking && ask(),
  };
}

export const systemData = createSystemData((signal) => systemApi.model(signal));

/** The parts, and a new drawing when they change. With `need` false it only looks: nothing is asked for. */
export function useSystem(need = true): SystemData {
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const shown = systemData.get();
  useEffect(() => {
    const off = systemData.subscribe(() => draw(0));
    if (need) systemData.need();
    if (systemData.get() !== shown) draw(0);
    return off;
  }, [need]);
  return systemData.get();
}

/** The part a page is about. `coming`: a newer answer is on its way, so nobody knows yet that the part is gone. */
export function partOn(page: PageRef, model: SystemModel, coming: boolean): 'here' | 'coming' | 'gone' {
  if (!isGone(page, model)) return 'here';
  return coming ? 'coming' : 'gone';
}

/** Is this page about a part that this model does not have? */
export function isGone(page: PageRef, model: SystemModel): boolean {
  if (!page.id) return false;
  return page.kind === 'fields' ? !objectTable(model, page.id) : page.kind === 'function' && !rippleFor(model, page.id);
}
