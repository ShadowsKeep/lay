/** What changed since the version that lay was started with, for the page and its side bar. */
import { useMemo } from 'preact/hooks';
import { api } from '../api';
import { shared } from '../shared';
import { changeSections, type SectionId } from './view';

const useDiff = shared(() => api.diff());

export function useChanges() {
  const { data, error, loading } = useDiff();
  const sections = useMemo(() => (data ? changeSections(data) : []), [data]);
  return { diff: data, sections, error, loading: loading && data === undefined };
}

/** What the open list can do for the side bar. The list puts it here while it is there. */
export const changesList: { show?: (id: SectionId) => void } = {};
