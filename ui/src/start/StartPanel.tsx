/** The panel without a folder: no problems, and what lay said while it read one. */
import { useEffect, useRef } from 'preact/hooks';
import { Edge } from '../frame/Edge';
import { CommandButton } from '../frame/TitleRow';
import { store, useStore } from '../state';

const TABS = [
  ['problems', 'Problems'],
  ['output', 'Output'],
] as const;

export function StartPanel() {
  const output = useStore((s) => s.panelTab === 'output');
  const full = useStore((s) => s.panelFull);
  const log = useStore((s) => s.opening?.log);
  const end = useRef<HTMLDivElement>(null);
  const text = log?.join('\n') ?? '';
  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [text, output]);
  return (
    <section class="panel" aria-label="Panel">
      {full ? null : <Edge which="panel" label="Panel size" />}
      <header class="panel-h">
        <div class="panel-tabs" role="tablist">
          {TABS.map(([id, title]) => {
            const on = (id === 'output') === output;
            return (
              <button key={id} role="tab" aria-selected={on} class={`panel-tab${on ? ' on' : ''}`} onClick={() => store.set({ panelTab: id })}>
                {title}
              </button>
            );
          })}
        </div>
        <span class="grow" />
        <CommandButton id="workbench.action.toggleMaximizedPanel" name={full ? 'down' : 'up'} label={full ? 'Restore Panel Size' : 'Maximize Panel Size'} />
        <CommandButton id="workbench.action.togglePanel" name="close" label="Hide Panel" />
      </header>
      <div class="panel-body panel-scroll" role="tabpanel" aria-label={output ? 'Output' : 'Problems'}>
        {output && text ? (
          <pre class="output">
            {text}
            <div ref={end} />
          </pre>
        ) : (
          <p class="panel-note">{output ? 'What lay says while it reads a folder comes here.' : 'No problems have been found.'}</p>
        )}
      </div>
    </section>
  );
}
