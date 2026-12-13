import { useState } from 'preact/hooks';
import type { Evidence } from '../../../src/model/types';
import { api } from '../api';
import { useAsync } from '../hooks';
import { useStore } from '../state';
import { joinRoot, vscodeLink } from '../util';
import { ErrorBox, Loading } from './common';

/** "open in editor" link: vscode://file/<absPath>:<line>:<col>. */
export function EditorLink({ file, line, col, absPath }: { file: string; line?: number; col?: number; absPath?: string }) {
  const root = useStore((s) => s.meta?.root ?? '');
  const abs = absPath || (root ? joinRoot(root, file) : '');
  if (!abs) return null;
  const href = vscodeLink(abs, line, col);
  return (
    <a class="ed-link" href={href} title={`open in editor\n${abs}${line ? `:${line}` : ''}`} onClick={(e) => e.stopPropagation()}>
      ↗
    </a>
  );
}

/** Inline source excerpt from /api/source with the target line highlighted. */
export function SourceExcerptView({ file, line, col, context = 6 }: { file: string; line: number; col?: number; context?: number }) {
  const rev = useStore((s) => s.dataRev);
  const st = useAsync(() => api.source(file, line, context), `${file}:${line}:${context}`, rev);
  if (st.error) return <ErrorBox error={st.error} what="source" />;
  if (!st.data) return <Loading label="source" />;
  const ex = st.data;
  const lines = Array.isArray(ex.lines) ? ex.lines : [];
  const start = typeof ex.startLine === 'number' ? ex.startLine : 1;
  const hl = typeof ex.highlight === 'number' ? ex.highlight : line;
  const width = String(start + lines.length).length;
  return (
    <div class="src">
      <div class="src-h">
        <span class="src-f">{ex.file || file}</span>
        <EditorLink file={file} line={hl} col={col} absPath={ex.absPath} />
      </div>
      <pre class="src-b">
        {lines.map((text, i) => {
          const n = start + i;
          return (
            <div key={n} class={`src-l${n === hl ? ' src-hl' : ''}`}>
              <span class="src-n">{String(n).padStart(width, ' ')}</span>
              <span class="src-t">{text || ' '}</span>
            </div>
          );
        })}
      </pre>
    </div>
  );
}

/**
 * One evidence site: file:line + trimmed text. Clicking toggles the inline source excerpt.
 * `noExcerpt` for sites that may not exist in the working tree (diff baseline).
 */
export function EvidenceLine({ ev, noExcerpt = false, label }: { ev: Evidence; noExcerpt?: boolean; label?: string }) {
  const [open, setOpen] = useState(false);
  if (!ev || typeof ev.file !== 'string') return null;
  const loc = `${ev.file}:${ev.line}${ev.col ? `:${ev.col}` : ''}`;
  const toggle = (e: MouseEvent) => {
    e.stopPropagation();
    if (!noExcerpt) setOpen(!open);
  };
  return (
    <div class={`ev${open ? ' ev-open' : ''}${noExcerpt ? ' ev-static' : ''}`}>
      <div class="ev-row" onClick={toggle} title={noExcerpt ? `${loc} (baseline: no excerpt)` : `${loc}\nclick: source excerpt`}>
        <span class="ev-caret">{noExcerpt ? '·' : open ? '▾' : '▸'}</span>
        {label ? <span class="ev-label">{label}</span> : null}
        <span class="ev-loc">
          {ev.file}
          <span class="ev-ln">:{ev.line}</span>
        </span>
        <span class="ev-text">{ev.text}</span>
        {!noExcerpt ? <EditorLink file={ev.file} line={ev.line} col={ev.col} /> : null}
      </div>
      {open ? <SourceExcerptView file={ev.file} line={ev.line} col={ev.col} /> : null}
    </div>
  );
}

/** A list of evidence sites with an optional cap. */
export function EvidenceList({ evidence, max = 5, noExcerpt = false }: { evidence: readonly Evidence[]; max?: number; noExcerpt?: boolean }) {
  const [all, setAll] = useState(false);
  const list = Array.isArray(evidence) ? evidence : [];
  const shown = all ? list : list.slice(0, max);
  return (
    <div class="evl">
      {shown.map((ev, i) => (
        <EvidenceLine key={`${ev.file}:${ev.line}:${ev.col}:${i}`} ev={ev} noExcerpt={noExcerpt} />
      ))}
      {list.length > max ? (
        <button class="lnk more" onClick={() => setAll(!all)}>
          {all ? 'show fewer' : `+${list.length - max} more sites`}
        </button>
      ) : null}
    </div>
  );
}
