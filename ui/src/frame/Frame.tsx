/** The window with a project in it. */
import { Details } from '../code/Details';
import { Panel } from '../panel/Panel';
import { everyTabClosed, hasDetailsColumn, setSizes, store, useStore } from '../state';
import { Edge } from './Edge';
import { Empty } from './Empty';
import { Icon } from './icons';
import { Pages } from './Pages';
import { PathBar } from './PathBar';
import { Shell } from './Shell';
import { SideBar } from './SideBar';
import { Messages } from './StatusBar';
import { TabActions, TabStrip } from './TabStrip';
import { IconButton } from './TitleRow';
import { useWidth } from './use';

export function Frame() {
  const width = useWidth();
  // what is picked in the code has its details beside the page, or under it when there is no room
  const ofCode = useStore(hasDetailsColumn);
  const secondOpen = useStore((s) => s.sizes.secondOpen);
  const closed = useStore(everyTabClosed);
  return (
    <Shell
      width={width}
      side={(over) => <SideBar over={over} />}
      main={
        <>
          {closed ? null : (
            <>
              <div class="main-top">
                <TabStrip />
                <TabActions />
              </div>
              <PathBar />
            </>
          )}
          <Pages />
          {ofCode && width !== 'wide' ? <DetailsUnder /> : null}
        </>
      }
      panel={<Panel />}
      second={
        ofCode && width === 'wide' && secondOpen ? (
          <aside class="details" aria-label="Details">
            <Edge which="second" label="Details size" />
            <div class="details-h">
              <h2>Details</h2>
              <IconButton name="close" label="Hide the details" on={() => setSizes({ secondOpen: false })} />
            </div>
            <Details />
          </aside>
        ) : undefined
      }
    >
      <Messages />
    </Shell>
  );
}

function DetailsUnder() {
  const open = useStore((s) => s.detailsOpen);
  return (
    <section class={`details-under${open ? ' open' : ''}`} aria-label="Details">
      <button class="side-pane-h" aria-expanded={open} onClick={() => store.set({ detailsOpen: !open })}>
        <Icon name={open ? 'down' : 'right'} />
        Details
      </button>
      {open ? <Details /> : null}
    </section>
  );
}
