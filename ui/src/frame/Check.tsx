/** A row of the side bar with a check box. */
import type { ComponentChildren } from 'preact';
import { CheckBox } from '../system/MapShown';
import { fmtNum } from '../util';

export function CheckRow({ text, face, hint, count, checked, on }: { text: string; /** Before the text. */ face?: ComponentChildren; hint?: string; count?: number; checked: boolean; on: (checked: boolean) => void }) {
  return (
    <label class="row check-row" title={hint} style={{ paddingLeft: '4px' }}>
      <span class="tree-turn" />
      <CheckBox checked={checked} on={on} />
      {face}
      <span class="row-text">{text}</span>
      {count === undefined ? null : (
        <>
          <span class="grow" />
          <span class="row-count">{fmtNum(count)}</span>
        </>
      )}
    </label>
  );
}
