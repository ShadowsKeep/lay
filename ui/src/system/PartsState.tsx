/** What a page about the parts shows while there are none to show: they are being read, or cannot be. */
import { systemData } from './data';

export function PartsState({ error }: { error?: { status: number; message: string } }) {
  if (!error) return <div class="sv-state">Reading your parts…</div>;
  return (
    <div class="sv-state sv-state-error">
      <b>Could not read your parts</b>
      <div>{error.message}</div>
      <button class="btn" onClick={() => systemData.refresh()}>
        Try again
      </button>
    </div>
  );
}
