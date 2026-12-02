import assert from 'node:assert/strict';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { timeseriesClient } from './timeseries-client.js';
import { INDEX_COLUMN, readTimeSeries, windowPeaks } from './timeseries.js';

/** @param {string} prefix */
async function tmpDir(prefix) {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

test('1,000,000-row 3-channel CSV in worker preserves single-sample +100.0 spike in 1000 buckets and supports raw zoom', async () => {
  const dir = await tmpDir('ts-1m-');
  const csvPath = path.join(dir, 'million.csv');
  const client = timeseriesClient();
  try {
    // Stream-write 1,000,000 rows (~25 MB) with a single-sample +100.0 spike at row 500,000 on az.
    await /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
      const ws = createWriteStream(csvPath, { encoding: 'utf8' });
      ws.on('error', reject);
      ws.on('finish', () => resolve());
      ws.write('t,ax,ay,az\n');
      let i = 0;
      const N = 1_000_000;
      const BATCH = 10_000;
      const writeChunk = () => {
        let ok = true;
        while (i < N && ok) {
          let buf = '';
          const end = Math.min(N, i + BATCH);
          for (; i < end; i++) {
            const az = i === 500_000 ? '100.0' : '0.5';
            buf += `${i * 0.01},0.1,-0.2,${az}\n`;
          }
          ok = ws.write(buf);
        }
        if (i < N) ws.once('drain', writeChunk);
        else ws.end();
      };
      writeChunk();
    }));

    let progressEvents = 0;
    const meta = await client.index(csvPath, {
      onProgress: () => {
        progressEvents++;
      },
    });
    assert.equal(meta.timeAxis.samples, 1_000_000);
    assert.equal(meta.timeAxis.mode, 'seconds');
    assert.deepEqual(
      meta.channels.map((/** @type {{ name: string }} */ c) => c.name),
      ['ax', 'ay', 'az'],
    );
    assert.equal(meta.channels[2].max, 100);
    assert.ok(progressEvents > 0, 'progress events reported during streaming index');

    // Full-range query with widthPx = 1000 -> exact 1000 buckets, spike preserved at max === 100.0
    const win = await client.window({
      start: meta.timeAxis.start,
      end: meta.timeAxis.end,
      widthPx: 1000,
      channels: ['ax', 'ay', 'az'],
    });
    assert.equal(win.mode, 'buckets');
    assert.equal(win.buckets.az.max.length, 1000);
    let maxSeen = -Infinity;
    let spikeBucket = -1;
    for (let x = 0; x < 1000; x++) {
      if (win.buckets.az.count[x] > 0 && win.buckets.az.max[x] > maxSeen) {
        maxSeen = win.buckets.az.max[x];
        spikeBucket = x;
      }
    }
    assert.equal(maxSeen, 100);
    assert.equal(spikeBucket, 500);

    // Zoomed-in window (<= 2 samples/pixel) returns raw points including the spike.
    const raw = await client.window({
      start: 4999.9,
      end: 5000.1,
      widthPx: 200,
      channels: ['az'],
    });
    assert.equal(raw.mode, 'raw');
    assert.ok(raw.times.length > 0 && raw.times.length <= 40);
    let foundSpike = false;
    for (let k = 0; k < raw.series.az.length; k++) {
      if (raw.series.az[k] === 100) foundSpike = true;
    }
    assert.ok(foundSpike, 'raw zoomed window includes exact +100.0 spike');

    // Newer window request cancels the older in-flight one (only latest answered).
    const p1 = client.window({ start: 0, end: 5000, widthPx: 500, channels: ['ax'] });
    const p2 = client.window({ start: 5000, end: 9999, widthPx: 500, channels: ['ax'] });
    await assert.rejects(p1, (err) => err instanceof Error && err.name === 'AbortError');
    const latest = await p2;
    assert.equal(latest.start, 5000);
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('ISO timezones (Z vs +03:00), naive ISO UTC warning, scientific notation, NaN gaps, irregular sampling and out-of-order stable sort', async () => {
  const dir = await tmpDir('ts-tz-');
  try {
    // Same instant in Z and +03:00 + scientific notation + NaN/empty gaps + irregular jump + out-of-order + duplicate
    const csv = [
      '\uFEFFtimestamp,val,extra',
      '2026-05-01T13:00:00.005+03:00,1.5e-4,10',
      '2026-05-01T10:00:00.515Z,,20', // +510 ms jump, empty -> NaN
      '2026-05-01T10:00:00.005Z,2.5e-4,30', // exact duplicate timestamp (out-of-order relative to .515Z!)
      '2026-05-01T10:00:00.015Z,NaN,40', // +10 ms, out-of-order relative to .515Z
    ].join('\r\n');
    const file = path.join(dir, 'sensor.csv');
    await writeFile(file, csv, 'utf8');

    const ds = await readTimeSeries(file);
    assert.equal(ds.timeAxis.mode, 'epoch_ms');
    assert.equal(ds.timeAxis.timezone, '+03:00');
    assert.equal(ds.timeAxis.samples, 4);
    assert.equal(ds.warnings.outOfOrder, 2);
    assert.equal(ds.warnings.naiveIsoUtc, 0);

    // Duplicate timestamps at 10:00:00.005Z kept in original relative order (10 then 30).
    const t0 = Date.parse('2026-05-01T10:00:00.005Z');
    assert.equal(ds.times[0], t0);
    assert.equal(ds.times[1], t0);
    assert.equal(ds.times[2], t0 + 10);
    assert.equal(ds.times[3], t0 + 510);

    const valArr = ds.series.get('val');
    const extraArr = ds.series.get('extra');
    assert.ok(valArr && extraArr);
    assert.ok(Math.abs(valArr[0] - 1.5e-4) < 1e-7);
    assert.ok(Math.abs(valArr[1] - 2.5e-4) < 1e-7);
    assert.ok(Number.isNaN(valArr[2]), 'NaN cell becomes gap');
    assert.ok(Number.isNaN(valArr[3]), 'empty cell becomes gap (not 0)');
    assert.equal(extraArr[0], 10);
    assert.equal(extraArr[1], 30);
    assert.equal(extraArr[2], 40);
    assert.equal(extraArr[3], 20);

    // Naive ISO without offset -> treated as UTC with warning
    const naivePath = path.join(dir, 'naive.csv');
    await writeFile(naivePath, 'timestamp,x\n2026-05-01T10:00:00,1\n2026-05-01T10:00:01,2\n', 'utf8');
    const naiveDs = await readTimeSeries(naivePath);
    assert.equal(naiveDs.timeAxis.mode, 'epoch_ms');
    assert.equal(naiveDs.timeAxis.timezone, 'Z');
    assert.equal(naiveDs.warnings.naiveIsoUtc, 2);
    assert.equal(naiveDs.times[0], Date.UTC(2026, 4, 1, 10, 0, 0));

    // Explicit row index mode
    const idxDs = await readTimeSeries(naivePath, { timeColumn: INDEX_COLUMN });
    assert.equal(idxDs.timeAxis.mode, 'index');
    assert.equal(idxDs.timeAxis.column, INDEX_COLUMN);
    assert.deepEqual([...idxDs.times], [0, 1]);

    // Unix seconds vs Unix ms by magnitude
    const unixSecPath = path.join(dir, 'unix_s.csv');
    await writeFile(unixSecPath, 'ts,v\n1700000000,1\n1700000001,2\n', 'utf8');
    const unixSec = await readTimeSeries(unixSecPath);
    assert.equal(unixSec.timeAxis.mode, 'epoch_ms');
    assert.equal(unixSec.times[0], 1_700_000_000_000);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('TRAINSET long CSV pivots to channels, JSONL catches bad line & invalid file, and cancel stops read cleanly', async () => {
  const dir = await tmpDir('ts-fmt-');
  try {
    // 1. TRAINSET long CSV
    const trainsetPath = path.join(dir, 'long.csv');
    await writeFile(
      trainsetPath,
      [
        'series,timestamp,value,label',
        'temp_a,2026-05-01T10:00:00Z,24.1,0',
        'temp_b,2026-05-01T10:00:00Z,21.8,0',
        'temp_a,2026-05-01T10:00:01Z,24.5,1',
        'temp_b,2026-05-01T10:00:01Z,22.0,0',
      ].join('\n'),
      'utf8',
    );
    const ts = await readTimeSeries(trainsetPath);
    assert.equal(ts.format, 'trainset');
    assert.deepEqual(ts.channelNames, ['temp_a', 'temp_b']);
    assert.equal(ts.timeAxis.samples, 2);
    assert.ok(Math.abs((ts.series.get('temp_a')?.[0] ?? 0) - 24.1) < 1e-4);
    assert.ok(Math.abs((ts.series.get('temp_b')?.[1] ?? 0) - 22.0) < 1e-4);

    // 2. JSONL with 1 bad line -> warning + valid rows kept
    const jsonlPath = path.join(dir, 'stream.jsonl');
    await writeFile(
      jsonlPath,
      [
        '{"timestamp":"2026-05-01T10:00:00.000Z","ax":1.0,"ay":2.0}',
        '{"timestamp":"2026-05-01T10:00:01.000Z","ax":1.5', // truncated bad line
        '{"timestamp":"2026-05-01T10:00:02.000Z","ax":2.0,"ay":2.5}',
      ].join('\n'),
      'utf8',
    );
    const jl = await readTimeSeries(jsonlPath);
    assert.equal(jl.format, 'jsonl');
    assert.equal(jl.timeAxis.samples, 2);
    assert.equal(jl.warnings.badLines, 1);
    assert.deepEqual(jl.channelNames, ['ax', 'ay']);

    // Wholly broken JSONL -> TS_INVALID
    const badJsonl = path.join(dir, 'broken.ndjson');
    await writeFile(badJsonl, '{not json\n[1,2,3]\n', 'utf8');
    await assert.rejects(() => readTimeSeries(badJsonl), /TS_INVALID/);

    // 3. Cancel mid-read
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(() => readTimeSeries(trainsetPath, { signal: ac.signal }), /CANCELLED/);

    // 4. Direct windowPeaks smoke on bucket edge
    const wp = windowPeaks(ts, { start: ts.timeAxis.start, end: ts.timeAxis.end, widthPx: 10, channels: ['temp_a'] });
    assert.equal(wp.mode, 'raw');
    assert.equal(wp.times.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
