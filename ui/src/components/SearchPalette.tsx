/** The box at the top, as in VS Code: parts and code, ">" for the commands, or a short list to choose from. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { SearchHit } from '../../../src/model/api';
import { api } from '../api';
import { findCommands, keyFor, nameOf, recentCommands, recentFolders, runFromList } from '../commands';
import { Icon, type IconName } from '../frame/icons';
import { useFocusBack } from '../frame/use';
import { PAGES } from '../pages';
import { joinHits, type Found } from '../search';
import { activePage, closeSearch, openPage, store, typeSearch, useStore, type QuickPick } from '../state';
import { useSystem } from '../system/data';
import { search } from '../system/focus';
import { errorMessage } from '../util';

const LIMIT = 50;

interface Row {
  key: string;
  name: string;
  icon?: IconName;
  about?: string;
  /** At the right of the first row of a group. */
  group?: string;
  keys?: string;
  title?: string;
  /** The box stays open. */
  stays?: true;
  /** `keep`: with Enter the tab stays; with a click the next page may take it over. */
  on: (keep: boolean) => void;
  look?: () => void;
}

interface Answer {
  rows: Row[];
  busy?: boolean;
  error?: string | null;
  /** Said above the rows. */
  note?: string;
  none: string;
}

/** Marks every word that was typed. */
function Marked({ s, words }: { s: string; words: readonly string[] }) {
  const low = s.toLowerCase();
  const on = new Array<boolean>(s.length).fill(false);
  for (const w of words) {
    const at = low.indexOf(w);
    if (at >= 0) on.fill(true, at, at + w.length);
  }
  const out: preact.JSX.Element[] = [];
  for (let i = 0; i < s.length; ) {
    let j = i + 1;
    while (j < s.length && on[j] === on[i]) j++;
    out.push(on[i] ? <mark key={i}>{s.slice(i, j)}</mark> : <span key={i}>{s.slice(i, j)}</span>);
    i = j;
  }
  return <>{out}</>;
}

/** Opens what was found. Code is picked on the page of the code that is open already. */
function openFound(f: Found, keep: boolean): void {
  if (PAGES[f.page.kind].place !== 'code') return openPage(f.page, keep, f.pick ? { system: f.pick } : undefined);
  const open = activePage(store.state);
  openPage(open && PAGES[open.kind].place === 'code' ? open : f.page, keep, { selection: { type: 'entity', id: f.id } });
}

/** Without a folder: those opened before, as VS Code finds the files opened before. */
function folderRows(query: string): Answer {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = recentFolders().map((f): Row => ({ key: f.about, name: f.text, about: f.about, icon: 'folder', on: f.on }));
  return { rows: rows.filter((r) => words.every((w) => `${r.name} ${r.about}`.toLowerCase().includes(w))), none: 'No matching results' };
}

