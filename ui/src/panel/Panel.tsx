/** The panel under the page: details of what is picked, problems, and live calls. */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Observation } from '../../../src/live/types';
import type { IssueSeverity } from '../../../src/model/types';
import { Edge } from '../frame/Edge';
import { emptiedByEscape } from '../frame/FilterField';
import { Icon } from '../frame/icons';
import { CommandButton } from '../frame/TitleRow';
import { createLiveApi } from '../live/api';
import { UNMATCHED_TEXT } from '../live/LiveFeed';
import { LivePanel } from '../live/LivePanel';
import { LiveToolbar } from '../live/LiveToolbar';
import { useLive } from '../live/useLive';
import { PAGES } from '../pages';
import { activePage, hasDetailsColumn, openPage, panelShown, setPanelTab, setSetting, useStore, type PanelTab } from '../state';
import { useSystem } from '../system/data';
import { errorMessage, fmtNum } from '../util';
import { NodeDetailPanel } from '../system/Detail';
import { openCode, showOnMap } from '../system/PartsTree';
import { screen, useScreen } from '../system/screen';
import { useProblems, type KnownProblems } from './data';
import { PanelTabs } from './PanelTabs';
import { ProblemList, TONE } from './ProblemList';
import { shownProblems } from './problems';
import '../system/system.css';

const TABS: ReadonlyArray<readonly [PanelTab, string]> = [
  ['problems', 'Problems'],
  ['details', 'Details'],
  ['live', 'Live Calls'],
];

/** The filter stays when the panel is closed. */
const kept: { text: string; show: Record<IssueSeverity, boolean> } = { text: '', show: { error: true, warn: true, info: true } };

export function Panel() {
  const besides = useStore(hasDetailsColumn);
  const tab = useStore(panelShown);
  const full = useStore((s) => s.panelFull);
  // the details of code have a column of their own
  const tabs = TABS.filter(([id]) => id !== 'details' || !besides);
  const problems = useProblems();
  const [text, setText] = useState(kept.text);
  const [show, setShow] = useState(kept.show);
  kept.text = text;
  kept.show = show;
  return (
    <section class="panel" aria-label="Panel">
      {full ? null : <Edge which="panel" label="Panel size" />}
      <header class="panel-h">
        <PanelTabs tabs={tabs} on={tab} choose={setPanelTab} more={(id) => (id === 'problems' && problems.list.length ? <span class="badge">{problems.list.length}</span> : null)} />
        <span class="grow" />
        {tab === 'problems' ? (
          <>
            <input class="panel-filter" type="text" value={text} placeholder="Filter (e.g. text, !text)" aria-label="Filter the problems" spellcheck={false} autocomplete="off" onInput={(e) => setText(e.currentTarget.value)} onKeyDown={emptiedByEscape(text, setText)} />
            {(['error', 'warn', 'info'] as const).map((s) => (
              <button key={s} class={`icon-button tone-${s}`} aria-pressed={show[s]} aria-label={SHOW[s]} title={SHOW[s]} onClick={() => setShow({ ...show, [s]: !show[s] })}>
                <Icon name={TONE[s]} />
              </button>
            ))}
          </>
        ) : null}
        <CommandButton id="workbench.action.toggleMaximizedPanel" name={full ? 'down' : 'up'} label={full ? 'Restore Panel Size' : 'Maximize Panel Size'} />
        <CommandButton id="workbench.action.togglePanel" name="close" label="Hide Panel" />
      </header>
      <div class="panel-body" role="tabpanel" aria-label={TABS.find(([id]) => id === tab)![1]}>
        {tab === 'details' ? <Details /> : tab === 'problems' ? <Problems {...problems} text={text} show={show} clear={() => (setText(''), setShow({ error: true, warn: true, info: true }))} /> : <LiveCalls />}
      </div>
    </section>
  );
}

const SHOW: Record<IssueSeverity, string> = { error: 'Show Errors', warn: 'Show Warnings', info: 'Show Notes' };

