/** A row of the side bar with a check box. */
import type { ComponentChildren } from 'preact';
import { CheckBox } from '../system/MapShown';
import { fmtNum } from '../util';

export function CheckRow({ text, face, hint, count, off, checked, on }: { text: string; /** Before the text. */ face?: ComponentChildren; hint?: string; count?: number; /** What is counted is not in the list now. */ off?: boolean; checked: boolean; on: (checked: boolean) => void }) {
  return (
    <label class="row check-row" title={hint} style={{ paddingLeft: '4px' }}>
      <span class="tree-turn" />
      <CheckBox checked={checked} on={on} />
      {face}
      <span class="row-text">{text}</span>
      {count === undefined ? null : (
        <>
          <span class="grow" />
          <span class={`row-count${off ? ' off' : ''}`}>{fmtNum(count)}</span>
        </>
      )}
    </label>
  );
}
