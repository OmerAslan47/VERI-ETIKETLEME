// A stand-in worker for convert-client.test.js: { type: 'crash' } throws an uncaught error; anything else answers
// { type: 'done', value } after `delay` ms.
import { parentPort } from 'node:worker_threads';

parentPort?.on('message', (/** @type {{ type: string, value?: unknown, delay?: number }} */ m) => {
  if (m.type === 'crash')
    setImmediate(() => {
      throw new Error('boom');
    });
  else setTimeout(() => parentPort?.postMessage({ type: 'done', value: m.value }), m.delay ?? 0);
});
