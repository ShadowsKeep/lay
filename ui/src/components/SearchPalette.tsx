import { useEffect, useRef, useState } from 'preact/hooks';
import type { SearchHit } from '../../../src/model/api';
import { api } from '../api';
import { closeSearch, selectEntity, useStore } from '../state';
import { errorMessage } from '../util';
import { KindBadge } from './common';

const LIMIT = 50;

/** Highlight the first case-insensitive occurrence of q in s. */
function Highlight({ s, q }: { s: string; q: string }) {
  const i = q ? s.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (i < 0) return <>{s}</>;
  return (
    <>
      {s.slice(0, i)}
      <mark>{s.slice(i, i + q.length)}</mark>
      {s.slice(i + q.length)}
    </>
  );
}

export function SearchPalette() {
  const isOpen = useStore((s) => s.searchOpen);
  if (!isOpen) return null;
  return <Palette />;
}

function Palette() {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const term = q.trim();
    const my = ++seq.current;
    if (!term) {
      setHits([]);
      setBusy(false);
      setError(null);
      return;
    }
    setBusy(true);
    const t = setTimeout(() => {
      api.search(term, { limit: LIMIT }).then(
        (res) => {
          if (my !== seq.current) return;
          setHits(Array.isArray(res) ? res : []);
          setActive(0);
          setError(null);
          setBusy(false);
        },
        (e: unknown) => {
          if (my !== seq.current) return;
          setError(errorMessage(e));
          setHits([]);
          setBusy(false);
        },
      );
    }, 120);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [active, hits]);

  const choose = (h: SearchHit | undefined) => {
    if (!h) return;
    closeSearch();
    selectEntity(h.entity.id);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(hits.length - 1, a + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === 'PageDown') {
      e.preventDefault();
      setActive((a) => Math.min(hits.length - 1, a + 10));
    } else if (e.key === 'PageUp') {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 10));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(hits[active]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeSearch();
    }
  };

  const term = q.trim();
  return (
    <div class="pal-back" onMouseDown={(e) => e.target === e.currentTarget && closeSearch()}>
      <div class="pal" role="dialog" aria-label="search">
        <div class="pal-in">
          <span class="pal-prompt">/</span>
          <input
            ref={inputRef}
            value={q}
            onInput={(e) => setQ(e.currentTarget.value)}
            onKeyDown={onKeyDown}
            placeholder="search symbols, files, chunks, packages…"
            spellcheck={false}
            autocomplete="off"
          />
          {busy ? <span class="busy">…</span> : <span class="dim">{term ? `${hits.length}${hits.length >= LIMIT ? '+' : ''}` : ''}</span>}
        </div>
        <div class="pal-list" ref={listRef}>
          {error ? <div class="state state-error">error: {error}</div> : null}
          {!term ? (
            <div class="pal-hint">
              type to search · <kbd>↑</kbd>
              <kbd>↓</kbd> move · <kbd>Enter</kbd> select · <kbd>Esc</kbd> close
            </div>
          ) : null}
          {term && !busy && !error && !hits.length ? <div class="pal-hint">no matches</div> : null}
          {hits.map((h, i) => (
            <div
              key={h.entity.id}
              data-idx={i}
              class={`pal-row${i === active ? ' on' : ''}`}
              onMouseMove={() => i !== active && setActive(i)}
              onClick={() => choose(h)}
              title={h.entity.id}
            >
              <KindBadge kind={h.entity.kind} />
              <span class={`pal-name${h.entity.exported ? ' el-exp' : ''}`}>
                <Highlight s={h.entity.name} q={term} />
              </span>
              <span class="pal-ctx">{h.context || h.entity.file || ''}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
