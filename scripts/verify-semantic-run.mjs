// Independent verification script for semantic masks (run with: node scripts/verify-semantic-run.mjs).
// Builds a temporary fixture folder, writes masks and exports through electron/semantic.js, and checks every
// mask PNG with Python 3.12 PIL (mode "P", palette, byte-identical pixels), COCO RLE (with pycocotools if
// installed, otherwise independent Python Fortran-order RLE decode), and YOLO-seg contours.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { listImages } from '../electron/labelme.js';
import {
  encodeIndexedPng,
  exportSemantic,
  maskPath,
  writeMask,
  writeSemanticSchema,
} from '../electron/semantic.js';

const root = mkdtempSync(path.join(tmpdir(), 'verify-semantic-'));

const PY_CHECK = String.raw`
import json, os, sys
from PIL import Image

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

# 1. Verify every .mask.png and exported masks/*.png with PIL
for item in spec["masks"]:
    expected = bytes.fromhex(item["pixelsHex"])
    w, h = item["width"], item["height"]
    for label, p in [("source", item["sourceMask"]), ("exported", item["exportedMask"])]:
        with Image.open(p) as im:
            check(im.mode == "P", f"{label} {p}: expected PIL mode 'P', got {im.mode!r}")
            check(im.size == (w, h), f"{label} {p}: expected size {(w, h)}, got {im.size}")
            raw = im.tobytes()
            check(raw == expected, f"{label} {p}: decoded pixels differ from original Uint8Array")
            pal = im.getpalette()
            check(pal is not None and len(pal) == 768, f"{label} {p}: expected 768-byte palette")
            for cid, rgb in item["paletteChecks"].items():
                idx = int(cid)
                got = pal[idx*3 : idx*3+3]
                check(got == rgb, f"{label} {p}: palette[{idx}] expected {rgb}, got {got}")

# 2. Verify coco_rle.json
coco_path = spec["cocoPath"]
with open(coco_path, "rb") as f:
    coco_bytes = f.read()
check(all(b < 128 for b in coco_bytes), "coco_rle.json must be pure ASCII")
coco = json.loads(coco_bytes.decode("ascii"))
check(all(c["id"] != 255 and c["id"] != 0 for c in coco["categories"]), "0/255 must not be in COCO categories")
check(all(a["category_id"] != 255 and a["iscrowd"] == 1 for a in coco["annotations"]), "all COCO anns must have iscrowd=1 and no ignore 255")

try:
    from pycocotools import mask as coco_mask
    has_pycocotools = True
except ImportError:
    has_pycocotools = False

def decode_uncompressed_rle_fortran(counts, h, w):
    out = bytearray(h * w)
    pos = 0
    val = 0
    for c in counts:
        if val == 1:
            for k in range(pos, pos + c):
                x = k // h
                y = k % h
                out[y * w + x] = 1
        pos += c
        val ^= 1
    check(pos == h * w, f"RLE sum {pos} != {h * w}")
    return out

by_file = {im["id"]: im for im in coco["images"]}
expected_by_file = {item["rel"]: item for item in spec["masks"]}

for ann in coco["annotations"]:
    im_info = by_file[ann["image_id"]]
    item = expected_by_file[im_info["file_name"]]
    w, h = item["width"], item["height"]
    cid = ann["category_id"]
    src = bytes.fromhex(item["pixelsHex"])
    expected_bin = bytearray(1 if b == cid else 0 for b in src)
    seg = ann["segmentation"]
    check(seg["size"] == [h, w], f"RLE size mismatch for {im_info['file_name']} class {cid}")
    if has_pycocotools:
        rle_obj = coco_mask.frPyObjects(seg, h, w)
        dec = coco_mask.decode(rle_obj)
        decoded_bin = bytearray(int(dec[y, x]) for y in range(h) for x in range(w))
    else:
        decoded_bin = decode_uncompressed_rle_fortran(seg["counts"], h, w)
    check(decoded_bin == expected_bin, f"RLE decoded pixels differ for {im_info['file_name']} class {cid}")
    check(ann["area"] == sum(expected_bin), f"area mismatch for {im_info['file_name']} class {cid}")

# 3. Verify YOLO-seg labels and data.yaml
with open(spec["yoloYaml"], "r", encoding="utf-8") as f:
    yaml_text = f.read()
check("nc: 3" in yaml_text and '"ağaç"' in yaml_text, "data.yaml missing expected nc or UTF-8 class name")

for yspec in spec["yoloChecks"]:
    with open(yspec["file"], "r", encoding="utf-8") as f:
        lines = [ln.strip() for ln in f if ln.strip()]
    check(len(lines) == yspec["expectedLines"], f"{yspec['file']}: expected {yspec['expectedLines']} lines, got {len(lines)}")
    for ln in lines:
        parts = ln.split()
        cls_idx = int(parts[0])
        coords = [float(x) for x in parts[1:]]
        check(cls_idx in (0, 1, 2), f"bad yolo class index {cls_idx}")
        check(len(coords) >= 6 and len(coords) % 2 == 0, f"polygon needs >= 3 pairs, got {len(coords)}")
        check(all(0.0 <= v <= 1.0 for v in coords), f"coordinate out of [0, 1] in {yspec['file']}")

mode_note = "pycocotools" if has_pycocotools else "pycocotools not installed; verified via Python Fortran RLE decoder"
print(f"PY_VERIFY_OK checks={passed} rle_mode=({mode_note})")
`;

