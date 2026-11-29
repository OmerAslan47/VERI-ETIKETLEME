# 3D Data Preparation, Conversion & Annotation: End-User Problem Research

**Date:** 2026-11-28  
**Scope:** End-user complaints and recurring friction when preparing, converting, or annotating 3D point clouds and meshes for 3D bounding boxes, point-cloud segmentation, and mesh labeling. Intended to guide the design of a local desktop data-prep/conversion tool (Electron + Node, optional local Python workers).

**Source Corpus & Access Notes:** Findings are drawn from 40 opened primary sources (34 GitHub issues across 14 repositories, 2 CloudCompare forum threads, 2 GIS StackExchange questions, and 2 Stack Overflow questions). Thirty-six sources are from 2024–2026; four earlier landmark issues (2021–2023) are marked with their year. Direct HTTP requests to G2, Capterra, TrustRadius, and Reddit JSON endpoints returned HTTP 403, so no pages from those sites were opened or cited; any observation extrapolated beyond the opened corpus is explicitly marked `INFERRED`.

---

## 1. Problem Categories (Ranked by Frequency)

### 1. Format Incompatibility, Attribute Loss & Precision Truncation

Users routinely move 3D assets across acquisition software, inspection tools, annotation UIs, and ML dataloaders (`.las`/`.laz`, `.e57`, `.pcd`, `.ply`, `.bin`, `.npy`), and nearly every boundary drops or corrupts non-XYZ fields. Custom scalar dimensions such as LiDAR `intensity`, `classification`, `timestamp`, packed `rgb`, or custom per-point labels are silently stripped on read/write, coerced into narrower numeric types (causing integer/double overflow), or misaligned across readers. Because most tools emit no warning when discarding or downcasting fields, users discover corrupted training features only after labeling or model failure.

- **Tools affected:** Open3D, CloudCompare, PDAL, laspy, QGIS, SUSTechPOINTS, PotreeConverter.
- **Concrete examples:**
  - **Open3D** (`https://github.com/isl-org/Open3D/issues/6642`, 2024-02-06): A user writing custom `intensities` via the tensor API found attributes persisted in `.ply` exports but disappeared silently when writing `.pcd` files, despite the call succeeding.
  - **CloudCompare** (`https://github.com/CloudCompare/CloudCompare/issues/2045`, 2024-07-29): Importing LAS files containing standard `double` or `uint64` scalar fields forces conversion to 32-bit `float`, causing value overflow and unusable attribute displays (11 comments).
  - **PDAL** (`https://github.com/PDAL/PDAL/issues/4456`, 2024-07-23): PDAL did not unpack the PCD format's 4-byte packed `rgb` field into standard `Red`, `Green`, and `Blue` dimensions, dropping color during conversion.
  - **laspy / QGIS** (`https://github.com/laspy/laspy/issues/311`, 2024-05-02): Custom extra-byte attributes written to LAZ files via `laspy` appeared shuffled into the wrong columns when loaded in QGIS, varying with attribute count and OS.
- **Frequency:** **High** — Appeared across almost every library and tool surveyed (Open3D, CloudCompare, PDAL, laspy, SUSTechPOINTS); format boundaries are touched on every single 3D prep workflow.

---

### 2. Coordinate Frame, Bounding-Box & CRS/Offset Mismatches

Every major 3D ecosystem uses different conventions for axes (`X-forward/Y-left/Z-up` vs camera `X-right/Y-down/Z-forward`), yaw sign (clockwise vs counterclockwise), box dimension ordering (`l, w, h` vs `w, l, h`), and bounding-box origin (center vs bottom-center). Geospatial data adds horizontal/vertical CRS definitions and large-coordinate global shifts (UTM/State Plane) that break 32-bit viewers or fail strict GDAL compound-CRS validation. Small mismatches produce boxes that look plausible in one viewer yet train to near-zero accuracy or render backwards in another.

