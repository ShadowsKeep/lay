/** Every problem lay knows, in the code and between the parts: one list for the page, its filters and the panel. */
import { useMemo } from 'preact/hooks';
import type { IssueSeverity } from '../../../src/model/types';
import { api } from '../api';
import { shared } from '../shared';
import { useSystem } from '../system/data';
import { useStore } from '../state';
import { countsOf, missingOf, narrowed, problemsOf, type Narrowed, type Problem } from './problems';

const MOST = 5000;
const useCodeProblems = shared(() => api.issues({ severity: ['error', 'warn', 'info'], limit: MOST }));

export interface KnownProblems {
  list: Problem[];
  loading: boolean;
  error?: string;
  /** What the list lacks: the half that is still being read, or could not be read. */
  missing: string[];
  /** More were found in the code than are asked for: the least important are left out. */
  more: number;
  /** What is wrong with lay.rules.json. */
  rulesErrors: string[];
}

export function useProblems(): KnownProblems {
  const { data, error, loading } = useCodeProblems();
  const parts = useSystem();
  const { model } = parts;
  const list = useMemo(() => problemsOf(data?.issues ?? [], model?.issues ?? []), [data, model]);
  const missing = missingOf({ read: !!data, error }, { read: !!model, error: parts.error?.message });
  return { list, loading: (loading && !data) || (!model && !parts.error), error: error ?? parts.error?.message, missing, more: data ? Math.max(0, data.total - data.issues.length) : 0, rulesErrors: data?.rulesErrors ?? [] };
}

/** What the Problems page and its side bar show of them. */
export function useNarrowed(): Narrowed {
  const { list } = useProblems();
  const filter = useStore((s) => s.broken);
  return useMemo(() => narrowed(list, filter), [list, filter]);
}

const NONE = { error: 0, warn: 0, info: 0 };

/** How many there are between the parts: asked for once those have been read, so that the count is the same on every page. The counts in the code come with the scan. */
export function usePartProblems(): Record<IssueSeverity, number> {
  const read = useStore((s) => s.meta?.parts?.state === 'ready');
  const issues = useSystem(read).model?.issues;
  return useMemo(() => (issues ? countsOf(problemsOf([], issues)) : NONE), [issues]);
}
