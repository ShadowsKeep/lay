/** What changed since another version of the code. A click shows the code, a second one goes to the map. */
import { useEffect, useReducer, useState } from 'preact/hooks';
import { CodeBelow } from '../code/CodeBelow';
import { codeMenu, showOnCodeMap } from '../code/code-menu';
import { CopyButton } from '../components/CopyButton';
import { copy } from '../copy';
import { ErrorBox } from '../components/common';
import { Rows, rowId } from '../frame/Rows';
import { Icon } from '../frame/icons';
import { openMenu, openPage, select, selectEntity, store, useStore } from '../state';
import { TONE } from '../panel/ProblemList';
import { codeIcon } from '../search';
import { changesList, useChanges } from './data';
import { SECTION_ICON } from './ChangesSide';
import { changeRows, countText, versionName, type ChangeRow } from './view';

const COMPARE = 'lay serve --diff main';
const MARK = { A: 'Added', M: 'Modified', D: 'Deleted' } as const;

/** The sections that were folded, for as long as the page is open. */
const closed = new Set<string>();

function NothingToCompare() {
  return (
    <div class="side-scroll">
      <div class="text-page">
        <h1>Changes</h1>
        <p>Start lay with the version to compare with: a branch, a tag or a commit. This page then lists what your files add, change and break.</p>
        <p class="copy-line">
          <code>{COMPARE}</code>
          <CopyButton text={COMPARE} />
        </p>
      </div>
    </div>
  );
}

