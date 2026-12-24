/** lay's own window without a folder: the same frame, with what VS Code has in it when nothing is open. */
import { useEffect, useState } from 'preact/hooks';
import { Keys, SearchPalette } from '../components/SearchPalette';
import { SettingsBox } from '../components/SettingsPage';
import { applies, commandOf, keyFor, run } from '../commands';
import { ContextMenu } from '../frame/Menu';
import { Shell } from '../frame/Shell';
import { TabStrip } from '../frame/TabStrip';
import { useWidth } from '../frame/use';
import type { PageRef } from '../pages';
import { useStore } from '../state';
import { pageKey } from '../tabs';
import { ConnectAi } from './ConnectAi';
import { listen } from './data';
import { KitExport, KitImport, PackPage } from './KitPages';
import { Notices } from './Notices';
import { OpeningFolder } from './OpeningFolder';
import { StartPanel } from './StartPanel';
import { StartSide } from './StartSide';
import { Welcome } from './Welcome';
import './start.css';

function Page({ page }: { page: PageRef }) {
  switch (page.kind) {
    case 'welcome':
      return <Welcome />;
    case 'packs':
      return page.id ? <PackPage id={page.id} /> : null;
    case 'kitImport':
      return <KitImport />;
    case 'kitExport':
      return <KitExport />;
    case 'ai':
      return <ConnectAi />;
    default:
      return null;
  }
}

const SHORTCUTS = ['workbench.action.showCommands', 'workbench.action.files.openFolder', 'workbench.action.openRecent', 'workbench.view.extensions'];

/** Every tab is closed: the mark, and what can be done from here. */
function Empty() {
  return (
    <div class="empty">
      <svg class="empty-mark" aria-hidden="true" viewBox="0 0 24 24">
        <rect x="3" y="3" width="7" height="6" rx="1" />
        <rect x="14" y="15" width="7" height="6" rx="1" />
        <rect x="3" y="15" width="7" height="6" rx="1" />
        <path d="M6.5 9V15M10 6H17.5V15" />
      </svg>
      <div class="empty-keys">
        {SHORTCUTS.map(commandOf)
          .filter(applies)
          .map((c) => (
            <button key={c.id} onClick={() => run(c.id)}>
              <span class="grow">{c.title.replace(/\.\.\.$/, '')}</span>
              <Keys text={keyFor(c.id)} />
            </button>
          ))}
      </div>
    </div>
  );
}

/** While a folder is held over the window. */
function DropHere() {
  const [over, setOver] = useState(false);
  useEffect(() => {
    listen('tauri://drag-enter', () => setOver(true));
    for (const end of ['tauri://drag-leave', 'tauri://drag-drop']) listen(end, () => setOver(false));
  }, []);
  return over ? (
    <div class="drop-here" role="status">
      <span>Drop a folder to open it</span>
    </div>
  ) : null;
}

/** A page keeps what was typed in it for as long as its tab is there. */
function Main() {
  const { tabs, active } = useStore((s) => s.main);
  const opening = useStore((s) => s.opening);
  return (
    <>
      {tabs.length ? (
        <div class="main-top">
          <TabStrip />
        </div>
      ) : null}
      {opening && opening.phase !== 'failed' ? <div class="moving-line" aria-hidden="true" /> : null}
      <div class="pages">
        {tabs.map(({ page }, i) => (
          <div key={pageKey(page)} class={`page scroll${i === active ? '' : ' hidden'}`}>
            <Page page={page} />
          </div>
        ))}
        {tabs.length ? null : <div class="page scroll">{opening ? <OpeningFolder opening={opening} /> : <Empty />}</div>}
      </div>
    </>
  );
}

export function StartApp() {
  return (
    <>
      <Shell width={useWidth()} side={(over) => <StartSide over={over} />} main={<Main />} panel={<StartPanel />}>
        <Notices />
      </Shell>
      <DropHere />
      <SettingsBox />
      <SearchPalette />
      <ContextMenu />
    </>
  );
}
