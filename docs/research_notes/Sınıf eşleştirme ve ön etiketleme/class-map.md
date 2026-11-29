# Research Notes: `data-prep/class-map` (Class Mapping)

Date: 2026-11-29  
Scope: Research only for planned slot `data-prep/class-map` in VERI-ETIKETLEME (Electron 45 + Node + React 19, Windows 11).  
Source numbering `[1]`–`[30]` is shared across both note files and `docs/reports/Sınıf eşleştirme ve ön etiketleme.md`. Every URL below was fetched and read directly in this session and is marked `(checked)`.

---

## 1. How Current Tools Do Class Mapping

### 1.1 Datumaro (`remap_labels`, project merge) — MIT, PyPI v1.13.14 (2026-11-26) `[1]`
- **Operations:** `RemapLabels` in `src/datumaro/plugins/transforms.py` supports rename (`old:new`), merge (multiple `old` names mapped to the same target name; `dst_label_cat.find(dst_label)` deduplicates them), delete (`old:` or empty target string, which drops all associated annotations), and keep (`old:old`). Reordering IDs is indirect: output IDs follow first-appearance order in source categories as new targets are added (`dst_label_cat.add(...)`). Default for unmapped classes: `default='keep'` (default) or `default='delete'` (also governs unlabeled annotations). `[1]`
- **Mapping format:** Python `dict[str, str]` or `list[tuple[str, str]]`, or repeated CLI flags `-l old:new --default keep|delete`. No dedicated standalone mapping file schema is enforced by `RemapLabels`. `[1]`
- **Name matching rules:** Exact, case-sensitive string lookup (`label_mapping.get(src_label.name, NOTSET)`). No automatic trimming or case folding. `[1]`
- **User report:** No structured report object returned; emits per-class mappings only when Python debug logging is enabled (`log.debug("#%s '%s' -> #%s '%s'")` or `<deleted>`). `[1]`

### 1.2 FiftyOne (`map_labels`, `merge_samples`) — Apache-2.0, PyPI v1.22.1 (2026-09-29) `[2]`
- **Operations:** `MapLabels(field, map)` in `fiftyone/core/stages.py` is a non-destructive `ViewStage` compiled to a MongoDB aggregation expression (`F().map_values(self._map)` on `<labels_field>.label`). It supports rename and merge (multiple keys mapped to one string). Dropping classes is done with separate view stages (`filter_labels`), not inside `MapLabels`. Unmapped labels are kept unchanged by `map_values`. Dataset merging uses `Dataset.merge_samples(samples, key_field=None, key_fcn=None, skip_existing=False, insert_new=True, overwrite=True, ...)` in `fiftyone/core/dataset.py`, joining by filepath or custom key (requires unique indexes on `key_field`). `[2]`
- **Mapping format:** In-memory Python `dict[str, str]` passed to `dataset.map_labels(field, mapping)`. `[2]`
- **Name matching rules:** Exact dictionary key match on the string `.label` attribute. `[2]`
- **User report:** None from `map_labels` itself; users inspect counts via `dataset.count_values(...)` or the FiftyOne App. `[2]`

### 1.3 Roboflow (`Modify Classes` + `Filter Null`) — Commercial SaaS `[3]`
- **Operations:** Version-level, non-destructive preprocessing step ("Your project's annotations do not change"). Supports rename (type new name in `Override`), merge (map multiple classes to the same override name, e.g., `Corolla` and `Camry` -> `Toyota`, or `helmet` and `Helmet` -> `helmet`), and drop/omit (uncheck `Include`). Does not directly delete empty images inside `Modify Classes`; instead, images left with zero objects become null images and are handled by the separate `Filter Null` step. Default for untouched classes: keep (`Include` checked). `[3]`
- **Mapping format:** UI table (`Include` checkbox + `Override` text field), with regex bulk controls shown for >3 classes in the version builder. Stored inside Roboflow version config, not as a portable local file. `[3]`
- **Name matching rules:** Explicit per-class row selection in UI, plus optional regex matching for bulk overrides. `[3]`
- **User report:** Paired with `Dataset Health Check` showing per-class annotation counts before version generation. `[3]`

