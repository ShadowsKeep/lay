/**
 * Live updates: meta loading + EventSource('/api/events').
 * "model": the code was read again. Remember the revision, flash the changed files, bump dataRev so every pane refetches.
 * "parts": a scan of the parts has ended. Only when it found something else are they asked for again.
 * "security": what the Security page shows has changed.
 * The connection is only there while the browser tab is in view: see view.ts.
 */
import type { MetaResponse, ModelEvent, PartsEvent } from '../../src/model/api';
import { EVENTS_URL, api } from './api';
import { securityData } from './security/data';
import { bumpData, flashFiles, metaArrived, store } from './state';
import { systemData } from './system/data';
import { errorMessage } from './util';
import { whileInView } from './view';

let metaSeq = 0;
let newest: Promise<void> = Promise.resolve();

/** Ends when the newest question asked so far has its answer. */
export function loadMeta(): Promise<void> {
  return (newest = askMeta(++metaSeq));
}

async function askMeta(seq: number): Promise<void> {
  try {
    const meta = await api.meta();
    if (seq !== metaSeq) return newest;
    metaArrived(meta);
    store.set((s) => ({ serverRevision: Math.max(s.serverRevision, typeof meta.revision === 'number' ? meta.revision : 0) }));
  } catch (e) {
    if (seq !== metaSeq) return newest;
    store.set({ metaError: errorMessage(e) });
  }
}

export const QUIET_MS = 400;

/** Asks for the parts after the first page is there, so that their map, their problems and the search need not wait for them. Those that are still being read are asked for when they are ready. */
export function askPartsSoon(): void {
  const ready = (): boolean => {
    if (!store.state.meta?.parts?.parts) return false;
    setTimeout(systemData.need, QUIET_MS);
    return true;
  };
  void newest.then(() => {
    if (ready()) return;
    const off = store.subscribe(() => ready() && off());
  });
}

const codeOf = (m: MetaResponse): string => JSON.stringify([m.revision, m.generatedAt, m.refreshing]);
const partsOf = (m: MetaResponse): string => JSON.stringify(m.parts);

/** Events may have been missed, but the server was there all the time: asks again for what the meta says is new. */
async function catchUp(): Promise<void> {
  const before = store.state.meta;
  await loadMeta();
  const now = store.state.meta;
  if (!now || now === before) return;
  if (!before || codeOf(before) !== codeOf(now)) bumpData();
  if (!before || partsOf(before) !== partsOf(now)) systemData.refresh();
  if (before?.security?.revision !== now.security?.revision) securityData.refresh();
}

/** Everything again: the server was gone, and nobody knows what it did meanwhile. */
function askAll(): void {
  void loadMeta();
  bumpData();
  systemData.refresh();
  securityData.refresh();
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
  let everOpened = false;
  return whileInView(() => connection(everOpened, () => (everOpened = true)));
}

/** One connection, with its retries. `again`: there was one before, which was closed when the tab was hidden. */
function connection(again: boolean, opened: () => void): () => void {
  let es: EventSource | null = null;
  let stopped = false;
  /** Open since it was started, or refused. */
  let tried = false;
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

  const onParts = (ev: MessageEvent) => {
    void loadMeta();
    try {
      if ((JSON.parse(String(ev.data)) as PartsEvent).changed) systemData.refresh();
    } catch {
      /* not one of ours: the meta says enough */
    }
  };

  // the meta says whether there is an answer to count now
  const onSecurity = () => {
    void loadMeta();
    securityData.refresh();
  };

  const connect = () => {
    if (stopped) return;
    if (typeof EventSource === 'undefined') {
      store.set({ live: 'offline' });
      return;
    }
    store.set({ live: tried ? 'reconnecting' : 'connecting' });
    let source: EventSource;
    try {
      source = new EventSource(EVENTS_URL);
    } catch {
      tried = true;
      store.set({ live: 'offline' });
      scheduleRetry();
      return;
    }
    es = source;
    source.addEventListener('model', onModel as EventListener);
    source.addEventListener('parts', onParts as EventListener);
    source.addEventListener('security', onSecurity);
    source.onopen = () => {
      retryMs = 1000;
      store.set({ live: 'live' });
      if (tried) askAll();
      else if (again) void catchUp();
      // the first time: a scan that was running may have ended between the first answer and now
      else
        void newest.then(() => {
          const { meta } = store.state;
          if (!meta || meta.refreshing || meta.parts?.state === 'pending') void catchUp();
        });
      tried = true;
      opened();
    };
    source.onerror = () => {
      if (stopped) return;
      tried = true;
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
