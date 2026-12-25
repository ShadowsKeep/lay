/** The side bar of Changes: its sections with how much is in each. */
import { Icon, type IconName } from '../frame/icons';
import { Pane } from '../frame/Pane';
import { fmtNum } from '../util';
import { changesList, useChanges } from './data';
import { countText, type SectionId } from './view';

export const SECTION_ICON: Record<SectionId, IconName> = { broken: 'error', notes: 'note', fixed: 'ok', folders: 'folder', files: 'file', code: 'function', links: 'endpoint' };

export function ChangesSide() {
  const { diff, sections, loading } = useChanges();
  return (
    <Pane id="changes" title="Changes" fill>
      {diff ? (
        <ul class="rows">
          {sections.map((s) => (
            <li key={s.id}>
              <button class="row" title={`${s.title}: ${countText(s)}`} disabled={!s.rows.length} onClick={() => changesList.show?.(s.id)}>
                <Icon name={SECTION_ICON[s.id]} />
                <span class="row-text">{s.title}</span>
                <span class="grow" />
                <span class="row-count">{fmtNum(s.rows.length)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p class="side-note">{loading ? 'Comparing…' : 'There is nothing to compare with yet.'}</p>
      )}
    </Pane>
  );
}
