/** The open page. The two maps stay when another page is shown, so that their zoom and place do too. */
import { useEffect, useRef } from 'preact/hooks';
import { ChangesPage } from '../changes/ChangesPage';
import { AboutPage } from '../code/AboutPage';
import { CallsPage } from '../code/CallsPage';
import { CyclesPage } from '../code/CyclesPage';
import { TablePage } from '../code/TablePage';
import { ConnectPage } from '../components/ConnectPage';
import { ChecksPage, PacksPage } from '../components/PartsPages';
import { SettingsPage } from '../components/SettingsPage';
import { ErrorBox } from '../components/common';
import { MapView } from '../map/MapView';
import { PAGES, type PageRef } from '../pages';
import { ProblemsPage } from '../panel/ProblemsPage';
import { PackagePage } from '../security/PackagePage';
import { SecurityHome } from '../security/SecurityHome';
import { activePage, everyTabClosed, openPage, setSystemSelection, useStore } from '../state';
import { PartPages } from '../system/PartPages';
import { SystemView } from '../system/SystemView';
import { reload } from '../commands';
import { Empty } from './Empty';
import { Icon } from './icons';
import { ProjectWelcome } from './ProjectWelcome';
import { oldParts } from './status';
import { useNow } from './use';

/** Mounted on the first visit and then kept. */
function Stays({ active, children }: { active: boolean; children: preact.ComponentChildren }) {
  const visited = useRef(false);
  visited.current ||= active;
  return visited.current ? <div class={`page${active ? '' : ' hidden'}`}>{children}</div> : null;
}

function SystemMap({ active }: { active: boolean }) {
  const selection = useStore((s) => s.systemSelection);
  // a hidden map stays where it is, and moves to what was picked elsewhere when it is shown again
  const shown = useRef(selection);
  if (active) shown.current = selection;
  return (
    <SystemView
      active={active}
      initialSelection={shown.current ?? undefined}
      onSelectionChange={setSystemSelection}
      onOpenPage={(page) => openPage(page)}
      onOpenCodeEntity={(id) => openPage({ kind: 'map' }, false, { selection: { type: 'entity', id } })}
    />
  );
}

function Other({ page }: { page: PageRef }) {
  switch (page.kind) {
    case 'broken':
      return <ProblemsPage />;
    case 'table':
      return <TablePage />;
    case 'flow':
      return <CallsPage />;
    case 'summary':
      return <AboutPage />;
    case 'cycles':
      return <CyclesPage />;
    case 'security':
      return page.id ? <PackagePage key={page.id} id={page.id} /> : <SecurityHome />;
    case 'diff':
      return <ChangesPage />;
    case 'function':
    case 'fields':
    case 'timers':
      return <PartPages page={page} />;
    case 'checks':
      return <ChecksPage />;
    case 'packs':
      return <PacksPage id={page.id} />;
    case 'ai':
      return <ConnectPage />;
    case 'settings':
      return <SettingsPage />;
    case 'welcome':
      return <ProjectWelcome />;
    default:
      return null;
  }
}

const SCROLLS = new Set(['summary', 'ai', 'welcome']);

/** Before the first page is known: the map of the parts, or the code map when there are none. */
function Waiting() {
  const error = useStore((s) => s.metaError);
  const known = useStore((s) => !!s.meta);
  if (error && !known)
    return (
      <div class="waiting">
        <ErrorBox error={error} what="scan" />
        <button class="btn" onClick={reload}>
          Try again
        </button>
      </div>
    );
  return (
    <div class="waiting" role="status">
      <p>{known ? 'Reading your parts…' : 'Loading…'}</p>
      {known ? (
        <button class="btn" onClick={() => openPage({ kind: 'map' })}>
          Open the code map meanwhile
        </button>
      ) : null}
    </div>
  );
}

/** Above every page about the parts, when those are older than they look. */
function OldParts() {
  const parts = useStore((s) => s.meta?.parts);
  const old = oldParts(parts, useNow());
  return old ? (
    <div class="old-parts" role="status">
      <Icon name="warn" />
      <span>
        {old.text} {old.reason}
      </span>
    </div>
  ) : null;
}

export function Pages() {
  const page = useStore(activePage);
  const closed = useStore(everyTabClosed);
  const kind = page?.kind;
  const body = useRef<HTMLDivElement>(null);
  const other = page && !PAGES[page.kind].stays ? page : undefined;
  // a page that scrolls starts at its top
  useEffect(() => {
    body.current?.querySelector('.page.scroll')?.scrollTo(0, 0);
  }, [kind, page?.id]);
  return (
    <>
      {kind && (kind === 'packs' || PAGES[kind].place === 'system') ? <OldParts /> : null}
      <div class="pages" ref={body} role="tabpanel" aria-label={kind && PAGES[kind].title}>
        <Stays active={kind === 'map'}>
          <MapView active={kind === 'map'} />
        </Stays>
        <Stays active={kind === 'system'}>
          <SystemMap active={kind === 'system'} />
        </Stays>
        {other ? (
          <div class={`page${SCROLLS.has(other.kind) ? ' scroll' : ''}`}>
            <Other page={other} />
          </div>
        ) : page ? null : closed ? (
          <div class="page scroll">
            <Empty />
          </div>
        ) : (
          <Waiting />
        )}
      </div>
    </>
  );
}
