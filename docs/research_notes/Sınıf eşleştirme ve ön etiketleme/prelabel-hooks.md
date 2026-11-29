# Research Notes: `data-prep/prelabel-hooks` (Automatic Pre-Labeling Hooks)

Date: 2026-11-29  
Scope: Research only for planned slot `data-prep/prelabel-hooks` in VERI-ETIKETLEME (Electron 45 + Node + React 19, Windows 11; Python 3.12 and ffmpeg installed, assume nothing else).  
Source numbering `[1]`–`[30]` is shared across both note files and `docs/reports/Sınıf eşleştirme ve ön etiketleme.md`. Every URL below was fetched and read directly in this session and is marked `(checked)`.

---

## 1. How Current Tools Run Model-Assisted Pre-Labeling

### 1.1 CVAT (Serverless Functions / Nuclio) — MIT, v2.84.0 (2026-11-24) `[5][6]`
- **Hook structure:** Each model is packaged as a Nuclio HTTP microservice with a declarative `function.yaml` (specifying `name`, `type: detector`, and a JSON `spec` array of `{id, name, type}` labels) and a Python `main.py` handler `[6]`.
- **Input / Output:** CVAT sends a JSON body containing base64-encoded `"image"` and optional `"threshold"` (default `0.5` in `yolov7/nuclio/main.py`). The handler returns a JSON list of shapes (`confidence`, `label`, `type`, `points`) `[6]`.
- **UI controls & review:** The Automatic Annotation dialog lets the user pick a model, map model labels to task labels, set `Threshold`, optionally enable `Return masks as polygons`, `Region of interest`, and `Clean old annotations`, then displays progress with a cancel button `[5]`. Shapes carry a `source` tag (`auto` / `semi-auto` / `manual`), though bulk filtering by source was missing in the UI (`#10933`, 2026-07-22) `[27]`.

### 1.2 Label Studio ML Backend (`POST /predict`) — Apache-2.0 `[7][29]`
- **Hook protocol:** Standard local/remote HTTP service implementing `POST /predict` (`label_studio_ml/api.py`) `[7]`.
  - **Request JSON:** `{ tasks: [...], model_version, project, label_config, params: { login, password, context } }` `[7]`.
  - **Response JSON (`ModelResponse` in `response.py`):** `{ model_version: str | null, predictions: [PredictionValue | PredictionValue[]] }` where each prediction holds `result` (shapes/labels), `score` (float confidence), and `model_version` (stamped onto every prediction via `update_predictions_version`) `[7]`.
- **Separation of predictions vs human labels:** Predictions are stored separately from human annotations, tagged with `model_version` and `score`, and reviewed/accepted into annotations rather than silently overwriting manual work `[7][29]`.

### 1.3 X-AnyLabeling (Local ONNX Desktop) — GPL-3.0, v4.3.4 (2026-11-26) `[10]`
- **Hook structure:** Model configs are YAML files (e.g., `anylabeling/configs/auto_labeling/yolov8n.yaml`) declaring `type`, `name`, `provider`, `model_path` (`.onnx`), `iou_threshold` (e.g. `0.45`), `conf_threshold` (e.g. `0.25`), and ordered `classes` `[10]`.
- **Execution:** Runs locally via ONNX Runtime (CPU or CUDA via `onnxruntime-gpu`) inside the desktop app. GPL-3.0 forbids reusing its code in VERI-ETIKETLEME `[10]`.

### 1.4 Ultralytics `auto_annotate` (YOLO + SAM) — AGPL-3.0, PyPI v8.4.220 (2026-11-26) `[8]`
- **Hook structure:** Python helper `auto_annotate(data, det_model="yolo26x.pt", sam_model="sam_b.pt", device="", conf=0.25, iou=None, imgsz=640, max_det=300, classes=None, output_dir=None)` in `ultralytics/data/annotator.py` `[8]`.
- **Input / Output:** Runs YOLO box detection on an image folder, feeds detected boxes as prompts to SAM for masks, and writes plain YOLO `.txt` polygon files `[8]`. Does not store per-object confidence or provenance metadata in those `.txt` files; AGPL-3.0 bars bundling in core code `[8]`.

### 1.5 Autodistill — Apache-2.0, PyPI v0.1.29 (2024-11-26) `[12]`
- **Hook structure:** Two-stage "base model (foundation) -> target model" Python pipeline. `DetectionBaseModel.label()` runs `predict` (or tiled `sahi_predict`) over an image folder using a `DetectionOntology` (prompt -> class name), optionally applies `NmsSetting` (`no_nms`, `class_specific`, `class_agnostic`), exports a YOLO dataset via `supervision`, and optionally uploads to Roboflow for `human_in_the_loop` review `[12]`.
- **Confidence workaround:** Because YOLO `.txt` files have no standard confidence column, `record_confidence=True` writes parallel `confidence-<image>.txt` files line-by-line (`_record_confidence_in_files`) `[12]`. Note: PyPI has had no release since 2024-11-26 `[12]`.

