// Independent verification script for Preference / RLHF data (run with: node scripts/verify-pref-run.mjs).
// Builds temporary fixtures (generic 3-candidate JSONL, TRL DPO JSONL, OpenAI preference JSONL, HH-RLHF JSONL),
// writes decisions through electron/preference.js, exports all formats, verifies source files stay byte-identical,
// and validates with py -3.12 that every output line parses and has exact schema fields (plus datasets.load_dataset
// if `datasets` is already installed).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  checkPreferenceEdit,
  exportPreferenceDataset,
  indexDataset,
  readSidecar,
  writeSidecarItem,
} from '../electron/preference.js';

const PY_CHECK = String.raw`
import json, os, sys

spec_path = sys.argv[1]
with open(spec_path, "r", encoding="utf-8") as f:
    spec = json.load(f)

passed = 0
def check(cond, msg):
    global passed
    if not cond:
        print(f"FAIL: {msg}", file=sys.stderr)
        sys.exit(1)
    passed += 1

def check_msgs(msgs, ctx):
    check(isinstance(msgs, list) and len(msgs) >= 1, f"{ctx}: expected non-empty messages list")
    for m in msgs:
        check(isinstance(m, dict) and set(m.keys()) == {"role", "content"}, f"{ctx}: bad msg keys {m}")
        check(isinstance(m["role"], str) and isinstance(m["content"], str), f"{ctx}: bad msg types")

EXACT_KEYS = {
    "trl_dpo.jsonl": {"prompt", "chosen", "rejected"},
    "trl_dpo_chat.jsonl": {"prompt", "chosen", "rejected"},
    "trl_kto.jsonl": {"prompt", "completion", "label"},
    "trl_reward.jsonl": {"chosen", "rejected"},
    "openai_dpo.jsonl": {"input", "preferred_output", "non_preferred_output"},
    "helpsteer2.jsonl": {"prompt", "response", "helpfulness", "correctness", "coherence", "complexity", "verbosity"},
    "sft.jsonl": {"prompt", "response"},
}

first_dpo_path = None
first_dpo_count = 0

for case in spec["cases"]:
    out_dir = case["outDir"]
    for fname in case["written"]:
        full = os.path.join(out_dir, fname)
        with open(full, "r", encoding="utf-8") as f:
            text = f.read()
        check("PENDING_DO_NOT_EXPORT" not in text, f"{case['name']}/{fname}: pending leaked")
        lines = [ln for ln in text.splitlines() if ln.strip()]
        check(len(lines) == case["counts"][fname], f"{case['name']}/{fname}: count mismatch")
        if fname == "trl_dpo.jsonl" and first_dpo_path is None:
            first_dpo_path = full
            first_dpo_count = len(lines)
        for idx, ln in enumerate(lines):
            obj = json.loads(ln)
            ctx = f"{case['name']}/{fname}:{idx}"
            check(set(obj.keys()) == EXACT_KEYS[fname], f"{ctx}: keys {set(obj.keys())} != {EXACT_KEYS[fname]}")
            if fname == "trl_dpo.jsonl":
                check(all(isinstance(obj[k], str) for k in ("prompt", "chosen", "rejected")), f"{ctx}: non-str")
                check("EDITED_SFT_ONLY" not in obj["chosen"], f"{ctx}: editedResponse leaked into DPO")
            elif fname == "trl_dpo_chat.jsonl":
                check_msgs(obj["prompt"], ctx + ".prompt")
                check_msgs(obj["chosen"], ctx + ".chosen")
                check_msgs(obj["rejected"], ctx + ".rejected")
                check(obj["chosen"][0]["role"] == "assistant" and obj["rejected"][0]["role"] == "assistant", f"{ctx}: role")
            elif fname == "trl_kto.jsonl":
                check(isinstance(obj["prompt"], str) and isinstance(obj["completion"], str) and isinstance(obj["label"], bool), f"{ctx}: bad KTO types")
            elif fname == "trl_reward.jsonl":
                check_msgs(obj["chosen"], ctx + ".chosen")
                check_msgs(obj["rejected"], ctx + ".rejected")
                check(len(obj["chosen"]) >= 2 and obj["chosen"][-1]["role"] == "assistant", f"{ctx}: reward chosen")
                check(len(obj["rejected"]) >= 2 and obj["rejected"][-1]["role"] == "assistant", f"{ctx}: reward rejected")
            elif fname == "openai_dpo.jsonl":
                check(isinstance(obj["input"], dict) and set(obj["input"].keys()) == {"messages"}, f"{ctx}: input keys")
                check_msgs(obj["input"]["messages"], ctx + ".input.messages")
                check_msgs(obj["preferred_output"], ctx + ".preferred_output")
                check_msgs(obj["non_preferred_output"], ctx + ".non_preferred_output")
                check(len(obj["preferred_output"]) == 1 and len(obj["non_preferred_output"]) == 1, f"{ctx}: output len")
            elif fname == "helpsteer2.jsonl":
                check(isinstance(obj["prompt"], str) and isinstance(obj["response"], str), f"{ctx}: hs2 text")
                for a in ("helpfulness", "correctness", "coherence", "complexity", "verbosity"):
                    check(isinstance(obj[a], int) and not isinstance(obj[a], bool) and 0 <= obj[a] <= 4, f"{ctx}: bad {a}")
            elif fname == "sft.jsonl":
                check(isinstance(obj["prompt"], str) and isinstance(obj["response"], str), f"{ctx}: sft types")

# Optional datasets / trl check without installing anything
extras = []
try:
    import trl  # noqa: F401
    extras.append(f"trl={getattr(trl, '__version__', 'installed')}")
except Exception:
    extras.append("trl=not_installed")

try:
    import datasets
    ds = datasets.load_dataset("json", data_files=first_dpo_path, split="train")
    check(len(ds) == first_dpo_count, f"datasets row count {len(ds)} != {first_dpo_count}")
    check(set(ds.column_names) == {"prompt", "chosen", "rejected"}, f"datasets columns {ds.column_names}")
    extras.append(f"datasets={getattr(datasets, '__version__', 'installed')}:loaded({len(ds)})")
except Exception as exc:
    extras.append(f"datasets=not_installed({type(exc).__name__})")

print(f"PY_VERIFY_OK: {passed} checks passed ({', '.join(extras)})")
`;