- **Tools affected:** MMDetection3D, OpenPCDet, Xtreme1/BasicAI, CloudCompare, PDAL, Datumaro, labelCloud.
- **Concrete examples:**
  - **MMDetection3D vs. OpenPCDet** (`https://github.com/open-mmlab/mmdetection3d/issues/443`, 2021-04-14, **[2021]**): Users uncovered that MMDetection3D rotated LiDAR boxes clockwise around Z while OpenPCDet rotated counterclockwise (11 comments), a convention split that later drove MMDetection3D's breaking v1.0 coordinate-system refactor.
  - **CloudCompare** (`https://github.com/CloudCompare/CloudCompare/issues/1979`, 2024-03-08): Using "Apply to global coordinates" before saving as `.pcd` produced an identical output regardless of whether the global option was enabled, while round-tripping through `.txt` yielded different coordinates (12 comments).
  - **PDAL / GDAL** (`https://gis.stackexchange.com/questions/486842/pdal-readers-las-error-returning-gdal-failure-1-components-of-the-compound-cr`, 2024-10-15): Translating public LidarBC `.laz` tiles to `.las` failed with a GDAL compound-CRS error (`"components of the compound CRS do not belong to one of the allowed combinations"`).
  - **Xtreme1 / BasicAI** (`https://github.com/xtreme1-io/xtreme1/issues/308`, 2024-12-25): A user building a LiDAR-only KITTI dataset spent an 8-comment thread trying to determine the exact coordinate and box-parameter conversion between BasicAI LiDAR Fusion JSON and KITTI 3D detection labels.
- **Frequency:** **High** — Coordinate and yaw/CRS mismatches are one of the highest-comment recurring failure modes across both robotics/AV frameworks and geospatial pipelines.

---

### 3. Large-File Performance, RAM Exhaustion & Viewer Crashes

Real LiDAR and photogrammetry datasets routinely span hundreds of millions of points per scan or thousands of sequential frames per drive, but desktop libraries and browser-based annotation UIs often assume full in-memory loads or hit 32-bit size limits. Users encounter hard crashes (segfaults, vector-size limits above 2 GB, browser tab OOMs after ~200 frames) and multi-hour loading stalls even on high-RAM workstations. Web-based 3D annotators frequently fail to dispose GPU/JS buffers when scrubbing sequences.

- **Tools affected:** Open3D, CloudCompare, CVAT, SUSTechPOINTS, laspy, PotreeConverter.
- **Concrete examples:**
  - **Open3D** (`https://github.com/isl-org/Open3D/issues/7402`, 2026-01-15): Loading a ~1.2-billion-point binary `.pcd` with a custom `labels` field via `o3d.t.io.read_point_cloud` crashed with a segmentation fault on a machine with 600+ GB RAM; the legacy API could read it only by dropping custom fields.
  - **CloudCompare** (`https://github.com/CloudCompare/CloudCompare/issues/2014`, 2024-05-21): Exporting point clouds larger than ~2 GB on disk to `.pcd` crashed inside C++ `std::vector` allocation even when system RAM was plentiful.
  - **SUSTechPOINTS** (`https://github.com/naurril/SUSTechPOINTS/issues/220`, 2024-08-22): Opening a folder with 1,000+ `.pcd` frames crashed the browser around frame 200 even with preloading disabled, because previously viewed point clouds were not freed from memory.
  - **CVAT** (`https://github.com/cvat-ai/cvat/issues/7325`, 2024-01-05): After creating a local 3D `.pcd` annotation task following official docs, the user reported the point cloud remained stuck loading for nearly two hours.
- **Frequency:** **High** — Replicated across C++ desktop tools, Python loaders, and WebGL annotators whenever files exceed a few gigabytes or sequences exceed a few hundred frames.

---

### 4. Export/Import Friction & Labeling-to-Training Pipeline Gaps

Even when point clouds load and annotate cleanly, handing labels off to a 3D detector or dataset manager is brittle. Frameworks expect rigid directory trees, undocumented `.pkl` metadata databases, and strict KITTI/nuScenes field layouts (including dummy camera calibration matrices for LiDAR-only datasets). Export scripts from annotation tools regularly break downstream dataloaders, and documented integrations between dataset managers and 3D annotators fail out of the box.

