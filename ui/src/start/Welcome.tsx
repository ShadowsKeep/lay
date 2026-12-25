/** The Welcome page without a project: what to start with, what was opened before, and what lay knows of it. */
import { useEffect } from 'preact/hooks';
import { pickRecent, run } from '../commands';
import { folderName, within } from '../desktop';
import { Icon } from '../frame/icons';
import type { MenuItem } from '../frame/Menu';
import { useNow } from '../frame/use';
import { Card, StartList, WelcomeLook, type StartRow } from '../frame/WelcomeLook';
import { goPlace, openMenu } from '../state';
import { copyText } from '../components/CopyButton';
import { forget, openFolder, openWithSettings, readProjects, say, useStart } from './data';
import { aboutScan, scanCounts, type Known } from './model';

const MOST_RECENT = 5;
const MOST_SCANS = 3;

const START: readonly StartRow[] = [
  ['folder', 'Open Folder...', 'workbench.action.files.openFolder'],
  ['config', 'Open Folder with a Settings File...', 'lay.openWith'],
  ['packs', 'Import a Kit of Packs...', 'lay.kit.import'],
  ['ai', 'Connect an AI Assistant...', 'lay.page.ai'],
];

const menuOf = (p: Known): MenuItem[] => [
  { text: 'Open', off: p.missing, on: () => void openFolder(p) },
  { text: 'Open with a Settings File...', off: p.missing, on: () => void openWithSettings(p.folder) },
  ...(p.config ? [{ text: 'Open without Its Settings File', off: p.missing, on: () => void openFolder({ folder: p.folder, config: null }) }] : []),
  '-',
  { text: 'Copy Path', on: () => void copyText(p.folder).then((ok) => ok || say('Could not copy the path.')) },
  { text: 'Remove from Recently Opened', on: () => void forget(p.folder) },
];

function Recent({ p, now }: { p: Known; now: number }) {
  return (
    <li class="wel-recent" onContextMenu={(e) => openMenu(e, menuOf(p))}>
      <button class="text-link" title={aboutScan(p, now)} disabled={p.missing} onClick={() => void openFolder(p)}>
        {folderName(p.folder)}
      </button>
      <span class="wel-path" title={p.folder}>
        {p.missing ? 'The folder is not there' : within(p.folder)}
      </span>
      <button class="icon-button" aria-label={`Remove ${folderName(p.folder)} from Recently Opened`} title="Remove from Recently Opened" onClick={() => void forget(p.folder)}>
        <Icon name="close" />
      </button>
    </li>
  );
}

/** A small picture of the last scan: parts as dots, links as lines, and what is broken in red. */
function Picture({ thumb }: { thumb: Known['thumb'] }) {
  const at = (n: { x: number; y: number }) => ({ x: 6 + n.x * 60, y: 6 + n.y * 36 });
  return (
    <svg class="wel-picture" viewBox="0 0 72 48" aria-hidden="true">
      {thumb?.links.map(([a, b], i) => {
        const [from, to] = [thumb.nodes[a], thumb.nodes[b]].map((n) => n && at(n));
        return from && to ? <line key={i} x1={from.x} y1={from.y} x2={to.x} y2={to.y} /> : null;
      })}
      {thumb?.nodes.map((n, i) => (
        <circle key={i} cx={at(n).x} cy={at(n).y} r={n.app ? 3 : 2} class={n.bad ? 'bad' : n.app ? 'app' : ''} />
      ))}
    </svg>
  );
}

function Scan({ p, now }: { p: Known; now: number }) {
  const found = scanCounts(p)!;
  return (
    <button class="wel-card" title={aboutScan(p, now)} onClick={() => void openFolder(p)} onContextMenu={(e) => openMenu(e, menuOf(p))}>
      <Picture thumb={p.thumb} />
      <span class="wel-card-text">
        <b>{folderName(p.folder)}</b>
        <span class={`wel-found tone-${found.tone}`}>
          <Icon name={found.tone} />
          {found.state}
        </span>
        <span class="dim">{found.size}</span>
      </span>
    </button>
  );
}

export function Welcome() {
  const { projects } = useStart();
  const now = useNow();
  useEffect(() => void readProjects(), []);
  const scans = projects.filter((p) => p.counts && !p.missing).slice(0, MOST_SCANS);
  return (
    <WelcomeLook
      atStart
      left={
        <>
          <h2>Start</h2>
          <StartList rows={START} />
          <h2>Recent</h2>
          {projects.length ? (
            <ul>
              {projects.slice(0, MOST_RECENT).map((p) => (
                <Recent key={p.folder} p={p} now={now} />
              ))}
              {projects.length > MOST_RECENT ? (
                <li class="wel-recent">
                  <button class="text-link" onClick={pickRecent}>
                    More...
                  </button>
                </li>
              ) : null}
            </ul>
          ) : (
            <p class="wel-none">
              You have no recent folders,{' '}
              <button class="text-link" onClick={() => run('workbench.action.files.openFolder')}>
                open a folder
              </button>{' '}
              to start. You can also drop one on this window.
            </p>
          )}
        </>
      }
      right={
        <>
          {scans.length ? (
            <>
              <h2>Last Scans</h2>
              {scans.map((p) => (
                <Scan key={p.folder} p={p} now={now} />
              ))}
            </>
          ) : null}
          <h2>Get to Know lay</h2>
          <Card icon="note" title="Read the Guide" about="What lay finds, and how to read its map. Opens in your browser" on={() => run('workbench.action.openDocumentationUrl')} />
          <Card icon="packs" title="Add a Language or Framework" about="Packs teach lay about them. Some come with lay" on={() => goPlace('packs')} />
        </>
      }
    />
  );
}
