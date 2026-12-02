// Keypoint skeleton schema: validation, reading keypoints.json from a folder and writing the COCO-17 template.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { checkSchema, COCO17_TEMPLATE, createSchema, readSchema, SCHEMA_FILE } from './keypoints.js';

const root = mkdtempSync(path.join(tmpdir(), 'keypoints-test-'));
after(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = path.join(root, `t${++n}`);
  mkdirSync(dir);
  return dir;
};
const invalid = { message: 'KEYPOINTS_INVALID' };
/** @param {unknown} def */
const one = (def) => ({ classes: { person: def } });

test('a valid schema is returned trimmed, with skeleton defaulting to []', () => {
  assert.deepEqual(
    checkSchema({ classes: { ' person ': { keypoints: [' nose', 'eye '], skeleton: [[' nose', 'eye']] }, cat: { keypoints: ['tail'] } } }),
    { classes: { person: { keypoints: ['nose', 'eye'], skeleton: [['nose', 'eye']] }, cat: { keypoints: ['tail'], skeleton: [] } } },
  );
});

test('the top level and the class list are checked', () => {
  for (const value of [null, [], 'x', {}, { classes: [] }, { classes: null }, { classes: {} }]) assert.throws(() => checkSchema(value), invalid);
  const many = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`c${i}`, { keypoints: ['a'] }]));
  assert.throws(() => checkSchema({ classes: many }), invalid);
  delete many.c100;
  assert.equal(Object.keys(checkSchema({ classes: many }).classes).length, 100);
});

test('class names are trimmed, non-empty, at most 256 characters and unique after trimming', () => {
  for (const name of ['', '   ', 'x'.repeat(257)]) assert.throws(() => checkSchema({ classes: { [name]: { keypoints: ['a'] } } }), invalid);
  assert.ok(checkSchema({ classes: { ['x'.repeat(256)]: { keypoints: ['a'] } } }));
  assert.throws(() => checkSchema({ classes: { a: { keypoints: ['k'] }, ' a': { keypoints: ['k'] } } }), invalid);
  assert.throws(() => checkSchema({ classes: { a: null } }), invalid);
  assert.throws(() => checkSchema({ classes: { a: ['k'] } }), invalid);
});

test('keypoints are 1–100 unique trimmed non-empty names of at most 256 characters', () => {
  for (const keypoints of [undefined, 'nose', [], ['a', 'a'], ['a', ' a '], ['a', ''], ['a', '  '], ['a', 3], ['x'.repeat(257)]]) {
    assert.throws(() => checkSchema(one({ keypoints })), invalid, JSON.stringify(keypoints));
  }
  assert.throws(() => checkSchema(one({ keypoints: Array.from({ length: 101 }, (_, i) => `k${i}`) })), invalid);
  assert.equal(checkSchema(one({ keypoints: Array.from({ length: 100 }, (_, i) => `k${i}`) })).classes.person.keypoints.length, 100);
  // A hole in a sparse array is not a name.
  assert.throws(() => checkSchema(one({ keypoints: ['a', , 'b'] })), invalid); // eslint-disable-line no-sparse-arrays
});

test('skeleton edges join two different keypoints of the class, at most 500, no edge twice in either direction', () => {
  const keypoints = ['a', 'b', 'c'];
  for (const skeleton of ['a-b', [['a']], [['a', 'b', 'c']], [['a', 'a']], [['a', 'z']], [['a', 'b'], ['b', 'a']], [['a', 'b'], [' a', 'b ']], ['ab'], [[1, 2]]]) {
    assert.throws(() => checkSchema(one({ keypoints, skeleton })), invalid, JSON.stringify(skeleton));
  }
  assert.deepEqual(checkSchema(one({ keypoints, skeleton: [['a', 'b'], ['b', 'c'], ['c', 'a']] })).classes.person.skeleton, [['a', 'b'], ['b', 'c'], ['c', 'a']]);
  const names = Array.from({ length: 33 }, (_, i) => `k${i}`);
  const pairs = names.flatMap((a, i) => names.slice(i + 1).map((b) => [a, b])); // 528 distinct edges
  assert.throws(() => checkSchema(one({ keypoints: names, skeleton: pairs.slice(0, 501) })), invalid);
  assert.equal(checkSchema(one({ keypoints: names, skeleton: pairs.slice(0, 500) })).classes.person.skeleton.length, 500);
});

test('readSchema: no file is no schema, a bad or too large file is KEYPOINTS_INVALID', async () => {
  const dir = fresh();
  assert.equal(await readSchema(dir), null);
  writeFileSync(path.join(dir, SCHEMA_FILE), '\uFEFF{"classes":{"cat":{"keypoints":["tail","nose"],"skeleton":[["nose","tail"]]}}}');
  assert.deepEqual(await readSchema(dir), { classes: { cat: { keypoints: ['tail', 'nose'], skeleton: [['nose', 'tail']] } } });
  writeFileSync(path.join(dir, SCHEMA_FILE), '{"classes":');
  await assert.rejects(readSchema(dir), invalid);
  writeFileSync(path.join(dir, SCHEMA_FILE), '{"classes":{"cat":{"keypoints":[]}}}');
  await assert.rejects(readSchema(dir), invalid);
  // Valid JSON, but larger than 1 MB.
  writeFileSync(path.join(dir, SCHEMA_FILE), `{"classes":{"cat":{"keypoints":["a"]}}}${' '.repeat(1024 * 1024)}`);
  await assert.rejects(readSchema(dir), invalid);
  const other = fresh();
  mkdirSync(path.join(other, SCHEMA_FILE)); // a folder by that name
  await assert.rejects(readSchema(other), invalid);
});

test('createSchema writes the COCO-17 template once and never overwrites', async () => {
  const dir = fresh();
  const schema = await createSchema(dir);
  const person = schema.classes.person;
  assert.equal(person.keypoints.length, 17);
  assert.deepEqual(person.keypoints.slice(0, 3), ['nose', 'left_eye', 'right_eye']);
  assert.equal(person.keypoints[16], 'right_ankle');
  assert.equal(person.skeleton.length, 19);
  assert.deepEqual(person.skeleton[0], ['left_ankle', 'left_knee']); // COCO 16-14
  assert.deepEqual(person.skeleton.at(-1), ['right_ear', 'right_shoulder']); // COCO 5-7
  const text = readFileSync(path.join(dir, SCHEMA_FILE), 'utf8');
  assert.equal(text, `${JSON.stringify(COCO17_TEMPLATE, null, 2)}\n`);
  assert.deepEqual(await readSchema(dir), schema);
  writeFileSync(path.join(dir, SCHEMA_FILE), '{"mine": true}');
  await assert.rejects(createSchema(dir), { message: 'KEYPOINTS_EXISTS' });
  assert.equal(readFileSync(path.join(dir, SCHEMA_FILE), 'utf8'), '{"mine": true}');
  await assert.rejects(createSchema(path.join(dir, 'missing')), { message: 'KEYPOINTS_SAVE_FAILED' });
});