### 1.6 Roboflow Label Assist — Commercial SaaS `[4]`
- **Hook structure:** Cloud-hosted model-assisted labeling triggered inside Roboflow Annotate via the magic wand icon (uses a previous trained project model, Roboflow Universe model, or foundation model; consumes platform credits) `[4]`. Predictions populate on opening an image so the annotator accepts, adjusts, or deletes boxes immediately `[4]`.

### 1.7 SAM 2 and SAM 3 (Interactive & Concept Segmentation) `[19][20]`
- **SAM 2 (`facebookresearch/sam2`, pushed 2026-05-30, Apache-2.0):** Interactive promptable image/video segmentation (points, boxes, masks); both code and checkpoints are Apache-2.0 `[19]`.
- **SAM 3 (`facebookresearch/sam3`, pushed 2026-11-17, custom `SAM License` updated 2025-11-19):** Extends interactive prompting to open-vocabulary concept segmentation, but is **NOT Apache-2.0**—it ships under Meta's custom `SAM License` covering code and weights `[20]`.

### 1.8 What a "Hook" Is Across These Tools
A pre-labeling hook is a **decoupled inference boundary** between the labeling app and any model:
- **Handshake / metadata:** What model (`model_id`, `model_version`), what geometry (`bbox`, `polygon`), and what raw `classes` list it emits `[6][7][10]`.
- **Input:** An image (bytes/base64 or local read by main process), `conf_threshold`, optional `iou_threshold` / ROI / prompts `[5][6][10]`.
- **Output:** Structured detections with pixel coordinates, raw class name/ID, and `score` in `[0, 1]` `[6][7]`.
- **Marking & review:** Predictions carry `source: "auto"`, `model_id`, `model_version`, `score`, and `review_status: "pending"`, stored separately from accepted human annotations so low-confidence boxes can be filtered and re-runs never destroy manual edits `[7][27][29]`.

---

## 2. Local Inference Options on Windows 11 (Electron 45) & License Audit

### 2.1 Runtime Options for VERI-ETIKETLEME
| Option | Where it runs | Windows 11 hardware | Packaging / dependency impact | Key risks / caveats | Sources |
|---|---|---|---|---|---|
| `onnxruntime-node` (v1.31.1, MIT) | Main process / worker thread | Prebuilt **CPU** & **DirectML** (x64/arm64); **no** Windows CUDA prebuilt | Native `.node` addon (npm dep, needs user approval + Electron ABI match) | DirectML is officially in **sustained engineering**; new Windows ORT features moved to WinML | `[13][14]` |
| `onnxruntime-web` + WebGPU (v1.31.1, MIT) | Renderer (Chromium) | WebGPU (D3D12 on Windows, any DX12 GPU) + WASM CPU fallback | Pure JS/WASM npm dep (needs user approval; no `electron-rebuild`) | Renderer IPC image transfer, WebGPU buffer/VRAM lifecycle quirks; still needs model preprocessing/NMS code per architecture | `[15]` |
| User's Python 3.12 worker (stdio/JSON) | Child process spawned by main process | Whatever user installed (CPU, CUDA, DirectML) | **Zero** app dependencies; app detects `python` and user-chosen script only | Requires user to maintain their own Python packages; CUDA DLL mismatches happen on Windows | `[28]` |
| External local HTTP endpoint (`127.0.0.1`) | Separate local process started by user | Any (PyTorch/CUDA, ONNX, TensorRT, Docker, Label Studio ML backend) | **Zero** app dependencies; Node 24 built-in `fetch` works out of the box | User runs the server separately; app enforces loopback-only (`127.0.0.1`) by default to avoid accidental cloud upload | `[6][7]` |

