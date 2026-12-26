import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { TreeNode } from '../../../src/model/api';
import { api } from '../api';
import { CodeIcon } from '../code/Thing';
import { codeMenu, showOnCodeMap } from '../code/code-menu';
import { many } from '../code/rows';
import { badgeFor } from '../issues';
import { openBroken, openMenu, selectEntity, useStore } from '../state';
import { errorMessage, fmtCompact, idTouchesFiles } from '../util';
import { ErrorBox, Loading } from './common';
import { rowId } from '../frame/Rows';
import { createTyped, typedTo } from '../frame/typed';
import { Turn } from '../frame/icons';

const ROOT = '\u0000root';

type Row =
  | { type: 'node'; node: TreeNode; depth: number; parentId: string | null }
  | { type: 'status'; key: string; depth: number; loading: boolean; error?: string };

/** What was opened and read stays when the side bar is closed or shows something else. */
const kept = { rev: -1, children: new Map<string, TreeNode[]>(), open: new Set<string>(), opened: false, fold: undefined as (() => void) | undefined };

/** Closes every folder but the project itself. */
export function foldFiles(): void {
  kept.fold?.();
}

const FOLDER: ReadonlySet<string> = new Set(['project', 'package', 'chunk']);
const ROW = 22;

export function Tree() {
  const rev = useStore((s) => s.dataRev);
  const selection = useStore((s) => s.selection);
  const selAncestors = useStore((s) => s.selAncestors);
  const flash = useStore((s) => s.flash);
  const selectedId = selection?.type === 'entity' ? selection.id : null;

  const [children, setChildren] = useState(kept.children);
  const [loading, setLoading] = useState<Set<string>>(() => new Set());
  const [errors, setErrors] = useState<Map<string, string>>(() => new Map());
  const [open, setOpen] = useState(kept.open);
  const [cursor, setCursor] = useState<string | null>(selectedId);
  const childrenRef = useRef(children);
  childrenRef.current = children;
  kept.children = children;
  kept.open = open;
  kept.fold = () => {
    setOpen(new Set((children.get(ROOT) ?? []).filter((n) => n.kind === 'project').map((n) => n.id)));
    setCursor(null);
  };
  const typed = useRef(createTyped());
  const inflight = useRef(new Set<string>());
  const listRef = useRef<HTMLDivElement>(null);

  const load = (key: string, force = false): Promise<TreeNode[] | void> => {
    if (inflight.current.has(key)) return Promise.resolve();
    if (!force && childrenRef.current.has(key)) return Promise.resolve();
    inflight.current.add(key);
    setLoading((prev) => new Set(prev).add(key));
    return api.tree(key === ROOT ? undefined : key).then(
      (list) => {
        if (!Array.isArray(list)) list = [];
        const here = new Set(list.map((n) => n.id));
        const gone = (childrenRef.current.get(key) ?? []).filter((n) => !here.has(n.id)).map((n) => n.id);
        setChildren((prev) => {
          const next = new Map(prev).set(key, list);
          for (const id of gone) next.delete(id);
          return next;
        });
        if (gone.length) setOpen((prev) => (gone.some((id) => prev.has(id)) ? new Set([...prev].filter((id) => !gone.includes(id))) : prev));
        setErrors((prev) => {
          if (!prev.has(key)) return prev;
          const m = new Map(prev);
          m.delete(key);
          return m;
        });
        return list;
      },
      (e: unknown) => setErrors((prev) => new Map(prev).set(key, errorMessage(e))),
    ).finally(() => {
      inflight.current.delete(key);
      setLoading((prev) => {
        const s = new Set(prev);
        s.delete(key);
        return s;
      });
    });
  };

  // initial load + live refresh of everything already loaded
  useEffect(() => {
    const changed = kept.rev !== rev;
    kept.rev = rev;
    const has = new Set([...childrenRef.current.keys(), ...open]);
    // from the top down: what is not there any more is not asked for
    const again = async (key: string): Promise<void> => {
      for (const n of (await load(key, true)) ?? []) if (has.has(n.id)) void again(n.id);
    };
    if (changed && childrenRef.current.has(ROOT)) void again(ROOT);
    else for (const k of new Set([ROOT, ...has])) void load(k);
  }, [rev]);

  // a single top-level node (the project) opens by itself
  const rootList = children.get(ROOT);
  useEffect(() => {
    if (kept.opened || !rootList) return;
    kept.opened = true;
    if (rootList.length === 1 && rootList[0].hasChildren) {
      const id = rootList[0].id;
      setOpen((prev) => new Set(prev).add(id));
      load(id);
    }
  }, [rootList]);

  // reveal the selection: open its ancestors once Details has read them
  useLayoutEffect(() => {
    if (selectedId) setCursor(selectedId);
  }, [selectedId]);
  // not together with that: the keys may have gone to another row by then
  useEffect(() => {
    if (!selectedId) return;
    if (!selAncestors || selAncestors.id !== selectedId) return;
    const anc = selAncestors.ancestors;
    if (!anc.length) return;
    setOpen((prev) => {
      let next = prev;
      for (const a of anc) {
        if (!next.has(a)) {
          if (next === prev) next = new Set(prev);
          next.add(a);
        }
      }
      return next;
    });
    for (const a of anc) load(a);
  }, [selectedId, selAncestors]);

  const toggle = (n: TreeNode) => {
    if (!n.hasChildren) return;
    setOpen((prev) => {
      const s = new Set(prev);
      if (s.has(n.id)) s.delete(n.id);
      else s.add(n.id);
      return s;
    });
    if (!open.has(n.id)) load(n.id);
  };

  const rows = useMemo(() => {
    const out: Row[] = [];
    const walk = (key: string, depth: number, parentId: string | null, guard: Set<string>) => {
      const list = children.get(key);
      if (!list) {
        // of the whole list, that is said over it
        if (key !== ROOT && (loading.has(key) || errors.has(key)))
          out.push({ type: 'status', key, depth, loading: loading.has(key), error: errors.get(key) });
        return;
      }
      for (const n of list) {
        out.push({ type: 'node', node: n, depth, parentId });
        if (n.hasChildren && open.has(n.id) && !guard.has(n.id)) {
          guard.add(n.id);
          walk(n.id, depth + 1, n.id, guard);
          guard.delete(n.id);
        }
      }
    };
    walk(ROOT, 0, null, new Set());
    return out;
  }, [children, open, loading, errors]);

  const nodeRows = rows.filter((r): r is Extract<Row, { type: 'node' }> => r.type === 'node');

  // keep the cursor row visible
  useEffect(() => {
    const target = cursor ?? selectedId;
    if (!target || !listRef.current) return;
    const els = listRef.current.querySelectorAll<HTMLElement>('[data-id]');
    for (const el of els) {
      if (el.dataset.id === target) {
        el.scrollIntoView({ block: 'nearest' });
        break;
      }
    }
  }, [cursor, selectedId, rows.length]);

  const at = nodeRows.findIndex((r) => r.node.id === cursor);
  const onKeyDown = (e: KeyboardEvent) => {
    if (!nodeRows.length || e.ctrlKey || e.altKey || e.metaKey) return;
    const idx = at;
    const page = Math.max(1, Math.floor((listRef.current?.clientHeight ?? 0) / ROW) - 1);
    const cur = idx >= 0 ? nodeRows[idx] : undefined;
    const move = (i: number) => {
      const j = Math.max(0, Math.min(nodeRows.length - 1, i));
      setCursor(nodeRows[j].node.id);
    };
    switch (e.key) {
      case 'ArrowDown':
        move(idx < 0 ? 0 : idx + 1);
        break;
      case 'ArrowUp':
        move(idx < 0 ? 0 : idx - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(nodeRows.length - 1);
        break;
      case 'PageDown':
        move(Math.max(idx, 0) + page);
        break;
      case 'PageUp':
        move(idx - page);
        break;
      case 'ArrowRight':
        if (!cur) move(0);
        else if (cur.node.hasChildren && !open.has(cur.node.id)) toggle(cur.node);
        else if (cur.node.hasChildren) move(idx + 1);
        break;
      case 'ArrowLeft':
        if (!cur) move(0);
        else if (cur.node.hasChildren && open.has(cur.node.id)) toggle(cur.node);
        else if (cur.parentId) setCursor(cur.parentId);
        break;
      case 'Enter':
      case ' ':
        if (cur) selectEntity(cur.node.id);
        break;
      default: {
        const text = typed.current(e.key, e.timeStamp);
        const to = text ? typedTo(nodeRows.map((r) => r.node.name), idx, text) : -1;
        if (to < 0) return;
        move(to);
      }
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const rootError = errors.get(ROOT);
  let nth = -1;
  return (
    <div class="tree">
      <div class="tree-list" ref={listRef} tabIndex={0} onKeyDown={onKeyDown} role="tree" aria-label="Files" aria-activedescendant={at >= 0 ? rowId('Files', at) : undefined}>
        {!rootList && rootError ? <ErrorBox error={rootError} what="files" /> : null}
        {!rootList && !rootError ? <Loading text="Reading the files…" /> : null}
        {rootList && rootList.length === 0 ? <p class="side-note">No files were found.</p> : null}
        {rows.map((r) => {
          if (r.type === 'status') {
            return (
              <div key={`status:${r.key}`} class="tr tr-status" style={{ paddingLeft: `${4 + (r.depth + 1) * 12}px` }}>
                <span class="dim">{r.error ? `Could not be read: ${r.error}` : 'Reading…'}</span>
              </div>
            );
          }
          const n = r.node;
          const isOpen = open.has(n.id);
          const wrong = badgeFor(n.issues);
          const cls =
            'tr' +
            (n.id === selectedId ? ' sel' : '') +
            (n.id === cursor ? ' cur' : '') +
            // flash the changed file rows, plus containers that are collapsed over one
            (flash &&
            (n.kind === 'file' || ((n.kind === 'project' || n.kind === 'package' || n.kind === 'chunk') && !isOpen)) &&
            idTouchesFiles(n.id, flash.files)
              ? ' flash'
              : '') +
            (wrong ? ` tone-${wrong.level}` : '') +
            (n.tags?.includes('test') ? ' is-test' : '');
          return (
            <div
              key={n.id}
              class={cls}
              id={rowId('Files', ++nth)}
              data-id={n.id}
              role="treeitem"
              aria-level={r.depth + 1}
              aria-expanded={n.hasChildren ? isOpen : undefined}
              aria-selected={n.id === selectedId}
              title={[n.id.slice(n.id.indexOf(':') + 1), [n.files > 1 && many(n.files, 'file'), many(n.loc, 'line')].filter(Boolean).join(', '), n.tags?.join(', ')].filter(Boolean).join('\n')}
              onClick={(e) => {
                setCursor(n.id);
                selectEntity(n.id);
                // the second click of a double click does not close it again
                if (FOLDER.has(n.kind) && e.detail < 2) toggle(n);
              }}
              onDblClick={() => !FOLDER.has(n.kind) && showOnCodeMap(n.id)}
              onContextMenu={(e) => {
                setCursor(n.id);
                openMenu(e, codeMenu(n));
              }}
            >
              <span class="tr-indent">
                {Array.from({ length: r.depth }, (_, i) => (
                  <span key={i} class="tr-guide" />
                ))}
              </span>
              <span
                class={`tr-caret${n.hasChildren ? '' : ' none'}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setCursor(n.id);
                  toggle(n);
                }}
              >
                {n.hasChildren ? <Turn open={isOpen} /> : ''}
              </span>
              <CodeIcon kind={n.kind} />
              <span class="tr-name">{n.name}</span>
              {n.tags?.includes('entry') || n.tags?.includes('route') ? <span class="dim">{n.tags.includes('route') ? 'route' : 'entry'}</span> : null}
              {wrong ? (
                <button
                  class="tr-count"
                  tabIndex={-1}
                  title={`${many(wrong.count, wrong.level === 'error' ? 'error' : 'warning')}. Click to list ${wrong.count === 1 ? 'it' : 'them'}.`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setCursor(n.id);
                    selectEntity(n.id);
                    openBroken({ scope: n.id });
                  }}
                >
                  {fmtCompact(wrong.count)}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
