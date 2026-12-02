import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildHookPredictRequest,
  checkPreferenceEdit,
  checkPrefPrediction,
  deterministicOrder,
  exportPreferenceDataset,
  indexDataset,
  parseRubricAspects,
  readIndexedRecord,
  readRubricFile,
  readSidecar,
  sidecarPath,
  validatePrefInfo,
  writeSidecarItem,
} from './preference.js';
import { checkHookUrl, httpHook, stdioHook } from './prelabel.js';

/** @param {(dir: string) => Promise<unknown>} fn */
async function withTempDir(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'pref-test-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 50 }).catch(() => {});
  }
}

describe('electron/preference.js', () => {
  it('parses generic (2 & 3 candidates), JSON array, TRL DPO (std & chat), OpenAI DPO, HH-RLHF and counts bad lines', async () => {
    await withTempDir(async (/** @type {string} */ dir) => {
      // 1. Generic JSONL with bad lines + UTF-8 BOM + CRLF + duplicate id
      const genFile = path.join(dir, 'generic.jsonl');
      const genLines = [
        '\uFEFF' + JSON.stringify({ id: 'g1', prompt: 'Explain Rust ownership.', responses: [{ text: 'Ownership manages memory.', model: 'model-a' }, { text: 'Garbage collector.', model: 'model-b' }] }),
        'NOT VALID JSON {{{',
        JSON.stringify({ prompt: 'Only one response', responses: ['only one'] }), // invalid (<2)
        JSON.stringify({ id: 'g1', prompt: [{ role: 'user', content: 'List 3 colors' }], responses: ['Red, Blue, Green', { text: 'Cyan, Magenta, Yellow', model: 'm2' }, { text: 'Black, White, Gray', model: 'm3' }] }),
        '',
      ];
      await writeFile(genFile, genLines.join('\r\n'), 'utf8');
      const idx = await indexDataset(genFile);
      assert.equal(idx.formatDetected, 'generic');
      assert.equal(idx.entries.length, 2);
      assert.equal(idx.badLines, 2);
      assert.equal(idx.truncated, false);
      assert.equal(idx.entries[0].itemId, 'g1');
      assert.equal(idx.entries[1].itemId, 'g1#2');
      const r0 = await readIndexedRecord(idx, 0);
      assert.equal(r0.candidates.length, 2);
      assert.equal(r0.candidates[0].model, 'model-a');
      const r1 = await readIndexedRecord(idx, 1);
      assert.equal(r1.candidates.length, 3);
      assert.ok(Array.isArray(r1.prompt));

      // 2. JSON array file (.json) + distinct sidecar path vs .jsonl
      const jsonFile = path.join(dir, 'generic.json');
      await writeFile(jsonFile, JSON.stringify([{ id: 'j1', prompt: 'Hi', responses: ['Hello', 'Hey'] }]), 'utf8');
      const jIdx = await indexDataset(jsonFile);
      assert.equal(jIdx.entries.length, 1);
      assert.notEqual(sidecarPath(genFile), sidecarPath(jsonFile));
      assert.ok(sidecarPath(genFile).endsWith('generic.jsonl.pref.json'));
      assert.ok(sidecarPath(jsonFile).endsWith('generic.json.pref.json'));

      // 3. TRL DPO standard
      const trlFile = path.join(dir, 'trl.jsonl');
      await writeFile(trlFile, JSON.stringify({ prompt: 'The sky is', chosen: ' blue.', rejected: ' green.' }) + '\n', 'utf8');
      const trlIdx = await indexDataset(trlFile);
      assert.equal(trlIdx.formatDetected, 'trl-dpo');
      const trlRec = await readIndexedRecord(trlIdx, 0);
      assert.equal(trlRec.prompt, 'The sky is');
      assert.equal(trlRec.candidates.length, 2);
      assert.equal(trlRec.candidates[0].text, ' blue.');
      assert.equal(trlRec.candidates[1].text, ' green.');

      // 4. TRL DPO conversational
      const trlChatFile = path.join(dir, 'trl_chat.jsonl');
      await writeFile(
        trlChatFile,
        JSON.stringify({
          prompt: [{ role: 'user', content: 'Sky color?' }],
          chosen: [{ role: 'assistant', content: 'Blue.' }],
          rejected: [{ role: 'assistant', content: 'Green.' }],
        }) + '\n',
        'utf8',
      );
      const tcIdx = await indexDataset(trlChatFile);
      assert.equal(tcIdx.formatDetected, 'trl-dpo-chat');
      const tcRec = await readIndexedRecord(tcIdx, 0);
      assert.deepEqual(tcRec.prompt, [{ role: 'user', content: 'Sky color?' }]);
      assert.equal(tcRec.candidates[0].text, 'Blue.');

      // 5. OpenAI preference JSONL
      const oaFile = path.join(dir, 'openai.jsonl');
      await writeFile(
        oaFile,
        JSON.stringify({
          input: { messages: [{ role: 'system', content: 'Be helpful.' }, { role: 'user', content: 'Order status?' }] },
          preferred_output: [{ role: 'assistant', content: 'Please share your order ID.' }],
          non_preferred_output: [{ role: 'assistant', content: 'No.' }],
        }) + '\n',
        'utf8',
      );
      const oaIdx = await indexDataset(oaFile);
      assert.equal(oaIdx.formatDetected, 'openai-dpo');
      const oaRec = await readIndexedRecord(oaIdx, 0);
      assert.equal(Array.isArray(oaRec.prompt) && oaRec.prompt.length, 2);
      assert.equal(oaRec.candidates[0].text, 'Please share your order ID.');

      // 6. HH-RLHF multi-turn with identical opening word in assistant response
      const hhFile = path.join(dir, 'hh.jsonl');
      await writeFile(
        hhFile,
        JSON.stringify({
          chosen: '\n\nHuman: Hi\n\nAssistant: Hello!\n\nHuman: Boil an egg?\n\nAssistant: I think you should boil it 9 minutes.',
          rejected: '\n\nHuman: Hi\n\nAssistant: Hello!\n\nHuman: Boil an egg?\n\nAssistant: I think you should burn it dry.',
        }) + '\n',
        'utf8',
      );
      const hhIdx = await indexDataset(hhFile);
      assert.equal(hhIdx.formatDetected, 'hh-rlhf');
      const hhRec = await readIndexedRecord(hhIdx, 0);
      assert.deepEqual(hhRec.prompt, [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello!' },
        { role: 'user', content: 'Boil an egg?' },
      ]);
      // Must NOT cut off "I think you should "
      assert.equal(hhRec.candidates[0].text, 'I think you should boil it 9 minutes.');
      assert.equal(hhRec.candidates[1].text, 'I think you should burn it dry.');

      // 7. Truncation limit
      const truncFile = path.join(dir, 'trunc.jsonl');
      const rows = Array.from({ length: 10 }, (_, i) => JSON.stringify({ prompt: `P${i}`, responses: ['A', 'B'] })).join('\n');
      await writeFile(truncFile, rows + '\n', 'utf8');
      const tIdx = await indexDataset(truncFile, { limit: 4 });
      assert.equal(tIdx.entries.length, 4);
      assert.equal(tIdx.truncated, true);
    });
  });

  it('shuffles sides deterministically and uniformly (45%-55% over 1000 items)', () => {
    const seed = 'a4f9c2e1';
    let firstLeft = 0;
    for (let i = 0; i < 1000; i++) {
      const id = `item_${i}`;
      const o1 = deterministicOrder(['c1', 'c2'], seed, id);
      const o2 = deterministicOrder(['c1', 'c2'], seed, id);
      assert.deepEqual(o1, o2);
      if (o1[0] === 'c1') firstLeft++;
    }
    assert.ok(firstLeft >= 450 && firstLeft <= 550, `expected 450..550, got ${firstLeft}`);
  });

  it('parses rubric front matter aspects and enforces 512 KB rubric limit', async () => {
    await withTempDir(async (/** @type {string} */ dir) => {
      assert.deepEqual(parseRubricAspects('---\naspects: accuracy, tone, safety\n---\n# Guide\n'), ['accuracy', 'tone', 'safety']);
      assert.deepEqual(parseRubricAspects('aspects: [clarity, depth]\n\nBody text'), ['clarity', 'depth']);
      assert.equal(parseRubricAspects('# Just a heading\nNo aspects here.'), null);

      const okFile = path.join(dir, 'ok.rubric.md');
      await writeFile(okFile, '---\naspects: honesty, brevity\n---\nBe concise.\n', 'utf8');
      const loaded = await readRubricFile(okFile);
      assert.ok(loaded);
      assert.deepEqual(loaded.aspects, ['honesty', 'brevity']);

      const bigFile = path.join(dir, 'big.rubric.md');
      await writeFile(bigFile, 'x'.repeat(600 * 1024), 'utf8');
      await assert.rejects(() => readRubricFile(bigFile), /RUBRIC_TOO_LARGE/);
    });
  });

  it('protects foreign JSON, detects LABEL_CONFLICT, keeps unknown fields, and creates no empty sidecar', async () => {
    await withTempDir(async (/** @type {string} */ dir) => {
      const ds = path.join(dir, 'data.jsonl');
      await writeFile(ds, JSON.stringify({ id: 'i1', prompt: 'Q', responses: ['A', 'B'] }) + '\n', 'utf8');
      const sc = sidecarPath(ds);

      // 1. Empty edit does not create file
      const emptyRes = await writeSidecarItem(ds, { stamp: null, itemId: 'i1', patch: null, shuffleSeed: '12345678' });
      assert.equal(emptyRes.stamp, null);
      await assert.rejects(() => stat(sc));

      // 2. Rejects "left"/"right" as stored decision
      assert.throws(() => checkPreferenceEdit({ displayOrder: ['c2', 'c1'], decision: 'left' }, ['c1', 'c2']), /PREF_BAD_REQUEST/);

      // 3. Normal write + unknown field preservation
      const patch = checkPreferenceEdit(
        { displayOrder: ['c2', 'c1'], blindRevealed: true, decision: 'c2', winnerId: 'c2', strength: 2, rationale: 'Better', tags: ['clear'] },
        ['c1', 'c2'],
      );
      const w1 = await writeSidecarItem(ds, { stamp: null, itemId: 'i1', patch, shuffleSeed: 'deadbeef' });
      assert.ok(w1.stamp);

      // Inject unknown top-level and item-level fields externally -> conflict on stale stamp
      const rawObj = JSON.parse(await readFile(sc, 'utf8'));
      rawObj.customTop = { keep: true };
      rawObj.items.i1.customField = 'preserve-me';
      await writeFile(sc, JSON.stringify(rawObj, null, 2), 'utf8');

      await assert.rejects(
        () => writeSidecarItem(ds, { stamp: w1.stamp, itemId: 'i1', patch, shuffleSeed: 'deadbeef' }),
        /LABEL_CONFLICT/,
      );

      // Reload fresh stamp and save again -> unknown fields survive
      const fresh = await readSidecar(ds);
      const patch2 = checkPreferenceEdit({ ...patch, rationale: 'Updated rationale' }, ['c1', 'c2']);
      const w2 = await writeSidecarItem(ds, { stamp: fresh.stamp, itemId: 'i1', patch: patch2, shuffleSeed: fresh.shuffleSeed });
      assert.ok(w2.stamp);
      const after = JSON.parse(await readFile(sc, 'utf8'));
      assert.deepEqual(after.customTop, { keep: true });
      assert.equal(after.items.i1.customField, 'preserve-me');
      assert.equal(after.items.i1.rationale, 'Updated rationale');

      // 4. Foreign JSON (missing format) -> LABEL_INVALID and untouched byte-for-byte
      const foreignDs = path.join(dir, 'foreign.jsonl');
      await writeFile(foreignDs, JSON.stringify({ prompt: 'Q', responses: ['A', 'B'] }) + '\n', 'utf8');
      const foreignSc = sidecarPath(foreignDs);
      const foreignBytes = '{"other_tool": [1, 2, 3]}';
      await writeFile(foreignSc, foreignBytes, 'utf8');
      await assert.rejects(() => readSidecar(foreignDs), /LABEL_INVALID/);
      await assert.rejects(
        () => writeSidecarItem(foreignDs, { stamp: null, itemId: 'item_1', patch, shuffleSeed: '11111111' }),
        /LABEL_INVALID/,
      );
      assert.equal(await readFile(foreignSc, 'utf8'), foreignBytes);
    });
  });

  it('exports all 7 formats cleanly: original candidates for DPO, editedResponse to sft.jsonl, ranking expansion, 0 pending leak', async () => {
    await withTempDir(async (/** @type {string} */ dir) => {
      const ds = path.join(dir, 'mix.jsonl');
      const rows = [
        { id: 'p1', prompt: 'Q1', responses: ['C1_good', 'C2_bad'] },
        { id: 'p2', prompt: 'Q2', responses: ['C1_tie', 'C2_tie'] },
        { id: 'p3', prompt: 'Q3', responses: ['C1_both_bad', 'C2_both_bad'] },
        { id: 'p4', prompt: 'Q4', responses: ['C1_orig_win', 'C2_orig_lose'] }, // + editedResponse + HelpSteer2 ratings
        { id: 'p5', prompt: 'Q5_rank', responses: ['R_top', 'R_mid_a', 'R_mid_b'] }, // 3-cand ranking with tie: c1=1, c2=2, c3=2 -> 2 pairs
        { id: 'p6', prompt: 'Q6_pending', responses: ['PENDING_NEVER_EXPORT', 'OTHER'] },
      ];
      await writeFile(ds, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

      /** @type {string | null} */
      let stamp = null;
      const seed = '01020304';
      /** @param {string} itemId @param {unknown} rawPatch @param {string[]} cids */
      const save = async (itemId, rawPatch, cids) => {
        const patch = checkPreferenceEdit(rawPatch, cids);
        const res = await writeSidecarItem(ds, { stamp, itemId, patch, shuffleSeed: seed });
        stamp = res.stamp;
      };

      await save('p1', { displayOrder: ['c1', 'c2'], decision: 'c1', winnerId: 'c1', review: 'accepted' }, ['c1', 'c2']);
      await save('p2', { displayOrder: ['c1', 'c2'], decision: 'tie', review: 'accepted' }, ['c1', 'c2']);
      await save('p3', { displayOrder: ['c1', 'c2'], decision: 'both_bad', review: 'accepted' }, ['c1', 'c2']);
      await save(
        'p4',
        {
          displayOrder: ['c2', 'c1'],
          decision: 'c1',
          winnerId: 'c1',
          editedResponse: 'EDITED_IDEAL_SFT_RESPONSE',
          ratings: {
            c1: { helpfulness: 4, correctness: 4, coherence: 4, complexity: 3, verbosity: 2 },
          },
          review: 'accepted',
        },
        ['c1', 'c2'],
      );
      await save(
        'p5',
        {
          displayOrder: ['c3', 'c1', 'c2'],
          decision: 'c1',
          winnerId: 'c1',
          ranking: [
            { id: 'c1', rank: 1, bad: false },
            { id: 'c2', rank: 2, bad: false },
            { id: 'c3', rank: 2, bad: false },
          ],
          review: 'accepted',
        },
        ['c1', 'c2', 'c3'],
      );
      await save('p6', { displayOrder: ['c1', 'c2'], decision: 'c1', winnerId: 'c1', source: 'auto', review: 'pending' }, ['c1', 'c2']);

      const idx = await indexDataset(ds);
      const sidecar = await readSidecar(ds);
      const outDir = path.join(dir, 'mix_preference');
      const exp = await exportPreferenceDataset(idx, sidecar, outDir);

      assert.equal(exp.warnings.skippedTie, 1);
      assert.equal(exp.warnings.skippedBothBad, 1);
      assert.equal(exp.warnings.skippedPending, 1);

      // Pair count: p1 (1) + p4 (1) + p5 (c1>c2, c1>c3 = 2; c2==c3 tie skipped) = 4
      assert.equal(exp.counts['trl_dpo.jsonl'], 4);
      assert.equal(exp.counts['trl_dpo_chat.jsonl'], 4);
      assert.equal(exp.counts['trl_reward.jsonl'], 4);
      assert.equal(exp.counts['openai_dpo.jsonl'], 4);

      // KTO: p1 (2) + p3 both_bad (2 false) + p4 (2) + p5 (3: 1 true, 2 false) = 9 (p2 tie & p6 pending skipped)
      assert.equal(exp.counts['trl_kto.jsonl'], 9);
      assert.equal(exp.counts['helpsteer2.jsonl'], 1);
      assert.equal(exp.counts['sft.jsonl'], 1);

      // Verify DPO uses original candidates only (never editedResponse) and zero pending leak
      const dpoText = await readFile(path.join(outDir, 'trl_dpo.jsonl'), 'utf8');
      assert.ok(!dpoText.includes('EDITED_IDEAL_SFT_RESPONSE'));
      assert.ok(!dpoText.includes('PENDING_NEVER_EXPORT'));
      const dpoRows = dpoText.trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(dpoRows[1].chosen, 'C1_orig_win');
      assert.equal(dpoRows[1].rejected, 'C2_orig_lose');

      const sftRows = (await readFile(path.join(outDir, 'sft.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
      assert.deepEqual(sftRows[0], { prompt: 'Q4', response: 'EDITED_IDEAL_SFT_RESPONSE' });

      const hsRows = (await readFile(path.join(outDir, 'helpsteer2.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
      assert.deepEqual(hsRows[0], {
        prompt: 'Q4',
        response: 'C1_orig_win',
        helpfulness: 4,
        correctness: 4,
        coherence: 4,
        complexity: 3,
        verbosity: 2,
      });
    });
  });

  it('validates hook contract over real HTTP and Python stdio without leaking model names', async () => {
    assert.throws(() => checkHookUrl('http://example.com:8765'), /HOOK_URL_INVALID/);

    // buildHookPredictRequest strips model names and orders by displayOrder
    const req = buildHookPredictRequest({
      itemId: 'i1',
      prompt: 'Test',
      candidates: [
        { id: 'c1', text: 'First', model: 'secret-gpt' },
        { id: 'c2', text: 'Second', model: 'secret-claude' },
      ],
      displayOrder: ['c2', 'c1'],
      tasks: ['pairwise'],
    });
    assert.deepEqual(req.candidates, [
      { id: 'c2', text: 'Second' },
      { id: 'c1', text: 'First' },
    ]);
    assert.ok(!JSON.stringify(req).includes('secret-'));

    // Real local loopback HTTP hook
    const server = http.createServer((rq, rs) => {
      let body = '';
      rq.on('data', (d) => (body += d));
      rq.on('end', () => {
        rs.setHeader('Content-Type', 'application/json');
        if (rq.url === '/info') {
          rs.end(JSON.stringify({ schemaVersion: 1, modelId: 'judge-http', modelVersion: 'v1', tasks: ['pairwise', 'critique'] }));
        } else {
          const parsed = JSON.parse(body);
          assert.equal(parsed.kind, 'preference');
          rs.end(
            JSON.stringify({
              schemaVersion: 1,
              modelId: 'judge-http',
              modelVersion: 'v1',
              suggestion: { winnerId: parsed.candidates[0].id, strength: 2, score: 0.9, rationale: 'Clearer' },
            }),
          );
        }
      });
    });
    await /** @type {Promise<void>} */ (new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve())));
    const addr = /** @type {{ port: number }} */ (server.address());
    try {
      const hook = httpHook(`http://127.0.0.1:${addr.port}`, { validate: validatePrefInfo });
      const info = await hook.info();
      assert.equal(info.modelId, 'judge-http');
      const reply = await hook.predict(/** @type {any} */ (req));
      const sug = checkPrefPrediction(reply, info, ['c1', 'c2']);
      assert.equal(sug.winnerId, 'c2');
      assert.equal(sug.score, 0.9);
      hook.close();
    } finally {
      server.close();
    }

    // Real Python stdio hook
    await withTempDir(async (/** @type {string} */ dir) => {
      const pyScript = path.join(dir, 'judge.py');
      await writeFile(
        pyScript,
        [
          'import json, sys',
          'for line in sys.stdin:',
          '    req = json.loads(line)',
          '    if req.get("op") == "info":',
          '        print(json.dumps({"schemaVersion": 1, "modelId": "py-judge", "modelVersion": "0.1", "tasks": ["pairwise"]}), flush=True)',
          '    elif req.get("op") == "predict":',
          '        cid = req["candidates"][0]["id"]',
          '        print(json.dumps({"schemaVersion": 1, "modelId": "py-judge", "modelVersion": "0.1", "suggestion": {"winnerId": cid, "score": 0.75}}), flush=True)',
        ].join('\n'),
        'utf8',
      );
      const hook = stdioHook({
        command: 'py',
        args: ['-3.12', '-u', pyScript, '--stdio'],
        cwd: dir,
        validate: validatePrefInfo,
      });
      try {
        const info = await hook.info();
        assert.equal(info.modelId, 'py-judge');
        const reply = await hook.predict(/** @type {any} */ (req));
        const sug = checkPrefPrediction(reply, info, ['c1', 'c2']);
        assert.equal(sug.winnerId, 'c2');
      } finally {
        hook.close();
      }
    });
  });
});
