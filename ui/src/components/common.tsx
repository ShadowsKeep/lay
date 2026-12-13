import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { EntitySummary } from '../../../src/model/api';
import type { RelationKind } from '../../../src/model/types';
import { selectEntity, useStore } from '../state';
import { kindFamily, kindGlyph, relationLabel } from '../util';

export function KindBadge({ kind, title }: { kind: string; title?: string }) {
  return (
    <span class={`kb kb-${kindFamily(kind)}`} data-kind={kind} title={title ?? kind}>
      {kindGlyph(kind)}
    </span>
  );
}

export function RelBadge({ kind, direction, count }: { kind: RelationKind | string; direction?: 'out' | 'in'; count?: number }) {
  const label = direction ? relationLabel(kind as RelationKind, direction) : kind;
  return (
    <span class={`rk rk-${kind}`} title={kind}>
      {label}
      {count !== undefined ? <span class="rk-n">{count}</span> : null}
    </span>
  );
}

/** Clickable entity reference: kind badge + name (+ file:line). Click selects it. */
export function EntityLink({
  e,
  showFile = false,
  onSelect,
  title,
  disabled = false,
}: {
  e: EntitySummary;
  showFile?: boolean;
  onSelect?: (id: string) => void;
  title?: string;
  disabled?: boolean;
}) {
  const selected = useStore((s) => s.selection?.type === 'entity' && s.selection.id === e.id);
  const loc = e.file ? `${e.file}${e.line ? `:${e.line}` : ''}` : '';
  const click = (ev: MouseEvent) => {
    ev.stopPropagation();
    if (disabled) return;
    if (onSelect) onSelect(e.id);
    else selectEntity(e.id);
  };
  return (
    <span
      class={`el${selected ? ' el-sel' : ''}${disabled ? ' el-off' : ''}`}
      onClick={click}
      title={title ?? `${e.id}${loc ? `\n${loc}` : ''}`}
      role={disabled ? undefined : 'button'}
    >
      <KindBadge kind={e.kind} />
      <span class={`el-name${e.exported ? ' el-exp' : ''}`}>{e.name}</span>
      {showFile && loc ? <span class="el-file">{loc}</span> : null}
    </span>
  );
}

export function Loading({ label = 'loading' }: { label?: string }) {
  return (
    <div class="state state-loading">
      <span class="spin" aria-hidden="true" />
      {label}…
    </div>
  );
}

export function ErrorBox({ error, what }: { error: string; what?: string }) {
  return (
    <div class="state state-error" role="alert">
      <span class="state-tag">error</span>
      {what ? <span class="state-what">{what}: </span> : null}
      <span class="state-msg">{error}</span>
    </div>
  );
}

export function Empty({ children }: { children: ComponentChildren }) {
  return <div class="state state-empty">{children}</div>;
}

/** Collapsible section with a dense header. */
export function Section({
  title,
  count,
  children,
  defaultOpen = true,
  extra,
  className,
}: {
  title: ComponentChildren;
  count?: number | string;
  children: ComponentChildren;
  defaultOpen?: boolean;
  extra?: ComponentChildren;
  className?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section class={`sec${open ? '' : ' sec-closed'}${className ? ` ${className}` : ''}`}>
      <header class="sec-h" onClick={() => setOpen(!open)}>
        <span class="caret">{open ? '▾' : '▸'}</span>
        <span class="sec-t">{title}</span>
        {count !== undefined ? <span class="sec-n">{count}</span> : null}
        {extra ? (
          <span class="sec-x" onClick={(e) => e.stopPropagation()}>
            {extra}
          </span>
        ) : null}
      </header>
      {open ? <div class="sec-b">{children}</div> : null}
    </section>
  );
}

/** Thin proportional bar for weights. */
export function Bar({ value, max, kind }: { value: number; max: number; kind?: string }) {
  const pct = max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0;
  return (
    <span class="bar">
      <span class={`bar-fill${kind ? ` bar-${kind}` : ''}`} style={{ width: `${pct}%` }} />
    </span>
  );
}

/** Show the first `initial` items with a "show all" toggle. */
export function useLimit<T>(items: readonly T[], initial: number): { shown: readonly T[]; more: ComponentChildren } {
  const [all, setAll] = useState(false);
  if (all || items.length <= initial) {
    const more =
      all && items.length > initial ? (
        <button class="lnk more" onClick={() => setAll(false)}>
          show fewer
        </button>
      ) : null;
    return { shown: items, more };
  }
  return {
    shown: items.slice(0, initial),
    more: (
      <button class="lnk more" onClick={() => setAll(true)}>
        show all {items.length} (+{items.length - initial})
      </button>
    ),
  };
}