- **Tools affected:** MMDetection3D, OpenPCDet, SUSTechPOINTS, Xtreme1, FiftyOne, CVAT, Datumaro.
- **Concrete examples:**
  - **MMDetection3D** (`https://github.com/open-mmlab/mmdetection3d/issues/2605`, 2023-06-13, **[2023]**): Following the official custom-dataset documentation triggered `"NotImplementedError: Don't support custom dataset"` because `tools/create_data.py` lacked a `custom` option, drawing 17 reactions and 40 comments continuing into January 2025.
  - **SUSTechPOINTS -> OpenPCDet** (`https://github.com/naurril/SUSTechPOINTS/issues/193`, 2024-04-18): KITTI-format annotations exported from SUSTechPOINTS crashed OpenPCDet training with `"ValueError: need at least one array to stack"` while official KITTI files trained normally.
  - **OpenPCDet** (`https://github.com/open-mmlab/OpenPCDet/issues/1660`, 2024-09-10): A user preparing a custom point cloud dataset in KITTI format following the repository's tutorial still hit batch-dimension failures during DataLoader execution.
  - **FiftyOne -> CVAT** (`https://github.com/voxel51/fiftyone/issues/5634`, 2025-03-24): Calling `.annotate()` on a grouped 3D `.pcd` dataset failed despite FiftyOne's documentation explicitly describing 3D CVAT integration.
- **Frequency:** **High** — Bridging the gap from custom labeled scans to training frameworks generated some of the longest multi-year issue threads in the ML repos surveyed.

---

### 5. Installation, Dependency Conflicts & Platform-Specific Breakage

The 3D Python/C++ toolchain suffers severe binary fragility across Python minor versions, NumPy 2.x ABI breaks, CUDA/PyTorch/spconv/mmcv matrices, CMake upgrades, and OS graphics stacks (OpenGL/Wayland/WSL2/Windows). Users spend hours or days resolving wheel mismatches, broken native build scripts, or missing GPU drivers before converting a single scan. Windows and non-x86 environments are disproportionately affected.

- **Tools affected:** MMDetection3D, Open3D, OpenPCDet, labelCloud, PotreeConverter, laspy, CloudCompare, PDAL.
- **Concrete examples:**
  - **MMDetection3D** (`https://github.com/open-mmlab/mmdetection3d/issues/2759`, 2023-10-04, **[2023]**): A viral complaint (105 reactions, 16 comments) lambasted undocumented `mmcv`/PyTorch version coupling, `openmim` install failures, and broken quickstart inference demos.
  - **Open3D** (`https://github.com/isl-org/Open3D/issues/7318`, 2025-08-02): Lack of prebuilt Python 3.13 wheels drew 42 reactions and 15 comments from users blocked from upgrading downstream packages once Python 3.12 entered security-only maintenance.
  - **OpenPCDet** (`https://github.com/open-mmlab/OpenPCDet/issues/1677`, 2024-10-30): Installing the Waymo dataset toolkit just to build `.pkl` dataset indices crashed the rest of the environment's dependencies.
  - **labelCloud** (`https://github.com/ch-sa/labelCloud/issues/157`, 2024-02-01): Even after installing all listed dependencies cleanly, loading point clouds threw repeated `OpenGL Error 1283` faults and rendered a blank viewport.
- **Frequency:** **High** — Installation and ABI breakage drew the highest single-issue reaction counts in the entire corpus (105 reactions on MMDetection3D `#2759`, 42 on Open3D `#7318`).

---

### 6. 3D Annotation UX Gaps (Per-Point Segmentation, Sparse Clouds & Sequence Propagation)

Open-source 3D annotation tools remain largely built around 3D cuboids for dense autonomous-driving LiDAR frames. Users who need per-point semantic/instance segmentation, work with sparse or non-automotive scans, or annotate long temporal sequences hit missing primitives: no 3D brush/lasso segmentation tools, no adjustable point size for sparse clouds, and no label copy/propagation across sequential frames. Workarounds—such as encoding semantic labels into RGB channels—destroy the underlying color or reflectance data annotators need to see.

