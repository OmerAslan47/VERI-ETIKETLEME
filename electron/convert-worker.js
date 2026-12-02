// The conversions run in this worker thread, not in the Electron main process: one JSON.parse of a large COCO file,
// or writing many label files, would otherwise hold the main process, and the window with it, until done. The dataset
// stays here between a read and a write, so it is never copied to the main process. No Electron imports.
// In:  { type: 'read', from: 'coco' | 'yolo' | 'labelme', file }            → 'done' with a summary (including classes)
//      { type: 'keep' } / { type: 'drop' }  the main process keeps or drops the read it was just answered: a stop sent
//                                            during JSON.parse cannot reach this thread in time, so the main process,
//                                            which saw the stop, decides
//      { type: 'write', target: 'yolo' | 'yolo-obb' | 'coco', outDir, polygons, classMap? } → 'done' with writer result (+ mapping)
//      { type: 'cancel' }                                                     stops a running job between images
// Out: { type: 'progress', done, total }, { type: 'done', value }, { type: 'error', message } (an error code)
import { parentPort } from 'node:worker_threads';
import { applyClassMap } from './class-map.js';
import { readCoco, readLabelme, readYolo, writeCoco, writeYolo } from './convert.js';

const port = parentPort;
if (!port) throw new Error('convert-worker.js runs as a worker thread');

/** @type {Awaited<ReturnType<typeof readCoco>> | null} */
let dataset = null; // the source in use
/** @type {Awaited<ReturnType<typeof readCoco>> | null} */
let candidate = null; // a finished read until 'keep' or 'drop'
/** @type {AbortController | null} */
let job = null;
/** @param {number} done @param {number} total */
const onProgress = (done, total) => port.postMessage({ type: 'progress', done, total });

port.on('message', async (/** @type {any} */ message) => {
  if (message?.type === 'cancel') return void job?.abort();
  if (message?.type === 'keep' || message?.type === 'drop') {
    if (message.type === 'keep' && candidate) dataset = candidate;
    candidate = null;
    return;
  }
  if (job) return void port.postMessage({ type: 'error', message: 'CONVERT_FAILED' }); // one job at a time
  job = new AbortController();
  const { signal } = job;
  try {
    /** @type {unknown} */
    let value;
    if (message?.type === 'read') {
      candidate = null; // a read that was never kept or dropped cannot come back later
      const read =
        message.from === 'coco'
          ? await readCoco(message.file)
          : message.from === 'yolo'
            ? await readYolo(message.file, { onProgress, signal })
            : message.from === 'labelme'
              ? await readLabelme(message.file, { onProgress, signal })
              : (() => {
                  throw new Error('CONVERT_FAILED');
                })();
      if (signal.aborted) throw new Error('CANCELLED');
      candidate = read;
      const counts = new Array(read.categories.length).fill(0);
      for (const im of read.images) {
        for (const o of im.objects) counts[o.category]++;
      }
      value = {
        images: read.images.length,
        objects: read.images.reduce((n, im) => n + im.objects.length, 0),
        polygons: read.images.reduce((n, im) => n + im.objects.filter((o) => o.polygon).length, 0),
        obb: read.images.reduce((n, im) => n + im.objects.filter((o) => o.obb).length, 0),
        categories: read.categories.length,
        classes: read.categories.map((name, i) => ({ name, objects: counts[i] })),
        warnings: read.warnings,
      };
    } else if (message?.type === 'write' && dataset) {
      const options = { polygons: message.polygons === true, obb: message.target === 'yolo-obb', onProgress, signal };
      const mapped = message.classMap !== undefined ? applyClassMap(dataset, message.classMap) : null;
      const out = mapped ? mapped.dataset : dataset;
      const written =
        message.target === 'yolo' || message.target === 'yolo-obb'
          ? await writeYolo(out, message.outDir, options)
          : message.target === 'coco'
            ? await writeCoco(out, message.outDir, options)
            : (() => {
                throw new Error('CONVERT_FAILED');
              })();
      if (signal.aborted) throw new Error('CANCELLED');
      value = mapped ? { ...written, mapping: mapped.report } : written;
    } else throw new Error('CONVERT_FAILED');
    port.postMessage({ type: 'done', value });
  } catch (err) {
    port.postMessage({ type: 'error', message: signal.aborted ? 'CANCELLED' : err instanceof Error ? err.message : String(err) });
  } finally {
    job = null;
  }
});
