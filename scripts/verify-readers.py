"""Checks the converter's output with the real readers, outside `npm test`.

1. pycocotools opens our annotations.json (made from a YOLO folder) and COCOeval scores it against itself: AP must be 1.0.
2. Ultralytics' own convert_coco and our converter turn the same COCO file into YOLO labels: line by line the same.
3. Ultralytics' dataset loader reads our YOLO output (boxes, polygons, split train/images + train/labels) without warnings.
The dataset has Turkish file and class names, so a code-page problem (pycocotools reads in cp1254 on Turkish Windows) shows.

Setup (once, in a throwaway venv; on Windows put it in a short folder such as C:\\venvs\\vr, because torch has paths that
pass the 260-character limit):
    python -m venv C:\\venvs\\vr
    C:\\venvs\\vr\\Scripts\\python -m pip install -r scripts/requirements-verify.txt
Run from the project folder (Node must be on PATH; seed is optional; --keep leaves the work folder for a look):
    C:\\venvs\\vr\\Scripts\\python scripts/verify-readers.py [seed] [--keep]
Exit code 0 when every check passed. Ultralytics keeps its settings and a downloaded font (about 22 MB) in the work folder.
"""
import atexit, contextlib, io, json, logging, os, random, shutil, subprocess, sys, tempfile

import numpy as np
from PIL import Image

sys.stdout.reconfigure(encoding='utf-8')
args = [a for a in sys.argv[1:] if not a.startswith('--')]
keep = '--keep' in sys.argv
random.seed(int(args[0]) if args else 5)
tmp = tempfile.mkdtemp(prefix='verify-readers-')
if keep:
    print('work folder:', tmp, file=sys.stderr)
else:  # removed on every exit, including a failed check or an exception
    atexit.register(shutil.rmtree, tmp, ignore_errors=True)
os.environ.setdefault('YOLO_CONFIG_DIR', os.path.join(tmp, 'ultralytics-config'))  # before Ultralytics is imported
here = os.path.dirname(os.path.abspath(__file__))
report, fails = {}, []


def check(ok, msg):
    if not ok:
        fails.append(msg)


# ---------- a COCO dataset with real images: contiguous ids 1..5, tricky names, Turkish file names, sub folders,
# boxes, single polygons, box-only objects, crowd regions and background images.
NAMES = ['person', 'traffic light', 'say "hi"', 'çanta: büyük', "it's"]
images, anns, aid = [], [], 0
for i in range(36):
    W, H = random.choice([(64, 48), (320, 240), (200, 300), (640, 480), (37, 91)])
    fname = f"{'eğitim' if i % 2 else 'val'}/görüntü {i:02d}.png"
    os.makedirs(os.path.dirname(os.path.join(tmp, 'ds', 'images', fname)), exist_ok=True)
    Image.fromarray(np.full((H, W, 3), (i * 7) % 255, np.uint8)).save(os.path.join(tmp, 'ds', 'images', fname))
    images.append({'id': i + 1, 'file_name': fname, 'width': W, 'height': H})
    for _ in range(0 if i % 9 == 4 else random.randint(1, 5)):  # every 9th image is a background image
        aid += 1
        w, h = random.uniform(2, W * 0.6), random.uniform(2, H * 0.6)
        x, y = random.uniform(0, W - w), random.uniform(0, H - h)
        kind = random.choice(['poly', 'poly', 'box', 'crowd'])
        seg = [[x, y, x + w, y, x + w, y + h * 0.7, x + w * 0.3, y + h]] if kind == 'poly' else []
        if kind == 'crowd':
            seg = {'counts': [0, 4, 6], 'size': [H, W]}
        anns.append({'id': aid, 'image_id': i + 1, 'category_id': random.randint(1, 5), 'bbox': [x, y, w, h], 'area': w * h,
                     'iscrowd': 1 if kind == 'crowd' else 0, 'segmentation': seg})
os.makedirs(os.path.join(tmp, 'ds', 'annotations'))
with open(os.path.join(tmp, 'ds', 'annotations', 'instances_train.json'), 'w', encoding='utf-8') as f:
    json.dump({'images': images, 'annotations': anns, 'categories': [{'id': k + 1, 'name': n} for k, n in enumerate(NAMES)]},
              f, ensure_ascii=False)
