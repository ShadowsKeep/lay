/** The pages of the System place that are not the map: functions and routes, fields, timers. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { useWithTraffic } from '../live/useLive';
import type { PageRef } from '../pages';
import { back, closePage, openPage, store, useStore } from '../state';
import { pageKey } from '../tabs';
import { CronPage } from './CronPage';
import { partOn, useSystem } from './data';
import { FunctionsPage } from './FunctionsPage';
import { ObjectTablePage } from './ObjectTablePage';
import { PartsState } from './PartsState';
import { showOnMap } from './PartsTree';
import './system.css';

const openFunction = (id: string | undefined) => openPage(id ? { kind: 'function', id } : { kind: 'function' });
const openFields = (id: string) => openPage({ kind: 'fields', id });

export function PartPages({ page }: { page: PageRef }) {
  const parts = useSystem();
  const { model, asking } = useWithTraffic(parts.model);
  const pending = useStore((s) => s.meta?.parts?.state === 'pending');
  const there = model && partOn(page, model, asking || pending || parts.loading);
  // The page of the functions has the focus as soon as it is opened. While it is read its box keeps it, and when it is
  // there it goes on from that box or from its tab only: the person can be in a menu, the search or a list by then.
  const box = useRef<HTMLDivElement>(null);
  const waits = there !== 'here';
  useLayoutEffect(() => {
    const { search, box: settings, menuAt } = store.state;
    // the tabs of the last time come back late: then the page is new, and the person may be busy
    const busy = search !== null || !!settings || !!menuAt || !!document.activeElement?.closest('.menu-list');
    if (waits && !busy && page.kind === 'function') box.current?.focus({ preventScroll: true });
  }, [page]);
  const waited = useRef('');
  const at = document.activeElement;
  const quiet = !waits && waited.current === pageKey(page) && !!at && at !== document.body && !box.current?.contains(at) && !at.matches('.page-tab.on');
  waited.current = waits ? pageKey(page) : '';
  const canGoBack = useStore((s) => s.historyIndex > 0);
  const onBack = canGoBack ? back : undefined;
  return (
    <div class="system-view" tabIndex={-1} ref={box}>
      {!model ? (
        <PartsState error={parts.error} />
      ) : there !== 'here' ? (
        <div class="waiting" role="status">
          <p>{there === 'gone' ? 'This is no longer in the scan.' : 'Reading your parts again…'}</p>
          <button class="btn" onClick={() => closePage(pageKey(page))}>
            Close the tab
          </button>
        </div>
      ) : page.kind === 'timers' ? (
        <CronPage model={model} onOpenFunction={openFunction} onOpenObject={openFields} onMap={showOnMap} />
      ) : page.kind === 'fields' && page.id ? (
        <ObjectTablePage model={model} objectId={page.id} onBack={onBack} onAll={() => openFunction(undefined)} onOpenFunction={openFunction} />
      ) : (
        <FunctionsPage model={model} selected={page.id} quiet={quiet} onSelect={openFunction} onBack={onBack} onOpenObject={openFields} />
      )}
    </div>
  );
}