// ------------------------------------------------------------------ details

function Details() {
  const page = useStore(activePage);
  const details = useScreen((s) => (s?.active ? s.details : undefined));
  const subject = useScreen((s) => s?.subject);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [subject, page?.kind, page?.id]);
  const about = page && PAGES[page.kind].subject === 'part' ? page.id : undefined;
  const shown = page?.kind === 'system' ? details?.() : about ? <PartDetails id={about} /> : null;
  return (
    <div class="panel-scroll system-view" ref={body}>
      {shown ?? <p class="panel-note">Pick a part or a line on the System map to see its details here.</p>}
    </div>
  );
}

function PartDetails({ id }: { id: string }) {
  const { model, index } = useSystem();
  if (!model || !index?.byId.has(id)) return <p class="panel-note">Nothing is known about this part now.</p>;
  return (
    <NodeDetailPanel
      model={model}
      index={index}
      id={id}
      actions={{ goNode: showOnMap, pickLink: showOnMap, openCode, openFunction: (f) => openPage({ kind: 'function', id: f }), openFields: (o) => openPage({ kind: 'fields', id: o }) }}
    />
  );
}

// ------------------------------------------------------------------ problems

function Problems({ list, loading, error, missing, more, text, show, clear }: KnownProblems & { text: string; show: Record<IssueSeverity, boolean>; clear: () => void }) {
  const shown = useMemo(() => shownProblems(list, text, show), [list, text, show]);
  if (loading && !list.length) return <p class="panel-note">Reading the problems…</p>;
  if (!shown.length)
    return (
      <p class="panel-note">
        {error ? (
          `The problems could not be read: ${error}`
        ) : list.length ? (
          <>
            No results found with the filter.{' '}
            <button class="text-link" onClick={clear}>
              Clear Filters
            </button>
          </>
        ) : (
          'No problems have been found in this project.'
        )}
      </p>
    );
  return (
    <>
      {missing.map((m) => (
        <p key={m} class="panel-note" role="status">
          {m}
        </p>
      ))}
      <ProblemList label="Problems" list={shown} all={list} by="file">
        {more ? <p class="panel-note">{fmtNum(more)} more are not listed.</p> : null}
      </ProblemList>
    </>
  );
}

// ------------------------------------------------------------------ live calls

/** A part or a link on the System map, which opens for it. */
function toPlace(id: string): void {
  const now = screen.get();
  if (now?.active && now.view) {
    if (now.view.nodes.some((n) => n.id === id) || !id.includes('|')) now.act.goNode(id);
    else now.act.goLink(id);
  } else openPage({ kind: 'system' }, false, { system: id });
}

const calls = createLiveApi();
let latest: AbortController | undefined;
/** Goes to where a call belongs, or says why it has no place. */
async function onTheMap(call: Observation): Promise<string> {
  latest?.abort();
  const mine = (latest = new AbortController());
  try {
    const { id, reason } = await calls.where(call, mine.signal);
    if (mine.signal.aborted) return '';
    if (id) toPlace(id);
    return id ? '' : `Not on the map: ${(reason && UNMATCHED_TEXT[reason]) || 'lay does not know where it belongs'}.`;
  } catch (e) {
    return mine.signal.aborted ? '' : errorMessage(e);
  }
}

function LiveCalls() {
  const liveOn = useStore((s) => s.liveOn);
  const live = useLive(liveOn);
  if (!liveOn)
    return (
      <p class="panel-note">
        Live traffic is off.{' '}
        <button class="text-link" onClick={() => setSetting('live.enabled', true)}>
          Turn it on
        </button>
      </p>
    );
  return (
    <div class="panel-live system-view">
      <LiveToolbar live={live} overlayOn={liveOn} onOverlayOn={(on) => setSetting('live.enabled', on)} />
      <LivePanel live={live} onPickLink={toPlace} onPickCall={onTheMap} />
    </div>
  );
}
