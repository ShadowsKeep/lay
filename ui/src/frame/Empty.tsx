/** Every tab is closed: the mark, and what can be done from here. As VS Code has it. */
import { Keys } from '../components/SearchPalette';
import { applies, commandOf, keyFor, run } from '../commands';
import { useStore } from '../state';

const WITHOUT_FOLDER = ['workbench.action.showCommands', 'workbench.action.files.openFolder', 'workbench.action.openRecent', 'workbench.view.extensions'];
const WITH_FOLDER = ['workbench.view.system', 'workbench.view.code', 'workbench.action.quickOpen', 'workbench.action.showCommands', 'workbench.action.openWalkthrough', 'workbench.action.closeFolder'];

const TEXT: Partial<Record<string, string>> = {
  'workbench.view.system': 'Show the System Map',
  'workbench.view.code': 'Show the Code Map',
};

export function Empty() {
  const ids = useStore((s) => s.noFolder) ? WITHOUT_FOLDER : WITH_FOLDER;
  return (
    <div class="empty">
      <svg class="empty-mark" aria-hidden="true" viewBox="0 0 24 24">
        <rect x="3" y="3" width="7" height="6" rx="1" />
        <rect x="14" y="15" width="7" height="6" rx="1" />
        <rect x="3" y="15" width="7" height="6" rx="1" />
        <path d="M6.5 9V15M10 6H17.5V15" />
      </svg>
      <div class="empty-keys">
        {ids
          .map(commandOf)
          .filter(applies)
          .map((c) => (
            <button key={c.id} onClick={() => run(c.id)}>
              <span class="grow">{TEXT[c.id] ?? c.title.replace(/\.\.\.$/, '')}</span>
              <Keys text={keyFor(c.id)} />
            </button>
          ))}
      </div>
    </div>
  );
}
