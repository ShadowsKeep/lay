/** Places in the code as lines with their number. A click shows the code around one. */
import { useEffect, useState } from 'preact/hooks';
import type { Evidence } from '../../../src/model/types';
import { api } from '../api';
import { openInEditor } from '../editor';
import { Icon } from '../frame/icons';
import { openMenu, useStore } from '../state';
import { Excerpt } from '../system/bits';
import { copy } from '../copy';
import { errorMessage } from '../util';
import { many } from './rows';

export type Lines = 'none' | 'first' | 'all';

function SiteLine({ at }: { at: Evidence }) {
  const root = useStore((s) => s.meta?.root) ?? '';
  const [open, setOpen] = useState(false);
  const place = `${at.file}:${at.line}`;
  return (
    <>
      <div class="site">
        <button
          class="site-line"
          aria-expanded={open}
          title={place}
          onClick={() => setOpen(!open)}
          onContextMenu={(e) => openMenu(e, [{ text: 'Open in Editor', on: () => openInEditor(root, at) }, { text: 'Copy Path', on: () => void copy(place) }])}
        >
          <span class="site-n">{at.line}</span>
          <code>{at.text || place}</code>
        </button>
        <button class="icon-button" aria-label={`Open ${place} in the editor`} title="Open in Editor" onClick={() => openInEditor(root, at)}>
          <Icon name="open" />
        </button>
      </div>
      {open ? (
        <div class="system-view site-code">
          <Excerpt file={at.file} line={at.line} />
        </div>
      ) : null}
    </>
  );
}

/** `total`: how many there are; only the first few come with a link, and the rest are asked for on a click. */
export function Sites({ link, sites, total, lines, first = 1 }: { link: string; sites: readonly Evidence[]; total: number; lines: Lines; first?: number }) {
  const [more, setMore] = useState(false);
  const [full, setFull] = useState<readonly Evidence[] | undefined>(undefined);
  const [error, setError] = useState('');
  const known = full ?? sites;
  const all = more || lines === 'all';
  const shown = all ? known : lines === 'none' ? [] : known.slice(0, first);
  const left = Math.max(total, known.length) - shown.length;
  const showMore = () => {
    setMore(true);
    setError('');
    if (full || known.length >= total) return;
    api.relation(link).then(
      (r) => setFull(r.relation?.evidence ?? known),
      (e: unknown) => {
        setError(errorMessage(e));
        // the button is there again
        setMore(false);
      },
    );
  };
  useEffect(() => {
    if (lines === 'all') showMore();
  }, [lines, link]);
  return (
    <div class="sites">
      {shown.map((at, i) => (
        <SiteLine key={`${at.file}:${at.line}:${at.col}:${i}`} at={at} />
      ))}
      {left > 0 && !(more && !full) ? (
        <button class="text-link some-more" onClick={showMore}>
          {shown.length ? `Show ${many(left, 'More Place', 'More Places')}` : many(left, 'place in the code', 'places in the code')}
        </button>
      ) : more && !full && !error && known.length < total ? (
        <span class="dim some-more">Reading…</span>
      ) : null}
      {error ? <p class="dim some-more">The other places could not be read: {error}</p> : null}
    </div>
  );
}