- **Tools affected:** CVAT, Xtreme1, FiftyOne, labelCloud, QGIS.
- **Concrete examples:**
  - **CVAT** (`https://github.com/cvat-ai/cvat/issues/8318`, 2024-08-18): Users annotating LiDAR for detection requested 3D semantic segmentation masks in the 3D workspace (4 reactions), noting CVAT lacked point-level segmentation.
  - **FiftyOne** (`https://github.com/voxel51/fiftyone/issues/4204`, 2024-03-26): Because point-cloud `Segmentation` primitives are not natively rendered, users had to bake semantic labels into RGB channels—preventing simultaneous inspection of LiDAR intensity/reflectance (5 comments).
  - **CVAT** (`https://github.com/cvat-ai/cvat/issues/9461`, 2025-05-24): Annotators working with sparse point clouds requested an adjustable point-size slider because default points were too faint to judge object boundaries accurately.
  - **Xtreme1** (`https://github.com/xtreme1-io/xtreme1/issues/221`, 2024-03-15): Local community-edition users lacked even a basic copy-labels-to-next-frame action for sequential LiDAR datasets (11 comments).
- **Frequency:** **High** — Appears consistently across every general-purpose 3D annotator surveyed, especially for segmentation and sequential labeling workflows.

---

### 7. Silent Conversion Bugs & Data-Corruption Edge Cases

Beyond intentional schema differences, users frequently hit outright bugs in exporters, filters, and decompression backends that silently corrupt geometry or annotations. Swapped width/height dimensions, incremental height drift across save/reload cycles, malformed voxel-filter grids, and strict buffer errors on valid vendor LAZ files force users to visually audit every converted batch.

- **Tools affected:** Datumaro, labelCloud, PDAL, laspy, PotreeConverter.
- **Concrete examples:**
  - **Datumaro** (`https://github.com/open-edge-platform/datumaro/issues/1578`, 2024-08-01): The KITTI tracklet exporter swapped `h` and `w` (`scale[1]` vs `scale[0]`) relative to `Cuboid3D` dimensions, silently producing distorted 3D boxes.
  - **labelCloud** (`https://github.com/ch-sa/labelCloud/issues/163`, 2024-06-19): Repeatedly switching between two labeled scenes caused bounding boxes to gradually drift in height on every reload cycle (9 comments).
  - **PDAL** (`https://github.com/PDAL/PDAL/issues/4678`, 2025-04-10): Running `filters.voxelcentroidnearestneighbor` with `cell=2` on a LAZ file containing extra-byte blocks produced visibly mis-aligned voxel grid artifacts (7 comments).
  - **laspy** (`https://github.com/laspy/laspy/issues/330`, 2024-12-03): Reading real-world compressed `.laz` streams with the `lazrs` backend failed with `"LazrsError: failed to fill whole buffer"`, halting batch conversion scripts.
- **Frequency:** **Medium** — Less ubiquitous than schema mismatches, but severe because silent bugs (swapped box axes, height drift) poison training labels without throwing exceptions.

---

### 8. Multi-Sensor Calibration, Projection Drift & 2D–3D Fusion Pain

Most autonomous-driving, robotics, and mapping projects combine LiDAR with one or more RGB (or 360° panoramic) cameras so annotators can verify small or distant objects visually. Translating sensor extrinsics/intrinsics (row-major vs column-major, camera-to-LiDAR vs LiDAR-to-camera inversion, distortion models, timestamp sync) into each tool's bespoke calibration JSON regularly produces wildly displaced 2D wireframe overlays or sub-meter projection shifts. Tools also lag behind non-pinhole cameras (e.g., 360° rigs).

- **Tools affected:** Xtreme1/BasicAI, CVAT, SUSTechPOINTS, labelCloud, custom Python/Open3D pipelines.
- **Concrete examples:**
  - **Xtreme1 / BasicAI** (`https://github.com/xtreme1-io/xtreme1/issues/292`, 2024-10-28): Adding a camera extrinsic matrix to fuse LiDAR and RGB produced `"a really crazy position"` with no built-in way to debug matrix conventions, generating the repo's most-commented 2024 issue (22 comments).
  - **LiDAR-to-2D Pipeline** (`https://stackoverflow.com/questions/77807199/shift-in-2dimage-when-converting-from-lidar-point-cloud-to-2d-image`, 2024-01-12): Mapping a LiDAR point cloud onto 2D imagery resulted in a persistent 0.5–1.0 meter shift, causing LiDAR-derived polygons and RGB images not to align.
  - **CVAT** (`https://github.com/cvat-ai/cvat/issues/10416`, 2026-03-26): Road-inspection teams using Ladybug 360° panoramic cameras alongside LiDAR could not overlay LiDAR onto panoramic views for joint annotation (4 reactions).
