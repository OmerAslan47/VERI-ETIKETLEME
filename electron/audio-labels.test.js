// Audio editor label files, hook replies, byte ranges and exports (audio-labels.js). Real files in a temp folder.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import {
  FORMAT, byteRange, checkAudioEdit, checkAudioPrediction, exportAudioLabels, folderVocabulary, labelStudioConfig,
  listAudio, readAudioLabels, validateAudioInfo, writeAudioLabels,
} from './audio-labels.js';

const root = mkdtempSync(path.join(tmpdir(), 'audio-labels-'));
after(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const dir = () => {
  const d = path.join(root, String(++n));
  mkdirSync(d);
  return d;
};
/** @param {Partial<import('./audio-labels.js').Region>} r @returns {import('./audio-labels.js').Region} */
const region = (r) => /** @type {any} */ ({ id: 'a', lane: 'speech', start: 1, end: 2, label: 'S1', text: '', emotion: '', tags: [], source: 'manual', review: 'accepted', ...r });

test('listAudio finds audio files in subfolders in natural order and sees their label files', async () => {
  const d = dir();
  mkdirSync(path.join(d, 'sub'));
  for (const f of ['a10.wav', 'a2.MP3', 'notes.txt', 'img.png', 'sub/b.flac', 'a2.MP3.json']) writeFileSync(path.join(d, f), '');
  const { files, truncated } = await listAudio(d);
  assert.deepEqual(files.map((f) => [f.rel, f.labeled]), [['a2.MP3', true], ['a10.wav', false], ['sub/b.flac', false]]);
  assert.equal(truncated, false);
  assert.equal((await listAudio(d, { limit: 1 })).truncated, true);
  await assert.rejects(listAudio(path.join(d, 'missing')), /AUDIO_FOLDER_UNREADABLE/);
});

test('a missing label file reads as empty; a JSON of another tool is refused and never overwritten', async () => {
  const d = dir();
  const audio = path.join(d, 'x.wav');
  assert.deepEqual(await readAudioLabels(audio), { stamp: null, scene: '', regions: [], kept: 0, duration: null });
  writeFileSync(`${audio}.json`, JSON.stringify({ shapes: [] }));
  await assert.rejects(readAudioLabels(audio), /LABEL_INVALID/);
  const edit = checkAudioEdit({ stamp: null, duration: 5, scene: '', regions: [region({})] });
  await assert.rejects(writeAudioLabels(audio, edit), /LABEL_INVALID/);
  assert.deepEqual(JSON.parse(readFileSync(`${audio}.json`, 'utf8')), { shapes: [] });
});

test('write then read round-trips; unknown fields and regions the editor cannot show are kept', async () => {
  const d = dir();
  const audio = path.join(d, 'talk.wav');
  const stored = {
    format: FORMAT, version: 1, project: 'p1', scene: 'office',
    regions: [
      { id: 'a', lane: 'speech', start: 0.5, end: 1.5, label: 'S1', text: 'hi', note: 'keep me' },
      { lane: 'event', start: 2, end: 3, label: 'dog' }, // no id: gets r2
      { id: 'bad', lane: 'speech', start: 5, end: 4, label: 'S1' }, // end before start: kept as read
      { id: 'a', lane: 'event', start: 3, end: 4, label: 'car' }, // repeated id: gets r4
    ],
  };
  writeFileSync(`${audio}.json`, JSON.stringify(stored));
  const read = await readAudioLabels(audio);
  assert.equal(read.scene, 'office');
  assert.equal(read.kept, 1);
  assert.deepEqual(read.regions.map((r) => [r.id, r.lane, r.label]), [['a', 'speech', 'S1'], ['r2', 'event', 'dog'], ['r4', 'event', 'car']]);
  const regions = read.regions.map((r) => (r.id === 'a' ? { ...r, text: 'hello', emotion: 'happy', tags: ['laughter'] } : r));
  const edit = checkAudioEdit({ stamp: read.stamp, duration: 10, scene: 'street', regions });
  const { stamp } = await writeAudioLabels(audio, edit);
  const file = JSON.parse(readFileSync(`${audio}.json`, 'utf8'));
  assert.equal(file.project, 'p1');
  assert.equal(file.scene, 'street');
  assert.equal(file.duration, 10);
  assert.equal(file.audio, 'talk.wav');
  assert.deepEqual(file.regions[0], { ...stored.regions[0], text: 'hello', emotion: 'happy', tags: ['laughter'], source: 'manual', review: 'accepted' });
  assert.deepEqual(file.regions.at(-1), stored.regions[2]);
  assert.equal(file.regions.length, 4);
  const again = await readAudioLabels(audio);
  assert.equal(again.stamp, stamp);
  assert.equal(again.duration, 10);
  assert.deepEqual(again.regions.map((r) => r.id), ['a', 'r2', 'r4']);
});

test('a file changed, created or removed since it was read is not overwritten (LABEL_CONFLICT)', async () => {
  const d = dir();
  const audio = path.join(d, 'c.wav');
  const edit = (/** @type {number | null} */ stamp) => checkAudioEdit({ stamp, duration: 5, scene: '', regions: [region({})] });
  const { stamp } = await writeAudioLabels(audio, edit(null));
  assert.equal(typeof stamp, 'number');
  await assert.rejects(writeAudioLabels(audio, edit(null)), /LABEL_CONFLICT/); // it exists now
  utimesSync(`${audio}.json`, new Date(), new Date(Date.now() + 5000)); // changed elsewhere
  await assert.rejects(writeAudioLabels(audio, edit(stamp)), /LABEL_CONFLICT/);
  rmSync(`${audio}.json`);
  await assert.rejects(writeAudioLabels(audio, edit(stamp)), /LABEL_CONFLICT/);
  // Nothing to save and no file: none is created.
  assert.deepEqual(await writeAudioLabels(audio, checkAudioEdit({ stamp: null, duration: 5, scene: '', regions: [] })), { stamp: null });
});

test('a region past the end of a sound that got shorter is kept, and the other regions still save', async () => {
  const d = dir();
  const audio = path.join(d, 'short.wav');
  writeFileSync(`${audio}.json`, JSON.stringify({ format: FORMAT, duration: 12, regions: [region({ id: 'late', start: 10, end: 12 }), region({ id: 'ok' })] }));
  const read = await readAudioLabels(audio, 5);
  assert.deepEqual([read.regions.map((r) => r.id), read.kept], [['ok'], 1]);
  const { stamp } = await writeAudioLabels(audio, checkAudioEdit({ stamp: read.stamp, duration: 5, scene: '', regions: [{ ...read.regions[0], text: 'yeni' }] }));
  assert.equal(typeof stamp, 'number');
  const saved = JSON.parse(readFileSync(`${audio}.json`, 'utf8'));
  assert.deepEqual(saved.regions.map((/** @type {any} */ r) => [r.id, r.text, r.start]), [['ok', 'yeni', 1], ['late', '', 10]]);
  assert.equal((await readAudioLabels(audio)).kept, 1); // default: the saved duration (5)
});

test('checkAudioEdit cuts times to the file and refuses malformed requests', () => {
  const ok = checkAudioEdit({ stamp: null, duration: 3, scene: '', regions: [region({ start: -1, end: 9.12345 })] });
  assert.deepEqual([ok.regions[0].start, ok.regions[0].end], [0, 3]);
  const bad = [
    null, { stamp: null, duration: 0, scene: '', regions: [] },
    { stamp: 'x', duration: 3, scene: '', regions: [] },
    { stamp: null, duration: 3, scene: ' ', regions: [] },
    { stamp: null, duration: 3, scene: '', regions: [region({}), region({})] }, // same id twice
    { stamp: null, duration: 3, scene: '', regions: [region({ lane: /** @type {any} */ ('music') })] },
    { stamp: null, duration: 3, scene: '', regions: [region({ start: 3.5, end: 4 })] }, // after the end
    { stamp: null, duration: 3, scene: '', regions: [region({ label: 'x'.repeat(257) })] },
    { stamp: null, duration: 3, scene: '', regions: [region({ tags: [''] })] },
    { stamp: null, duration: 3, scene: '', regions: [region({ score: 2 })] },
    // eslint-disable-next-line no-sparse-arrays
    { stamp: null, duration: 3, scene: '', regions: [, region({})] },
  ];
  for (const value of bad) assert.throws(() => checkAudioEdit(value), /AUDIO_BAD_REQUEST/, JSON.stringify(value));
});

test('folderVocabulary collects the labels used across a folder', async () => {
  const d = dir();
  const a = path.join(d, 'a.wav'), b = path.join(d, 'b.wav');
  await writeAudioLabels(a, checkAudioEdit({ stamp: null, duration: 9, scene: 'park', regions: [region({ label: 'Zeynep', emotion: 'sad', tags: ['breath'] })] }));
  await writeAudioLabels(b, checkAudioEdit({ stamp: null, duration: 9, scene: '', regions: [region({ label: 'Ali' }), region({ id: 'e', lane: 'event', label: 'dog' })] }));
  const v = await folderVocabulary([{ file: a, labeled: true }, { file: b, labeled: true }]);
  assert.deepEqual(v, { speech: ['Ali', 'Zeynep'], event: ['dog'], scene: ['park'], emotion: ['sad'], tags: ['breath'] });
});

test('hook info and replies are checked; regions become pending pre-labels cut to the file', () => {
  const info = validateAudioInfo({ schemaVersion: 1, modelId: 'whisper', modelVersion: 'large-v3', tasks: ['transcription', 'diarization'] });
  assert.deepEqual(info, { schemaVersion: 1, modelId: 'whisper', modelVersion: 'large-v3', tasks: ['transcription', 'diarization'] });
  for (const bad of [{ schemaVersion: 1, modelId: 'm', modelVersion: '1', tasks: ['bbox'] }, { schemaVersion: 1, modelId: 'm', modelVersion: '1', tasks: [] }, { schemaVersion: 2 }]) {
    assert.throws(() => validateAudioInfo(bad), /HOOK_INVALID_RESPONSE/);
  }
  assert.throws(() => validateAudioInfo({ schemaVersion: 1, error: 'no gpu' }), /^Error: HOOK_ERROR:no gpu$/);
  const reply = {
    schemaVersion: 1, modelId: 'whisper', modelVersion: 'large-v3', scene: 'office',
    regions: [
      { lane: 'speech', start: 0.2, end: 1.4, label: 'SPEAKER_00', text: 'merhaba', score: 0.9, id: 'ignored' },
      { lane: 'speech', start: 9, end: 12, label: 'SPEAKER_01' }, // cut to 10
      { lane: 'speech', start: 2, end: 1, label: 'x' }, // dropped
      'junk',
    ],
  };
  const out = checkAudioPrediction(reply, info, 10);
  assert.equal(out.dropped, 2);
  assert.equal(out.scene, 'office');
  assert.deepEqual(out.regions[0], { lane: 'speech', start: 0.2, end: 1.4, label: 'SPEAKER_00', text: 'merhaba', emotion: '', tags: [], source: 'auto', review: 'pending', score: 0.9 });
  assert.equal(out.regions[1].end, 10);
  assert.throws(() => checkAudioPrediction({ ...reply, modelVersion: 'other' }, info, 10), /HOOK_INVALID_RESPONSE/);
  // info is trimmed; a reply echoing the untrimmed id still matches
  assert.equal(checkAudioPrediction({ ...reply, modelId: ' whisper ' }, info, 10).regions.length, 2);
  assert.throws(() => checkAudioPrediction({ schemaVersion: 1, error: 'oom' }, info, 10), /HOOK_ERROR:oom/);
});

test('byteRange follows the Range header forms a media element sends', () => {
  assert.equal(byteRange(null, 100), null);
  assert.deepEqual(byteRange('bytes=0-', 100), { start: 0, end: 99 });
  assert.deepEqual(byteRange('bytes=10-19', 100), { start: 10, end: 19 });
  assert.deepEqual(byteRange('bytes=90-500', 100), { start: 90, end: 99 });
  assert.deepEqual(byteRange('bytes=-30', 100), { start: 70, end: 99 });
  assert.equal(byteRange('bytes=100-', 100), 'unsatisfiable');
  assert.equal(byteRange('bytes=0-1,5-9', 100), null); // several ranges: the whole file
});

test('exports write each format line by line; pending pre-labels only reach Label Studio predictions', async () => {
  const out = dir();
  const items = [
    {
      rel: 'calls/day 1.wav', file: 'C:/data/calls/day 1.wav', duration: 61.5, scene: 'office',
      regions: [
        region({ id: 'b', start: 4, end: 6.25, label: 'Ali Veli', text: 'nasılsın <iyi> & sen?', emotion: 'happy', tags: ['laughter', 'rising'] }),
        region({ id: 'a', start: 0.5, end: 2, label: 'Ayşe', text: 'merhaba' }),
        region({ id: 'e', lane: 'event', start: 3, end: 3.4, label: 'door_slam' }),
        region({ id: 'p', start: 10, end: 11, label: 'SPEAKER_02', text: 'taslak', source: 'auto', review: 'pending', score: 0.5 }),
      ],
    },
    { rel: 'b.mp3', file: 'C:/data/b.mp3', duration: 3, scene: 'park', regions: [] },
  ];
  const result = await exportAudioLabels(items, out);
  assert.deepEqual(result, {
    written: [
      'labelstudio.json', 'labelstudio-config.xml', 'diarization.rttm', 'diarization.uem', 'asr_manifest.jsonl', 'events.tsv',
      'scenes.tsv', 'regions.csv', 'subtitles/calls__day 1.wav.vtt', 'audacity/calls__day 1.wav.txt',
    ],
    files: 2, regions: 3, pending: 1,
  });
  const read = (/** @type {string} */ name) => readFileSync(path.join(out, name), 'utf8');
  assert.equal(read('diarization.rttm'), [
    'SPEAKER calls/day_1 1 0.500 1.500 <NA> <NA> Ayşe <NA> <NA>',
    'SPEAKER calls/day_1 1 4.000 2.250 <NA> <NA> Ali_Veli <NA> <NA>',
    '',
  ].join('\n'));
  assert.equal(read('diarization.uem'), 'calls/day_1 1 0.000 61.500\n');
  assert.deepEqual(read('asr_manifest.jsonl').trim().split('\n').map((l) => JSON.parse(l)), [
    { audio_filepath: 'C:/data/calls/day 1.wav', offset: 0.5, duration: 1.5, text: 'merhaba' },
    { audio_filepath: 'C:/data/calls/day 1.wav', offset: 4, duration: 2.25, text: 'nasılsın <iyi> & sen?' },
  ]);
  assert.equal(read('events.tsv'), 'filename\tonset\toffset\tevent_label\ncalls/day 1.wav\t3.000\t3.400\tdoor_slam\n');
  assert.equal(read('scenes.tsv'), 'filename\tscene_label\ncalls/day 1.wav\toffice\nb.mp3\tpark\n');
  assert.equal(read('regions.csv').split('\n')[3], 'calls/day 1.wav,speech,4.000,6.250,Ali Veli,nasılsın <iyi> & sen?,happy,laughter;rising,manual');
  assert.equal(read('subtitles/calls__day 1.wav.vtt'), [
    'WEBVTT', '', '00:00:00.500 --> 00:00:02.000', '<v Ayşe>merhaba', '',
    '00:00:04.000 --> 00:00:06.250', '<v Ali Veli>nasılsın &lt;iyi&gt; &amp; sen?', '',
  ].join('\n'));
  assert.equal(read('audacity/calls__day 1.wav.txt').split('\n')[1], '3.000000\t3.400000\tdoor_slam');
  const [task, empty] = JSON.parse(read('labelstudio.json'));
  assert.deepEqual(task.data, { audio: 'calls/day 1.wav' });
  const ids = task.annotations[0].result.map((/** @type {any} */ r) => `${r.id}:${r.from_name}`);
  assert.deepEqual(ids, ['b:speaker', 'b:transcription', 'b:emotion', 'b:tags', 'a:speaker', 'a:transcription', 'e:event', 'scene:scene']);
  assert.deepEqual(task.annotations[0].result[1], {
    id: 'b', from_name: 'transcription', type: 'textarea', to_name: 'audio', original_length: 61.5,
    value: { start: 4, end: 6.25, channel: 0, text: ['nasılsın <iyi> & sen?'] },
  });
  assert.deepEqual(task.predictions[0].result.map((/** @type {any} */ r) => r.from_name), ['speaker', 'transcription']);
  assert.deepEqual(empty.annotations[0].result, [{ id: 'scene', from_name: 'scene', to_name: 'audio', type: 'choices', value: { choices: ['park'] } }]);
  assert.equal(read('labelstudio-config.xml'), labelStudioConfig({
    speech: ['Ali Veli', 'Ayşe', 'SPEAKER_02'], event: ['door_slam'], scene: ['office', 'park'], emotion: ['happy'], tags: ['laughter', 'rising'],
  }));
});

test('files that share an RTTM id or a flat output name get their own (suffix _2)', async () => {
  const out = dir();
  const item = (/** @type {string} */ rel, /** @type {string} */ text) => ({ rel, file: `/x/${rel}`, duration: 5, scene: '', regions: [region({ text })] });
  const result = await exportAudioLabels([item('talk.wav', 'bir'), item('talk.mp3', 'iki'), item('a/b.wav', 'üç'), item('a__B.wav', 'dört')], out);
  const read = (/** @type {string} */ f) => readFileSync(path.join(out, f), 'utf8');
  assert.deepEqual(read('diarization.rttm').trim().split('\n').map((l) => l.split(' ')[1]), ['talk', 'talk_2', 'a/b', 'a__B']);
  assert.deepEqual(read('diarization.uem').trim().split('\n').map((l) => l.split(' ')[0]), ['talk', 'talk_2', 'a/b', 'a__B']);
  const subtitles = result.written.filter((f) => f.startsWith('subtitles/'));
  assert.deepEqual(subtitles, ['subtitles/talk.wav.vtt', 'subtitles/talk.mp3.vtt', 'subtitles/a__b.wav.vtt', 'subtitles/a__B.wav_2.vtt']);
  assert.match(read('subtitles/a__b.wav.vtt'), /üç/);
  assert.match(read('subtitles/a__B.wav_2.vtt'), /dört/);
});

test('labelStudioConfig escapes values and leaves out controls without values', () => {
  const xml = labelStudioConfig({ speech: [], event: ['a<b "c"'], scene: [], emotion: ['happy'], tags: [] });
  assert.match(xml, /<Label value="a&lt;b &quot;c&quot;"\/>/);
  assert.doesNotMatch(xml, /speaker|transcription|emotion|scene/);
});
