# Quality module: how open tools do dedup, leakage, label checks, imbalance, gates

Research by agy, 2026-12-09. Every number below was read from the source file or doc page at the linked URL in this session (raw GitHub `main`/`master`/`develop` unless a tag is named). Line numbers refer to those files on that date.

Sources (12): imagededup, imagehash, CleanVision, fastdup, FiftyOne Brain, cleanlab, Deepchecks, Datumaro, Ultralytics, Roboflow docs, NumPy docs, Wikipedia (normalized entropy).

## 1. Exact and near-duplicate images

### imagededup (idealo)
- Hash classes `PHash`, `AHash`, `DHash`, `WHash` in `imagededup/methods/hashing.py`. All give 64-bit hashes; `_check_hamming_distance_bounds` rejects thresholds `< 0` or `> 64`. https://github.com/idealo/imagededup/blob/master/imagededup/methods/hashing.py
- Resize sizes per class (`self.target_size`): `PHash` (32, 32); `AHash` (8, 8); `DHash` (9, 8); `WHash` (256, 256). https://github.com/idealo/imagededup/blob/master/imagededup/methods/hashing.py
- Algorithms (`_hash_algo`): PHash = 2-D DCT, keep the top-left 8x8 coefficients, bit = coef >= median of those (DC term left out of the median). AHash = pixel > mean. DHash = `image[:, 1:] > image[:, :-1]` (horizontal gradient). WHash = Haar LL coefficients >= median. https://github.com/idealo/imagededup/blob/master/imagededup/methods/hashing.py
- Preprocessing (`preprocess_image`): **resize first** with `Image.LANCZOS`, **then** `convert('L')` (grayscale). Non-RGB inputs go through `convert('RGBA').convert('RGB')` at load. https://github.com/idealo/imagededup/blob/master/imagededup/utils/image_utils.py
- Default threshold: `find_duplicates(..., max_distance_threshold: int = 10)` (Hamming distance; pair is a duplicate if distance <= threshold). Exact duplicates: the same API with `max_distance_threshold=0` (no separate byte-hash method). https://github.com/idealo/imagededup/blob/master/imagededup/methods/hashing.py
- CNN method: MobileNetV3 embeddings with cosine similarity, `min_similarity_threshold: float = 0.9`. Needs PyTorch, so it is not usable for us. https://github.com/idealo/imagededup/blob/master/imagededup/methods/cnn.py

### imagehash (the library CleanVision uses)
- Defaults: `average_hash(image, hash_size=8)`, `phash(image, hash_size=8, highfreq_factor=4)` (resize to 8*4 = 32x32, DCT, keep the 8x8 low-frequency block, bit = > median), `dhash(image, hash_size=8)` (resize to 9x8), `whash(image, hash_size=8, mode='haar')`. Here it is **grayscale first** (`convert('L')`), **then** resize with LANCZOS (`ANTIALIAS`). https://github.com/JohannesBuchner/imagehash/blob/master/imagehash/__init__.py

### CleanVision (cleanlab)
- `DuplicateIssueManager.get_default_params()`: `exact_duplicates: {"hash_type": "md5"}`, `near_duplicates: {"hash_type": "phash", "hash_size": 8}`. https://github.com/cleanlab/cleanvision/blob/main/src/cleanvision/issue_managers/duplicate_issue_manager.py
- Exact: `hashlib.md5(np.asarray(image).tobytes())`. It hashes **decoded pixels, not file bytes**, so the same pixels saved with different metadata still match. Same file as above.
- Near: images go into a bucket keyed by the hash string (`issue_type_hash_mapping[issue_type][hash_str]`). So only an **identical pHash** counts (Hamming distance 0 at hash_size 8). There is no distance threshold. Supported `hash_type` values: md5, whash, phash, ahash, dhash, chash. Same file as above.

### fastdup (Visual Layer)
- Embedding-based: ONNX feature model, `d=576` (`DEFAULT_MODEL_FEATURE_WIDTH = 576`), kNN with `nearest_neighbors_k=2`. https://github.com/visual-layer/fastdup/blob/main/fastdup/definitions.py
- `fastdup.run(threshold=0.9, lower_threshold=0.05, ...)`. The threshold is a cosine-like similarity in [-1, 1]; the docstring says "0.98 and above is almost identical". Connected-component clustering uses `ccthreshold`, default **0.96**. https://github.com/visual-layer/fastdup/blob/main/fastdup/__init__.py
- The model is closed (`UndisclosedFDModel.onnx`), and the binary is not a Node dependency, so we cannot reuse it offline. Same file as above.