### 1.4 CVAT (Automatic Annotation Label Mapping & Task Labels) — MIT, v2.84.0 (2026-11-24) `[5][6][25]`
- **Operations:** During Automatic Annotation, CVAT matches model output labels (declared in serverless `function.yaml` `metadata.annotations.spec` JSON array of `{id, name, type}`) to the task's label list in a UI dialog `[5][6]`. In active tasks/projects, directly reordering class IDs is not supported: per CVAT maintainer `azhavoro` in `#9436` (2025-05-18), users must export annotations, edit the label definitions externally, and re-import `[25]`.
- **Mapping format:** Interactive UI dropdown/column mapping during auto-annotation `[5]`; serverless model labels live in YAML/JSON `spec` `[6]`.
- **Name matching rules:** Exact label name matching between model `spec` names and task labels, overridden manually in the auto-annotation dialog `[5][6]`.
- **User report:** Progress bar and cancel button during auto-annotation `[5]`; no dedicated class-remap diff report.

### 1.5 Label Studio (Export Category Ordering) — Apache-2.0 `[24]`
- **Operations:** Label definitions live in the project XML labeling config. On COCO and YOLO export, Label Studio historically assigned integer IDs alphabetically rather than in config order (`#4129`, 2023-05-02); users must add an explicit `category` attribute in the XML config to control export IDs, and even then commenters in `#4129` observed `classes.txt` order diverging from expected order `[24]`. Label Studio does not provide a standalone offline class-remapping tool for local YOLO/COCO files.
- **Mapping format:** Project XML `<Label value="..." category="..."/>` `[24]`.
- **Name matching rules:** Exact label string values in project config `[24]`.
- **User report:** Exported files (`classes.txt` / COCO JSON) only; no remap summary `[24]`.

### 1.6 Ultralytics / YOLO Ecosystem (`data.yaml`, `convert_coco`, `classes`) — AGPL-3.0, PyPI v8.4.220 (2026-11-26) `[8][26]`
- **Operations:** YOLO `.txt` labels store only 0-based integer class indices whose meaning is defined strictly by `data.yaml` `names`. Ultralytics training/inference supports filtering by `classes: list[int]` (also present in `auto_annotate` `[8]`), but does not ship a general GUI/CLI dataset class remapper or merger—merging custom classes with COCO's 80 classes is a recurring manual-scripting topic (`#3066`, 2023-06-07, 40 comments) `[26]`.
- **Mapping format:** `data.yaml` (`names: {0: ..., 1: ...}` or list) + ad-hoc user Python scripts rewriting the first column of `.txt` files `[26]`.
- **Name matching rules:** Integer index lookup against `data.yaml` `names`.
- **User report:** Training loader cache/summary only; no mapping diff report.

### 1.7 Roboflow `supervision` (`DetectionDataset.merge`, `from_yolo`) — MIT, PyPI v0.32.3 (2026-11-26) `[9][23]`
- **Operations:** `DetectionDataset.merge(dataset_list)` combines multiple datasets: `merge_class_lists` collects unique class names across all input datasets and returns `sorted(list(unique_classes))` (alphabetical re-indexing!), then `build_class_index_mapping` maps each dataset's integer `class_id` into the merged sorted list `[9]`. Duplicate `image_paths` across datasets raise `ValueError` `[9]`. No built-in high-level rename/drop/custom-order method on `DetectionDataset` (users mutate `Detections.class_id` arrays manually).
- **Mapping format:** In-memory `list[str]` class lists and `dict[int, int]` index maps `[9]`.
- **Name matching rules:** Exact case-sensitive equality (`class_name not in target_classes` raises `ValueError`; `target_classes.index(class_name)`) `[9]`.
- **User report:** None; silent re-indexing on `merge` `[9]` and historically silent wrong-class remapping when `data.yaml` had non-contiguous keys (`#2980`, 2026-11-13) `[23]`.

### 1.8 X-AnyLabeling (`classes.txt`, Model YAML) — GPL-3.0, v4.3.4 (2026-11-26) `[10]`
- **Operations:** Desktop annotator where each ONNX model config YAML (e.g. `anylabeling/configs/auto_labeling/yolov8n.yaml`) lists an ordered `classes:` array mapping model output index `0..N-1` to string names `[10]`. No dedicated standalone cross-dataset class remapper with dry-run report.
- **Mapping format:** YAML `classes:` list for models `[10]` and line-based `classes.txt` for YOLO import/export.
- **Name matching rules:** Positional index (`0..N-1`) for model output and YOLO export `[10]`.
- **User report:** None for class remapping; GPL-3.0 license bars embedding its code in VERI-ETIKETLEME `[10]`.

