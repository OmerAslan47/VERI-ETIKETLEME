// Worker thread for indexing large time-series CSV/TSV/JSONL files and computing per-pixel min/max windows.
// Keeps Float64Array timestamps and Float32Array channels here so the main process and UI never stall.
// No Electron imports.
// In:
//   { type: 'index', reqId, file, timeColumn? } -> 'progress'*, then 'done' with metadata + overview, or 'error'
//   { type: 'window', reqId, start, end, widthPx, channels } -> 'done' with windowPeaks result, or 'error'
//   { type: 'cancel', reqId? } -> aborts running index job
import { parentPort } from 'node:worker_threads';
import { buildOverview, readTimeSeries, windowPeaks } from './timeseries.js';

const port = parentPort;
if (!port) throw new Error('timeseries-worker.js runs as a worker thread');

/** @type {import('./timeseries.js').TsDataset | null} */
let dataset = null;
/** @type {{ reqId: number, controller: AbortController } | null} */
let indexJob = null;

port.on('message', async (/** @type {any} */ msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'cancel') {
    if (indexJob && (msg.reqId === undefined || indexJob.reqId === msg.reqId)) {
      indexJob.controller.abort();
    }
    return;
  }

  const reqId = Number(msg.reqId);
  if (msg.type === 'index') {
    // Cancel any previous indexing job before starting the new one.
    indexJob?.controller.abort();
    const controller = new AbortController();
    const myJob = { reqId, controller };
    indexJob = myJob;
    try {
      const read = await readTimeSeries(String(msg.file), {
        timeColumn: typeof msg.timeColumn === 'string' ? msg.timeColumn : undefined,
        signal: controller.signal,
        onProgress: (done, total) => {
          if (indexJob === myJob) port.postMessage({ type: 'progress', reqId, done, total });
        },
      });
      if (controller.signal.aborted) throw new Error('CANCELLED');
      dataset = read;
      const overview = buildOverview(read);
      port.postMessage({
        type: 'done',
        reqId,
        value: {
          format: read.format,
          delimiter: read.delimiter,
          columns: read.columns,
          timeAxis: read.timeAxis,
          channels: read.channels,
          warnings: read.warnings,
          overview,
        },
      });
    } catch (err) {
      const message = controller.signal.aborted
        ? 'CANCELLED'
        : err instanceof RangeError
          ? 'TS_TOO_LARGE'
          : err instanceof Error
            ? err.message
            : 'TS_FAILED';
      port.postMessage({ type: 'error', reqId, message });
    } finally {
      if (indexJob === myJob) indexJob = null;
    }
    return;
  }

  if (msg.type === 'window') {
    try {
      if (!dataset) throw new Error('TS_BAD_REQUEST');
      const result = windowPeaks(dataset, {
        start: Number(msg.start),
        end: Number(msg.end),
        widthPx: Number(msg.widthPx),
        channels: Array.isArray(msg.channels) ? msg.channels : [],
      });
      port.postMessage({ type: 'done', reqId, value: result });
    } catch (err) {
      port.postMessage({ type: 'error', reqId, message: err instanceof Error ? err.message : 'TS_FAILED' });
    }
  }
});