report['input'] = {'images': len(images), 'annotations': len(anns), 'crowd': sum(a['iscrowd'] for a in anns)}
objects_in = len(anns) - report['input']['crowd']  # every output must hold these: the converter drops only crowd regions

r = subprocess.run(['node', os.path.join(here, 'verify-readers-run.mjs'), tmp], capture_output=True, text=True, encoding='utf-8')
if r.returncode:
    print('the converter failed:', r.stderr[-1500:])
    sys.exit(1)
with open(os.path.join(tmp, 'node-out.json'), encoding='utf-8') as f:
    report['converter'] = json.load(f)


def rows(file):
    with open(file, encoding='utf-8') as f:
        return [list(map(float, line.split())) for line in f.read().splitlines()]


def as_box(row):  # a polygon row as its bounding box, the way Ultralytics derives boxes from segments
    xs, ys = row[1::2], row[2::2]
    return [row[0], (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2, max(xs) - min(xs), max(ys) - min(ys)]


# ---------- 1) pycocotools reads our annotations.json and COCOeval scores it against itself
from pycocotools.coco import COCO
from pycocotools.cocoeval import COCOeval

with contextlib.redirect_stdout(io.StringIO()):
    gt = COCO(os.path.join(tmp, 'coco_from_yolo', 'annotations.json'))
cats = [c['name'] for c in gt.loadCats(sorted(gt.getCatIds()))]
check(cats == NAMES, f'pycocotools read the categories {cats} in id order')  # a swapped id fails too
check(sorted(im['file_name'] for im in gt.loadImgs(gt.getImgIds())) == sorted(im['file_name'] for im in images),
      'pycocotools read other file names')
masks = [gt.annToMask(a).sum() for a in gt.loadAnns(gt.getAnnIds()) if a['segmentation']]
check(all(m > 0 for m in masks), 'a polygon gave an empty mask')
dets = [{'image_id': a['image_id'], 'category_id': a['category_id'], 'bbox': a['bbox'], 'segmentation': a['segmentation'], 'score': 1.0}
        for a in gt.loadAnns(gt.getAnnIds())]
check(len(dets) == objects_in, f'pycocotools read {len(dets)} annotations, the input has {objects_in} without crowd regions')
aps = {}
for iou in ['bbox', 'segm']:
    with contextlib.redirect_stdout(io.StringIO()):
        ev = COCOeval(gt, gt.loadRes([d for d in dets if iou == 'bbox' or d['segmentation']]), iou)
        ev.evaluate(), ev.accumulate(), ev.summarize()
    aps[iou] = round(float(ev.stats[0]), 4)
report['pycocotools'] = {'annotations': len(dets), 'polygon masks': len(masks), 'AP (gt vs itself)': aps}
check(aps['bbox'] == 1.0 and aps['segm'] == 1.0, f'COCOeval AP {aps}')

# ---------- 2) Ultralytics' own COCO -> YOLO converter on the same file, compared line by line with ours
from ultralytics.data.converter import convert_coco

for seg in [False, True]:
    save = os.path.join(tmp, f'ultra_{int(seg)}')
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        convert_coco(labels_dir=os.path.join(tmp, 'ds', 'annotations'), save_dir=save, use_segments=seg, cls91to80=False)
    compared = diff = 0
    for im in images:
        rel = os.path.splitext(im['file_name'])[0] + '.txt'
        ours = rows(os.path.join(tmp, 'yolo_seg' if seg else 'yolo_box', 'labels', rel))
        theirs_file = os.path.join(save, 'labels', 'train', rel)
        theirs = rows(theirs_file) if os.path.exists(theirs_file) else []
        if len(ours) != len(theirs):
            diff += 1
            check(False, f'{rel}: ours {len(ours)} lines, Ultralytics {len(theirs)}')
            continue
        for a, b in zip(ours, theirs):
            compared += 1
            if seg and len(b) == 5 and len(a) == 9:  # an older Ultralytics writes box-only objects as box lines
                a = as_box(a)
            if len(a) != len(b) or int(a[0]) != int(b[0]) or any(abs(p - q) > 2e-6 + 1e-5 * abs(q) for p, q in zip(a[1:], b[1:])):
                diff += 1
                check(False, f'{rel}: ours {a[:5]} vs Ultralytics {b[:5]}')
    report[f'ultralytics convert_coco (use_segments={seg})'] = {'lines compared': compared, 'differences': diff}

# ---------- 3) Ultralytics' dataset loader reads our YOLO output
from ultralytics.cfg import get_cfg
from ultralytics.data.dataset import YOLODataset
from ultralytics.data.utils import check_det_dataset
from ultralytics.utils import LOGGER

seen_logs = []


class Grab(logging.Handler):
    def emit(self, rec):
        seen_logs.append((rec.levelno, rec.getMessage()))


LOGGER.addHandler(Grab())
for mode, task in [('yolo_box', 'detect'), ('yolo_seg', 'segment'), ('yolo_split', 'detect')]:
    root = os.path.join(tmp, f'ul_{mode}')
    if mode == 'yolo_split':  # split layout: images in train/images, our labels in train/labels
        shutil.copytree(os.path.join(tmp, 'ds', 'images'), os.path.join(root, 'train', 'images'))
        shutil.copytree(os.path.join(tmp, mode, 'train', 'labels'), os.path.join(root, 'train', 'labels'))
        train, label_root = 'train/images', os.path.join(tmp, mode, 'train', 'labels')
    else:
        shutil.copytree(os.path.join(tmp, 'ds', 'images'), os.path.join(root, 'images', 'train'))
        shutil.copytree(os.path.join(tmp, mode, 'labels'), os.path.join(root, 'labels', 'train'))
        train, label_root = 'images/train', os.path.join(tmp, mode, 'labels')
    with open(os.path.join(tmp, mode, 'data.yaml'), encoding='utf-8') as f:
        names_yaml = f.read()
    with open(os.path.join(root, 'data.yaml'), 'w', encoding='utf-8') as f:
        f.write(f'path: {root}\ntrain: {train}\nval: {train}\n' + names_yaml)
    seen_logs.clear()
    data = check_det_dataset(os.path.join(root, 'data.yaml'))
    check([data['names'][k] for k in range(len(NAMES))] == NAMES, f'{mode}: Ultralytics read the names {data["names"]}')
    loaded = YOLODataset(img_path=data['train'], imgsz=640, cache=False, augment=False, hyp=get_cfg(), prefix='', rect=False,
                         batch_size=1, stride=32, pad=0.0, single_cls=False, data=data, task=task)
    labels = {os.path.relpath(lb['im_file'], data['train']).replace(os.sep, '/'): lb for lb in loaded.labels}
    objects = sum(len(lb['cls']) for lb in labels.values())
    segments = sum(len(lb['segments']) for lb in labels.values())
    # a warning or error by its level, or a line that reports a skipped or corrupt file whatever its level
    problems = [m for level, m in seen_logs
                if level >= logging.WARNING or 'WARNING' in m or 'corrupt' in m.lower() or 'ignoring' in m.lower()]
    report[f'ultralytics loader ({task}, {mode})'] = {'images': len(labels), 'objects': objects, 'segments': segments, 'warnings': problems[:3]}
    check(len(labels) == len(images), f'{mode}: Ultralytics loaded {len(labels)} of {len(images)} images')
    check(objects == objects_in, f'{mode}: Ultralytics loaded {objects} objects, the input has {objects_in} without crowd regions')
    check(not problems, f'{mode}: Ultralytics warnings {problems[:2]}')
    if task == 'segment':
        check(segments == objects, f'{mode}: Ultralytics kept {segments} segments for {objects} objects')
    for rel, lb in labels.items():  # boxes as Ultralytics holds them (normalized xywh) against our label files
        ours = rows(os.path.join(label_root, os.path.splitext(rel)[0] + '.txt'))
        check(len(ours) == len(lb['cls']), f'{mode} {rel}: object count')
        for row, cls, box in zip(ours, lb['cls'].ravel(), lb['bboxes']):
            row = as_box(row) if len(row) > 5 else row
            check(int(cls) == int(row[0]) and np.allclose(box, row[1:], atol=1e-5), f'{mode} {rel}: {row} vs {box.tolist()} class {cls}')

print(json.dumps({'report': report, 'failures': fails[:20], 'failureCount': len(fails), 'workFolder': tmp if keep else None},
                 ensure_ascii=False, indent=1))
sys.exit(1 if fails else 0)
