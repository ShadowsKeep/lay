/** The pages of the System place that are not the map: functions and routes, fields, timers. */
import { useWithTraffic } from '../live/useLive';
import { useLeftMeanwhile } from '../frame/use';
import type { PageRef } from '../pages';
import { back, closePage, openPage, useStore } from '../state';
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
  const quiet = useLeftMeanwhile(there !== 'here', pageKey(page));
  const canGoBack = useStore((s) => s.historyIndex > 0);
  const onBack = canGoBack ? back : undefined;
  return (
    <div class="system-view" tabIndex={-1}>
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