### 2.2 Code AND Weights License Audit (Verified From Primary Sources)
| Model / Framework | Code License | Pretrained Weights License | Can bundle in core app? | Source |
|---|---|---|---|---|
| Ultralytics (YOLO8/11/26) | **AGPL-3.0** (or paid Enterprise) | **AGPL-3.0** (or Enterprise) | **No** (AGPL prohibited in core) | `[8]` |
| X-AnyLabeling | **GPL-3.0** | Third-party models vary | **No** (GPL prohibited in core) | `[10]` |
| RT-DETR (`lyuwenyu/RT-DETR`) | **Apache-2.0** | README separates `COCO` vs `COCO + Objects365` pretrained models; Objects365 lineage carries dataset-term risk (verify before commercial redistribution) | Code yes; Objects365-pretrained weights avoid bundling | `[16][17]` |
| D-FINE (`Peterande/D-FINE`) | **Apache-2.0** | Maintainer `RicePasteM` (`#357`, 2026-08-19): `*_coco.pth` is **Apache-2.0**; `*_obj365.pth` & `*_obj2coco.pth` are **NOT** commercially cleared (Objects365 is academic-only) | Code + COCO-only weights permissive; **never** bundle Objects365 weights | `[17]` |
| YOLOX (`Megvii-BaseDetection/YOLOX`) | **Apache-2.0** | Released in same Apache-2.0 repo (COCO-trained standard models); verify custom checkpoint data lineage | Permissive (still do not bundle weights—hook only) | `[18]` |
| SAM 2 (`facebookresearch/sam2`) | **Apache-2.0** | **Apache-2.0** (README explicitly states checkpoints, demo code, and training code are Apache-2.0) | Permissive (too large to bundle; user-supplied via hook) | `[19]` |
| SAM 3 (`facebookresearch/sam3`) | **SAM License** (updated 2025-11-19) | **SAM License** (custom non-OSI license: includes anti-reverse-engineering & Trade Controls/ITAR/military clauses, requires shipping license copy) | **No** in core; only via external user-run hook | `[20]` |
| Grounding DINO (`IDEA-Research/GroundingDINO`) | **Apache-2.0** | **Unclear / unconfirmed**: open issue `#466` (2026-10-20) notes no explicit commercial/redistribution license statement for `groundingdino_swint_ogc.pth` | **No** for weights until rights clarified; external user hook only | `[21]` |
| OWL-ViT (`google/owlvit-base-patch32`) | **Apache-2.0** | **Apache-2.0** (verified in Hugging Face model card metadata `license: apache-2.0`) | Permissive (user-supplied via hook) | `[22]` |

**Key takeaway:** Even when code is Apache-2.0, pretrained weights often inherit dataset restrictions (Objects365 in D-FINE/RT-DETR) or lack explicit weight licensing (Grounding DINO) or switch to custom licenses (SAM 3). Shipping **no bundled models** and defining an **open hook contract** keeps VERI-ETIKETLEME 100% clean legally and avoids multi-hundred-MB downloads.

---

## 3. Real User Problems (7 Items, Cap: 12)

