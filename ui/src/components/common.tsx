import { run } from '../commands';
import { Icon } from '../frame/icons';

/** `what` could not be read, and why. */
export function ErrorBox({ error, what }: { error: string; what: string }) {
  return (
    <p class="page-note tone-error" role="alert">
      <Icon name="error" /> The {what} could not be read: {error}{' '}
      <button class="btn" onClick={() => run('lay.reload')}>
        Try Again
      </button>
    </p>
  );
}

export const Loading = ({ text }: { text: string }) => (
  <p class="page-note" role="status">
    {text}
  </p>
);
