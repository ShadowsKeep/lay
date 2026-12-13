/** Bottom strip: SystemModel.issues grouped by kind; a row jumps to its node. */
import { useState } from 'preact/hooks';
import type { SystemIssue, SystemModel } from '../../../src/system/types';
import { EditorLink, Excerpt, SevGlyph } from './bits';
import { groupIssues, type SysIndex } from './graph';

const ROW_CAP = 200;

export function IssuesStrip({ model, index, onNode }: { model: SystemModel; index: SysIndex; onNode: (id: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [excerpt, setExcerpt] = useState<string | null>(null);
  const groups = groupIssues(model.issues);
  const current = groups.find((g) => g.kind === open);
  const onMap = (i: SystemIssue) => !!i.node && index.byId.has(i.node);

  const pick = (i: SystemIssue) => {
    if (onMap(i)) onNode(i.node!);
    else setExcerpt(excerpt === i.id ? null : i.id);
  };
  const toggleGroup = (kind: string) => {
    const next = open === kind ? null : kind;
    setOpen(next);
    setExcerpt(null);
    // Opening a group also jumps to its first issue that has a node.
    const first = next ? groups.find((g) => g.kind === next)?.issues.find(onMap) : undefined;
    if (first?.node) onNode(first.node);
  };

  return (
    <div class="sv-issues">
      {current ? (
        <div class="sv-issue-list">
          {current.issues.slice(0, ROW_CAP).map((i) => (
            <div key={i.id}>
              <div
                class="sv-issue-row"
                role="button"
                title={`${i.text}\n${onMap(i) ? 'click: show on the map' : 'click: source excerpt'}`}
                onClick={() => pick(i)}
              >
                <SevGlyph severity={i.severity} />
                <span class="sv-issue-msg">{i.message}</span>
                <span class="sv-grow" />
                {onMap(i) ? <span class="sv-dim">{index.byId.get(i.node!)!.name}</span> : null}
                <code class="sv-dim">
                  {i.file}:{i.line}
                </code>
                <EditorLink root={model.root} file={i.file} line={i.line} col={i.col} />
              </div>
              {excerpt === i.id ? <Excerpt file={i.file} line={i.line} /> : null}
            </div>
          ))}
          {current.issues.length > ROW_CAP ? <div class="sv-none sv-pad">+{current.issues.length - ROW_CAP} more</div> : null}
        </div>
      ) : null}
      <div class="sv-issue-bar">
        <span class="sv-issue-t">issues</span>
        <span class="sv-count">{model.issues.length}</span>
        {groups.map((g) => (
          <button key={g.kind} class={`sv-ik${open === g.kind ? ' sv-on' : ''}`} aria-expanded={open === g.kind} onClick={() => toggleGroup(g.kind)}>
            <SevGlyph severity={g.severity} />
            {g.kind}
            <b>{g.count}</b>
          </button>
        ))}
        {!groups.length ? <span class="sv-none">none found</span> : null}
      </div>
    </div>
  );
}
