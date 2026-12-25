/** The Welcome page while a project is open: the way back into it, the other folders, and the way out. */
import { applies, commandOf, pickRecent, run, recentFolders } from '../commands';
import { sameFolder, within } from '../desktop';
import { goPlace, useStore } from '../state';
import { fmtNum } from '../util';
import { useDesktop } from './TitleRow';
import { Card, StartList, WelcomeLook, type StartRow } from './WelcomeLook';

const MOST_RECENT = 5;

const START: readonly StartRow[] = [
  ['system', 'Show the System Map', 'workbench.view.system'],
  ['code', 'Show the Code Map', 'workbench.view.code'],
  ['problems', 'Show Problems', 'workbench.view.problems'],
  ['security', 'Show Known Problems of Packages', 'lay.view.security'],
  ['folder', 'Open Folder...', 'workbench.action.files.openFolder'],
  ['config', 'Open Folder with a Settings File...', 'lay.openWith'],
  ['close', 'Close Folder', 'workbench.action.closeFolder'],
];

const many = (n: number, one: string) => `${fmtNum(n)} ${one}${n === 1 ? '' : 's'}`;

export function ProjectWelcome() {
  const app = useDesktop();
  const meta = useStore((s) => s.meta);
  const parts = meta?.parts;
  // the folder that is open is not one to go to
  const others = recentFolders().filter((f) => !sameFolder(f.about, meta?.root ?? ''));
  return (
    <WelcomeLook
      atStart={!!app}
      left={
        <>
          <h2>Start</h2>
          <StartList rows={START.filter(([, , id]) => applies(commandOf(id)))} />
          {others.length ? (
            <>
              <h2>Recent</h2>
              <ul>
                {others.slice(0, MOST_RECENT).map((f) => (
                  <li key={f.about} class="wel-recent">
                    <button class="text-link" title={f.about} onClick={f.on}>
                      {f.text}
                    </button>
                    <span class="wel-path" title={f.about}>
                      {within(f.about)}
                    </span>
                  </li>
                ))}
                {others.length > MOST_RECENT ? (
                  <li class="wel-recent">
                    <button class="text-link" onClick={pickRecent}>
                      More...
                    </button>
                  </li>
                ) : null}
              </ul>
            </>
          ) : null}
        </>
      }
      right={
        <>
          <h2>Open Now</h2>
          <Card
            icon="folder"
            title={meta?.rootName ?? ''}
            about={parts?.parts ? `${many(parts.parts, 'part')}, ${many(parts.links ?? 0, 'link')}` : 'Go back to its map'}
            on={() => goPlace(parts?.parts ? 'system' : 'code')}
          />
          <h2>Get to Know lay</h2>
          <Card icon="note" title="Read the Guide" about="What lay finds, and how to read its map. Opens in your browser" on={() => run('workbench.action.openDocumentationUrl')} />
          <Card icon="packs" title="Add a Language or Framework" about="Packs teach lay about them. Some come with lay" on={() => goPlace('packs')} />
          <Card icon="ai" title="Connect an AI Assistant" about="Let it ask lay how this project connects" on={() => run('lay.page.ai')} />
        </>
      }
    />
  );
}
