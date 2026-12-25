/** The panel without a folder: no problems, and what lay said while it read one. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Edge } from '../frame/Edge';
import { CommandButton } from '../frame/TitleRow';
import { PanelTabs } from '../panel/PanelTabs';
import { store, useStore } from '../state';
import { useStart } from './data';

const TABS = [
  ['problems', 'Problems'],
  ['output', 'Output'],
] as const;

function Output() {
  const text = useStart().log.join('\n');
  const body = useRef<HTMLDivElement>(null);
  /** New lines are followed, until somebody scrolls up to read. */
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    if (atEnd.current) body.current!.scrollTop = body.current!.scrollHeight;
  }, [text]);
  return (
    <div
      class="panel-body panel-scroll"
      role="tabpanel"
      aria-label="Output"
      ref={body}
      onScroll={({ currentTarget: el }) => {
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 4;
      }}
    >
      {text ? <pre class="output">{text}</pre> : <p class="panel-note">What lay says while it reads a folder comes here.</p>}
    </div>
  );
}

export function StartPanel() {
  const output = useStore((s) => s.panelTab === 'output');
  const full = useStore((s) => s.panelFull);
  return (
    <section class="panel" aria-label="Panel">
      {full ? null : <Edge which="panel" label="Panel size" />}
      <header class="panel-h">
        <PanelTabs tabs={TABS} on={output ? 'output' : 'problems'} choose={(panelTab) => store.set({ panelTab })} />
        <span class="grow" />
        <CommandButton id="workbench.action.toggleMaximizedPanel" name={full ? 'down' : 'up'} label={full ? 'Restore Panel Size' : 'Maximize Panel Size'} />
        <CommandButton id="workbench.action.togglePanel" name="close" label="Hide Panel" />
      </header>
      {output ? (
        <Output />
      ) : (
        <div class="panel-body panel-scroll" role="tabpanel" aria-label="Problems">
          <p class="panel-note">No problems have been found.</p>
        </div>
      )}
    </section>
  );
}
