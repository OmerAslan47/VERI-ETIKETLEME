// Helper for verify-readers.py: runs the app's converter on the dataset that script made. Usage: node verify-readers-run.mjs <dir>
//   ds/annotations/instances_train.json -> yolo_box (boxes), yolo_seg (polygon mode) and yolo_split (images under train/images/)
//   yolo_seg labels + ds/images, read back as a YOLO dataset -> coco_from_yolo/annotations.json
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const c = await import(new URL('../electron/convert.js', import.meta.url).href);
const dir = process.argv[2];
const ds = await c.readCoco(path.join(dir, 'ds', 'annotations', 'instances_train.json'));
const out = { cocoWarnings: ds.warnings };
for (const [name, polygons] of [['yolo_box', false], ['yolo_seg', true]]) {
  mkdirSync(path.join(dir, name));
  out[name] = await c.writeYolo(ds, path.join(dir, name), { polygons });
}
// The same images under train/images/…: the labels must land in train/labels/…, where Ultralytics looks.
const split = { ...ds, images: ds.images.map((im) => ({ ...im, file: `train/images/${im.file}` })) };
mkdirSync(path.join(dir, 'yolo_split'));
out.yolo_split = await c.writeYolo(split, path.join(dir, 'yolo_split'), { polygons: false });
const yds = path.join(dir, 'yolo_ds');
cpSync(path.join(dir, 'ds', 'images'), path.join(yds, 'images'), { recursive: true });
cpSync(path.join(dir, 'yolo_seg', 'labels'), path.join(yds, 'labels'), { recursive: true });
cpSync(path.join(dir, 'yolo_seg', 'data.yaml'), path.join(yds, 'data.yaml'));
const back = await c.readYolo(yds);
mkdirSync(path.join(dir, 'coco_from_yolo'));
out.coco_from_yolo = await c.writeCoco(back, path.join(dir, 'coco_from_yolo'), { polygons: true });
out.yoloWarnings = back.warnings;
writeFileSync(path.join(dir, 'node-out.json'), JSON.stringify(out));
