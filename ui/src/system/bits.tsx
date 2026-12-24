/** Small presentational pieces shared by the System view's panels. */
import { useEffect, useState } from 'preact/hooks';
import type { Evidence, SystemModel } from '../../../src/system/types';
import { editorClick } from '../editor';
import { editorHref, systemApi, type SourceLines } from './api';
import { linkStyleOf, nodeStyleOf, type Severity } from './graph';
import { Icon, Turn, type IconName } from '../frame/icons';
import { knownPart } from '../search';

/** Pack colours are arbitrary CSS colours: mix them towards the theme foreground so they stay legible. */
export function tint(color: string | undefined): string | undefined {
  if (!color) return undefined;
  return color.startsWith('var(') ? color : `color-mix(in srgb, ${color} 78%, var(--fg, #c9cfd6))`;
}

/** The sign of a kind of part: lay's own icon, or the letters a pack gave it. */
export function GlyphTag({ styles, kind }: { styles: SystemModel['styles']; kind: string }) {
  const s = nodeStyleOf(styles, kind);
  const title = s.description ? `${s.label}: ${s.description}` : s.label;
  const icon = knownPart(kind);
  if (icon)
    return (
      <span class={`kind-icon ic-${icon}`} title={title}>
        <Icon name={icon} />
      </span>
    );
  return (
    <span class="sv-glyph" style={s.color ? { color: tint(s.color) } : undefined} title={title}>
      {s.glyph}
    </span>
  );
}

export function LinkKindTag({ styles, kind }: { styles: SystemModel['styles']; kind: string }) {
  const s = linkStyleOf(styles, kind);
  return (
    <span class="sv-lk" title={s.description ? `${kind}: ${s.description}` : kind}>
      {s.label}
    </span>
  );
}

const SEVERITY: Record<Severity, IconName> = { error: 'error', warn: 'warn', info: 'note' };

export function SevGlyph({ severity }: { severity: Severity }) {
  return (
    <span class={`sv-sev tone-${severity}`} title={severity}>
      <Icon name={SEVERITY[severity] ?? 'note'} />
    </span>
  );
}

export function EditorLink({ root, file, line, col }: { root: string; file: string; line?: number; col?: number }) {
  const href = editorHref(root, file, line, col);
  if (!href) return null;
  return (
    <a class="sv-ed" href={href} title={`open in editor\n${file}${line ? `:${line}` : ''}`} onClick={(e) => editorClick(e, { file, line, col })}>
      <Icon name="open" />
    </a>
  );
}

/** Source excerpt around a site, from GET /api/source (also serves non-TS files such as compose yaml). */
export function Excerpt({ file, line }: { file: string; line: number }) {
  const [src, setSrc] = useState<SourceLines | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setSrc(null);
    setError(null);
    systemApi.source(file, line, 5).then(
      (s) => {
        if (live) setSrc(s);
      },
      (e: unknown) => {
        if (live) setError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => {
      live = false;
    };
  }, [file, line]);
  if (error) return <div class="sv-src sv-src-msg">no excerpt: {error}</div>;
  if (!src) return <div class="sv-src sv-src-msg">loading source…</div>;
  const lines = Array.isArray(src.lines) ? src.lines : [];
  const start = typeof src.startLine === 'number' ? src.startLine : 1;
  const width = String(start + lines.length).length;
  return (
    <pre class="sv-src">
      {lines.map((text, i) => {
        const n = start + i;
        return (
          <div key={n} class={`sv-src-l${n === (src.highlight ?? line) ? ' sv-src-hl' : ''}`}>
            <span class="sv-src-n">{String(n).padStart(width, ' ')}</span>
            <span class="sv-src-t">{text || ' '}</span>
          </div>
        );
      })}
    </pre>
  );
}

/** One evidence site: file:line on the first line, the trimmed source line below. Click: excerpt. */
export function EvidenceRow({ root, ev }: { root: string; ev: Evidence }) {
  const [open, setOpen] = useState(false);
  if (!ev || typeof ev.file !== 'string') return null;
  return (
    <div class={`sv-ev${open ? ' sv-ev-open' : ''}`}>
      <div
        class="sv-ev-row"
        role="button"
        title={`${ev.file}:${ev.line}:${ev.col}\nclick: source excerpt`}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open);
        }}
      >
        <Turn open={open} />
        <span class="sv-loc">
          <bdi>
            {ev.file}
            <span class="sv-ln">:{ev.line}</span>
          </bdi>
        </span>
        <EditorLink root={root} file={ev.file} line={ev.line} col={ev.col} />
        <code class="sv-ev-text">{ev.text}</code>
      </div>
      {open ? <Excerpt file={ev.file} line={ev.line} /> : null}
    </div>
  );
}
