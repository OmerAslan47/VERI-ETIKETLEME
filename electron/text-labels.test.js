import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile, utimes } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  checkTextEdit,
  checkTextPrediction,
  codePointTable,
  cpSlice,
  exportTextLabels,
  folderVocabulary,
  FORMAT,
  listTextDocs,
  readTextDocument,
  readTextLabels,
  textLabelPath,
  tokenizeLines,
  validateTextInfo,
  writeTextLabels,
} from './text-labels.js';

/** @param {(dir: string) => Promise<void>} fn */
async function withTemp(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'veri-textlab-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('listTextDocs scans subfolders in natural order, detects labeled, respects limit', () => withTemp(async (dir) => {
  await mkdir(path.join(dir, 'sub'));
  await writeFile(path.join(dir, 'doc10.txt'), 'a', 'utf8');
  await writeFile(path.join(dir, 'doc2.txt'), 'b', 'utf8');
  await writeFile(path.join(dir, 'doc2.txt.json'), '{}', 'utf8');
  await writeFile(path.join(dir, 'ignore.md'), 'c', 'utf8');
  await writeFile(path.join(dir, 'sub', 'doc1.txt'), 'd', 'utf8');

  const res = await listTextDocs(dir);
  assert.equal(res.truncated, false);
  assert.deepEqual(res.files.map((f) => [f.rel, f.labeled]), [
    ['doc2.txt', true],
    ['doc10.txt', false],
    ['sub/doc1.txt', false],
  ]);

  const capped = await listTextDocs(dir, { limit: 2 });
  assert.equal(capped.truncated, true);
  assert.equal(capped.files.length, 2);

  await assert.rejects(() => listTextDocs(path.join(dir, 'missing')), /TEXT_FOLDER_UNREADABLE/);
}));