### 1.9 2024–2026 Open Tool: Lightly `labelformat` — MIT, PyPI v0.1.18 (2026-11-26) `[11]`
- **Operations:** Actively maintained Python format converter (`COCO`, `YOLO`, `VOC`, etc., used under LightlyStudio) built around an explicit immutable `Category(id: int, name: str)` model in `src/labelformat/model/category.py` `[11]`. Focuses on lossless schema conversion rather than interactive class remapping/merging; users remap categories programmatically in Python over the intermediate model `[11]`.
- **Mapping format:** Python `Category(id, name)` objects `[11]`.
- **Name matching rules:** Exact `id` / `name` fields `[11]`.
- **User report:** Conversion output only `[11]`.

---

## 2. Real User Problems (7 Items, Cap: 12)

1. **Class ID shifts when merging datasets (`#3066`, Ultralytics, 2023-06-07, 40 comments) `[26]` & `supervision` `[9]`:** YOLO `.txt` files store raw integers with no class names. Merging a custom dataset (`0: helmet`) with COCO (`0: person`) without unified ID remapping corrupts training labels or forces brittle ad-hoc scripts.
2. **Alphabetical re-indexing on export or merge (`#4129`, Label Studio, 2023-05-02, closed) `[24]` & `supervision` `merge_class_lists` `[9]`:** Label Studio's COCO export sorted `Text, Title, List, Table, Figure` alphabetically into `0: Figure, 1: List, ...`, breaking downstream fixed-ID models; `supervision`'s `merge_class_lists` unconditionally returns `sorted(list(unique_classes))`, shifting existing IDs whenever a new class name is added.
3. **Non-contiguous IDs / `data.yaml` dict gaps causing silent mislabeling (`#2980`, supervision, 2026-11-13, closed) `[23]`:** When `data.yaml` had `names: {1: cat, 2: dog}` (1-indexed or after deleting class 0), `from_yolo` packed values into `[cat, dog]` while label lines still used `1`, silently turning `cat` boxes into `dog` with zero warning or error.
4. **Inability to reorder classes without losing annotations (`#9436`, CVAT, 2025-05-18, closed) `[25]`:** Editing raw label IDs in CVAT to reorder classes wiped task annotations; the maintainer confirmed reordering is not directly supported and requires export -> edit -> re-import.
5. **Images left empty after dropping classes (`Modify Classes` + `Filter Null`, Roboflow docs) `[3]`:** Dropping unwanted classes leaves images with zero annotations. Some workflows want those kept as negative/background examples (YOLO empty `.txt`), while others want them filtered out—so the policy must be explicit and reported.
6. **Case, whitespace, and synonym mismatches (`Modify Classes`, Roboflow `[3]`; `RemapLabels`, Datumaro `[1]`; `supervision` `[9]`):** Datasets from different annotators contain `"Helmet"` vs `"helmet"` or `"car"` vs `"automobile"`. Because `Datumaro` (`dict.get`) and `supervision` (`in target_classes`) match case-sensitively with no warning on near-duplicates, classes silently split into separate IDs or fail to merge.
7. **Mapping pretrained model classes to project classes (CVAT auto-annotation `[5][6]`, Autodistill `[12]`):** Pre-labeling models emit fixed taxonomies (e.g., 80 COCO classes in `yolov7/function.yaml`) that rarely match project schemas 1-to-1; users need repeatable mapping rules (`model label -> project label`, plus drop all unneeded classes) rather than re-clicking dropdowns on every run.

---

## 3. Minimal Design for VERI-ETIKETLEME (Reusing `electron/convert.js`)