function useFound(term: string, on: boolean, without: boolean): Answer {
  const [code, setCode] = useState<SearchHit[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const parts = useSystem(!without);
  const hasParts = useStore((s) => s.meta?.parts?.parts !== 0);
  useEffect(() => {
    const my = ++seq.current;
    if (!term || !on) {
      setCode([]);
      setBusy(false);
      setError(null);
      return;
    }
    setBusy(true);
    const done = (found: SearchHit[], why: string | null) => {
      if (my !== seq.current) return;
      setCode(found);
      setError(why);
      setBusy(false);
    };
    const t = setTimeout(() => {
      api.search(term, { limit: LIMIT }).then(
        (res) => done(Array.isArray(res) ? res : [], null),
        (e: unknown) => done([], errorMessage(e)),
      );
    }, 120);
    return () => clearTimeout(t);
  }, [term, on]);
  const { facts } = parts;
  const rows = useMemo(
    () => (on ? joinHits(facts && term ? search(facts, term, LIMIT) : [], term ? code : [], LIMIT) : []).map((f): Row => ({ key: `${f.page.kind} ${f.id}`, name: f.name, icon: f.icon, about: f.where, title: f.id, on: (keep) => openFound(f, keep) })),
    [facts, term, code, on],
  );
  const note = !parts.model && hasParts ? (parts.error ? 'Your parts could not be read: this finds code only' : 'Your parts are still being read: this finds code only') : undefined;
  return { rows, busy, error, note, none: 'No matching results' };
}

function commandRows(query: string): Answer {
  const rows = findCommands(query, recentCommands()).map(({ command, group }): Row => ({ key: command.id, name: nameOf(command), group, keys: keyFor(command.id), on: () => runFromList(command.id) }));
  return { rows, none: 'No matching commands' };
}

function pickRows(pick: QuickPick, query: string): Answer {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = pick.items.map((it, i): Row => ({ key: `${i}`, name: it.text, about: it.about, icon: it.now ? 'check' : undefined, on: it.on, look: it.look }));
  return { rows: rows.filter((r) => words.every((w) => `${r.name} ${r.about ?? ''}`.toLowerCase().includes(w))), none: 'No matching results' };
}

export function SearchPalette() {
  const text = useStore((s) => s.search);
  const pick = useStore((s) => s.pick);
  if (text === null) return null;
  return <Palette key={pick ? pick.hint : ''} text={text} pick={pick} />;
}

function Palette({ text, pick }: { text: string; pick: QuickPick | null }) {
  // of a list to choose from, the text is its own
  const [own, setOwn] = useState('');
  const [q, setQ] = pick ? [own, setOwn] : [text, typeSearch];
  const [active, setActive] = useState(() => Math.max(0, pick?.items.findIndex((i) => i.now) ?? 0));
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useFocusBack(box);

  const commands = !pick && q.startsWith('>');
  const term = (commands ? q.slice(1) : q).trim();
  const without = useStore((s) => s.noFolder);
  const found = useFound(term, !pick && !commands && !without, without);
  const answer = pick ? pickRows(pick, term) : commands ? commandRows(term) : without ? folderRows(term) : found;
  const { busy, error, note, none } = answer;
  const toCommands: Row = { key: 'commands', name: 'Show and Run Commands', about: '>', keys: keyFor('workbench.action.showCommands'), stays: true, on: () => setQ('>') };
  const rows = !term && !commands && !pick ? [toCommands, ...answer.rows] : answer.rows;
  const words = term.toLowerCase().split(/\s+/).filter(Boolean);

  const what = without ? 'folders' : 'parts and code';

  // before the next key arrives
  useLayoutEffect(() => {
    const el = inputRef.current!;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    if (!pick) setActive(0);
  }, [commands]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active, rows.length]);

  const go = (to: number) => {
    const at = rows.length ? Math.min(rows.length - 1, Math.max(0, to)) : 0;
    setActive(at);
    rows[at]?.look?.();
  };
  const choose = (row: Row | undefined, keep: boolean) => {
    if (!row) return;
    if (row.stays) return row.on(keep);
    // a choice was made: what the list would do when it is left does not count
    store.set({ search: null, pick: null });
    row.on(keep);
  };

  /** Enter came before the answer: the first that is found opens then. */
  const atOnce = useRef(false);
  useEffect(() => {
    if (busy || !atOnce.current) return;
    atOnce.current = false;
    choose(rows[0], true);
  }, [busy]);

  const onKeyDown = (e: KeyboardEvent) => {
    const n = rows.length;
    if (e.key === 'ArrowDown') go(active + 1 >= n ? 0 : active + 1);
    else if (e.key === 'ArrowUp') go(active - 1 < 0 ? n - 1 : active - 1);
    else if (e.key === 'PageDown') go(active + 10);
    else if (e.key === 'PageUp') go(active - 10);
    else if (e.key === 'Enter') {
      // what is listed is still that of the word before
      if (busy && !active) atOnce.current = true;
      else choose(rows[active], true);
    }
    else if (e.key === 'Escape') closeSearch();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div class="pal-back" onMouseDown={(e) => e.target === e.currentTarget && closeSearch()}>
      <div class="pal" role="dialog" aria-label={pick ? pick.hint : commands ? 'Commands' : 'Search'} ref={box}>
        <div class="pal-in">
          <input
            ref={inputRef}
            value={q}
            onInput={(e) => {
              setQ(e.currentTarget.value);
              setActive(0);
              atOnce.current = false;
              // found by its name is marked too
              if (pick) pickRows(pick, e.currentTarget.value.trim()).rows[0]?.look?.();
            }}
            onKeyDown={onKeyDown}
            role="combobox"
            aria-expanded="true"
            aria-controls="pal-list"
            aria-activedescendant={rows[active] ? `pal-${active}` : undefined}
            aria-label={pick ? pick.hint : `Search ${what}. Type > for commands`}
            placeholder={pick ? pick.hint : `Search ${what} by name (type > for commands)`}
            spellcheck={false}
            autocomplete="off"
          />
          {busy ? <span class="pal-busy" aria-hidden="true" /> : null}
        </div>
        <div class="pal-list" id="pal-list" role="listbox" ref={listRef}>
          {error ? <div class="pal-hint">The code could not be searched: {error}</div> : null}
          {note ? <div class="pal-hint">{note}</div> : null}
          {(term || commands || pick) && !busy && !error && !rows.length ? <div class="pal-hint">{none}</div> : null}
          {rows.map((r, i) => (
            <div
              key={r.key}
              id={`pal-${i}`}
              data-idx={i}
              role="option"
              aria-selected={i === active}
              class={`pal-row${i === active ? ' on' : ''}${r.group && i ? ' rule' : ''}`}
              onClick={() => choose(r, false)}
              title={r.title}
            >
              {r.icon ? <Icon name={r.icon} /> : pick?.items.some((x) => x.now) ? <span class="pal-space" /> : null}
              <span class="pal-name">
                <Marked s={r.name} words={words} />
              </span>
              <span class="pal-ctx">{r.about}</span>
              <span class="grow" />
              {r.group ? <span class="pal-group">{r.group}</span> : null}
              <Keys text={r.keys} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** "Ctrl+K Ctrl+S" as key caps. */
export function Keys({ text }: { text: string | undefined }) {
  if (!text) return null;
  return (
    <span class="caps" aria-label={text}>
      {text.split(' ').map((press, i) => (
        <span key={i} class="cap-press" aria-hidden="true">
          {press.split(/\+(?=.)/).map((k, j) => (
            <span key={j}>
              {j ? <span class="cap-plus">+</span> : null}
              <kbd>{k}</kbd>
            </span>
          ))}
        </span>
      ))}
    </span>
  );
}
