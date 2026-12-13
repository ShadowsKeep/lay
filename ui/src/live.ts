/**
 * Live model updates: meta loading + EventSource('/api/events') listening to event "model".
 * On update: remember the revision, flash the changed files, bump dataRev so every pane refetches.
 */
import type { ModelEvent } from '../../src/model/api';
import { EVENTS_URL, api } from './api';
import { bumpData, flashFiles, store } from './state';
import { errorMessage } from './util';

let metaSeq = 0;

export async function loadMeta(): Promise<void> {
  const seq = ++metaSeq;
  try {
    const meta = await api.meta();
    if (seq !== metaSeq) return;
    store.set((s) => ({
      meta,
      metaError: null,
      serverRevision: Math.max(s.serverRevision, typeof meta.revision === 'number' ? meta.revision : 0),
    }));
  } catch (e) {
    if (seq !== metaSeq) return;
    store.set({ metaError: errorMessage(e) });
  }
}

function parseEvent(data: string): ModelEvent | null {
  try {
    const v = JSON.parse(data) as Partial<ModelEvent>;
    if (!v || typeof v !== 'object') return null;
    return {
      revision: typeof v.revision === 'number' ? v.revision : 0,
      changedFiles: Array.isArray(v.changedFiles) ? v.changedFiles.filter((f): f is string => typeof f === 'string') : [],
      generatedAt: typeof v.generatedAt === 'string' ? v.generatedAt : '',
    };
  } catch {
    return null;
  }
}

/** Start the live connection. Returns a stop function. */
export function startLive(): () => void {
  let es: EventSource | null = null;
  let stopped = false;
  let everOpened = false;
  let retryMs = 1000;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const onModel = (ev: MessageEvent) => {
    const m = parseEvent(String(ev.data ?? ''));
    if (m) {
      store.set((s) => ({ serverRevision: Math.max(s.serverRevision, m.revision) }));
      flashFiles(m.changedFiles);
    }
    void loadMeta();
    bumpData();
  };

  const connect = () => {
    if (stopped) return;
    if (typeof EventSource === 'undefined') {
      store.set({ live: 'offline' });
      return;
    }
    store.set({ live: everOpened ? 'reconnecting' : 'connecting' });
    let source: EventSource;
    try {
      source = new EventSource(EVENTS_URL);
    } catch {
      store.set({ live: 'offline' });
      scheduleRetry();
      return;
    }
    es = source;
    source.addEventListener('model', onModel as EventListener);
    source.onopen = () => {
      retryMs = 1000;
      store.set({ live: 'live' });
      if (everOpened) {
        // We may have missed events while disconnected: refresh everything.
        void loadMeta();
        bumpData();
      }
      everOpened = true;
    };
    source.onerror = () => {
      if (stopped) return;
      if (source.readyState === EventSource.CLOSED) {
        // The browser gave up (non-200 / wrong content type): reconnect ourselves.
        source.close();
        if (es === source) es = null;
        store.set({ live: 'offline' });
        scheduleRetry();
      } else {
        store.set({ live: 'reconnecting' });
      }
    };
  };

  const scheduleRetry = () => {
    if (stopped) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, retryMs);
    retryMs = Math.min(15000, Math.round(retryMs * 1.8));
  };

  connect();
  return () => {
    stopped = true;
    if (retryTimer) clearTimeout(retryTimer);
    es?.close();
    es = null;
  };
}
