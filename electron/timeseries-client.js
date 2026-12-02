// Main-process client for timeseries-worker.js (Electron-free, Node-tested).
// Manages one worker thread with crash recovery (SOURCE_LOST), cancellable file indexing, and
// superseding window queries (a newer window request immediately cancels any older in-flight one).
import { Worker } from 'node:worker_threads';

/** @param {{ url?: URL, onLost?: () => void }} [options] */
export function timeseriesClient({ url = new URL('./timeseries-worker.js', import.meta.url), onLost } = {}) {
  /** @type {Worker | null} */
  let worker = null;
  let nextReqId = 1;
  /** @type {Map<number, { kind: 'index' | 'window', resolve: (v: any) => void, reject: (e: Error) => void, onProgress?: (done: number, total: number) => void }>} */
  const pending = new Map();
  /** @type {number | null} */
  let activeIndexId = null;
  /** @type {number | null} */
  let activeWindowId = null;

  const start = () => {
    const w = new Worker(url);
    w.on('message', (/** @type {{ type: string, reqId: number, done?: number, total?: number, value?: any, message?: string }} */ m) => {
      if (worker !== w) return;
      const entry = pending.get(m.reqId);
      if (!entry) return; // superseded or cancelled
      if (m.type === 'progress') {
        entry.onProgress?.(m.done ?? 0, m.total ?? 0);
        return;
      }
      pending.delete(m.reqId);
      if (activeIndexId === m.reqId) activeIndexId = null;
      if (activeWindowId === m.reqId) activeWindowId = null;
      if (m.type === 'error') entry.reject(new Error(m.message || 'TS_FAILED'));
      else entry.resolve(m.value);
    });
    const lost = () => {
      if (worker !== w) return;
      worker = null;
      const all = [...pending.values()];
      pending.clear();
      activeIndexId = null;
      activeWindowId = null;
      w.terminate().catch(() => {});
      onLost?.();
      for (const entry of all) entry.reject(new Error('SOURCE_LOST'));
    };
    w.on('error', lost);
    w.on('exit', lost);
    w.unref();
    return w;
  };

  /** @param {number} id @param {string} reason */
  function cancelPending(id, reason) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    const err = new Error(reason);
    if (reason === 'AbortError') err.name = 'AbortError';
    entry.reject(err);
  }

  return {
    /**
     * Indexes a time-series file in the worker. Cancels any prior indexing or window request.
     * @param {string} file
     * @param {{ timeColumn?: string, onProgress?: (done: number, total: number) => void }} [options]
     */
    index(file, options = {}) {
      if (activeWindowId !== null) {
        cancelPending(activeWindowId, 'AbortError');
        activeWindowId = null;
      }
      if (activeIndexId !== null) {
        const prev = activeIndexId;
        activeIndexId = null;
        worker?.postMessage({ type: 'cancel', reqId: prev });
        cancelPending(prev, 'CANCELLED');
      }
      const reqId = nextReqId++;
      activeIndexId = reqId;
      const w = (worker ??= start());
      return new Promise((resolve, reject) => {
        pending.set(reqId, { kind: 'index', resolve, reject, onProgress: options.onProgress });
        w.postMessage({ type: 'index', reqId, file, timeColumn: options.timeColumn });
      });
    },

    /**
     * Queries a window of the currently indexed file. Supersedes any older window request immediately.
     * @param {{ start: number, end: number, widthPx: number, channels: string[] }} query
     */
    window(query) {
      if (activeWindowId !== null) {
        cancelPending(activeWindowId, 'AbortError');
        activeWindowId = null;
      }
      const reqId = nextReqId++;
      activeWindowId = reqId;
      const w = (worker ??= start());
      return new Promise((resolve, reject) => {
        pending.set(reqId, { kind: 'window', resolve, reject });
        w.postMessage({ type: 'window', reqId, ...query });
      });
    },

    /** Cancels any active indexing job. */
    cancel() {
      if (activeIndexId !== null) {
        worker?.postMessage({ type: 'cancel', reqId: activeIndexId });
      }
    },

    /** Terminates the worker (used on app quit and in tests). */
    close() {
      const w = worker;
      worker = null;
      const all = [...pending.values()];
      pending.clear();
      activeIndexId = null;
      activeWindowId = null;
      for (const entry of all) entry.reject(new Error('CANCELLED'));
      return w ? w.terminate().catch(() => {}) : Promise.resolve();
    },
  };
}