export function ChangesPage() {
  const { diff, sections, error, loading } = useChanges();
  const coloured = useStore((s) => s.diffOverlay);
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const [at, setAt] = useState(-1);
  const [picked, setPicked] = useState<ChangeRow | undefined>(undefined);
  const rows = changeRows(sections, closed);

  useEffect(() => {
    changesList.show = (id) => {
      closed.delete(id);
      draw(0);
      const to = changeRows(sections, closed).findIndex((r) => r.section.id === id);
      // first to the end, so that the section comes to the top and not to the bottom
      setAt(changeRows(sections, closed).length - 1);
      requestAnimationFrame(() => {
        setAt(to);
        document.querySelector<HTMLElement>('.page:not(.hidden) .list')?.focus();
      });
    };
    return () => {
      changesList.show = undefined;
    };
  }, [sections]);

  if (error && !diff) return <ErrorBox error={error} what="changes" />;
  if (loading) return <p class="page-note">Comparing…</p>;
  if (!diff) return <NothingToCompare />;

  const turn = (id: string) => {
    if (!closed.delete(id)) closed.add(id);
    draw(0);
  };
  const go = (i: number) => {
    const r = rows[i];
    const row = r && 'row' in r ? r.row : undefined;
    setAt(i);
    setPicked(row);
    if (row?.entity) selectEntity(row.entity);
    // there is nothing to tell about what is gone, and the details are not those of another
    else if (row) select(null);
  };
  const pick = (i: number) => {
    const r = rows[i];
    if (!r) return;
    if ('row' in r) return go(i);
    setAt(i);
    turn(r.section.id);
  };
  const same = !rows.some((r) => r.section.rows.length);
  return (
    <div class="page-list">
      <header class="page-h">
        <span title={diff.base?.generatedAt && new Date(diff.base.generatedAt).toLocaleString()}>{diff.base?.source ? versionName(diff.base.source) : 'The older version'}</span>
        <Icon name="right" />
        <span>{versionName(diff.head?.source)}</span>
        <span class="grow" />
        <button
          class="btn"
          onClick={() => {
            if (!coloured) store.set({ diffOverlay: true });
            openPage({ kind: 'map' });
          }}
        >
          Show on the Code Map
        </button>
      </header>
      {same ? <p class="page-note">Nothing that lay knows of has changed.</p> : null}
      <div class="with-code below">
        <Rows
          label="Changes"
          count={rows.length}
          at={at}
          onAt={go}
          names={() => rows.map((r) => ('row' in r ? r.row.text : r.section.title))}
          onKey={(e) => {
            const r = rows[at];
            if (!r) return false;
            const open = !closed.has(r.section.id);
            if (e.key === 'Enter') {
              if ('row' in r && r.row.entity) showOnCodeMap(r.row.entity);
              else if (!('row' in r)) turn(r.section.id);
            } else if (!('row' in r) && e.key === 'ArrowRight' && open && r.section.rows.length) go(at + 1);
            else if (!('row' in r) && ((e.key === 'ArrowRight' && !open) || (e.key === 'ArrowLeft' && open))) turn(r.section.id);
            else if (e.key === 'ArrowLeft' && 'row' in r) setAt(rows.findIndex((x) => x.section === r.section));
            else return false;
            return true;
          }}
          render={(i) => {
            const r = rows[i];
            if (!('row' in r))
              return (
                <div key={r.section.id} id={rowId('Changes', i)} class={`row tree-row${i === at ? ' at' : ''}`} style={{ paddingLeft: '6px' }} role="treeitem" aria-level={1} aria-expanded={r.open} onClick={() => pick(i)}>
                  <span class="tree-turn">
                    <Icon name={r.open ? 'down' : 'right'} />
                  </span>
                  <Icon name={SECTION_ICON[r.section.id]} />
                  <span>{r.section.title}</span>
                  <span class="row-text dim">{countText(r.section)}</span>
                </div>
              );
            const { row } = r;
            const icon = row.tone ? TONE[row.tone] : codeIcon(row.kind ?? '');
            return (
              <div
                key={row.key}
                id={rowId('Changes', i)}
                class={`row tree-row${row.tone ? ` tone-${row.tone}` : ''}${row.gone ? ' gone' : ''}${i === at ? ' at on' : ''}`}
                style={{ paddingLeft: '30px' }}
                role="treeitem"
                aria-level={2}
                title={row.title}
                onClick={() => pick(i)}
                onDblClick={() => row.entity && showOnCodeMap(row.entity)}
                onContextMenu={(e) => {
                  setAt(i);
                  setPicked(row);
                  if (row.gone && !row.entity) return openMenu(e, [{ text: 'Copy Name', on: () => void copy(row.text) }, ...(row.path ? [{ text: 'Copy Path', on: () => void copy(row.path!) }] : [])]);
                  if (!row.entity) return e.preventDefault();
                  openMenu(e, codeMenu({ id: row.entity, name: row.text, ...(row.sites?.[0] ?? {}) }));
                }}
              >
                {row.tone ? (
                  <Icon name={icon} />
                ) : (
                  <span class={`kind-icon ic-${icon}`}>
                    <Icon name={icon} />
                  </span>
                )}
                <span class="row-name">{row.text}</span>
                {row.to ? (
                  <>
                    <Icon name="forward" />
                    <span class="row-name">{row.to}</span>
                  </>
                ) : null}
                <span class="row-text dim">{row.about}</span>
                {row.mark ? (
                  <span class={`git-mark mark-${row.mark}`} title={MARK[row.mark]}>
                    {row.mark}
                  </span>
                ) : null}
              </div>
            );
          }}
        />
        {picked && (picked.sites?.length || picked.before || picked.after || picked.was?.length) ? (
          <CodeBelow of={picked.key} sites={picked.sites ?? []} title={picked.text} onClose={() => setPicked(undefined)}>
            {picked.before || picked.after ? (
              <pre class="before-after">
                {picked.before ? <div class="mark-D">- {picked.before}</div> : null}
                {picked.after ? <div class="mark-A">+ {picked.after}</div> : null}
              </pre>
            ) : null}
            {picked.was?.length ? (
              <div class="list-code-note">
                <p>It was here in the older version:</p>
                {picked.was.map((w) => (
                  <p key={w.at}>
                    {w.at} <code>{w.text}</code>
                  </p>
                ))}
              </div>
            ) : null}
          </CodeBelow>
        ) : null}
      </div>
    </div>
  );
}