### FiftyOne Brain
- `compute_exact_duplicates(samples, ...)`: "detects exact duplicates with the same filehash" (`fou.compute_filehash`). It builds a map from hash to first sample id; later samples with the same hash become that sample's neighbors. `method="md5"` is set explicitly only for video. https://github.com/voxel51/fiftyone-brain/blob/main/fiftyone/brain/internal/core/duplicates.py
- `compute_near_duplicates(samples, threshold=0.2, ...)`. Default embedding model: `_DEFAULT_MODEL = "resnet18-imagenet-torch"`. Index: `backend="sklearn"`. https://github.com/voxel51/fiftyone-brain/blob/main/fiftyone/brain/__init__.py and https://github.com/voxel51/fiftyone-brain/blob/main/fiftyone/brain/internal/core/duplicates.py
- sklearn similarity backend default `metric="cosine"`, so 0.2 is a **cosine distance**. https://github.com/voxel51/fiftyone-brain/blob/main/fiftyone/brain/internal/core/sklearn.py

## 2. Train/val/test leakage

- **FiftyOne `compute_leaky_splits(samples, splits, threshold=0.2, ...)`**: same embedding plus similarity index as near-duplicates (`_DEFAULT_MODEL = "resnet18-imagenet-torch"`, cosine). `find_leaks(thresh)` runs `find_duplicates(thresh)` and keeps only pairs whose neighbor is in a **different split**; both ids are flagged. Results give `leaks_view()` and `no_leaks_view()`. https://github.com/voxel51/fiftyone-brain/blob/main/fiftyone/brain/__init__.py and https://github.com/voxel51/fiftyone-brain/blob/main/fiftyone/brain/internal/core/leaky_splits.py
- **Deepchecks Vision `SimilarImageLeakage`** (exists up to tag 0.9.0; gone from current `main`): `n_top_show: int = 10`, `hash_size: int = 8`, `similarity_threshold: float = 0.1`. It uses `imagehash.average_hash`. `min_pixel_diff = ceil(similarity_threshold * hash_size**2 / 2)` = ceil(3.2) = **4**, so a train/test pair is "similar" if aHash Hamming distance < 4. https://github.com/deepchecks/deepchecks/blob/0.9.0/deepchecks/vision/checks/train_test_validation/similar_image_leakage.py
- Condition: `add_condition_similar_images_less_or_equal(threshold: int = 0)`. PASS if count <= threshold, else FAIL. Same file as above.
- **Deepchecks `TrainTestSamplesMix`** (tabular): finds exact duplicate rows across train/test. Condition `add_condition_duplicates_ratio_less_or_equal(max_ratio: float = 0.05)`: PASS if ratio <= 0.05, else **FAIL**. https://github.com/deepchecks/deepchecks/blob/main/deepchecks/utils/abstracts/train_test_samples_mix.py
- **cleanlab Datalab `NearDuplicateIssueManager`** (no split awareness: you concatenate the splits and look at cross-split sets yourself): `threshold: float = 0.13`, `k: int = 10`. A pair is a near duplicate if kNN distance `< threshold * median_nn_distance` (median of each point's nearest-neighbor distance, floored at EPSILON). Score = exp(-distance / median). https://github.com/cleanlab/cleanlab/blob/master/cleanlab/datalab/internal/issue_manager/duplicate.py
- cleanlab default metric (`decide_default_metric`): "cosine" if feature dims > `HIGH_DIMENSION_CUTOFF = 3`, else "euclidean". https://github.com/cleanlab/cleanlab/blob/master/cleanlab/internal/neighbor/metric.py

## 3. Label consistency (detection / segmentation)

### Datumaro `DetectionValidator` / `SegmentationValidator` (`datum validate`)
- Shared defaults (`_TaskValidator`): `DEFAULT_FEW_SAMPLES_THR = 1`, `DEFAULT_IMBALANCE_RATIO_THR = 50`, `DEFAULT_FAR_FROM_MEAN_THR = 5`, `DEFAULT_DOMINANCE_RATIO_THR = 0.8`, `DEFAULT_TOPK_BINS = 0.1`. https://github.com/openvinotoolkit/datumaro/blob/develop/src/datumaro/plugins/validators.py
- Common checks (`_generate_common_reports`), with severity: MissingLabelCategories (error), MissingAnnotation (warning), UndefinedLabel (error: label id outside categories), LabelDefinedButNotFound (warning), OnlyOneLabel (info), FewSamplesInLabel (info: `0 < count <= few_samples_thr`), ImbalancedLabels (info: `max/min >= imbalance_ratio_thr`, inf if min = 0), AttributeDefinedButNotFound (warning), MissingAttribute (warning), OnlyOneAttributeValue (info), FewSamplesInAttribute (info), ImbalancedAttribute (info), UndefinedAttribute (error). Same file.
- Detection-only: NegativeLength (error: bbox `width` or `height` `< 1`), InvalidValue (error: any property is inf or NaN), FarFromLabelMean / FarFromAttrMean (warning: `val > mean + thr*stdev or val < mean - thr*stdev`, thr = 5, population `np.std`), ImbalancedDistInLabel / ImbalancedDistInAttribute (info). Same file.
- Bbox properties checked per label: `width`, `height`, `area(wxh)`, `ratio(w/h)`, `short`, `long`. Same file.
- Dominance check: histogram via `np.histogram(prop_dist)` (default **10 bins**). `topk = max(1, round(n_bins * 0.1))` = 1 bin. Flagged if top-k bin count / total `>= 0.8`. https://github.com/openvinotoolkit/datumaro/blob/develop/src/datumaro/plugins/validators.py and https://numpy.org/doc/stable/reference/generated/numpy.histogram.html
- Segmentation: same as detection minus NegativeLength. Mask properties are `area`, `width`, `height` (of the mask bbox). Same Datumaro file.
- No Datumaro check covers overlapping or identical boxes with different classes (none of the `_check_*` methods compare annotations with each other). Same file.

### Ultralytics `verify_image_label` (runs on every image/label pair at dataset load and builds the `.cache`)
- Image (`check_image`): `PIL.Image.verify()`; size must be `> 9` px on both sides ("<10 pixels"); format must be in `IMG_FORMATS` (+ jpeg2000). A JPEG not ending in `\xff\xd9` gets a full decode via `exif_transpose`, and a truncated file raises. https://github.com/ultralytics/ultralytics/blob/main/ultralytics/data/utils.py
- Rows: a file with any row longer than 6 values is a segment file, and mixing segment and 5-value rows is an error ("labels mix segment and detection rows"). Detection needs exactly 5 columns (pose: `5 + nkpt*ndim`). Same file.
- Bounds: `points.max() <= 1.01` (1% tolerance; else "non-normalized or out of bounds coordinates"). Negatives are allowed only down to `-0.01`, and only if w,h >= 0. Class must be an integer and `< num_cls`. Same file.
- Duplicates: `np.unique(lb, axis=0)` over the full row `[cls, x, y, w, h]`. Exact duplicate rows are **removed** with the message "N duplicate labels removed". For segments the polygon bytes join the key, so distinct polygons with the same box are kept. The same box with **different classes is not a duplicate** (the class is part of the key), so it is not flagged. Same file.
- Outcome counters: missing label file means `nm=1` (image kept as background, 0 labels); empty file means `ne=1`; any assertion or exception means `nc=1` with "ignoring corrupt image/label: {e}", returns `None`s, and the image is dropped from training. Same file.

## 4. Class imbalance

- Datumaro: `few_samples_thr=1`, `imbalance_ratio_thr=50` (IR = majority/minority, flagged when `>=`), `far_from_mean_thr=5` (sigma), `dominance_ratio_thr=0.8`, `topk_bins=0.1`. All reports are `info` severity except FarFromMean (`warning`). https://github.com/openvinotoolkit/datumaro/blob/develop/src/datumaro/plugins/validators.py
- Roboflow Health Check API `GET /{workspace}/{project}/health`: per class `percent` = "Count as a percentage of the most common class". `cls` enum is `fair | under | missing`: "missing means no annotations, **under means fewer than 75% of the average class count**, fair is everything else". Computed overall and per split (`classesBySplit`). The API has **no "over-represented"** rating. https://docs.roboflow.com/datasets/dataset-health-check
- Deepchecks `ClassImbalance` (tabular): `n_top_labels: int = 5`. Condition `add_condition_class_ratio_less_than(class_imbalance_ratio_th: float = 0.1)` with ratio = least/most frequent label. As written, the code returns **WARN when ratio >= 0.1** and PASS otherwise, which looks inverted relative to its name; do not copy it blindly. https://github.com/deepchecks/deepchecks/blob/main/deepchecks/tabular/checks/data_integrity/class_imbalance.py
- Normalized Shannon entropy ("efficiency"): `eta = H / H_max = -sum p_i log p_i / log K`, which lies in [0, 1] (1 = uniform). No standard threshold. https://en.wikipedia.org/wiki/Entropy_(information_theory)#Efficiency_(normalized_entropy)
- Imbalance ratio = max count / min count: the same formula Datumaro uses (`count_max / count_min`), default flag at 50. https://github.com/openvinotoolkit/datumaro/blob/develop/src/datumaro/plugins/validators.py

## 5. Pass/fail gates

- Deepchecks model: `check.add_condition_<name>(<threshold>)` attaches a function that returns `ConditionResult(ConditionCategory.PASS | WARN | FAIL, details)`. A suite shows each condition as passed/warned/failed. Defaults seen:
  - `TrainTestSamplesMix.add_condition_duplicates_ratio_less_or_equal(max_ratio=0.05)`: PASS or **FAIL**. https://github.com/deepchecks/deepchecks/blob/main/deepchecks/utils/abstracts/train_test_samples_mix.py
  - `DataDuplicates.add_condition_ratio_less_or_equal(max_ratio=0.05)`: PASS or **WARN** (not FAIL). https://github.com/deepchecks/deepchecks/blob/main/deepchecks/utils/abstracts/data_duplicates.py
  - `SimilarImageLeakage.add_condition_similar_images_less_or_equal(threshold=0)`: PASS or FAIL. https://github.com/deepchecks/deepchecks/blob/0.9.0/deepchecks/vision/checks/train_test_validation/similar_image_leakage.py
  - `ClassImbalance.add_condition_class_ratio_less_than(class_imbalance_ratio_th=0.1)`: PASS or WARN (logic caveat above). https://github.com/deepchecks/deepchecks/blob/main/deepchecks/tabular/checks/data_integrity/class_imbalance.py
- Datumaro gates by severity: each report has `Severity.error | warning | info` (hard errors: UndefinedLabel, MissingLabelCategories, UndefinedAttribute, NegativeLength, InvalidValue). A natural gate is "fail on any error, warn on warnings". https://github.com/openvinotoolkit/datumaro/blob/develop/src/datumaro/plugins/validators.py
- Ultralytics gate is implicit: corrupt pairs are skipped (`nc` count), and duplicate rows are silently fixed with a warning message. https://github.com/ultralytics/ultralytics/blob/main/ultralytics/data/utils.py

## Implications for an offline Node build (no Python)
- All hashes above are simple: grayscale, resize, then threshold vs mean/median/neighbor (plus a 32x32 DCT for pHash). They can be done in Node on pixels decoded by ffmpeg (`-vf scale=32:32,format=gray -f rawvideo`). The defaults to mirror are pHash with 64 bits and Hamming distance <= 10 (imagededup). Embedding methods (FiftyOne 0.2 cosine, fastdup 0.9, cleanlab 0.13 x median) need a model and are out of scope.
- Note the order difference: imagededup resizes then grayscales; imagehash grayscales then resizes. Pick one and pin it with tests.
- Exact duplicates: either a hash of file bytes (FiftyOne) or MD5 of decoded pixels (CleanVision, which also catches re-saved metadata-only copies).

## Could not verify / caveats
- The algorithm and default behind FiftyOne `fou.compute_filehash` for images (method=None) is not checked; I did not open `fiftyone/core/utils.py`.
- The fastdup threshold semantics (`lower_threshold` percentile, exact metric) are taken from docstrings only. The binary internals are closed.
- No "over-represented" rule found in the Roboflow docs; the web UI may use one that is not documented.
- Deepchecks `TrainTestSamplesMix` method: from its class docstring and abstract only; I did not trace the full row hashing.
- Why Deepchecks removed `SimilarImageLeakage` after 0.9.x and whether a newer replacement exists: not checked (it is absent from `main`, and at tags 0.11.0/0.13.0 the path no longer existed).
- No tool found with an explicit "identical box, different class" check. This absence was verified only for Datumaro validators and Ultralytics `verify_image_label`.
