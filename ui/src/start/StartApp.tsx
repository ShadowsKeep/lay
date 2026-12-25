/** lay's own window without a folder: the same frame, with what VS Code has in it when nothing is open. */
import { useEffect, useState } from 'preact/hooks';
import { SearchPalette } from '../components/SearchPalette';
import { SettingsBox } from '../components/SettingsPage';
import { Empty } from '../frame/Empty';
import { ContextMenu } from '../frame/Menu';
import { Shell } from '../frame/Shell';
import { TabStrip } from '../frame/TabStrip';
import { useWidth } from '../frame/use';
import type { PageRef } from '../pages';
import { useStore } from '../state';
import { pageKey } from '../tabs';
import { ConnectAi } from './ConnectAi';
import { listen, say } from './data';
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

/** While a folder is held over the window. */
function DropHere() {
  const [over, setOver] = useState(false);
  useEffect(() => {
    listen('tauri://drag-enter', () => setOver(true));
    for (const end of ['tauri://drag-leave', 'tauri://drag-drop']) listen(end, () => setOver(false));
  }, []);
  useEffect(() => listen('say', (text) => say(String(text), 'note')), []);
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
        {active >= 0 ? null : <div class="page scroll">{opening ? <OpeningFolder opening={opening} /> : <Empty />}</div>}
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
