/** One side-panel tab for live traffic: the feed and the `lay test --live` results. */
import { useState } from 'preact/hooks';
import { LiveFeed } from './LiveFeed';
import { LiveTestPanel } from './LiveTestPanel';
import type { Observation } from '../../../src/live/types';
import type { LiveHandle } from './useLive';
import './live.css';

export interface LivePanelProps {
  live: LiveHandle;
  onPickLink?: (linkId: string) => void;
  onPickCall?: (call: Observation) => Promise<string>;
}

export function LivePanel({ live, onPickLink, onPickCall }: LivePanelProps) {
  const [view, setView] = useState<'feed' | 'tests'>('feed');
  const failed = live.report?.failed ?? 0;
  return (
    <div class="live-panel">
      <div class="live-head">
        <span class="live-seg">
          <button class={`live-seg-b${view === 'feed' ? ' live-on' : ''}`} aria-pressed={view === 'feed'} onClick={() => setView('feed')}>
            Traffic
          </button>
          <button class={`live-seg-b${view === 'tests' ? ' live-on' : ''}`} aria-pressed={view === 'tests'} onClick={() => setView('tests')}>
            Tests{failed ? <span class="live-result-fail"> ✗ {failed}</span> : null}
          </button>
        </span>
      </div>
      {view === 'feed' ? (
        <LiveFeed recent={live.recent} unmatched={live.overlay?.unmatched} now={live.now} paused={live.paused} since={live.overlay?.window.from} onPick={onPickCall} />
      ) : (
        <LiveTestPanel report={live.report} loading={live.loading} error={live.error} now={live.now} onPickLink={onPickLink} />
      )}
    </div>
  );
}
