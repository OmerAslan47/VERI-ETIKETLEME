import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { httpHook, stdioHook } from './prelabel.js';
import {
  FORMAT,
  checkTsEdit,
  checkTsPrediction,
  exportTsLabels,
  listTimeSeries,
  readTsLabels,
  tsLabelPath,
  validateTsInfo,
  writeTsLabels,
} from './timeseries-labels.js';
import { readTimeSeries } from './timeseries.js';

/** @param {string} prefix */
async function tmpDir(prefix) {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

test('sidecar rules: distinct .json for a.csv & a.jsonl, foreign LABEL_INVALID, LABEL_CONFLICT, unknown/out-of-range preserved, no file for unlabeled', async () => {
  const dir = await tmpDir('ts-sidecar-');
  try {
    const csvFile = path.join(dir, 'a.csv');
    const jsonlFile = path.join(dir, 'a.jsonl');
    const foreignFile = path.join(dir, 'foreign.csv');
    await writeFile(csvFile, 't,x\n0,1\n5,2\n10,3\n', 'utf8');
    await writeFile(jsonlFile, '{"t":0,"x":1}\n{"t":10,"x":2}\n', 'utf8');
    await writeFile(foreignFile, 't,x\n0,1\n10,2\n', 'utf8');
    await writeFile(tsLabelPath(foreignFile), JSON.stringify({ otherTool: true, items: [] }), 'utf8');

    const axis = { column: 't', mode: /** @type {const} */ ('seconds'), timezone: '', start: 0, end: 10, samples: 3 };

    // 1. Unlabeled file does NOT create a sidecar
    const emptyEdit = checkTsEdit({ stamp: null, seriesLabel: null, regions: [] }, axis);
    const noSave = await writeTsLabels(csvFile, emptyEdit);
    assert.equal(noSave.stamp, null);
    await assert.rejects(() => stat(tsLabelPath(csvFile)), { code: 'ENOENT' });

    // 2. Foreign JSON -> LABEL_INVALID and never overwritten
    await assert.rejects(() => readTsLabels(foreignFile, { start: 0, end: 10 }), /LABEL_INVALID/);
    await assert.rejects(
      () => writeTsLabels(foreignFile, checkTsEdit({ stamp: null, seriesLabel: 'x', regions: [] }, axis)),
      /LABEL_INVALID/,
    );

    // 3. Distinct sidecars for a.csv and a.jsonl
    const save1 = await writeTsLabels(
      csvFile,
      checkTsEdit(
        {
          stamp: null,
          seriesLabel: 'normal',
          regions: [
            { id: 'r1', kind: 'segment', start: 1, end: 4, label: 'walk', channels: [], note: 'ok', source: 'manual', review: 'accepted' },
          ],
        },
        axis,
      ),
    );
    assert.ok(save1.stamp !== null);
    const save2 = await writeTsLabels(
      jsonlFile,
      checkTsEdit(
        {
          stamp: null,
          seriesLabel: null,
          regions: [
            { id: 'r1', kind: 'point', start: 5, end: 5, label: 'spike', channels: ['x'], note: '', source: 'manual', review: 'accepted' },
          ],
        },
        axis,
      ),
    );
    assert.ok(save2.stamp !== null);

    const listed = await listTimeSeries(dir);
    assert.deepEqual(
      listed.files.map((f) => [f.rel, f.labeled]),
      [
        ['a.csv', true],
        ['a.jsonl', true],
        ['foreign.csv', true],
      ],
    );

    // 4. Unknown top-level fields, unknown region fields, and out-of-range regions preserved on round-trip
    const rawOnDisk = JSON.parse(await readFile(tsLabelPath(csvFile), 'utf8'));
    rawOnDisk.customTop = 'keep-me';
    rawOnDisk.regions[0].extraMeta = 42;
    rawOnDisk.regions.push({
      id: 'r_oob',
      kind: 'segment',
      start: 50,
      end: 60,
      label: 'far',
      channels: [],
      note: '',
      source: 'manual',
      review: 'accepted',
    });
    await writeFile(tsLabelPath(csvFile), JSON.stringify(rawOnDisk, null, 2), 'utf8');
    // Bump mtime clearly so conflict test sees difference
    const future = new Date(Date.now() + 5000);
    await utimes(tsLabelPath(csvFile), future, future);

    // Stale stamp -> LABEL_CONFLICT
    await assert.rejects(
      () => writeTsLabels(csvFile, checkTsEdit({ stamp: save1.stamp, seriesLabel: 'changed', regions: [] }, axis)),
      /LABEL_CONFLICT/,
    );

    // Fresh read sees 1 editable region + 1 kept out-of-range region
    const fresh = await readTsLabels(csvFile, { start: 0, end: 10 });
    assert.equal(fresh.regions.length, 1);
    assert.equal(fresh.kept, 1);
    assert.deepEqual(fresh.reserved, ['r_oob']);

    // Save with fresh stamp preserves customTop, extraMeta, and r_oob
    await writeTsLabels(
      csvFile,
      checkTsEdit(
        {
          stamp: fresh.stamp,
          seriesLabel: 'normal',
          regions: [{ ...fresh.regions[0], note: 'updated' }],
        },
        axis,
      ),
    );
    const after = JSON.parse(await readFile(tsLabelPath(csvFile), 'utf8'));
    assert.equal(after.format, FORMAT);
    assert.equal(after.customTop, 'keep-me');
    assert.equal(after.regions.length, 2);
    assert.equal(after.regions[0].extraMeta, 42);
    assert.equal(after.regions[0].note, 'updated');
    assert.equal(after.regions[1].id, 'r_oob');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('exports: segments.csv (accepted only), *_labeled.csv (exact rows & overlapping a;b), labelstudio.json + XML across wide, TRAINSET and JSONL', async () => {
  const dir = await tmpDir('ts-export-');
  const outDir = path.join(dir, 'timeseries-labels');
  try {
    // Wide CSV with ISO +03:00 offset (5 data rows)
    const wideFile = path.join(dir, 'imu.csv');
    await writeFile(
      wideFile,
      [
        'timestamp,ax,ay',
        '2026-05-01T13:00:00.000+03:00,0.1,9.8',
        '2026-05-01T13:00:01.000+03:00,0.2,9.7',
        '2026-05-01T13:00:02.000+03:00,0.9,9.5',
        '2026-05-01T13:00:03.000+03:00,4.5,12.0',
        '2026-05-01T13:00:04.000+03:00,0.1,9.8',
      ].join('\n'),
      'utf8',
    );
    const wideDs = await readTimeSeries(wideFile);
    const t0 = wideDs.times[0];

    // TRAINSET long CSV (4 data rows)
    const longFile = path.join(dir, 'long.csv');
    await writeFile(
      longFile,
      [
        'series,timestamp,value,label',
        's1,2026-05-01T10:00:00Z,10,0',
        's2,2026-05-01T10:00:00Z,20,0',
        's1,2026-05-01T10:00:01Z,15,0',
        's2,2026-05-01T10:00:01Z,25,0',
      ].join('\n'),
      'utf8',
    );
    const longDs = await readTimeSeries(longFile);

    // JSONL (3 data rows)
    const jsonlFile = path.join(dir, 'log.jsonl');
    await writeFile(
      jsonlFile,
      [
        '{"t":0,"temp":20.0}',
        '{"t":1,"temp":21.5}',
        '{"t":2,"temp":25.0}',
      ].join('\n'),
      'utf8',
    );
    const jsonlDs = await readTimeSeries(jsonlFile);

    // 2 overlapping accepted segments + 1 accepted point + 1 pending suggestion on imu.csv
    const wideRegions = [
      { id: 'r1', kind: /** @type {const} */ ('segment'), start: t0, end: t0 + 2000, label: 'b_walk', channels: [], note: 'seg1', source: /** @type {const} */ ('manual'), review: /** @type {const} */ ('accepted') },
      { id: 'r2', kind: /** @type {const} */ ('segment'), start: t0 + 1000, end: t0 + 2000, label: 'a_turn', channels: [], note: 'seg2', source: /** @type {const} */ ('manual'), review: /** @type {const} */ ('accepted') },
      { id: 'r3', kind: /** @type {const} */ ('point'), start: t0 + 3000, end: t0 + 3000, label: 'impact', channels: ['ax'], note: 'hit', source: /** @type {const} */ ('manual'), review: /** @type {const} */ ('accepted') },
      { id: 'r4', kind: /** @type {const} */ ('segment'), start: t0 + 3000, end: t0 + 4000, label: 'pending_anom', channels: [], note: '', source: /** @type {const} */ ('auto'), review: /** @type {const} */ ('pending'), score: 0.8 },
    ];

    const res = await exportTsLabels(
      [
        { rel: 'imu.csv', file: wideFile, timeAxis: wideDs.timeAxis, channels: wideDs.channelNames, seriesLabel: 'outdoor', regions: wideRegions },
        {
          rel: 'long.csv',
          file: longFile,
          timeAxis: longDs.timeAxis,
          channels: longDs.channelNames,
          seriesLabel: null,
          regions: [
            { id: 'r1', kind: 'segment', start: longDs.times[0], end: longDs.times[1], label: 'heat', channels: ['s1'], note: '', source: 'manual', review: 'accepted' },
          ],
        },
        {
          rel: 'log.jsonl',
          file: jsonlFile,
          timeAxis: jsonlDs.timeAxis,
          channels: jsonlDs.channelNames,
          seriesLabel: null,
          regions: [
            { id: 'r1', kind: 'point', start: 2, end: 2, label: 'peak', channels: [], note: '', source: 'manual', review: 'accepted' },
          ],
        },
      ],
      outDir,
    );

    assert.equal(res.files, 3);
    assert.equal(res.regions, 5); // 3 + 1 + 1 accepted
    assert.equal(res.pending, 1);

    // segments.csv: header + 5 accepted rows (pending excluded)
    const segCsv = (await readFile(path.join(outDir, 'segments.csv'), 'utf8')).trim().split('\n');
    assert.equal(segCsv[0], 'file,kind,start,end,label,channels,note');
    assert.equal(segCsv.length, 6);
    assert.ok(!segCsv.some((l) => l.includes('pending_anom')));

    // imu.csv_labeled.csv: header + 5 source rows; overlapping row at t0+1000 & t0+2000 gets "a_turn;b_walk"
    const imuLabeled = (await readFile(path.join(outDir, 'imu.csv_labeled.csv'), 'utf8')).trim().split('\n');
    assert.equal(imuLabeled.length, 6);
    assert.equal(imuLabeled[0], 'timestamp,ax,ay,label');
    assert.ok(imuLabeled[1].endsWith(',b_walk'));
    assert.ok(imuLabeled[2].endsWith(',a_turn;b_walk'));
    assert.ok(imuLabeled[3].endsWith(',a_turn;b_walk'));
    assert.ok(imuLabeled[4].endsWith(',impact'));
    assert.ok(imuLabeled[5].endsWith(',')); // pending excluded!

    // long.csv_labeled.csv: exact 4 source rows, only s1 rows labeled 'heat'
    const longLabeled = (await readFile(path.join(outDir, 'long.csv_labeled.csv'), 'utf8')).trim().split('\n');
    assert.equal(longLabeled.length, 5);
    assert.ok(longLabeled[1].endsWith(',heat'));
    assert.ok(longLabeled[2].endsWith(','));

    // log.jsonl_labeled.csv: header + 3 source rows, row 3 gets 'peak'
    const jsonlLabeled = (await readFile(path.join(outDir, 'log.jsonl_labeled.csv'), 'utf8')).trim().split('\n');
    assert.equal(jsonlLabeled.length, 4);
    assert.ok(jsonlLabeled[3].endsWith(',peak'));

    // labelstudio.json: task 0 has 3 accepted regions + 1 series_label in annotations, 1 pending region in predictions, numeric start/end
    const tasks = JSON.parse(await readFile(path.join(outDir, 'labelstudio.json'), 'utf8'));
    assert.equal(tasks.length, 3);
    const annTs = tasks[0].annotations[0].result.filter((/** @type {{ type: string }} */ r) => r.type === 'timeserieslabels');
    assert.equal(annTs.length, 3);
    assert.equal(typeof annTs[0].value.start, 'number');
    assert.equal(annTs[2].value.instant, true);
    assert.equal(tasks[0].predictions[0].result.length, 1);
    assert.equal(tasks[0].predictions[0].result[0].value.timeserieslabels[0], 'pending_anom');

    // labelstudio-config.xml contains TimeSeries Channels and TimeSeriesLabels
    const xml = await readFile(path.join(outDir, 'labelstudio-config.xml'), 'utf8');
    assert.ok(xml.includes('<TimeSeries '));
    assert.ok(xml.includes('<Channel column="ax"/>'));
    assert.ok(xml.includes('<Channel column="s1"/>'));
    assert.ok(xml.includes('<Channel column="temp"/>'));
    assert.ok(xml.includes('<TimeSeriesLabels '));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('model hook: real HTTP server and Python stdio script validate info, predict, dropped invalid regions, and changed modelId', async () => {
  const dir = await tmpDir('ts-hook-');
  let mode = 'good';
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ schemaVersion: 1, modelId: 'ts-det', modelVersion: '1.0', tasks: ['segment', 'point', 'anomaly'] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/predict') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const parsed = JSON.parse(body);
        assert.equal(parsed.kind, 'timeseries');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (mode === 'drift') {
          res.end(JSON.stringify({ schemaVersion: 1, modelId: 'other-model', modelVersion: '1.0', regions: [] }));
          return;
        }
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            modelId: 'ts-det',
            modelVersion: '1.0',
            regions: [
              { kind: 'segment', start: 2, end: 6, label: 'anomaly', channels: ['ax'], note: 'auto', score: 0.91 },
              { kind: 'point', start: 8, end: 8, label: 'spike', channels: [], score: 0.85 },
              { kind: 'segment', start: 50, end: 60, label: 'oob', score: 0.5 }, // out of range -> dropped
              { kind: 'bogus', start: 1, end: 2, label: 'bad' }, // invalid kind -> dropped
            ],
            seriesLabel: 'faulty',
          }),
        );
      });
    }
  });

  try {
    await /** @type {Promise<void>} */ (new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve())));
    const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
    const client = httpHook(`http://127.0.0.1:${addr.port}`, { validate: validateTsInfo });
    const info = /** @type {ReturnType<typeof validateTsInfo>} */ (/** @type {unknown} */ (await client.info()));
    assert.equal(info.modelId, 'ts-det');

    const reply = await client.predict(
      /** @type {any} */ ({
        schemaVersion: 1,
        kind: 'timeseries',
        seriesId: 'imu.csv',
        filePath: 'C:/imu.csv',
        timeColumn: 't',
        channels: ['ax'],
        tasks: info.tasks,
      }),
    );
    const checked = checkTsPrediction(reply, info, { start: 0, end: 10 });
    assert.equal(checked.regions.length, 2);
    assert.equal(checked.dropped, 2);
    assert.equal(checked.regions[0].source, 'auto');
    assert.equal(checked.regions[0].review, 'pending');
    assert.equal(checked.seriesLabel, 'faulty');

    // Changed modelId -> HOOK_INVALID_RESPONSE
    mode = 'drift';
    const driftReply = await client.predict(
      /** @type {any} */ ({ schemaVersion: 1, kind: 'timeseries', seriesId: 'imu.csv', filePath: 'C:/imu.csv', timeColumn: 't', channels: ['ax'], tasks: info.tasks }),
    );
    assert.throws(() => checkTsPrediction(driftReply, info, { start: 0, end: 10 }), /HOOK_INVALID_RESPONSE/);
    client.close();

    // Real Python 3.12 stdio hook
    const pyScript = path.join(dir, 'ts_hook.py');
    await writeFile(
      pyScript,
      [
        'import json, sys',
        'for line in sys.stdin:',
        '    req = json.loads(line)',
        '    if req.get("op") == "info":',
        '        print(json.dumps({"schemaVersion": 1, "modelId": "py-ts", "modelVersion": "0.1", "tasks": ["anomaly", "point"]}), flush=True)',
        '    elif req.get("op") == "predict":',
        '        print(json.dumps({"schemaVersion": 1, "modelId": "py-ts", "modelVersion": "0.1", "regions": [{"kind": "point", "start": 3.5, "end": 3.5, "label": "shock", "score": 0.99}]}), flush=True)',
      ].join('\n'),
      'utf8',
    );
    const sh = stdioHook({ command: 'py', args: ['-3.12', '-u', pyScript, '--stdio'], cwd: dir, validate: validateTsInfo });
    try {
      const pyInfo = /** @type {ReturnType<typeof validateTsInfo>} */ (/** @type {unknown} */ (await sh.info()));
      assert.equal(pyInfo.modelId, 'py-ts');
      const pyReply = await sh.predict(
        /** @type {any} */ ({ schemaVersion: 1, kind: 'timeseries', seriesId: 'a.csv', filePath: 'C:/a.csv', timeColumn: 't', channels: ['ax'], tasks: pyInfo.tasks }),
      );
      const pyChecked = checkTsPrediction(pyReply, pyInfo, { start: 0, end: 10 });
      assert.equal(pyChecked.regions.length, 1);
      assert.equal(pyChecked.regions[0].kind, 'point');
      assert.equal(pyChecked.regions[0].label, 'shock');
      assert.equal(pyChecked.regions[0].review, 'pending');
    } finally {
      sh.close();
    }
  } finally {
    server.close();
    // The Python child can hold the folder for a moment after close on Windows (EBUSY): retry.
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
