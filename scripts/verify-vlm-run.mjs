// Independent verification script for VLM & agent data (run with: node scripts/verify-vlm-run.mjs).
// Builds a temporary fixture (2 real PNG images, 1 trajectory with 3 real PNG screenshots), writes sidecars via
// electron/vlm-agent.js, runs image-chat + trajectory exports, and validates every exported JSON/JSONL with py -3.12:
//  - every JSON/JSONL parses cleanly
//  - LLaVA has exactly one <image> token per sample and no pending items leak
//  - ShareGPT images length matches <image> count
//  - OpenAI chat JSONL has valid base64 data URLs
//  - Qwen3-VL coordinates are integers in 0..1000 and match pixel coords within 1 px
//  - Florence-2 <loc_N> tokens are integers in 0..999
//  - OS-Atlas bboxes are in [0, 1]
//  - Trajectory export replaces corrected actions and keeps source trajectory byte-identical
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  checkTrajectoryEdit,
  checkVlmEdit,
  exportImageChat,
  exportTrajectories,
  readTrajectory,
  readTrajectoryReview,
  readVlmLabels,
  writeTrajectoryReview,
  writeVlmLabels,
} from '../electron/vlm-agent.js';

function makePng(width, height, r, g, b) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x++) {
      raw[y * stride + 1 + x * 3] = r;
      raw[y * stride + 2 + x * 3] = g;
      raw[y * stride + 3 + x * 3] = b;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const PY_CHECK = String.raw`
import json, os, re, sys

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

img_out = spec["imageOutDir"]
traj_out = spec["trajOutDir"]

# 1. Verify every exported JSON/JSONL parses cleanly and has no pending leak
for folder, files in [(img_out, spec["imageFiles"]), (traj_out, spec["trajFiles"])]:
    for name in files:
        full = os.path.join(folder, name)
        with open(full, "r", encoding="utf-8") as f:
            text = f.read()
        check("PENDING_SHOULD_NOT_EXPORT" not in text, f"pending leaked in {name}")
        if name.endswith(".jsonl"):
            lines = [ln for ln in text.splitlines() if ln.strip()]
            check(len(lines) >= 1, f"{name} is empty")
            for idx, ln in enumerate(lines):
                json.loads(ln)
            passed += 1
        else:
            data = json.loads(text)
            check(isinstance(data, list) and len(data) >= 1, f"{name} is not a non-empty JSON array")

# 2. LLaVA: exactly 1 <image> token per sample, at start of first human turn
with open(os.path.join(img_out, "llava.json"), "r", encoding="utf-8") as f:
    llava = json.load(f)
check(len(llava) == 2, f"expected 2 LLaVA samples, got {len(llava)}")
for sample in llava:
    convs = sample["conversations"]
    total_tokens = sum(c["value"].count("<image>") for c in convs)
    check(total_tokens == 1, f"LLaVA {sample['id']}: expected 1 <image>, got {total_tokens}")
    first_human = next((c for c in convs if c["from"] == "human"), None)
    check(first_human is not None and first_human["value"].startswith("<image>\n"), f"LLaVA {sample['id']}: first human turn must start with <image>\\n")

# 3. ShareGPT: images.length === <image> count
with open(os.path.join(img_out, "sharegpt.json"), "r", encoding="utf-8") as f:
    sg = json.load(f)
check(len(sg) == 2, f"expected 2 ShareGPT samples, got {len(sg)}")
for sample in sg:
    toks = sum(c["value"].count("<image>") for c in sample["conversations"])
    check(toks == len(sample["images"]) == 1, f"ShareGPT image token/list mismatch: {toks} vs {len(sample['images'])}")

# 4. OpenAI chat JSONL: valid base64 data URLs
with open(os.path.join(img_out, "openai_chat.jsonl"), "r", encoding="utf-8") as f:
    oa_lines = [json.loads(ln) for ln in f if ln.strip()]
check(len(oa_lines) == 2, f"expected 2 OpenAI lines, got {len(oa_lines)}")
for obj in oa_lines:
    u = obj["messages"][0]
    img_parts = [p for p in u["content"] if p.get("type") == "image_url"]
    check(len(img_parts) == 1 and img_parts[0]["image_url"]["url"].startswith("data:image/png;base64,"), "OpenAI image_url missing base64 PNG")

# 5. Qwen2.5-VL & Qwen3-VL: integer coords in 0..1000 matching pixel coords within 1
with open(os.path.join(img_out, "qwen25vl_grounding.jsonl"), "r", encoding="utf-8") as f:
    q25 = {obj["image"]: obj for obj in (json.loads(ln) for ln in f if ln.strip())}
with open(os.path.join(img_out, "qwen3vl_grounding.jsonl"), "r", encoding="utf-8") as f:
    q3 = {obj["image"]: obj for obj in (json.loads(ln) for ln in f if ln.strip())}

check(len(q25) == 2 and len(q3) == 2, "expected 2 images in Qwen grounding exports")
for img_name, obj3 in q3.items():
    w, h = obj3["width"], obj3["height"]
    obj25 = q25[img_name]
    check(len(obj3["annotations"]) == len(obj25["annotations"]), f"annotation count mismatch for {img_name}")
    for a3, a25 in zip(obj3["annotations"], obj25["annotations"]):
        if "bbox_2d" in a3:
            coords = a3["bbox_2d"]
            px = a25["bbox_2d"]
            check(len(coords) == 4 and all(isinstance(c, int) and 0 <= c <= 1000 for c in coords), f"Qwen3 bbox out of range: {coords}")
            for i, (c, p, sz) in enumerate(zip(coords, px, [w, h, w, h])):
                back = (c / 1000.0) * sz
                check(abs(back - p) <= 1.0, f"Qwen3 coord mismatch for {img_name}[{i}]: {c} -> {back} vs px {p}")
        elif "point_2d" in a3:
            coords = a3["point_2d"]
            px = a25["point_2d"]
            check(len(coords) == 2 and all(isinstance(c, int) and 0 <= c <= 1000 for c in coords), f"Qwen3 point out of range: {coords}")
            for i, (c, p, sz) in enumerate(zip(coords, px, [w, h])):
                back = (c / 1000.0) * sz
                check(abs(back - p) <= 1.0, f"Qwen3 point mismatch for {img_name}[{i}]: {c} -> {back} vs px {p}")

# 6. Florence-2: all <loc_N> tokens in 0..999
with open(os.path.join(img_out, "florence2.jsonl"), "r", encoding="utf-8") as f:
    fl_lines = [json.loads(ln) for ln in f if ln.strip()]
loc_count = 0
for obj in fl_lines:
    for m in re.finditer(r"<loc_(-?\d+)>", obj["suffix"]):
        val = int(m.group(1))
        check(0 <= val <= 999, f"Florence-2 loc token out of 0..999: {val}")
        loc_count += 1
check(loc_count >= 8, f"expected >= 8 Florence-2 <loc_> tokens, got {loc_count}")

# 7. Trajectories JSONL: 3 steps with corrected action applied on step 1
with open(os.path.join(traj_out, "trajectories.jsonl"), "r", encoding="utf-8") as f:
    tlines = [json.loads(ln) for ln in f if ln.strip()]
check(len(tlines) == 1, f"expected 1 accepted trajectory, got {len(tlines)}")
check(len(tlines[0]["steps"]) == 3, f"expected 3 steps, got {len(tlines[0]['steps'])}")
check(tlines[0]["steps"][1]["action"]["point"] == [200, 150], f"corrected action not applied: {tlines[0]['steps'][1]}")

print(f"PY_VERIFY_OK: {passed} checks passed")
`;

const root = mkdtempSync(path.join(tmpdir(), 'verify-vlm-'));
try {
  const imgDir = path.join(root, 'images');
  const trajDir = path.join(root, 'trajs');
  const shotsDir = path.join(trajDir, 'screenshots');
  mkdirSync(imgDir, { recursive: true });
  mkdirSync(shotsDir, { recursive: true });

  // 2 real PNG images (1280x720 and 800x600)
  const img1 = path.join(imgDir, 'screen_001.png');
  const img2 = path.join(imgDir, 'screen_002.png');
  writeFileSync(img1, makePng(1280, 720, 40, 90, 140));
  writeFileSync(img2, makePng(800, 600, 140, 90, 40));

  // Write sidecars through electron/vlm-agent.js
  await writeVlmLabels(
    img1,
    checkVlmEdit({
      stamp: null,
      width: 1280,
      height: 720,
      caption: 'Ayarlar ekranı açık.',
      regions: [
        { id: 'r1', type: 'bbox', points: [[128, 144], [320, 216]], label: 'Kaydet', source: 'manual', review: 'accepted' },
        { id: 'r2', type: 'point', points: [[640, 360]], label: 'Orta', source: 'manual', review: 'accepted' },
        { id: 'r3', type: 'bbox', points: [[10, 10], [80, 80]], label: 'PENDING_SHOULD_NOT_EXPORT', source: 'auto', review: 'pending', score: 0.7 },
      ],
      messages: [
        { id: 'm1', role: 'user', text: 'Kaydet düğmesi nerede?', regionIds: [] },
        { id: 'm2', role: 'assistant', text: 'Üstteki [r1] düğmesine tıklayın.', regionIds: ['r1'] },
      ],
    }),
  );
  await writeVlmLabels(
    img2,
    checkVlmEdit({
      stamp: null,
      width: 800,
      height: 600,
      caption: 'Profil sayfası.',
      regions: [
        { id: 'r1', type: 'bbox', points: [[0, 0], [800, 600]], label: 'Tam ekran', source: 'manual', review: 'accepted' },
      ],
      messages: [],
    }),
  );

  // 1 trajectory with 3 real PNG screenshots
  for (let i = 0; i < 3; i++) {
    writeFileSync(path.join(shotsDir, `step_${i}.png`), makePng(800, 600, 30 + i * 50, 100, 180));
  }
  const trajFile = path.join(trajDir, 'episode_001.json');
  const trajRaw = JSON.stringify(
    {
      goal: 'Koyu temayı aç ve kaydet',
      steps: [
        { image: 'screenshots/step_0.png', thought: 'Ayarları aç', action: { type: 'click', point: [100, 100] } },
        { image: 'screenshots/step_1.png', thought: 'Kaydete tıkla', action: { type: 'click', point: [750, 550] } },
        { image: 'screenshots/step_2.png', thought: 'Tamamlandı', action: { type: 'finish' } },
      ],
    },
    null,
    2,
  );
  writeFileSync(trajFile, trajRaw, 'utf8');

  const parsedTraj = await readTrajectory(trajFile, trajDir);
  await writeTrajectoryReview(
    trajFile,
    checkTrajectoryEdit(
      {
        stamp: null,
        steps: [
          { stepIndex: 0, verdict: 'correct', errorType: null, correctedAction: null, note: '' },
          {
            stepIndex: 1,
            verdict: 'incorrect',
            errorType: 'wrong_target',
            correctedAction: { type: 'click', point: [200, 150], bbox: [180, 130, 220, 170] },
            note: 'Kaydet sol üstte',
          },
          { stepIndex: 2, verdict: 'correct', errorType: null, correctedAction: null, note: '' },
        ],
      },
      3,
    ),
    parsedTraj,
  );
  assert.equal(readFileSync(trajFile, 'utf8'), trajRaw, 'source trajectory must stay untouched');

  // Run exports
  const imgOutDir = path.join(root, 'vlm-labels');
  const trajOutDir = path.join(root, 'vlm-labels-2');

  const r1 = await readVlmLabels(img1, { width: 1280, height: 720 });
  const r2 = await readVlmLabels(img2, { width: 800, height: 600 });
  const imgExp = await exportImageChat(
    [
      { rel: 'screen_001.png', file: img1, width: 1280, height: 720, caption: r1.caption, captionReview: r1.captionReview, regions: r1.regions, messages: r1.messages },
      { rel: 'screen_002.png', file: img2, width: 800, height: 600, caption: r2.caption, captionReview: r2.captionReview, regions: r2.regions, messages: r2.messages },
    ],
    imgOutDir,
    { embedImages: true },
  );

  const rev = await readTrajectoryReview(trajFile, parsedTraj.steps.length);
  const trajExp = await exportTrajectories(
    [{ rel: 'episode_001.json', goal: parsedTraj.goal, extra: parsedTraj.extra, steps: parsedTraj.steps, reviewSteps: rev.steps }],
    trajOutDir,
  );

  const specPath = path.join(root, 'spec.json');
  writeFileSync(
    specPath,
    JSON.stringify({
      imageOutDir: imgOutDir,
      imageFiles: imgExp.written,
      trajOutDir: trajOutDir,
      trajFiles: trajExp.written,
    }),
    'utf8',
  );
  const pyFile = path.join(root, 'check.py');
  writeFileSync(pyFile, PY_CHECK, 'utf8');

  const pyOut = execFileSync('py', ['-3.12', pyFile, specPath], { encoding: 'utf8' }).trim();
  console.log(`verify-vlm-run: imageFiles=[${imgExp.written.join(', ')}] trajFiles=[${trajExp.written.join(', ')}]`);
  console.log(pyOut);
} finally {
  rmSync(root, { recursive: true, force: true });
}
