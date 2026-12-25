/** The side bar of the Problems page: what its list shows. */
import { CheckRow } from '../frame/Check';
import { FilterField } from '../frame/FilterField';
import { Icon } from '../frame/icons';
import { Pane } from '../frame/Pane';
import { DEFAULT_SEVERITIES, SEVERITIES, nameOfId } from '../issues';
import { setBroken, useStore } from '../state';
import { useNarrowed } from './data';
import { TONE } from './ProblemList';
import { kindName } from './problems';

const BAD = { error: 'Errors', warn: 'Warnings', info: 'Notes' } as const;

export const clearFilters = () => setBroken({ severities: [...DEFAULT_SEVERITIES], kindsOff: [], q: '', scopeId: null });

export function ProblemsSide() {
  const b = useStore((s) => s.broken);
  const picked = useStore((s) => (s.selection?.type === 'entity' ? s.selection.id : null));
  const { bySeverity, byKind } = useNarrowed();
  const flip = <T,>(list: readonly T[], x: T, on: boolean): T[] => (on ? [...list, x] : list.filter((y) => y !== x));
  // what the list is kept inside, and what it could be kept inside
  const places = [...new Set([b.scopeId, picked])].filter((id): id is string => !!id && !id.startsWith('project:') && !id.startsWith('ext:'));
  const changed = !!b.q || !!b.kindsOff.length || !!b.scopeId || b.severities.length !== DEFAULT_SEVERITIES.length || b.severities.includes('info');
  return (
    <Pane id="problems" title="Shown in the List" fill>
      <div class="side-filter">
        <FilterField label="Filter the problems" hint="Filter (e.g. text, !text)" value={b.q} on={(q) => setBroken({ q })} />
      </div>
      <div class="side-checks">
        <div role="group" aria-label="How bad">
          {SEVERITIES.map((s) => (
            <CheckRow key={s} text={BAD[s]} face={<span class={`tone-${s}`}><Icon name={TONE[s]} /></span>} count={bySeverity[s]} checked={b.severities.includes(s)} on={(on) => setBroken({ severities: flip(b.severities, s, on) })} />
          ))}
        </div>
        {byKind.length ? (
          <div role="group" aria-label="Kinds">
            <h3>Kinds</h3>
            {byKind.map(([kind, count, off]) => (
              <CheckRow key={kind} text={kindName(kind)} hint={off && !count ? `${kind}\n${off} of it ${off === 1 ? 'is' : 'are'} switched off above, by how bad ${off === 1 ? 'it is' : 'they are'}` : kind} count={count || off} off={!count && !!off} checked={!b.kindsOff.includes(kind)} on={(on) => setBroken({ kindsOff: flip(b.kindsOff, kind, !on) })} />
            ))}
          </div>
        ) : null}
        {places.length ? (
          <div role="group" aria-label="Only">
            <h3>Only</h3>
            {places.map((id) => (
              <CheckRow key={id} text={`Inside ${nameOfId(id)}`} hint={id.slice(id.indexOf(':') + 1)} checked={b.scopeId === id} on={(on) => setBroken({ scopeId: on ? id : null })} />
            ))}
          </div>
        ) : null}
        {changed ? (
          <button class="btn side-reset" onClick={clearFilters}>
            Clear All Filters
          </button>
        ) : null}
      </div>
    </Pane>
  );
}
