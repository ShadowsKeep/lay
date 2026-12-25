/** The side bar of a place: its pages, and then the parts, the files, the packs or the filters. */
import { CodeShown } from '../map/CodeShown';
import { useRef } from 'preact/hooks';
import { Tree, foldFiles } from '../components/Tree';
import { ChangesSide } from '../changes/ChangesSide';
import { ProblemsSide } from '../panel/ProblemsSide';
import { PAGES, PLACES, type PageKind, type PlaceId } from '../pages';
import { SecuritySide } from '../security/SecuritySide';
import { activePage, keepPage, openPage, placeShown, useStore } from '../state';
import { MapShown } from '../system/MapShown';
import { PacksSide } from '../system/PacksSide';
import { PartsTree } from '../system/PartsTree';
import { useScreen } from '../system/screen';
import { Edge } from './Edge';
import { Icon, type IconName } from './icons';
import { Pane } from './Pane';
import { IconButton } from './TitleRow';

const PAGE_LIST: Partial<Record<PlaceId, ReadonlyArray<readonly [PageKind, IconName]>>> = {
  system: [['system', 'system'], ['function', 'function'], ['timers', 'scheduler'], ['checks', 'ok']],
  code: [['map', 'code'], ['table', 'library'], ['flow', 'endpoint'], ['summary', 'note'], ['cycles', 'reload']],
};

function SystemPanes() {
  const onMap = useStore((s) => activePage(s)?.kind === 'system');
  const filtered = useScreen((s) => !!s?.whole && s.filtered);
  return (
    <>
      <Pane id="parts" title="Parts" fill>
        <PartsTree />
      </Pane>
      {onMap ? (
        <Pane id="shown" title={filtered ? 'Shown on the Map (filtered)' : 'Shown on the Map'}>
          <MapShown />
        </Pane>
      ) : null}
    </>
  );
}

export function SideBar({ over }: { over: boolean }) {
  const place = useStore(placeShown);
  const kind = useStore((s) => activePage(s)?.kind);
  // once shown, the tree of files stays, so that its open folders do too
  const withFiles = place === 'code';
  const files = useRef(false);
  files.current ||= withFiles;
  const pages = PAGE_LIST[place];
  return (
    <aside class={`side-bar${over ? ' over' : ''}`} aria-label={PLACES.find((p) => p.id === place)?.label}>
      <h2 class="side-title">{PLACES.find((p) => p.id === place)?.label}</h2>
      <div class="side-panes">
      {pages ? (
        <Pane key={place} id={place} title="Pages">
          <ul class="rows">
            {pages.map(([k, icon]) => (
              <li key={k}>
                <button class={`row${k === kind ? ' on' : ''}`} aria-current={k === kind ? 'page' : undefined} onClick={() => openPage({ kind: k })} onDblClick={() => keepPage(k)}>
                  <Icon name={icon} />
                  <span class="row-text">{k === 'system' ? 'Map' : PAGES[k].title}</span>
                </button>
              </li>
            ))}
          </ul>
        </Pane>
      ) : null}
      {place === 'system' ? <SystemPanes /> : null}
      {place === 'packs' ? <PacksSide /> : null}
      {place === 'problems' ? <ProblemsSide /> : null}
      {place === 'security' ? <SecuritySide /> : null}
      {place === 'changes' ? <ChangesSide /> : null}
      {files.current ? (
        <div class={withFiles ? 'side-files' : 'hidden'}>
          <Pane id="files" title="Files" fill does={<IconButton name="collapse" label="Collapse All" on={foldFiles} />}>
            <Tree />
          </Pane>
          {kind === 'map' ? (
            <Pane id="shown" title="Shown on the Map">
              <CodeShown />
            </Pane>
          ) : null}
        </div>
      ) : null}
      </div>
      {over ? null : <Edge which="side" label="Side bar size" />}
    </aside>
  );
}