- **Frequency:** **Medium** — Affects every multi-sensor robotics/AV workflow; single-sensor pure-LiDAR or pure-mesh users bypass it, keeping overall frequency below universal format/RAM issues.

---

### 9. Data Size, Compression, Tiling & Spatial-Index Friction

Working with multi-gigabyte point clouds requires compression (`.laz`), spatial indexing (COPC, Potree octrees), or chunked streaming, yet support across tools is fragmented. Writing COPC is unsupported in popular Python libraries like `laspy`, octree converters fail silently above ~40 GB, chunked out-of-core filtering is awkward to write correctly, and multi-station archival formats like `.e57` suffer pose/origin anomalies on import.

- **Tools affected:** PotreeConverter, laspy, CloudCompare, PDAL.
- **Concrete examples:**
  - **PotreeConverter** (`https://github.com/potree/PotreeConverter/issues/672`, 2025-01-06): Converting 40–60 GB Metashape point clouds to Potree octrees terminated with incomplete output, whereas a 19 GB classified cloud converted cleanly.
  - **laspy** (`https://gis.stackexchange.com/questions/480878/writing-copc-is-not-supported-laspy`, 2024-05-05): Updating per-point `classification` labels on a COPC file and writing it back raised `"NotImplementedError: Writing COPC is not supported"`.
  - **laspy** (`https://stackoverflow.com/questions/79254930/how-to-properly-and-efficiently-read-and-filter-a-las-file-to-memory-in-chunks`, 2024-12-05): Filtering subsets of 300-million-point `.las` files overwhelmed RAM when read wholesale, leaving users struggling to stream and filter chunks cleanly in memory.
  - **CloudCompare** (`https://www.cloudcompare.org/forum/viewtopic.php?t=7894`, 2026-09-23): Importing three `.e57` scans reported success, yet only a tiny speck appeared offset from the rotation origin with no obvious recovery via origin reset.
- **Frequency:** **Medium** — Concentrated in aerial mapping, photogrammetry, and terrestrial laser scanning (TLS), where raw captures routinely exceed 10–50 GB.

---

### 10. 3D Mesh Preparation, Texture/UV Loss & Lack of Mesh Labeling Tools

Compared to LiDAR point clouds, textured 3D meshes (`.obj`, `.ply`, `.glb`/`.gltf`) are second-class citizens across open-source 3D annotation and prep ecosystems. Major labeling platforms like CVAT do not support annotating 3D mesh models directly, forcing users into awkward point-sampling workarounds. Meanwhile, desktop and Python mesh tools routinely break multi-material `.mtl`/UV references during export or drop textures altogether after basic geometry edits.

- **Tools affected:** CVAT, Open3D, CloudCompare.
- **Concrete examples:**
  - **CVAT** (`https://github.com/cvat-ai/cvat/issues/6900`, 2023-09-26, **[2023]**): Users generating 3D image models/meshes asked how to annotate them in 3D space and found CVAT's 3D mode does not natively annotate mesh geometries (9 comments).
  - **Open3D** (`https://github.com/isl-org/Open3D/issues/6954`, 2024-09-09): Exporting a triangle mesh with multiple textures to `.obj` saved the image files (`test_0.png`, `test_1.png`) but wrote only a single `usemtl test_0` entry, breaking multi-texture rendering.
  - **CloudCompare** (`https://www.cloudcompare.org/forum/viewtopic.php?t=7886`, 2026-09-16): Deleting an unwanted slice from the Cross Section tool permanently stripped the texture from the original `.obj` mesh, requiring a full restart and reload.
- **Frequency:** **Medium** — Smaller issue volume than LiDAR point clouds in the surveyed repos, but represents an acute tooling desert for teams trying to prepare and label textured meshes (`INFERRED` from the scarcity of dedicated mesh-labeling threads across CVAT, Xtreme1, labelCloud, and SUSTechPOINTS).

