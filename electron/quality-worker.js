// Worker thread around electron/quality.js: keeps internal analyze state off the main thread for a later clean copy.
// No Electron imports. Compatible with convertClient({ url: new URL('./quality-worker.js', import.meta.url) }).
// In:  { type: 'analyze', dir, format, nearThreshold } -> 'done' with { report, paths }
//      { type: 'clean', choices }                      -> 'done' with { folder, copied, removed }
//      { type: 'cancel' }                              -> aborts the running job
// Out: { type: 'progress', phase, done, total }, { type: 'done', value }, { type: 'error', message }
import { parentPort } from 'node:worker_threads';
import { analyze, writeCleanCopy } from './quality.js';

const port = parentPort;
if (!port) throw new Error('quality-worker.js runs as a worker thread');

/** @type {Awaited<ReturnType<typeof analyze>>['state'] | null} */
let state = null;
/** @type {AbortController | null} */
let job = null;

/**
 * @param {'read' | 'hash' | 'compare' | 'labels' | 'clean'} phase
 * @param {number} done
 * @param {number} total
 */
const onProgress = (phase, done, total) => port.postMessage({ type: 'progress', phase, done, total });

port.on('message', async (/** @type {any} */ message) => {
  if (message?.type === 'cancel') return void job?.abort();
  if (job) return void port.postMessage({ type: 'error', message: 'QUALITY_FAILED' });
  job = new AbortController();
  const { signal } = job;
  try {
    /** @type {unknown} */
    let value;
    if (message?.type === 'analyze') {
      state = null;
      const res = await analyze(
        message.dir,
        { format: message.format, nearThreshold: message.nearThreshold, concurrency: message.concurrency },
        { signal, onProgress },
      );
      if (signal.aborted) throw new Error('CANCELLED');
      state = res.state;
      value = { report: res.report, paths: res.paths };
    } else if (message?.type === 'clean') {
      if (!state) throw new Error('QUALITY_INVALID');
      value = await writeCleanCopy(state, message.choices, { signal, onProgress });
      if (signal.aborted) throw new Error('CANCELLED');
    } else {
      throw new Error('QUALITY_INVALID');
    }
    port.postMessage({ type: 'done', value });
  } catch (err) {
    port.postMessage({
      type: 'error',
      message: signal.aborted ? 'CANCELLED' : err instanceof Error ? err.message : String(err),
    });
  } finally {
    job = null;
  }
});