try {
  const folder = path.join(root, 'dataset');
  const outParent = path.join(root, 'export');
  mkdirSync(path.join(folder, 'sub'), { recursive: true });
  mkdirSync(outParent, { recursive: true });

  const classes = [
    { id: 1, name: 'yol', color: '#804080' },
    { id: 2, name: 'araba', color: '#00008e' },
    { id: 5, name: 'ağaç', color: '#228b22' },
  ];
  await writeSemanticSchema(folder, { schemaVersion: 1, classes });

  const streetFile = path.join(folder, 'street.png');
  const carFile = path.join(folder, 'sub', 'car.png');
  const emptyFile = path.join(folder, 'empty.png');
  const corruptFile = path.join(folder, 'corrupt.png');

  writeFileSync(streetFile, encodeIndexedPng(new Uint8Array(120 * 90), 120, 90));
  writeFileSync(carFile, encodeIndexedPng(new Uint8Array(80 * 60), 80, 60));
  writeFileSync(emptyFile, encodeIndexedPng(new Uint8Array(64 * 64), 64, 64));
  writeFileSync(corruptFile, encodeIndexedPng(new Uint8Array(32 * 32), 32, 32));

  // Mask 1: street.png (120x90) — class 1 with a 20x20 hole, class 2 solid box, ignore 255 top strip
  const m1 = new Uint8Array(120 * 90);
  for (let y = 20; y < 70; y++) m1.fill(1, y * 120 + 10, y * 120 + 70);
  for (let y = 35; y < 55; y++) m1.fill(0, y * 120 + 30, y * 120 + 50); // hole
  for (let y = 10; y < 50; y++) m1.fill(2, y * 120 + 80, y * 120 + 110);
  for (let y = 0; y < 5; y++) m1.fill(255, y * 120, y * 120 + 120);
  await writeMask(streetFile, { stamp: null, width: 120, height: 90, labels: m1 }, classes);

  // Mask 2: sub/car.png (80x60) — two disjoint boxes of class 5 (id=5) + ignore 255 bottom strip
  const m2 = new Uint8Array(80 * 60);
  for (let y = 5; y < 25; y++) m2.fill(5, y * 80 + 5, y * 80 + 25);
  for (let y = 30; y < 55; y++) m2.fill(5, y * 80 + 45, y * 80 + 70);
  m2.fill(255, 59 * 80, 60 * 80);
  await writeMask(carFile, { stamp: null, width: 80, height: 60, labels: m2 }, classes);

  // Mask 3: all-zero mask -> writes NO file
  await writeMask(emptyFile, { stamp: null, width: 64, height: 64, labels: new Uint8Array(64 * 64) }, classes);
  assert.equal(existsSync(maskPath(emptyFile)), false, 'all-zero mask must not create file');

  // Mask 4: corrupt mask file
  writeFileSync(maskPath(corruptFile), Buffer.from('broken mask bytes'));

  // Scanner check: only 4 real images (none of the *.mask.png files)
  const scanned = await listImages(folder);
  assert.equal(scanned.images.length, 4, `expected 4 scanned images, got ${scanned.images.length}`);

  const exported = await exportSemantic(folder, scanned.images, outParent);
  assert.equal(exported.masks, 2);
  assert.equal(exported.annotations, 3); // street: classes 1 & 2; sub/car: class 5
  assert.equal(exported.yoloFiles, 2);
  assert.equal(exported.skipped, 1);
  assert.equal(exported.warnings.holeDropped, 1);

  const paletteChecks = {
    '0': [0, 0, 0],
    '1': [0x80, 0x40, 0x80],
    '2': [0x00, 0x00, 0x8e],
    '5': [0x22, 0x8b, 0x22],
    '255': [0xc8, 0xc8, 0xc8],
  };

  const specPath = path.join(root, 'spec.json');
  writeFileSync(
    specPath,
    JSON.stringify({
      masks: [
        {
          rel: 'street.png',
          width: 120,
          height: 90,
          pixelsHex: Buffer.from(m1).toString('hex'),
          sourceMask: maskPath(streetFile),
          exportedMask: path.join(exported.outDir, 'masks', 'street.png.png'),
          paletteChecks,
        },
        {
          rel: 'sub/car.png',
          width: 80,
          height: 60,
          pixelsHex: Buffer.from(m2).toString('hex'),
          sourceMask: maskPath(carFile),
          exportedMask: path.join(exported.outDir, 'masks', 'sub__car.png.png'),
          paletteChecks,
        },
      ],
      cocoPath: path.join(exported.outDir, 'coco_rle.json'),
      yoloYaml: path.join(exported.outDir, 'yolo-seg', 'data.yaml'),
      yoloChecks: [
        { file: path.join(exported.outDir, 'yolo-seg', 'labels', 'street.txt'), expectedLines: 2 },
        { file: path.join(exported.outDir, 'yolo-seg', 'labels', 'sub__car.txt'), expectedLines: 2 },
      ],
    }),
    'utf8',
  );

  const out = execFileSync('py', ['-3.12', '-c', PY_CHECK, specPath], { encoding: 'utf8' });
  process.stdout.write(out);
  console.log(`NODE_VERIFY_OK masks=${exported.masks} annotations=${exported.annotations} skipped=${exported.skipped} holeDropped=${exported.warnings.holeDropped}`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
