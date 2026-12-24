/** A folder on its way: how far lay is, or why it did not work. */
import { run } from '../commands';
import { folderName } from '../desktop';
import { Icon } from '../frame/icons';
import { showPanel, type Opening } from '../state';
import { openWithSettings, stop } from './data';
import { HINTS, STAGES, stageOf } from './model';

const output = () => showPanel('output', true);

export function OpeningFolder({ opening }: { opening: Opening }) {
  const { folder, phase, seconds, log, error } = opening;
  if (phase === 'failed')
    return (
      <div class="way">
        <h1>
          <Icon name="error" size={20} />
          {folder ? `Could not open ${folderName(folder)}` : 'Could not open the folder'}
        </h1>
        {folder ? <p class="dim way-path">{folder}</p> : null}
        <p class="way-error" role="alert">
          {error}
        </p>
        <div class="way-buttons">
          {folder ? (
            <button class="primary" onClick={() => run('lay.rescan')}>
              Try Again
            </button>
          ) : null}
          {folder ? (
            <button class="second" onClick={() => void openWithSettings(folder)}>
              Open with a Settings File...
            </button>
          ) : null}
          <button class="second" onClick={() => run('workbench.action.files.openFolder')}>
            Open Folder...
          </button>
          <button class="second" onClick={() => run('workbench.action.closeFolder')}>
            Close Folder
          </button>
        </div>
        {log.length ? (
          <button class="text-link" onClick={output}>
            Show Output
          </button>
        ) : null}
      </div>
    );
  const now = stageOf(log, phase);
  return (
    <div class="way">
      <h1>{`Opening ${folderName(folder)}`}</h1>
      <p class="dim way-path">{folder}</p>
      <ol class="way-steps">
        {STAGES.map((text, i) => (
          <li key={text} class={i < now ? 'done' : i === now ? 'now' : ''} aria-current={i === now ? 'step' : undefined}>
            {i < now ? <Icon name="check" /> : <span class="way-dot" />}
            {text}
          </li>
        ))}
      </ol>
      <p class="sr" role="status">
        {STAGES[now]}
      </p>
      <p class="dim">
        {seconds} s. {HINTS[phase]}
      </p>
      <div class="way-buttons">
        <button class="second" onClick={() => void stop()}>
          Stop
        </button>
        <button class="text-link" onClick={output}>
          Show Output
        </button>
      </div>
    </div>
  );
}
