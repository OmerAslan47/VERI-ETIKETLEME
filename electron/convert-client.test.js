// The main-process side of the conversion worker: a worker that dies fails its job once and is replaced cleanly.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convertClient } from './convert-client.js';

test('a worker that dies fails its job with SOURCE_LOST once, and its late events cannot touch the next worker', async () => {
  let lost = 0;
  const client = convertClient({ url: new URL('./fixtures/crash-worker.js', import.meta.url), onLost: () => lost++ });
  const none = () => {};
  assert.equal(await client.ask({ type: 'echo', value: 1 }, none), 1);
  await assert.rejects(client.ask({ type: 'crash' }, none), { message: 'SOURCE_LOST' });
  // A new worker starts at once, while the dead one's 'exit' event is still on its way; that event must change nothing.
  assert.equal(await client.ask({ type: 'echo', value: 2, delay: 50 }, none), 2);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(lost, 1);
  assert.equal(await client.ask({ type: 'echo', value: 3 }, none), 3);
});

test('a second job while one runs is refused, and the running one still gets its own answer', async () => {
  const client = convertClient({ url: new URL('./fixtures/crash-worker.js', import.meta.url) });
  const none = () => {};
  const first = client.ask({ type: 'echo', value: 'first', delay: 50 }, none);
  await assert.rejects(client.ask({ type: 'echo', value: 'second' }, none), { message: 'CONVERT_FAILED' });
  assert.equal(await first, 'first');
});