---

### 11. Licensing Boundaries, Self-Hosting Friction & Commercial Feature Gating

Teams trying to keep proprietary or sensitive 3D scans local face two related obstacles: unclear open-vs-commercial licensing boundaries in legacy geospatial tools (e.g., point-count caps in LAStools wrappers) and "open-core" gating in 3D labeling platforms where productivity features (sequence tracking, label propagation, enterprise auth) are withheld from community editions or break during self-hosted deployment.

- **Tools affected:** LAStools (via QGIS), Xtreme1/BasicAI, CVAT. *(Note: commercial SaaS review portals G2, Capterra, and TrustRadius returned HTTP 403 and were not opened; commercial pricing/egress dissatisfaction on SaaS platforms is therefore `INFERRED` rather than directly cited here.)*
- **Concrete examples:**
  - **LAStools** (`https://github.com/LAStools/LAStools/issues/222`, 2024-11-08): Users attempting simple LAS file merging via QGIS hit conflicting guidance—whether `lasmerge` is open-source or triggers closed-source commercial licensing above 3 million points.
  - **Xtreme1** (`https://github.com/xtreme1-io/xtreme1/issues/221`, 2024-03-15): Local users noted that frame-to-frame box tracking/copying existed in BasicAI's cloud product but was explicitly withheld from the open-source community edition (11 comments).
  - **Xtreme1** (`https://github.com/xtreme1-io/xtreme1/issues/272`, 2024-07-26): Running the full Vite + Spring Boot/JWT stack locally produced `401` login and registration failures (12 comments), showing the operational friction of self-hosting web-service labelers for single-machine work.
- **Frequency:** **Low** (in open-source bug trackers; `INFERRED` to be **Medium** in enterprise/commercial adoption where SaaS pricing and data-residency rules matter more, since review portals could not be opened directly).

---

## 2. What Users Ask For (Recurring Feature Requests)

1. **Per-point 3D semantic/instance segmentation without destroying color or intensity:** Users repeatedly ask for native 3D point-level segmentation masks/brushes alongside cuboids, stored as independent label channels rather than baked into RGB ([2], [32]).
2. **One-click, verified dataset conversion to ML training formats (KITTI, nuScenes, OpenPCDet, MMDet3D):** Users want turnkey preparation pipelines that handle LiDAR-only datasets, box dimension/yaw conversion, and `.pkl`/index validation without writing custom glue scripts ([9], [12], [24], [26], [31], [33]).
3. **Lossless schema and attribute preservation across format conversions:** Users ask for explicit preservation of `float64`/`uint64` fields, `intensity`, packed PCD `rgb`, and extra-byte custom attributes when translating between LAS/LAZ, PCD, PLY, and E57 ([14], [16], [22], [29]).
4. **Streaming / out-of-core processing and spatial-index output for huge clouds:** Users need chunked filtering, tiling, COPC/LAZ read-write, and >2 GB / >100M-point conversion without exhausting RAM or crashing desktop/web viewers ([13], [19], [21], [28], [37], [39]).
5. **Interactive calibration & coordinate-frame preview/debugger:** Before uploading or training, users want visual verification of camera-to-LiDAR extrinsics, axis conventions, global shift/CRS offsets, and yaw direction—including support for 360° panoramic cameras ([4], [8], [20], [23], [40]).
6. **Sequence-level productivity features locally (no cloud paywall):** Users ask for frame-to-frame label copying, box propagation/tracking, and adjustable point sizing for sparse clouds in local/offline tools ([3], [6]).
7. **Native 3D mesh annotation and texture-safe geometry editing:** Users producing photogrammetric or reconstructed 3D meshes want direct mesh labeling and cropping/export tools that preserve multi-material `.mtl` references and UV textures ([5], [17], [35]).
8. **Zero-setup local desktop packaging:** Users frustrated by `mmcv`/CUDA/Python-wheel/CMake/Spring-Boot setup want prepackaged local binaries that work reliably on Windows without manual dependency wrangling ([7], [10], [18], [25], [27]).

---

## 3. Top 5 Problems a New Local Tool Should Solve First

