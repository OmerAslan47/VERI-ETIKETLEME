// The point cloud conversion (format-3d) runs in this worker thread, not in the Electron main process: parsing a large
// ASCII cloud or writing thousands of frames would otherwise hold the main process, and the window with it. Frames go
// from disk to disk one at a time (pointcloud.js), so nothing stays here between jobs. No Electron imports.
// In:  { type: 'run', files, outDir, target, binColumns } → 'done' with the summary of convertPointClouds
//      { type: 'cancel' }                                  stops the running job between chunks
// Out: { type: 'progress', done, total } (bytes read), { type: 'done', value }, { type: 'error', message } (an error code)
import { parentPort } from 'node:worker_threads';
import { convertPointClouds } from './pointcloud.js';

const port = parentPort;
if (!port) throw new Error('pointcloud-worker.js runs as a worker thread');

/** @type {AbortController | null} */
let job = null;

port.on('message', async (/** @type {any} */ message) => {
  if (message?.type === 'cancel') return void job?.abort();
  if (job || message?.type !== 'run') return void port.postMessage({ type: 'error', message: 'PC_FAILED' }); // one job at a time
  job = new AbortController();
  const { signal } = job;
  try {
    const value = await convertPointClouds(message.files, message.outDir, {
      target: message.target,
      binColumns: message.binColumns,
      signal,
      onProgress: (done, total) => port.postMessage({ type: 'progress', done, total }),
    });
    port.postMessage({ type: 'done', value });
  } catch (err) {
    port.postMessage({ type: 'error', message: signal.aborted ? 'CANCELLED' : err instanceof Error ? err.message : String(err) });
  } finally {
    job = null;
  }
});