1. **GPU/CUDA setup breaks on Windows & silently falls back to CPU (`#786`, X-AnyLabeling, 2025-01-07, closed) `[28]` & ORT Node `[13]`:** Users with an RTX 4090 and CUDA 12.6 on Windows end up running on CPU (`ONNX Runtime Version: None`) due to mismatched `onnxruntime-gpu` / CUDA DLLs; meanwhile `onnxruntime-node` ships no Windows CUDA prebuilt binary `[13]`.
2. **DirectML sustained-engineering drift & hardware portability (`DirectML-ExecutionProvider` docs `[14]`, `WebGPU` docs `[15]`):** Relying tightly on DirectML risks investing in a provider Microsoft explicitly placed in sustained engineering in favor of WinML `[14]`.
3. **Wrong class mapping between model and project (CVAT docs `[5]`, `function.yaml` `[6]`):** Pretrained models emit fixed label vocabularies (e.g., 80 COCO classes); without saved, validated mapping rules, users repeatedly remap labels manually or import stray classes.
4. **Thresholds and lost confidence scores (CVAT `[5]`, Ultralytics `[8]`, X-AnyLabeling `[10]`, Autodistill `[12]`):** Poor `conf_threshold` floods datasets with false positives or drops recalls; exporting straight to standard YOLO `.txt` strips confidence scores (forcing Autodistill's awkward `confidence-*.txt` sibling files `[12]`, while `electron/convert.js` rejects 6-column YOLO lines as `badBox`).
5. **Predictions overwriting human labels (`#10933`, CVAT, 2026-07-22, closed) `[27]`:** CVAT's `Clean old annotations` toggle wipes manual corrections together with model-generated boxes, leaving users unable to discard only `auto` shapes and keep `manual` work.
6. **Model provenance & re-running multiple models (`#6933`, Label Studio, 2025-01-20, closed) `[29]` & `ModelResponse` `[7]`:** Without explicit `model_version` tracking, switching to a second model silently skips images that already had predictions, and reviewers cannot tell which model produced which box.
7. **Large batch failures, timeouts, and inability to resume (`#9776`, CVAT, 2025-09-01, closed) `[30]` & CVAT cancel `[5]`:** Auto-annotated tasks of ~800–900 images hit `Network Err` during bulk save; monolithic all-or-nothing batch jobs lose progress when interrupted or when one image fails.

---

## 4. Minimal Honest Hook Contract for VERI-ETIKETLEME (No Bundled Model)

### 4.1 Core Principles (Matching `AGENTS.md` and `CODE_MAP.md`)
- **Zero bundled models, zero downloads, zero GPL/AGPL code.** The app never installs Python packages, weights, or runtimes.
- **Main process only:** The renderer never sends file paths and never makes direct external calls. Images are picked via native dialog (folder or COCO/YOLO dataset) in `electron/prelabel-ipc.js`; the Electron-free `electron/prelabel.js` runs in a worker/main async loop.
- **Stage 1 transports (zero npm dependencies):**
  1. **Local HTTP Hook (`http://127.0.0.1:<port>`, loopback-only by default):** Uses Node's built-in `fetch`. Any user-run service (Python FastAPI/Flask, ONNX, PyTorch, RT-DETR, D-FINE, SAM 2, or a thin Label Studio ML `/predict` adapter) implements 2 simple endpoints.
  2. **Optional local command hook (user's Python 3.12 script over JSON-lines stdio):** Same JSON message shape over `stdin`/`stdout` so users do not even need an HTTP server.
  - *Later optional Stage 2 (only with explicit user approval):* `onnxruntime-node` or `onnxruntime-web` for in-app ONNX inference on standard detector heads.

### 4.2 Minimal Request & Response Contract (`schemaVersion: 1`)
1. **Handshake (`GET /info` or stdio `{"op":"info"}`):**
   ```json
   {
     "schemaVersion": 1,
     "modelId": "dfine-s-coco",
     "modelVersion": "1.0.0",
     "runtime": "onnxruntime-directml",
     "tasks": ["bbox"],
     "classes": ["person", "bicycle", "car"]
   }
   ```
   - App validates `schemaVersion === 1`, non-empty `modelId`, `modelVersion`, and unique `classes: string[]`.
   - If the hook is unreachable or invalid, show a clear honest error (`HOOK_UNREACHABLE`, `HOOK_INVALID_RESPONSE`)—never fake detections!
2. **Per-image inference (`POST /predict` or stdio `{"op":"predict", ...}`):**
   - **App sends:**
     ```json
     {
       "schemaVersion": 1,
       "imageId": "train/frame_000001.jpg",
       "width": 1920,
       "height": 1080,
       "mime": "image/jpeg",
       "imageBase64": "...",
       "threshold": 0.35,
       "iouThreshold": 0.45
     }
     ```
     (Image dimensions read via `imageSize()` from `electron/convert.js`—EXIF-aware!)
   - **Hook returns:**
     ```json
     {
       "schemaVersion": 1,
       "modelId": "dfine-s-coco",
       "modelVersion": "1.0.0",
       "detections": [
         {
           "className": "car",
           "score": 0.87,
           "bbox": [120.5, 340.0, 210.0, 95.5],
           "polygon": null
         }
       ]
     }
     ```
   - App validates every detection: finite `score` in `[0, 1]`, `score >= threshold` (re-enforced client-side too), valid `bbox` clipped to `[width, height]` using `convert.js`'s `clipBox` logic, valid optional `polygon` (>= 3 pairs). Invalid items increment `WARNINGS` (`badBox`, `badPolygon`, `unknownClass`, `badScore`).

### 4.3 Storage for Review, Resume, and Protection of Human Labels
- **Never modifies existing human label files.**
- Output goes into a new folder `<source>_prelabels` (`-2`, `-3` ...):
  - **`prelabels.jsonl` (append-only, flushed per image):** One JSON line per completed `imageId` containing `{ imageId, width, height, runId, modelId, modelVersion, threshold, timestamp, detections: [{ category, bbox, polygon?, score, source: "auto", reviewStatus: "pending" }] }`.
  - **Resuming large batches:** Before sending image `i`, if resuming an interrupted folder, skip `imageId` entries already recorded for the same `(modelId, modelVersion, threshold)` in `prelabels.jsonl`. Cancel stops cleanly between images (`AbortSignal`), leaving every completed line valid JSONL.
  - **Export to COCO / YOLO (`convert.js` reuse):**
    - **Review-ready COCO export (`prelabels_coco.json`):** Reuses `writeCoco` structure plus non-breaking metadata (`info.prelabelRuns`, per-annotation `score`, `model_id`, `model_version`, `source: "auto"`, `review_status: "pending"`). When `image-2d` is built later, it loads human labels and pre-labels as separate layers (human edits stay `source: "manual"`, re-running a hook replaces only `source: "auto"` for that `model_id`, preventing CVAT `#10933`!).
    - **YOLO export (explicit opt-in "Export accepted/thresholded as YOLO"):** Filters by threshold, applies `class-map`, then calls `writeYolo` (producing clean 5-column YOLO `.txt` + `data.yaml` without invalid 6th confidence column, while keeping scores in `prelabels.jsonl`).

### 4.4 Direct Reuse of `class-map`
1. `GET /info` returns the hook's `classes` list.
2. The UI feeds that list directly into the `class-map` editor (or loads a saved `class-map.json` preset) with `defaultAction: "drop"` by default—so only classes mapped to the user's project taxonomy are kept.
3. Every pre-label run logs the exact `class-map` snapshot in its run manifest (`run.json`), giving full reproducibility from raw model output -> mapped project class -> reviewed annotation.

---

## Sources Used in This File (Shared Numbering)
- `[4]` Roboflow `Label Assist`: https://docs.roboflow.com/datasets/annotate/annotate/ai-labeling/model-assisted-labeling (checked)
- `[5]` CVAT Automatic Annotation docs: https://docs.cvat.ai/docs/annotation/auto-annotation/automatic-annotation/ (checked)
- `[6]` CVAT Nuclio `function.yaml` + `main.py` + MIT (v2.84.0, 2026-11-24): https://github.com/cvat-ai/cvat/blob/develop/serverless/onnx/WongKinYiu/yolov7/nuclio/function.yaml (checked)
- `[7]` Label Studio ML Backend `/predict` (`api.py`, `response.py`) + Apache-2.0: https://github.com/HumanSignal/label-studio-ml-backend/blob/master/label_studio_ml/api.py (checked)
- `[8]` Ultralytics `auto_annotate` + AGPL-3.0 (v8.4.220, 2026-11-26): https://github.com/ultralytics/ultralytics/blob/main/ultralytics/data/annotator.py (checked)
- `[10]` X-AnyLabeling `yolov8n.yaml` + GPL-3.0 (v4.3.4, 2026-11-26): https://github.com/CVHub520/X-AnyLabeling/blob/main/anylabeling/configs/auto_labeling/yolov8n.yaml (checked)
- `[12]` Autodistill `detection_base_model.py` + Apache-2.0 (v0.1.29, 2024-11-26): https://github.com/autodistill/autodistill/blob/main/autodistill/detection/detection_base_model.py (checked)
- `[13]` ONNX Runtime Node.js (`onnxruntime-node` v1.31.1, MIT): https://onnxruntime.ai/docs/get-started/with-javascript/node.html (checked)
- `[14]` ONNX Runtime DirectML Execution Provider: https://onnxruntime.ai/docs/execution-providers/DirectML-ExecutionProvider.html (checked)
- `[15]` ONNX Runtime WebGPU (`onnxruntime-web` v1.31.1, MIT): https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html (checked)
- `[16]` RT-DETR (`lyuwenyu/RT-DETR`, Apache-2.0): https://github.com/lyuwenyu/RT-DETR (checked)
- `[17]` D-FINE #357 (2026-08-19, closed): https://github.com/Peterande/D-FINE/issues/357 (checked)
- `[18]` YOLOX (`Megvii-BaseDetection/YOLOX`, Apache-2.0): https://github.com/Megvii-BaseDetection/YOLOX (checked)
- `[19]` SAM 2 (`facebookresearch/sam2`, Apache-2.0, pushed 2026-05-30): https://github.com/facebookresearch/sam2 (checked)
- `[20]` SAM 3 (`facebookresearch/sam3`, SAM License 2025-11-19): https://github.com/facebookresearch/sam3/blob/main/LICENSE (checked)
- `[21]` Grounding DINO #466 (2026-10-20, open): https://github.com/IDEA-Research/GroundingDINO/issues/466 (checked)
- `[22]` OWL-ViT (`google/owlvit-base-patch32`, Apache-2.0): https://huggingface.co/google/owlvit-base-patch32 (checked)
- `[27]` CVAT #10933 (2026-07-22, closed): https://github.com/cvat-ai/cvat/issues/10933 (checked)
- `[28]` X-AnyLabeling #786 (2025-01-07, closed): https://github.com/CVHub520/X-AnyLabeling/issues/786 (checked)
- `[29]` Label Studio #6933 (2025-01-20, closed): https://github.com/HumanSignal/label-studio/issues/6933 (checked)
- `[30]` CVAT #9776 (2025-09-01, closed): https://github.com/cvat-ai/cvat/issues/9776 (checked)