test('readTextDocument strips BOM, rejects invalid UTF-8 and files > 5 MB, handles emoji + CRLF', () => withTemp(async (dir) => {
  const bomFile = path.join(dir, 'bom.txt');
  await writeFile(bomFile, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Ali 😀\r\nAnkara', 'utf8')]));
  const doc = await readTextDocument(bomFile);
  assert.equal(doc.text, 'Ali 😀\r\nAnkara');
  assert.equal(doc.charLength, 13);
  assert.equal(cpSlice(doc.text, doc.table, 7, 13), 'Ankara');

  const badUtf8 = path.join(dir, 'bad.txt');
  await writeFile(badUtf8, Buffer.from([0x61, 0xff, 0xfe, 0x62]));
  await assert.rejects(() => readTextDocument(badUtf8), /TEXT_UNREADABLE/);

  const big = path.join(dir, 'big.txt');
  await writeFile(big, 'x'.repeat(200));
  await assert.rejects(() => readTextDocument(big, { maxBytes: 100 }), /TEXT_TOO_LARGE/);
}));

test('sidecar safety: LABEL_INVALID, LABEL_CONFLICT, unknown fields, out-of-range kept, no file for unlabeled', () => withTemp(async (dir) => {
  const docFile = path.join(dir, 'news.txt');
  await writeFile(docFile, 'Microsoft founded by Bill Gates.', 'utf8');
  const doc = await readTextDocument(docFile);

  // Unlabeled doc creates no sidecar.
  const emptyEdit = checkTextEdit({ stamp: null, direction: 'auto', spans: [], relations: [] }, doc);
  const noSave = await writeTextLabels(docFile, emptyEdit, doc);
  assert.equal(noSave.stamp, null);
  const initialRead = await readTextLabels(docFile, doc);
  assert.equal(initialRead.stamp, null);

  // Another program's JSON is read-only (LABEL_INVALID) and never overwritten.
  await writeFile(textLabelPath(docFile), JSON.stringify({ otherTool: true, items: [] }), 'utf8');
  await assert.rejects(() => readTextLabels(docFile, doc), /LABEL_INVALID/);
  await assert.rejects(() => writeTextLabels(docFile, emptyEdit, doc), /LABEL_INVALID/);

  // Write valid sidecar with unknown fields + an unreadable span + out-of-range span.
  const rawSidecar = {
    format: FORMAT,
    version: 1,
    file: 'news.txt',
    charLength: 100,
    direction: 'ltr',
    customTop: 'keep-me',
    spans: [
      { id: 's1', start: 0, end: 9, label: 'ORG', text: 'Microsoft', source: 'manual', review: 'accepted', extraSpan: 42 },
      { id: 's2', start: 21, end: 31, label: 'PER', text: 'Bill Gates', source: 'manual', review: 'accepted' },
      { id: 's3', start: 80, end: 95, label: 'LOC', text: 'Gone', source: 'manual', review: 'accepted' }, // out of range
      { id: 'bad', start: 5, end: 5, label: 'ZERO' }, // zero-width -> kept
    ],
    relations: [
      { id: 'r1', from: 's1', to: 's2', label: 'founded_by', direction: 'right', source: 'manual', review: 'accepted', extraRel: 'ok' },
      { id: 'r2', from: 's1', to: 's3', label: 'in', direction: 'right', source: 'manual', review: 'accepted' }, // points to out-of-range s3 -> kept
    ],
  };
  await writeFile(textLabelPath(docFile), JSON.stringify(rawSidecar, null, 2), 'utf8');

  const read = await readTextLabels(docFile, doc);
  assert.equal(read.direction, 'ltr');
  assert.equal(read.spans.length, 2);
  assert.equal(read.relations.length, 1);
  assert.equal(read.kept, 3); // s3, bad, r2

  // Multiple relations between same (from, to) with different labels allowed; exact duplicate rejected.
  const validMulti = checkTextEdit({
    stamp: read.stamp,
    direction: 'ltr',
    spans: read.spans,
    relations: [
      ...read.relations,
      { id: 'r3', from: 's1', to: 's2', label: 'led_by', direction: 'bi', source: 'manual', review: 'accepted' },
    ],
  }, doc);
  assert.equal(validMulti.relations.length, 2);

  assert.throws(() => checkTextEdit({
    stamp: read.stamp,
    direction: 'ltr',
    spans: read.spans,
    relations: [
      read.relations[0],
      { id: 'rdup', from: 's1', to: 's2', label: 'founded_by', direction: 'left', source: 'manual', review: 'accepted' },
    ],
  }, doc), /TEXT_BAD_REQUEST/);

  // Save preserves unknown top-level, unknown item fields, and kept spans/relations.
  const saved = await writeTextLabels(docFile, validMulti, doc);
  assert.ok(saved.stamp !== null);
  const disk = JSON.parse(await readFile(textLabelPath(docFile), 'utf8'));
  assert.equal(disk.customTop, 'keep-me');
  assert.equal(disk.spans[0].extraSpan, 42);
  assert.equal(disk.relations[0].extraRel, 'ok');
  assert.equal(disk.spans.length, 4); // 2 editable + 2 kept
  assert.equal(disk.relations.length, 3); // 2 editable + 1 kept

  // Modifying file externally triggers LABEL_CONFLICT.
  const bumped = new Date(Date.now() + 5000);
  await utimes(textLabelPath(docFile), bumped, bumped);
  await assert.rejects(() => writeTextLabels(docFile, { ...validMulti, stamp: saved.stamp }, doc), /LABEL_CONFLICT/);

  // Folder vocabulary collects both span and relation labels.
  const vocab = await folderVocabulary([{ file: docFile, labeled: true }]);
  assert.deepEqual(vocab.spans, ['ORG', 'PER']);
  assert.deepEqual(vocab.relations, ['founded_by', 'led_by']);
}));

test('hook validation: validateTextInfo and checkTextPrediction', () => {
  const info = validateTextInfo({
    schemaVersion: 1,
    modelId: 'gliner-v2',
    modelVersion: '1.0',
    runtime: 'onnx',
    tasks: ['ner', 'relation'],
    zeroShot: true,
    classes: ['PER', 'ORG'],
    relationClasses: ['works_at'],
  });
  assert.equal(info.modelId, 'gliner-v2');
  assert.deepEqual(info.tasks, ['ner', 'relation']);

  assert.throws(() => validateTextInfo({ schemaVersion: 1, error: 'boom' }), /HOOK_ERROR:boom/);
  assert.throws(() => validateTextInfo({ schemaVersion: 1, modelId: 'm', modelVersion: '1', tasks: ['bbox'] }), /HOOK_INVALID_RESPONSE/);
  assert.throws(() => validateTextInfo({ schemaVersion: 1, modelId: 'm', modelVersion: '1', tasks: [] }), /HOOK_INVALID_RESPONSE/);

  const text = 'Ali 😀 Ankara';
  const table = codePointTable(text);
  const doc = { text, table, charLength: table.charLength };

  const pred = checkTextPrediction({
    schemaVersion: 1,
    modelId: 'gliner-v2',
    modelVersion: '1.0',
    spans: [
      { id: 'a', start: 0, end: 3, label: 'PER', score: 0.9 },
      { id: 'b', start: 6, end: 12, label: 'LOC', score: 0.85 },
      { start: 3, end: 3, label: 'BAD' }, // zero-width -> dropped
      { start: 0, end: 99, label: 'OOB' }, // out-of-range -> dropped
    ],
    relations: [
      { from: 'a', to: 'b', label: 'lives_in', direction: 'right', score: 0.7 },
      { from: 'a', to: 'missing', label: 'bad' }, // dangling -> dropped
      { from: 'a', to: 'a', label: 'self' }, // self-loop -> dropped
      { from: 'a', to: 'b', label: 'lives_in' }, // duplicate triple -> dropped
    ],
  }, info, doc);

  assert.equal(pred.spans.length, 2);
  assert.equal(pred.spans[0].text, 'Ali');
  assert.equal(pred.spans[1].text, 'Ankara');
  assert.equal(pred.spans[0].source, 'auto');
  assert.equal(pred.spans[0].review, 'pending');
  assert.equal(pred.relations.length, 1);
  assert.equal(pred.relations[0].review, 'pending');
  assert.equal(pred.droppedSpans, 2);
  assert.equal(pred.droppedRelations, 3);
  assert.equal(pred.dropped, 5);
});

test('built-in tokenizer handles Unicode, Turkish, Arabic, punctuation, emoji, CRLF', () => {
  const text = "Ali 😀 Ankara'da.\r\nمرحبا بالعالم!";
  const table = codePointTable(text);
  const sents = tokenizeLines(text, table);
  assert.equal(sents.length, 2);
  assert.deepEqual(sents[0].tokens.map((t) => t.text), ['Ali', '😀', 'Ankara', "'", 'da', '.']);
  assert.equal(cpSlice(text, table, sents[0].tokens[2].start, sents[0].tokens[2].end), 'Ankara');
  assert.deepEqual(sents[1].tokens.map((t) => t.text), ['مرحبا', 'بالعالم', '!']);
});

test('exportTextLabels writes all 6 formats, blocks pending leaks, resolves overlaps, counts widened spans', () => withTemp(async (dir) => {
  const doc1Text = "Ali 😀 Ankara Üniversitesi'nde çalışıyor.\r\nİkinci satır.";
  const t1 = codePointTable(doc1Text);
  // Code points in doc1Text:
  // "Ali" -> 0..3
  // "Ankara" -> 6..12
  // "Ankara Üniversitesi" -> 6..25 (overlaps "Ankara")
  // "çalış" -> partial token inside "çalışıyor" (30..35 -> widened to "çalışıyor" 30..39)
  assert.equal(cpSlice(doc1Text, t1, 0, 3), 'Ali');
  assert.equal(cpSlice(doc1Text, t1, 6, 12), 'Ankara');
  assert.equal(cpSlice(doc1Text, t1, 6, 25), 'Ankara Üniversitesi');
  assert.equal(cpSlice(doc1Text, t1, 30, 35), 'çalış');

  const doc2Text = 'مرحبا محمد في القاهرة.';
  const t2 = codePointTable(doc2Text);
  const mohStart = Array.from('مرحبا ').length;
  const mohEnd = mohStart + Array.from('محمد').length;
  assert.equal(cpSlice(doc2Text, t2, mohStart, mohEnd), 'محمد');

  /** @type {import('./text-labels.js').ExportDoc[]} */
  const items = [
    {
      rel: 'sub/doc1.txt',
      text: doc1Text,
      spans: [
        { id: 's1', start: 0, end: 3, label: 'PER', text: 'Ali', source: 'manual', review: 'accepted' },
        { id: 's2', start: 6, end: 12, label: 'LOC', text: 'Ankara', source: 'manual', review: 'accepted' },
        { id: 's3', start: 6, end: 25, label: 'ORG', text: 'Ankara Üniversitesi', source: 'manual', review: 'accepted' },
        { id: 's4', start: 30, end: 35, label: 'ACT', text: 'çalış', source: 'manual', review: 'accepted' }, // cuts inside token
        { id: 's5', start: 42, end: 48, label: 'PENDING_LBL', text: 'İkinci', source: 'auto', review: 'pending', score: 0.8 },
      ],
      relations: [
        { id: 'r1', from: 's1', to: 's3', label: 'works_at', direction: 'right', source: 'manual', review: 'accepted' },
        { id: 'r2', from: 's5', to: 's1', label: 'pending_rel', direction: 'right', source: 'auto', review: 'pending', score: 0.5 },
      ],
    },
    {
      rel: 'ar.txt',
      text: doc2Text,
      spans: [
        { id: 's1', start: mohStart, end: mohEnd, label: 'PER', text: 'محمد', source: 'manual', review: 'accepted' },
      ],
      relations: [],
    },
  ];

  const outDir = path.join(dir, 'text-labels');
  const res = await exportTextLabels(items, outDir);
  assert.equal(res.files, 2);
  assert.equal(res.spans, 5); // 4 accepted in doc1 + 1 accepted in doc2
  assert.equal(res.relations, 1);
  assert.equal(res.pending, 2); // 1 pending span + 1 pending rel
  assert.equal(res.warnings.overlapsDropped, 1); // "Ankara" dropped in favor of longer "Ankara Üniversitesi"
  assert.equal(res.warnings.widenedSpans, 1); // "çalış" widened to "çalışıyor"

  // 1. doccano.jsonl: 0 pending
  const doccano = (await readFile(path.join(outDir, 'doccano.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(doccano.length, 2);
  assert.equal(doccano[0].entities.length, 4);
  assert.equal(doccano[0].relations.length, 1);
  assert.equal(doccano[0].relations[0].type, 'works_at');
  assert.ok(!JSON.stringify(doccano).includes('PENDING_LBL'));

  // 2. labelstudio.json: accepted in annotations, pending in predictions
  const ls = JSON.parse(await readFile(path.join(outDir, 'labelstudio.json'), 'utf8'));
  assert.equal(ls.length, 2);
  assert.equal(ls[0].annotations[0].result.length, 5); // 4 spans + 1 rel
  assert.equal(ls[0].predictions.length, 1);
  assert.equal(ls[0].predictions[0].result.length, 1); // s5 only (r2 points to accepted s1, not in pendingIds)
  assert.equal(ls[0].predictions[0].result[0].value.labels[0], 'PENDING_LBL');
  assert.equal(ls[1].predictions, undefined);

  // 3. brat: flat path with __, annotation.conf, 0 pending
  const ann1 = await readFile(path.join(outDir, 'brat', 'sub__doc1.ann'), 'utf8');
  assert.ok(ann1.includes('T1\tPER 0 3\tAli'));
  assert.ok(ann1.includes('T2\tORG 6 25\tAnkara Üniversitesi'));
  assert.ok(ann1.includes('R1\tworks_at Arg1:T1 Arg2:T2'));
  assert.ok(!ann1.includes('PENDING_LBL'));
  const bratTxt = await readFile(path.join(outDir, 'brat', 'sub__doc1.txt'), 'utf8');
  assert.equal(bratTxt, doc1Text);
  const conf = await readFile(path.join(outDir, 'brat', 'annotation.conf'), 'utf8');
  assert.ok(conf.includes('[entities]') && conf.includes('ORG') && conf.includes('works_at'));

  // 4. conll2003.conll: -DOCSTART-, 4 cols, longest span wins (ORG over LOC), widened span covers çalışıyor, 0 pending
  const conll = await readFile(path.join(outDir, 'conll2003.conll'), 'utf8');
  assert.ok(conll.startsWith('-DOCSTART- -X- O\n\nAli -X- _ B-PER\n😀 -X- _ O\nAnkara -X- _ B-ORG\nÜniversitesi -X- _ I-ORG'));
  assert.ok(conll.includes('çalışıyor -X- _ B-ACT'));
  assert.ok(!conll.includes('B-LOC'));
  assert.ok(!conll.includes('PENDING_LBL'));

  // 5. hf_token_cls.jsonl + hf_labels.json
  const hfLabels = JSON.parse(await readFile(path.join(outDir, 'hf_labels.json'), 'utf8'));
  assert.equal(hfLabels[0], 'O');
  assert.ok(!hfLabels.includes('B-PENDING_LBL'));
  const hfRows = (await readFile(path.join(outDir, 'hf_token_cls.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(hfRows.length, 3); // 2 lines in doc1 + 1 line in doc2
  assert.equal(hfRows[0].tokens[0], 'Ali');
  assert.equal(hfLabels[hfRows[0].ner_tags[0]], 'B-PER');
  assert.equal(hfLabels[hfRows[0].ner_tags[2]], 'B-ORG');
  assert.equal(hfLabels[hfRows[0].ner_tags[3]], 'I-ORG');

  // 6. gliner_train.json: inclusive token ends, 0 pending
  const gliner = JSON.parse(await readFile(path.join(outDir, 'gliner_train.json'), 'utf8'));
  assert.equal(gliner.length, 3);
  assert.deepEqual(gliner[0].ner[0], [0, 0, 'PER']); // Ali = token 0..0 inclusive
  assert.ok(gliner[0].ner.some((/** @type {unknown[]} */ e) => e[0] === 2 && e[1] === 3 && e[2] === 'ORG')); // Ankara Üniversitesi = 2..3
  assert.ok(!JSON.stringify(gliner).includes('PENDING_LBL'));
}));

test('IOB2 overlap tie-break keeps earlier start and left relations flip endpoints in doccano/brat', () => withTemp(async (dir) => {
  const text = 'one two three four';
  /** @type {import('./text-labels.js').ExportDoc[]} */
  const items = [{
    rel: 'tie.txt',
    text,
    spans: [
      { id: 's1', start: 0, end: 7, label: 'FIRST', text: 'one two', source: 'manual', review: 'accepted' },   // len 7, start 0
      { id: 's2', start: 4, end: 11, label: 'SECOND', text: 'two thr', source: 'manual', review: 'accepted' }, // len 7, start 4 (tie -> s1 wins)
      { id: 's3', start: 14, end: 18, label: 'END', text: 'four', source: 'manual', review: 'accepted' },
    ],
    relations: [
      { id: 'r1', from: 's1', to: 's3', label: 'points_from_end', direction: 'left', source: 'manual', review: 'accepted' },
    ],
  }];
  const outDir = path.join(dir, 'out');
  const res = await exportTextLabels(items, outDir);
  assert.equal(res.warnings.overlapsDropped, 1);
  assert.equal(res.warnings.widenedSpans, 1); // 'two thr' cuts inside 'three'

  const conll = await readFile(path.join(outDir, 'conll2003.conll'), 'utf8');
  assert.ok(conll.includes('one -X- _ B-FIRST\ntwo -X- _ I-FIRST\nthree -X- _ O\nfour -X- _ B-END'));

  const doccano = JSON.parse((await readFile(path.join(outDir, 'doccano.jsonl'), 'utf8')).trim());
  // s1 is id 0, s3 is id 2; direction 'left' flips to from_id: 2 -> to_id: 0
  assert.equal(doccano.relations[0].from_id, 2);
  assert.equal(doccano.relations[0].to_id, 0);

  const ann = await readFile(path.join(outDir, 'brat', 'tie.ann'), 'utf8');
  assert.ok(ann.includes('R1\tpoints_from_end Arg1:T3 Arg2:T1'));
}));

test('shortened document reserves kept span/relation ids so new edits cannot revive kept relations', () => withTemp(async (dir) => {
  const docFile = path.join(dir, 'trip.txt');
  const fullText = 'Ali went Ankara Izmir';
  await writeFile(docFile, fullText, 'utf8');
  const fullDoc = await readTextDocument(docFile);

  // Initial valid sidecar: s1 "Ali" [0,3), s2 "Izmir" [16,21), r1 s1->s2 ("lives_in").
  const initialEdit = checkTextEdit({
    stamp: null,
    direction: 'ltr',
    spans: [
      { id: 's1', start: 0, end: 3, label: 'PER', text: 'Ali', source: 'manual', review: 'accepted' },
      { id: 's2', start: 16, end: 21, label: 'LOC', text: 'Izmir', source: 'manual', review: 'accepted' },
    ],
    relations: [
      { id: 'r1', from: 's1', to: 's2', label: 'lives_in', direction: 'right', source: 'manual', review: 'accepted' },
    ],
  }, fullDoc);
  await writeTextLabels(docFile, initialEdit, fullDoc);

  // Externally shorten the .txt so s2 [16,21) and r1 (s1->s2) become kept.
  await writeFile(docFile, 'Ali went Ankara', 'utf8');
  const shortDoc = await readTextDocument(docFile);
  assert.equal(shortDoc.charLength, 15);

  const read = await readTextLabels(docFile, shortDoc);
  assert.deepEqual(read.spans.map((s) => s.id), ['s1']);
  assert.deepEqual(read.relations, []);
  assert.equal(read.kept, 2);
  assert.deepEqual(read.reserved, { spans: ['s2'], relations: ['r1'] });

  const ankaraAsS2 = { id: 's2', start: 9, end: 15, label: 'LOC', text: 'Ankara', source: 'manual', review: 'accepted' };
  const ankaraAsS3 = { id: 's3', start: 9, end: 15, label: 'LOC', text: 'Ankara', source: 'manual', review: 'accepted' };

  // Guard 1: checkTextEdit with reserved rejects colliding span or relation ids.
  assert.throws(() => checkTextEdit({
    stamp: read.stamp,
    direction: 'ltr',
    spans: [...read.spans, ankaraAsS2],
    relations: [],
  }, shortDoc, read.reserved), /TEXT_BAD_REQUEST/);

  assert.throws(() => checkTextEdit({
    stamp: read.stamp,
    direction: 'ltr',
    spans: [...read.spans, ankaraAsS3],
    relations: [{ id: 'r1', from: 's1', to: 's3', label: 'visited', direction: 'right', source: 'manual', review: 'accepted' }],
  }, shortDoc, read.reserved), /TEXT_BAD_REQUEST/);

  // Guard 2: writeTextLabels rejects colliding span or relation ids even without reserved passed to checkTextEdit.
  const beforeDisk = await readFile(textLabelPath(docFile), 'utf8');
  const collidingSpanEdit = checkTextEdit({
    stamp: read.stamp,
    direction: 'ltr',
    spans: [...read.spans, ankaraAsS2],
    relations: [],
  }, shortDoc);
  await assert.rejects(() => writeTextLabels(docFile, collidingSpanEdit, shortDoc), /TEXT_BAD_REQUEST/);

  const collidingRelEdit = checkTextEdit({
    stamp: read.stamp,
    direction: 'ltr',
    spans: [...read.spans, ankaraAsS3],
    relations: [{ id: 'r1', from: 's1', to: 's3', label: 'visited', direction: 'right', source: 'manual', review: 'accepted' }],
  }, shortDoc);
  await assert.rejects(() => writeTextLabels(docFile, collidingRelEdit, shortDoc), /TEXT_BAD_REQUEST/);
  assert.equal(await readFile(textLabelPath(docFile), 'utf8'), beforeDisk);

  // Saving with non-reserved ids (s3, r2) succeeds and reloading does NOT revive kept r1 ("Ali lives_in Ankara").
  const safeEdit = checkTextEdit({
    stamp: read.stamp,
    direction: 'ltr',
    spans: [...read.spans, ankaraAsS3],
    relations: [{ id: 'r2', from: 's1', to: 's3', label: 'visited', direction: 'right', source: 'manual', review: 'accepted' }],
  }, shortDoc, read.reserved);
  await writeTextLabels(docFile, safeEdit, shortDoc);

  const reloaded = await readTextLabels(docFile, shortDoc);
  assert.deepEqual(reloaded.spans.map((s) => [s.id, s.text]), [['s1', 'Ali'], ['s3', 'Ankara']]);
  assert.deepEqual(reloaded.relations.map((r) => [r.id, r.from, r.to, r.label]), [['r2', 's1', 's3', 'visited']]);
  assert.equal(reloaded.kept, 2);
  assert.deepEqual(reloaded.reserved, { spans: ['s2'], relations: ['r1'] });

  // Dangling kept relation (whose target span was removed from spans) also reserves its missing endpoint id.
  const danglingFile = path.join(dir, 'dangling.txt');
  await writeFile(danglingFile, 'Ali went Ankara', 'utf8');
  await writeFile(textLabelPath(danglingFile), JSON.stringify({
    format: FORMAT,
    version: 1,
    file: 'dangling.txt',
    charLength: 15,
    direction: 'ltr',
    spans: [{ id: 's1', start: 0, end: 3, label: 'PER', text: 'Ali', source: 'manual', review: 'accepted' }],
    relations: [{ id: 'r1', from: 's1', to: 's2', label: 'lives_in', direction: 'right', source: 'manual', review: 'accepted' }],
  }), 'utf8');
  const dDoc = await readTextDocument(danglingFile);
  const dRead = await readTextLabels(danglingFile, dDoc);
  assert.deepEqual(dRead.reserved, { spans: ['s2'], relations: ['r1'] });
  const badDangling = checkTextEdit({
    stamp: dRead.stamp,
    direction: 'ltr',
    spans: [...dRead.spans, ankaraAsS2],
    relations: [],
  }, dDoc);
  await assert.rejects(() => writeTextLabels(danglingFile, badDangling, dDoc), /TEXT_BAD_REQUEST/);
}));