### 3.1 Existing Foundation in `electron/convert.js` (Inspected Directly)
`electron/convert.js` already provides an Electron-free, Node-tested pipeline:
- Intermediate `Dataset`: `{ categories: string[], images: [{ file, width, height, objects: [{ category: number, bbox: [x,y,w,h], polygon?: number[] }] }], warnings }`
- Readers: `readCoco(file)` (handles non-contiguous/string COCO IDs sorted numerically -> `0..N-1`) and `readYolo(dir)` (handles `data.yaml` YAML variants, `classes.txt`, `obj.names`, split layouts, polygons, EXIF sizes).
- Writers: `writeYolo(dataset, outDir, { polygons, onProgress, signal })` (writes `labels/.../*.txt` + `data.yaml`, empty `.txt` for 0-object images, never copies images) and `writeCoco(dataset, outDir, { polygons })` (1-based contiguous IDs, ASCII-escaped JSON for Windows `pycocotools`).
- Worker infrastructure: `electron/convert-worker.js` + `electron/convert-client.js` (single worker thread, progress, cancel, `SOURCE_LOST` recovery).

### 3.2 Inputs & Operations (Zero New Dependencies)
Create an Electron-free pure module `electron/class-map.js` (Node-tested) plus thin IPC `electron/class-map-ipc.js`:
- **Inputs:** One or more sources (each picked via native dialog as COCO JSON or YOLO folder, read with `readCoco`/`readYolo`), plus a target class list / mapping rules, plus target format (`yolo` or `coco`, preserving polygons option).
- **Operations (`applyClassMap(datasets, spec)`):**
  1. **Rename:** `sourceName -> targetName` (simultaneous mapping, never sequential—so swapping `cat -> dog` and `dog -> cat` works without colliding!).
  2. **Merge:** Multiple source names mapped to the same `targetName` collapse into one target category index; object counts sum transparently.
  3. **Drop:** Mapping target `null` removes the class and all its objects.
  4. **Explicit target ID order:** `targetOrder: string[]` defines exact `0..K-1` (YOLO) / `1..K` (COCO) order—NEVER silent alphabetical sorting! Default initial order preserves source order (for multi-dataset merge: first appearance across datasets in user-chosen dataset order).
  5. **Default rule for unmapped classes:** Explicit `defaultAction: 'keep' | 'drop'` (default `'keep'` for single-dataset editing; `'drop'` recommended when mapping a model's output taxonomy into a project schema).
  6. **Empty-image policy:** Explicit `emptyImages: 'keep' | 'drop'` (default `'keep'`, matching YOLO background semantics, while counting images that *became* empty due to dropped classes separately from images that were *already* empty!).
  7. **Name matching mode:** Default exact match (`trim` optional/explicit); optional pre-check UI warning (never silent!) when two source classes differ only by ASCII/Unicode case or surrounding whitespace (`"Helmet"` vs `"helmet"`, `"car "` vs `"car"`). Avoid locale-blind `.toLowerCase()` silent merging (Turkish `I`/`ı`/`İ`/`i` hazard).

### 3.3 Portable Mapping File Format (`class-map.json`)
Plain UTF-8 JSON file users can save, share, version in git, and reuse across runs and inside `prelabel-hooks`:
```json
{
  "schemaVersion": 1,
  "defaultAction": "keep",
  "emptyImages": "keep",
  "targetClasses": ["vehicle", "person"],
  "rules": {
    "car": "vehicle",
    "truck": "vehicle",
    "bus": "vehicle",
    "pedestrian": "person",
    "traffic light": null
  }
}
```
- Validation on load: reject unknown `schemaVersion`, non-string keys, empty/whitespace-only target names, duplicate names in `targetClasses`, or rules targeting a name absent from `targetClasses` (when `targetClasses` is explicit).

### 3.4 Output Layout & Dry-Run Report
- **Never modifies source files.** Writes into a fresh unique directory `<source>_mapped_yolo` or `<source>_mapped_coco` (`-2`, `-3` ... via existing unique-dir pattern) using `writeYolo` / `writeCoco`.
- **Machine-readable + UI report (`class-map-report.json` alongside output, plus live preview BEFORE clicking Write):**
  - Per source class: `sourceName`, `action` (`kept` | `renamed` | `merged` | `dropped`), `targetName`, `targetId` (0-based for YOLO, 1-based for COCO), `objectCount`.
  - Per target class: `id`, `name`, `objectCount` (catches 0-object dead classes before training!).
  - Dataset summary: `imagesIn`, `imagesOut`, `imagesAlreadyEmpty`, `imagesBecameEmpty`, `imagesDropped`, `objectsIn`, `objectsOut`, `objectsDropped`.
  - Warnings (extending `convert.js` `WARNINGS` pattern): `unmappedSourceClasses`, `unusedRules` (rule key not present in any input dataset—catches typos!), `caseOrSpaceCollisions`, `emptyTargetClasses`, `droppedObjects`, `becameEmptyImages`, `duplicateImageFile` (when merging multiple datasets with conflicting relative image paths, using explicit policy: refuse or prefix by dataset index, never silently overwrite!).

### 3.5 Edge Cases to Handle Upfront
- **Simultaneous swap:** `{ "a": "b", "b": "a" }` must map via source category index -> target category index, never mutating names in-place sequentially.
- **All objects or all classes dropped:** If `targetClasses.length === 0`, refuse write with a clear error code (`MAP_NO_CLASSES`) instead of emitting broken `nc: 0` `data.yaml`.
- **Multi-dataset merge path collision:** Two YOLO folders both containing `images/0001.jpg` would overwrite each other's `labels/0001.txt` on Windows (and NTFS case-insensitively treats `A.jpg` and `a.jpg` as identical—already caught by `duplicateName` in `writeYolo`). On merge, either prefix relative paths by source folder name (`ds1/...`, `ds2/...`) or warn & fail clearly.
- **Large COCO files:** Keep dataset inside `convert-worker.js` (same `read`/`keep`/`write` pattern); only send lightweight summary (`categories` + per-class object counts, a few KB) to the renderer for interactive mapping preview!

---

## Sources Used in This File (Shared Numbering)
- `[1]` Datumaro `RemapLabels` + MIT (v1.13.14, 2026-11-26): https://github.com/open-edge-platform/datumaro/blob/develop/src/datumaro/plugins/transforms.py (checked)
- `[2]` FiftyOne `MapLabels` + `merge_samples` + Apache-2.0 (v1.22.1, 2026-09-29): https://github.com/voxel51/fiftyone/blob/develop/fiftyone/core/stages.py (checked)
- `[3]` Roboflow `Modify Classes` & `Filter Null`: https://docs.roboflow.com/datasets/versions/dataset-versions/image-preprocessing (checked)
- `[5]` CVAT Automatic Annotation docs: https://docs.cvat.ai/docs/annotation/auto-annotation/automatic-annotation/ (checked)
- `[6]` CVAT Nuclio `function.yaml` + `main.py` + MIT (v2.84.0, 2026-11-24): https://github.com/cvat-ai/cvat/blob/develop/serverless/onnx/WongKinYiu/yolov7/nuclio/function.yaml (checked)
- `[8]` Ultralytics `annotator.py` + AGPL-3.0 (v8.4.220, 2026-11-26): https://github.com/ultralytics/ultralytics/blob/main/ultralytics/data/annotator.py (checked)
- `[9]` Supervision `utils.py` (`merge_class_lists`) + `core.py` + MIT (v0.32.3, 2026-11-26): https://github.com/roboflow/supervision/blob/main/supervision/dataset/utils.py (checked)
- `[10]` X-AnyLabeling `yolov8n.yaml` + GPL-3.0 (v4.3.4, 2026-11-26): https://github.com/CVHub520/X-AnyLabeling/blob/main/anylabeling/configs/auto_labeling/yolov8n.yaml (checked)
- `[11]` Lightly `labelformat` + MIT (v0.1.18, 2026-11-26): https://github.com/lightly-ai/labelformat (checked)
- `[12]` Autodistill `detection_base_model.py` + Apache-2.0 (v0.1.29, 2024-11-26): https://github.com/autodistill/autodistill/blob/main/autodistill/detection/detection_base_model.py (checked)
- `[23]` Supervision #2980 (2026-11-13, closed): https://github.com/roboflow/supervision/issues/2980 (checked)
- `[24]` Label Studio #4129 (2023-05-02, closed): https://github.com/HumanSignal/label-studio/issues/4129 (checked)
- `[25]` CVAT #9436 (2025-05-18, closed): https://github.com/cvat-ai/cvat/issues/9436 (checked)
- `[26]` Ultralytics #3066 (2023-06-07, closed, 40 comments): https://github.com/ultralytics/ultralytics/issues/3066 (checked)
