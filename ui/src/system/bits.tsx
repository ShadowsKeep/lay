/** Small presentational pieces shared by the System view's panels. */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Evidence, SystemModel } from '../../../src/system/types';
import { useStore } from '../state';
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

/** A row that is used like a button and has links or buttons of its own in it: with the mouse, and with Enter or Space. */
export function likeButton(on: () => void) {
  return {
    role: 'button' as const,
    tabIndex: 0,
    onClick: (e: Event) => {
      e.stopPropagation();
      on();
    },
    onKeyDown: (e: KeyboardEvent) => {
      if ((e.key !== 'Enter' && e.key !== ' ') || e.target !== e.currentTarget) return;
      e.preventDefault();
      on();
    },
  };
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

/**
 * Source excerpt around a site, from GET /api/source (also serves non-TS files such as compose yaml).
 * `from`: what the line was taken from. With a new one the code is read again; without it the code stays that of the line.
 */
export function Excerpt({ file, line, from }: { file: string; line: number; from?: unknown }) {
  const [read, setRead] = useState<{ of: string; src: SourceLines } | null>(null);
  const src = read?.src;
  const of = `${file}:${line}`;
  const [error, setError] = useState<{ of: string; text: string } | null>(null);
  const marked = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    systemApi.source(file, line, 5).then(
      (s) => {
        if (!live) return;
        setRead({ of, src: s });
        setError(null);
      },
      (e: unknown) => {
        if (live) setError({ of, text: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => {
      live = false;
    };
  }, [file, line, from]);
  // the code of the place before stays until this one is read, so that nothing jumps
  useLayoutEffect(() => {
    if (src) marked.current?.scrollIntoView({ block: 'nearest' });
  }, [read?.of]);
  if (error?.of === of) return <div class="sv-src sv-src-msg">The code cannot be shown: {error.text}</div>;
  if (!src) return <div class="sv-src sv-src-msg">Reading the code…</div>;
  const lines = Array.isArray(src.lines) ? src.lines : [];
  const start = typeof src.startLine === 'number' ? src.startLine : 1;
  const width = String(start + lines.length).length;
  return (
    <pre class={`sv-src${read?.of === of ? '' : ' old'}`}>
      {lines.map((text, i) => {
        const n = start + i;
        return (
          <div key={n} ref={n === (src.highlight ?? line) ? marked : undefined} class={`sv-src-l${n === (src.highlight ?? line) ? ' sv-src-hl' : ''}`}>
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
        title={`${ev.file}:${ev.line}:${ev.col}\nclick: source excerpt`}
        aria-expanded={open}
        {...likeButton(() => setOpen(!open))}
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

/** A place in a file, as text: a click opens it in the editor. */
export function At({ file, line }: { file: string; line: number }) {
  const root = useStore((s) => s.meta?.root) ?? '';
  const text = `${file}:${line}`;
  const href = editorHref(root, file, line);
  return href ? (
    <a class="text-link" href={href} title="Open in the editor" onClick={(e) => editorClick(e, { file, line })}>
      {text}
    </a>
  ) : (
    <>{text}</>
  );
}