Designed specifically for a **local Electron + Node desktop app with optional local Python workers** feeding a 3D labeling module (3D boxes, point-cloud segmentation, mesh labeling):

### 1. Lossless, Schema-Audited Format Conversion (LAS/LAZ/E57/PCD/PLY/BIN + OBJ/GLB/PLY Meshes)
- **Why solve first:** Format incompatibility and silent attribute loss is the single most universal failure point across every 3D stack ([14], [16], [22], [29], [31]).
- **What the tool should do:** Inspect every input header before conversion, show an explicit attribute/dtype mapping table (`x, y, z`, `intensity`, `rgb`, `classification`, custom extra bytes, mesh materials/UVs), refuse silent truncation (`float64`/`uint64` -> `float32`, dropped intensity, single-material OBJ collapse), and emit a machine-readable schema manifest alongside the converted asset so downstream labeling and export never guess column order.

### 2. Visual Coordinate-Frame, CRS/Global-Shift & Box-Convention Normalizer
- **Why solve first:** Coordinate, CRS, offset, and yaw mismatches silently ruin training datasets and waste days of debugging across MMDet3D, OpenPCDet, KITTI, nuScenes, and geospatial LAS/E57 pipelines ([8], [9], [20], [23], [36], [38]).
- **What the tool should do:** Automatically detect large geospatial coordinates (UTM/State Plane) and store a reversible `global_shift` sidecar instead of corrupting precision; provide preset, visually previewable axis/yaw/box-origin profiles (`KITTI camera`, `OpenPCDet LiDAR`, `MMDet3D v1.x`, `nuScenes`, `local Z-up`) with an interactive 3D gizmo showing forward/left/up arrows and a sample oriented cuboid before committing a batch conversion.

### 3. Streaming Out-of-Core Tiling, Chunking & LOD Preparation for Massive Clouds
- **Why solve first:** Both C++ tools and browser/Electron WebGL views choke on >2 GB PCDs, 100M+ point LAS/LAZ scans, and 200+ frame sequences ([1], [13], [19], [21], [28], [39]). Because the app itself runs an Electron renderer, failing to tile/decimate upfront will immediately break its own 3D labeling canvas.
- **What the tool should do:** Stream-read LAS/LAZ/PCD/E57 in bounded memory chunks inside a native/Python worker, automatically generate spatial tiles or octree/LOD caches for smooth WebGL display (plus explicit memory eviction between frames in sequence mode), and keep an exact lossless link back to original point indices so segmentation labels map cleanly onto the full-resolution source cloud on export.

### 4. Turnkey, Pre-Validated Export Bridges (Labeling Module -> Training Frameworks & Datasets)
- **Why solve first:** Users repeatedly succeed at labeling only to crash inside OpenPCDet, MMDetection3D, or Datumaro due to subtle formatting bugs (swapped `h`/`w`, missing empty-frame handling, missing dummy calibration files for LiDAR-only data, or height drift across reloads) ([9], [11], [12], [24], [26], [31], [33]).
- **What the tool should do:** Ship deterministic, unit-tested round-trip exporters for KITTI, nuScenes-style, OpenPCDet custom, SemanticKITTI/per-point `.bin`/`.las` classification, and mesh-label formats—paired with a built-in pre-flight validator that checks box bounds, NaN/Inf points, non-empty arrays, and round-trip coordinate identity (`load -> save -> load` zero drift).

### 5. Zero-Dependency Local Packaging + Built-In Multi-Sensor Calibration & Mesh-Texture Checker
- **Why solve first:** Dependency/install breakage (Python wheels, NumPy 2 ABI, CUDA, OpenGL, self-hosted server auth) is the highest-emotion barrier to adopting existing tools ([7], [10], [18], [25], [27]), while calibration debugging ([8], [40]) and texture-preserving mesh ingestion ([5], [17], [35]) immediately differentiate a local desktop tool from cuboid-only LiDAR web apps.
- **What the tool should do:** Bundle core conversion and validation without requiring users to compile C++ or maintain conda/CUDA stacks (isolating optional Python workers in a managed/validated runtime with clear preflight diagnostics), include an interactive 2D-image-over-3D-cloud projection slider to verify camera extrinsics before labeling, and treat textured meshes (`.obj`/`.glb`/`.ply` with multi-material UVs preserved) as first-class citizens alongside point clouds.

