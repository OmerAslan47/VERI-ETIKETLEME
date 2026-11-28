// The main-process side of convert-worker.js: one worker, one job at a time. No Electron imports, so Node tests can run
// it. If the worker fails (an uncaught error), the job in progress fails with SOURCE_LOST, onLost runs once, and the next
// job starts a new worker; late events of a worker that was given up on are ignored. Running out of memory still ends
// the whole app, as it would without the worker: V8 aborts the process.
import { Worker } from 'node:worker_threads';

/** @param {{ url?: URL, onLost?: () => void }} [options] */
export function convertClient({ url = new URL('./convert-worker.js', import.meta.url), onLost } = {}) {
  /** @type {Worker | null} */
  let worker = null;
  /** @type {{ resolve: (value: any) => void, reject: (err: Error) => void, onProgress: (done: number, total: number) => void } | null} */
  let pending = null;
  const start = () => {
    const w = new Worker(url);
    w.on('message', (/** @type {{ type: string, done: number, total: number, value: any, message: string }} */ m) => {
      if (worker !== w) return;
      if (m.type === 'progress') return pending?.onProgress(m.done, m.total);
      const answered = pending;
      pending = null;
      if (m.type === 'error') answered?.reject(new Error(m.message));
      else answered?.resolve(m.value);
    });
    const lost = () => {
      if (worker !== w) return; // 'error' is followed by 'exit', and a replaced worker may still report late
      worker = null;
      const answered = pending;
      pending = null;
      w.terminate().catch(() => {});
      onLost?.();
      answered?.reject(new Error('SOURCE_LOST'));
    };
    w.on('error', lost);
    w.on('exit', lost);
    w.unref(); // it never keeps the app from quitting (after the listeners: adding a 'message' listener refs it again)
    return w;
  };
  return {
    /** Sends one job and waits for its answer. @param {object} message @param {(done: number, total: number) => void} onProgress */
    ask(message, onProgress) {
      if (pending) return Promise.reject(new Error('CONVERT_FAILED')); // one job at a time; the running one keeps its answer
      const w = (worker ??= start());
      return new Promise((resolve, reject) => {
        pending = { resolve, reject, onProgress };
        w.postMessage(message);
      });
    },
    /** A message that gets no answer: 'keep', 'drop' or 'cancel'. @param {object} message */
    tell(message) {
      worker?.postMessage(message);
    },
  };
}
