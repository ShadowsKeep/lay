/** What went wrong with something that was asked for: at the bottom right, until it is closed. The newest is at the top, as in VS Code. */
import { Icon } from '../frame/icons';
import { IconButton } from '../frame/TitleRow';
import { dismiss, useStart } from './data';

export function Notices() {
  const { notices } = useStart();
  return (
    <div class="notices" aria-live="polite">
      {[...notices].reverse().map((n) => (
        <div key={n.id} class="notice">
          <span class={`tone-${n.tone}`}>
            <Icon name={n.tone} />
          </span>
          <p>{n.text}</p>
          <IconButton name="close" label="Clear Notification" on={() => dismiss(n.id)} />
        </div>
      ))}
    </div>
  );
}
