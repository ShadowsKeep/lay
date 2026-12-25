/** The side bar of Security: the groups of the report with a row for each package and version, then what was put off and what is gone. */
import { Icon } from '../frame/icons';
import { Pane } from '../frame/Pane';
import { onListKey } from '../frame/use';
import { activePage, keepPage, openPage, useStore } from '../state';
import { pageKey } from '../tabs';
import { Badge, Rating } from './bits';
import { useSecurity } from './data';
import { sideLists, type SideRow } from './view';

function Row({ row, on }: { row: SideRow; on: boolean }) {
  const page = { kind: 'security', ...(row.key && { id: row.key }) } as const;
  return (
    <button class={`pack-row${on ? ' on' : ''}`} aria-current={on ? 'page' : undefined} title={`${row.name} ${row.version}\n${row.text}`} onClick={() => openPage(page)} onDblClick={() => keepPage(pageKey(page))}>
      <span class="sec-side-name">
        <span class="pack-name">
          {row.name}
          <span class="dim"> {row.version}</span>
        </span>
        <Badge text={row.badge} />
      </span>
      <span class="pack-about">
        {row.severity ? (
          <>
            <Rating word={row.severity} tone={row.tone} />,{' '}
          </>
        ) : null}
        {row.text}
      </span>
    </button>
  );
}

export function SecuritySide() {
  const { answer, error } = useSecurity();
  const open = useStore((s) => {
    const page = activePage(s);
    return page?.kind === 'security' ? (page.id ?? '') : undefined;
  });
  const lists = answer ? sideLists(answer) : [];
  return (
    <>
      <ul class="rows">
        <li>
          <button class={`row${open === '' ? ' on' : ''}`} aria-current={open === '' ? 'page' : undefined} onClick={() => openPage({ kind: 'security' })}>
            <Icon name="security" />
            <span class="row-text">Overview</span>
          </button>
        </li>
      </ul>
      <div class="side-scroll" onKeyDown={onListKey}>
        {lists.map(({ id, title, rows }) => (
          <Pane key={id} id={`security-${id}`} title={title} count={rows.length}>
            {rows.map((row, i) => (
              <Row key={`${row.key} ${i}`} row={row} on={open !== undefined && open === row.key} />
            ))}
          </Pane>
        ))}
        {lists.length ? null : <div class="side-note">{answer ? answer.first.map((line) => <p key={line}>{line}</p>) : error ? 'The security check could not be read.' : 'Reading the lockfiles…'}</div>}
      </div>
    </>
  );
}
