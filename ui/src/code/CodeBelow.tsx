/** The code of the row that is picked in a list, beside or under the list. With more than one place: from one to the next. */
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useState } from 'preact/hooks';
import { openInEditor } from '../editor';
import { IconButton } from '../frame/TitleRow';
import { useStore } from '../state';
import { Excerpt } from '../system/bits';
import type { Site } from './rows';
import '../system/system.css';

export function CodeBelow({ of, sites, from, title, onClose, children }: { /** Which row it is about. */ of: string; sites: readonly Site[]; /** With a new one the code is read again. */ from?: unknown; /** Shown when there is no place in the code. */ title?: string; onClose: () => void; /** Before the code. */ children?: ComponentChildren }) {
  const root = useStore((s) => s.meta?.root) ?? '';
  const [at, setAt] = useState(0);
  useLayoutEffect(() => setAt(0), [of]);
  const i = Math.min(at, sites.length - 1);
  const site = sites[i];
  return (
    <section class="list-code system-view" aria-label="Code">
      <header>
        <span class="row-text" title={site?.file}>
          {site ? `${site.file}:${site.line}` : title}
        </span>
        {sites.length > 1 ? (
          <>
            <span class="dim">
              {i + 1} of {sites.length}
            </span>
            <IconButton name="arrowUp" label="Previous Place" off={i === 0} on={() => setAt(i - 1)} />
            <IconButton name="arrowDown" label="Next Place" off={i === sites.length - 1} on={() => setAt(i + 1)} />
          </>
        ) : null}
        {site ? <IconButton name="open" label="Open in Editor" on={() => openInEditor(root, site)} /> : null}
        <IconButton name="close" label="Close" on={onClose} />
      </header>
      {children}
      {site ? <Excerpt file={site.file} line={site.line} from={from} /> : null}
    </section>
  );
}