const root = mkdtempSync(path.join(tmpdir(), 'verify-pref-'));
try {
  const cases = [];

  async function runCase(name, lines, expectedFormat, annotateFn) {
    const dir = path.join(root, name);
    mkdirSync(dir, { recursive: true });
    const dsPath = path.join(dir, `${name}.jsonl`);
    const rawContent = `${lines.map((x) => JSON.stringify(x)).join('\n')}\n`;
    writeFileSync(dsPath, rawContent, 'utf8');

    const indexed = await indexDataset(dsPath);
    assert.equal(indexed.formatDetected, expectedFormat, `${name}: expected format ${expectedFormat}, got ${indexed.formatDetected}`);

    let stamp = null;
    const seed = 'cafebabe';
    const saveItem = async (itemId, rawPatch, candIds) => {
      const patch = checkPreferenceEdit(rawPatch, candIds);
      const res = await writeSidecarItem(dsPath, { stamp, itemId, patch, shuffleSeed: seed });
      stamp = res.stamp;
    };
    await annotateFn(saveItem);

    assert.equal(readFileSync(dsPath, 'utf8'), rawContent, `${name}: source file was modified`);

    const sidecar = await readSidecar(dsPath);
    const outDir = path.join(root, `${name}_preference`);
    const exp = await exportPreferenceDataset(indexed, sidecar, outDir);
    cases.push({ name, outDir, written: exp.written, counts: exp.counts, warnings: exp.warnings });
    console.log(`verify-pref-run [${name}]: format=${indexed.formatDetected} written=[${exp.written.join(', ')}] counts=${JSON.stringify(exp.counts)} warnings=${JSON.stringify(exp.warnings)}`);
  }

  // 1. Generic 3-candidate JSONL (+ ratings + editedResponse + tie + both_bad + pending)
  await runCase(
    'generic3',
    [
      {
        id: 'g1',
        prompt: 'Compare Python lists and tuples.',
        responses: [
          { text: 'Lists are mutable; tuples are immutable and hashable.', model: 'model-a' },
          { text: 'Lists can change; tuples cannot.', model: 'model-b' },
          { text: 'They are the same thing.', model: 'model-c' },
        ],
      },
      {
        id: 'g2',
        prompt: 'What is 2 + 2?',
        responses: ['Four.', '4.'],
      },
      {
        id: 'g3',
        prompt: 'Name a prime.',
        responses: ['4 is prime.', '9 is prime.'],
      },
      {
        id: 'g4',
        prompt: 'Pending judge item.',
        responses: ['PENDING_DO_NOT_EXPORT', 'Other'],
      },
    ],
    'generic',
    async (save) => {
      // 3-candidate ranking: c1=1, c2=2, c3=3 (bad) -> 3 ordered pairs (c1>c2, c1>c3, c2>c3)
      await save(
        'g1',
        {
          displayOrder: ['c2', 'c1', 'c3'],
          blindRevealed: true,
          decision: 'c1',
          winnerId: 'c1',
          ranking: [
            { id: 'c1', rank: 1, bad: false },
            { id: 'c2', rank: 2, bad: false },
            { id: 'c3', rank: 3, bad: true },
          ],
          ratings: {
            c1: { helpfulness: 4, correctness: 4, coherence: 4, complexity: 2, verbosity: 2 },
          },
          editedResponse: 'EDITED_SFT_ONLY: Lists are mutable sequences; tuples are immutable sequences usable as dict keys.',
          review: 'accepted',
        },
        ['c1', 'c2', 'c3'],
      );
      await save('g2', { displayOrder: ['c1', 'c2'], decision: 'tie', review: 'accepted' }, ['c1', 'c2']);
      await save('g3', { displayOrder: ['c1', 'c2'], decision: 'both_bad', review: 'accepted' }, ['c1', 'c2']);
      await save('g4', { displayOrder: ['c1', 'c2'], decision: 'c1', winnerId: 'c1', source: 'auto', review: 'pending' }, ['c1', 'c2']);
    },
  );

  // 2. TRL DPO JSONL
  await runCase(
    'trl_dpo',
    [
      { id: 't1', prompt: 'The sky is', chosen: ' blue.', rejected: ' green.' },
      { id: 't2', prompt: 'Water boils at', chosen: ' 100 C.', rejected: ' 10 C.' },
    ],
    'trl-dpo',
    async (save) => {
      await save('t1', { displayOrder: ['c2', 'c1'], decision: 'c1', winnerId: 'c1', strength: -2, review: 'accepted' }, ['c1', 'c2']);
      await save('t2', { displayOrder: ['c1', 'c2'], decision: 'c1', winnerId: 'c1', review: 'accepted' }, ['c1', 'c2']);
    },
  );

  // 3. OpenAI preference JSONL
  await runCase(
    'openai_pref',
    [
      {
        id: 'o1',
        input: {
          messages: [
            { role: 'system', content: 'Be polite.' },
            { role: 'user', content: 'Where is my order?' },
          ],
        },
        preferred_output: [{ role: 'assistant', content: 'Happy to check — please share your order number.' }],
        non_preferred_output: [{ role: 'assistant', content: 'No idea.' }],
      },
    ],
    'openai-dpo',
    async (save) => {
      await save('o1', { displayOrder: ['c1', 'c2'], decision: 'c1', winnerId: 'c1', review: 'accepted' }, ['c1', 'c2']);
    },
  );

  // 4. HH-RLHF JSONL
  await runCase(
    'hh_rlhf',
    [
      {
        id: 'h1',
        chosen: '\n\nHuman: Hi\n\nAssistant: Hello!\n\nHuman: How do I boil an egg?\n\nAssistant: Place it in water and boil for 9 minutes.',
        rejected: '\n\nHuman: Hi\n\nAssistant: Hello!\n\nHuman: How do I boil an egg?\n\nAssistant: Put it in a dry pan.',
      },
    ],
    'hh-rlhf',
    async (save) => {
      await save('h1', { displayOrder: ['c2', 'c1'], decision: 'c1', winnerId: 'c1', review: 'accepted' }, ['c1', 'c2']);
    },
  );

  const specPath = path.join(root, 'spec.json');
  writeFileSync(specPath, JSON.stringify({ cases }), 'utf8');
  const pyFile = path.join(root, 'check.py');
  writeFileSync(pyFile, PY_CHECK, 'utf8');

  const pyOut = execFileSync('py', ['-3.12', pyFile, specPath], { encoding: 'utf8' }).trim();
  console.log(pyOut);
} finally {
  rmSync(root, { recursive: true, force: true });
}