---

## 4. Sources

1. `https://github.com/cvat-ai/cvat/issues/7325` — 2024-01-05
2. `https://github.com/cvat-ai/cvat/issues/8318` — 2024-08-18
3. `https://github.com/cvat-ai/cvat/issues/9461` — 2025-05-24
4. `https://github.com/cvat-ai/cvat/issues/10416` — 2026-03-26
5. `https://github.com/cvat-ai/cvat/issues/6900` — 2023-09-26 *(older than 2024)*
6. `https://github.com/xtreme1-io/xtreme1/issues/221` — 2024-03-15
7. `https://github.com/xtreme1-io/xtreme1/issues/272` — 2024-07-26
8. `https://github.com/xtreme1-io/xtreme1/issues/292` — 2024-10-28
9. `https://github.com/xtreme1-io/xtreme1/issues/308` — 2024-12-25
10. `https://github.com/ch-sa/labelCloud/issues/157` — 2024-02-01
11. `https://github.com/ch-sa/labelCloud/issues/163` — 2024-06-19
12. `https://github.com/naurril/SUSTechPOINTS/issues/193` — 2024-04-18
13. `https://github.com/naurril/SUSTechPOINTS/issues/220` — 2024-08-22
14. `https://github.com/PDAL/PDAL/issues/4456` — 2024-07-23
15. `https://github.com/PDAL/PDAL/issues/4678` — 2025-04-10
16. `https://github.com/isl-org/Open3D/issues/6642` — 2024-02-06
17. `https://github.com/isl-org/Open3D/issues/6954` — 2024-09-09
18. `https://github.com/isl-org/Open3D/issues/7318` — 2025-08-02
19. `https://github.com/isl-org/Open3D/issues/7402` — 2026-01-15
20. `https://github.com/CloudCompare/CloudCompare/issues/1979` — 2024-03-08
21. `https://github.com/CloudCompare/CloudCompare/issues/2014` — 2024-05-21
22. `https://github.com/CloudCompare/CloudCompare/issues/2045` — 2024-07-29
23. `https://github.com/open-mmlab/mmdetection3d/issues/443` — 2021-04-14 *(older than 2024)*
24. `https://github.com/open-mmlab/mmdetection3d/issues/2605` — 2023-06-13 *(older than 2024)*
25. `https://github.com/open-mmlab/mmdetection3d/issues/2759` — 2023-10-04 *(older than 2024)*
26. `https://github.com/open-mmlab/OpenPCDet/issues/1660` — 2024-09-10
27. `https://github.com/open-mmlab/OpenPCDet/issues/1677` — 2024-10-30
28. `https://github.com/potree/PotreeConverter/issues/672` — 2025-01-06
29. `https://github.com/laspy/laspy/issues/311` — 2024-05-02
30. `https://github.com/laspy/laspy/issues/330` — 2024-12-03
31. `https://github.com/open-edge-platform/datumaro/issues/1578` — 2024-08-01
32. `https://github.com/voxel51/fiftyone/issues/4204` — 2024-03-26
33. `https://github.com/voxel51/fiftyone/issues/5634` — 2025-03-24
34. `https://github.com/LAStools/LAStools/issues/222` — 2024-11-08
35. `https://www.cloudcompare.org/forum/viewtopic.php?t=7886` — 2026-09-16
36. `https://www.cloudcompare.org/forum/viewtopic.php?t=7894` — 2026-09-23
37. `https://gis.stackexchange.com/questions/480878/writing-copc-is-not-supported-laspy` — 2024-05-05
38. `https://gis.stackexchange.com/questions/486842/pdal-readers-las-error-returning-gdal-failure-1-components-of-the-compound-cr` — 2024-10-15
39. `https://stackoverflow.com/questions/79254930/how-to-properly-and-efficiently-read-and-filter-a-las-file-to-memory-in-chunks` — 2024-12-05
40. `https://stackoverflow.com/questions/77807199/shift-in-2dimage-when-converting-from-lidar-point-cloud-to-2d-image` — 2024-01-12
