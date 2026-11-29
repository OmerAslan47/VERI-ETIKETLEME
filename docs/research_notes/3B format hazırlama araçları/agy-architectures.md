# Modern Architectures, Formats, and Papers for 3D Data Preparation (2023–2026)

*Research notes for designing a local 3D data-preparation pipeline in **Electron 45 + Node 24** (main process + `worker_threads`, optional local Python workers, native file dialogs, **three.js** renderer) feeding a 3D labeling module (3D bounding boxes, point-cloud segmentation, mesh labeling).*

*Known runtime constraints measured/assumed for the target app: Node 24 `buffer.constants.MAX_STRING_LENGTH` is 536,870,888 bytes (~512 MiB), V8 worker heaps top out near 4 GiB, WebAssembly 32-bit linear memory caps at 2–4 GiB (`INFERRED`), and WebGPU's default `maxBufferSize` limit is 256 MiB [40]. Whole-file text/JSON parsing or monolithic geometry buffers do not scale.*

*Verification note: Versions, release dates, licenses, and technical specifications below were verified directly against primary repositories, package registries (npm, PyPI, crates.io), arXiv/Crossref metadata, and specification documents as of **2026-11-28**. Any extrapolation or engineering judgment not directly stated in a cited source is explicitly tagged **`INFERRED`**.*

---

## 1. Technologies

### 1.1 Cloud-Optimized and Streamable Point Cloud Storage

#### COPC (Cloud Optimized Point Cloud — LAZ 1.4)
- **What it is:** A single-file, range-readable specialization of LAZ 1.4 (LAS Point Data Record Formats 6, 7, or 8) that stores point data in variably sized LAZ chunks organized as a clustered spatial octree, indexed via a `copc` Variable Length Record (`info` VLR) and hierarchy page Extended VLRs (`hierarchy` EVLRs) [1].
- **Problem it solves (why modern):** Eliminates both sequential full-file scans (plain LAS/LAZ) and the millions-of-tiny-files explosion of directory-based octrees (EPT, Potree 1.x). Any LAZ 1.4 reader still reads it sequentially for backwards compatibility, while COPC-aware readers fetch only the octree nodes intersecting a frustum or bounding box via byte-range reads [1].
- **Maturity & adoption (2025–2026):** COPC Specification v1.0 (published 2021; spec repo actively maintained through 2026-08-18) is the de facto single-file cloud-native point cloud standard, natively supported by PDAL (`readers.copc` / `writers.copc`), QGIS, CloudCompare, `copc.js`, and `loaders.gl` [1, 13, 16, 37, 38].
- **License:** Specification & reference repo under **MIT** [1]; underlying LAZ codecs are Apache-2.0 (`LASzip` 3.5.0, `laz-perf` 3.4.0, `laz-rs` 0.14.0) [3, 4, 5].
- **Fit for local Electron/Node/worker app:** **Excellent primary storage & streaming viewing format (`INFERRED`).** Reading local `.copc.laz` files via Node `fs.promises.FileHandle.read(buf, offset, len, pos)` in a `worker_threads` worker using `copc.js` + `laz-perf` WASM avoids loading multi-GB files into memory and transfers decoded `Float32Array`/`Uint8Array` chunks zero-copy over `MessagePort` to the three.js renderer [1, 3, 37, 39]. Writing/indexing raw LAS/LAZ into COPC is best offloaded to a native binary (`PDAL` or `untwine`) or Python worker (`INFERRED`).

#### EPT / Entwine (Entwine Point Tile)
- **What it is:** A directory-based hierarchical octree storage layout (`ept.json`, `ept-hierarchy/*.json`, and per-node LAZ/binary point files) plus the C++ `entwine` indexer that builds it [2].
- **Problem it solves (why modern):** Pioneered lossless, out-of-core, spatially indexed octree streaming over HTTP for multi-billion-point geospatial archives (e.g., USGS 3DEP) prior to COPC [2].
- **Maturity & adoption (2025–2026):** Mature and still maintained (`connormanning/entwine` v3.2.1 released 2025-10-15; commits through 2026-11-16), but largely superseded by single-file COPC for new datasets due to filesystem and object-store metadata overhead from thousands of small node files [1, 2].
- **License:** **LGPL-2.0** (with embedded BSD components) [2].
- **Fit for local Electron/Node/worker app:** **Ingest-only (read compatibility), not recommended as an internal cache format (`INFERRED`).** Local Windows NTFS performance degrades sharply when creating/deleting tens of thousands of tiny EPT node files (`INFERRED`). Readers exist in PDAL and JS (`loaders.gl`), but new app outputs should target COPC instead [1, 13, 38].

#### LAZ Codecs: `laz-perf`, `lazrs`, and `LASzip`
- **What they are:** Three independent implementations of the lossless arithmetic/predictive LASzip compression scheme for `.laz` and `.copc.laz` point clouds:
  - **`LASzip`**: Reference C++ library (rapidlasso/LASzip) [5].
  - **`laz-perf`**: Clean-room C++ library by Hobu Inc., built for portability and Emscripten WebAssembly compilation [3].
  - **`lazrs` (`laz-rs`)**: Pure-Rust implementation with Rayon chunk-level parallel decoding and Python bindings (`lazrs` used by `laspy`) [4].
- **Problem they solve (why modern):** Raw `.las` point clouds are 5–10x larger than `.laz`; chunked LAZ 1.4 decompression allows random-access decoding of individual octree nodes without decompressing preceding chunks [1, 4]. `laz-perf` unlocks browser/Node WASM decoding, while `lazrs` unlocks memory-safe multi-core chunk parallelism [3, 4].
- **Maturity & adoption (2025–2026):**
  - `LASzip` v3.5.0 (2025-12-08) — reference C++ backend in PDAL/GDAL/CloudCompare [5, 13].
  - `laz-perf` C++ v3.4.0 (2023-08-23; repo active 2026-10-18); npm `laz-perf` v0.0.7 (2025-02-19) — standard WASM backend for `copc.js` and `loaders.gl` [3, 37, 38].
  - `laz-rs` Rust crate `laz` v0.14.0 (2026-11-15); PyPI `lazrs` v0.9.0 (2026-11-16; powers `laspy` v2.7.0, 2026-01-14) — fast growing default in Python/Rust pipelines [4].
- **License:** `LASzip` **Apache-2.0** [5]; `laz-perf` **Apache-2.0** [3]; `laz-rs` crate **Apache-2.0** (Python `lazrs` wheel lists **MIT** on PyPI) [4]. *(Contrast with proprietary `LAStools` CLI suite — see Section 4.)*
- **Fit for local Electron/Node/worker app:**
  - **Node worker / browser decode:** `laz-perf` WASM works out of the box with zero native C++ build toolchain [3, 37].
  - **Heavy bulk ingest / chunked conversion:** Either a Rust N-API addon wrapping `laz-rs` (with Rayon parallelism across COPC/LAZ chunks) or a Python worker with `laspy` + `lazrs` outperforms single-threaded WASM (`INFERRED`) [4].

#### OGC 3D Tiles 1.1 (`pnts` vs. glTF with `EXT_mesh_features` & `EXT_structural_metadata`)
- **What it is:** OGC Community Standard (OGC 22-025r4) defining a hierarchical spatial tile tree (`tileset.json`, implicit tiling via quadtrees/octrees) for streaming massive heterogeneous 3D geospatial scenes [7].
- **Problem it solves (why modern):** 3D Tiles 1.0 required bespoke binary tile containers (`.pnts`, `.b3dm`, `.i3dm`) with custom Feature/Batch Tables. 3D Tiles 1.1 unifies all tile payloads directly on **glTF 2.0 (`.glb`)**: point clouds become standard glTF `POINTS` primitives (`mode: 0`), per-point/per-cluster semantic IDs attach via `EXT_mesh_features`, and typed tabular metadata (classification, intensity, instance labels) attach via `EXT_structural_metadata` (property tables & property attributes), plus implicit tiling eliminates giant JSON tile trees [7, 32].
- **Maturity & adoption (2025–2026):** Approved 2022-12-17, published 2023-01-12 (CesiumGS `3d-tiles` tag `1.1`, 2023-06-05; repo actively updated through 2026-11-23). Broadly adopted by CesiumJS, `loaders.gl` (`@loaders.gl/3d-tiles`), three.js 3D Tiles renderers, and now extending into `KHR_gaussian_splatting` payloads [7, 32, 38, 39].
- **License:** Open OGC Community Standard (royalty-free spec; `EXT_*` schemas openly published) [7].
- **Fit for local Electron/Node/worker app:** **Strong unified viewer interchange when scenes combine meshes + point clouds + semantic feature IDs (`INFERRED`).** JS/TS tooling (`@loaders.gl/3d-tiles`, `glTF-Transform`, `three.js`) consumes `.glb` tiles cleanly [33, 38, 39]. However, for *pure* LiDAR labeling/editing, COPC is simpler and lossless on LAS attributes without re-encoding to glTF (`INFERRED`).

#### Potree 2.0 Format & Out-of-Core Octree Building (Schütz et al.)
- **What it is:** A compact multi-resolution LOD octree format produced by **PotreeConverter 2.0/2.1**, collapsing Potree 1.x's millions of tiny node files into three primary files (`metadata.json`, `hierarchy.bin`, `octree.bin`) indexed by byte ranges [8, 9]. Built using Schütz et al.'s out-of-core hierarchical counting-sort + bottom-up blue-noise/random subsampling algorithm [9].
- **Problem it solves (why modern):** Solves two bottlenecks at once: (1) building LOD octrees for tens of billions of points faster than RAM allows via SSD-friendly streaming chunking + parallel counting sort (6–9M pts/s on SSDs in the 2020 paper), and (2) eliminating filesystem/S3 inode explosion by packing all octree nodes into a single `octree.bin` [8, 9].
- **Maturity & adoption (2025–2026):** Very mature for desktop/web point cloud visualization (`potree/PotreeConverter` v2.1.5 released 2026-09-23) [8]. Its successor viewer `Potree-Next` (WebGPU rewrite) is experimental (pushed 2025-10-07) and licensed **AGPL-3.0** [12].
- **License:** `PotreeConverter` is **BSD-2-Clause** [8]. **`Potree-Next` is AGPL-3.0** (strong copyleft!) [12].
- **Fit for local Electron/Node/worker app:** `PotreeConverter` is a fast standalone native C++ binary (MIT/BSD-compatible to bundle as a subprocess) for pre-indexing huge local point clouds into a 3-file byte-range octree for three.js viewing (`INFERRED`) [8]. Its `octree.bin` + `hierarchy.bin` layout is trivially readable via Node `FileHandle.read` in a worker without loading the whole file (`INFERRED`), though COPC offers broader geospatial interoperability [1, 8].

#### Streaming and Chunked Readers (General Pattern)
- **What they are:** Readers that process fixed-size point/row batches (e.g., 10k–100k points or single compressed chunks/row groups) via pull iterators, byte-range `FileHandle` reads, or Arrow `RecordBatch` streams instead of materializing whole files [1, 13, 17, 22].
- **Problem they solve (why modern):** Prevent OOM crashes under fixed worker/process RAM budgets and bypass V8's 512 MiB string ceiling when ingesting multi-GB ASCII/binary `.ply`, `.pcd`, `.las/.laz`, `.parquet`, or `.mcap` inputs (`INFERRED`) [13, 17, 22].
- **Maturity & adoption (2025–2026):** Core design across PDAL stream mode, COPC/MCAP chunked reads, Arrow IPC streams, `parquet-wasm`, and Node `fs.createReadStream` / `FileHandle.read` [1, 13, 17, 18, 22].
- **License:** Varies by library (BSD/MIT/Apache-2.0 for modern OSS readers).
- **Fit for local Electron/Node/worker app:** **Mandatory architectural rule (`INFERRED`).** Never call `fs.readFileSync(path, 'utf8')` on user-selected 3D files; use chunked binary `Buffer` readers (`64 KiB–4 MiB` slices) for ASCII/binary PLY/OBJ/PCD and byte-range reads for indexed containers (COPC, Parquet, MCAP).

---

### 1.2 Processing Engines and Memory-Bounded Execution

#### PDAL (Point Data Abstraction Library)
- **What it is:** C++ geospatial point-cloud translation and processing library structured as JSON-declared **pipelines** of composable **Stages** (`readers.*`, `filters.*`, `writers.*`), with CLI (`pdal pipeline`) and Python bindings (`pdal`) [13].
- **Problem it solves (why modern):** Avoids loading massive point clouds into memory via **Stream Mode** (`--stream` / `execute_streaming(chunk_size)`): PDAL allocates a single fixed-size `FixedPointTable` buffer (e.g., 10k–100k points) and pulls chunks from reader → per-point filters → writer in constant RAM [13]. Capability negotiation checks every stage up front: if any stage requires global neighborhood/spatial indexing (e.g., `filters.smrf`, `filters.outlier`, `filters.delaunay`), streaming is refused and PDAL switches to `PointView` (standard) mode or requires tiled/chunked orchestration [13].
- **Maturity & adoption (2025–2026):** Industry-standard geospatial point cloud engine. C++ **v2.10.2** (2026-06-12; active commits 2026-11-23), Python `pdal` **v3.5.5** (2026-07-31). Supports COPC, EPT, LAZ, PLY, PCD, TileDB, Parquet/Arrow integration [13, 24].
- **License:** **BSD-3-Clause** [13].
- **Fit for local Electron/Node/worker app:** **Native C++ CLI or Python worker only** (no JS/WASM port). Ideal as an optional local native/Python worker backend invoked by Electron's main process via JSON pipeline specs for heavy format conversion, CRS reprojection, voxel decimation, and COPC building (`INFERRED`) [13].

#### Open3D (Tensor API & CUDA)
- **What it is:** Modern C++/Python 3D geometry processing and ML library featuring both legacy CPU geometry (`o3d.geometry`) and a **Tensor API** (`o3d.t.geometry`, `o3d.core.Tensor`) with unified CPU/CUDA execution, GPU spatial hash maps, `VoxelBlockGrid` volumetric structures, raycasting (Embree/CUDA), and DLPack/PyTorch zero-copy interop [14].
- **Problem it solves (why modern):** Bridges traditional C++ geometry algorithms (ICP registration, voxel downsampling, normal estimation, mesh decimation, Poisson reconstruction, KDTree/radius search) with GPU-accelerated tensor workflows and PyTorch/ML pipelines without copying through Python loops [14]. For huge volumetric scenes, `VoxelBlockGrid` allocates sparse active voxel blocks on GPU rather than dense grids [14].
- **Maturity & adoption (2025–2026):** Dominant Python 3D geometry library. **v0.20.0** released 2026-09-16 (14.2k GitHub stars, commits through 2026-11-14) [14]. Note: lacks a traditional disk-backed out-of-core point-cloud octree like PCL's `pcl_outofcore`; very large point clouds still require chunking before entering Open3D (`INFERRED`) [14, 15].
- **License:** **MIT** [14].
- **Fit for local Electron/Node/worker app:** **Optional local Python worker only** (C++/Python wheels; no JS/WASM). Best fit for heavy mesh repair/decimation, normal computation, ICP alignment, and ML feature extraction when Python is installed; wheel size is heavy (hundreds of MB, especially with CUDA) (`INFERRED`) [14].

#### PCL (Point Cloud Library)
- **What it is:** Long-standing templated C++ library for 3D point cloud filtering, feature descriptors, segmentation, registration, surface reconstruction, and disk-backed out-of-core octrees (`pcl_outofcore`) [15].
- **Problem it solves (why modern):** `pcl_outofcore` explicitly stores hierarchical octree bins on disk (`OutofcoreOctreeBase`), enabling spatial bounding-box queries and streaming operations over datasets exceeding physical RAM [15].
- **Maturity & adoption (2025–2026):** Mature, actively maintained C++ robotics staple (**v1.15.1** released 2025-08-26; commits through 2026-11-14; 11.2k stars), though newer ML/Python workflows largely shifted to Open3D and PDAL due to PCL's heavy C++ template compile times, Boost/VTK/Eigen dependency tree, and weak official Python bindings (`INFERRED`) [13, 14, 15].
- **License:** **BSD-3-Clause** [15].
- **Fit for local Electron/Node/worker app:** **Native C++ binary only — poor fit for direct embedding (`INFERRED`).** Heavy dependency chain (Boost, Eigen, FLANN, VTK) makes Windows packaging cumbersome compared to PDAL CLI or Open3D Python workers [13, 14, 15].

#### CloudCompare (Plugin Model & `CCCoreLib`)
- **What it is:** Cross-platform Qt/C++ desktop point-cloud and triangular-mesh inspection/editing tool with a headless CLI mode and a decoupled core algorithms library (`CCCoreLib`, formerly `CCLib`) [16].
- **Problem it solves (why modern):** Demonstrates a clean **three-tier plugin architecture** (`plugins/core/Standard` for processing algorithms, `plugins/core/IO` for format readers/writers, `plugins/core/GL` for GPU shaders/filters) separated from a reusable headless geometry library (`CCCoreLib`) and octree-accelerated spatial queries [16]. Supports COPC, E57, LAS/LAZ, PLY, PCD, meshes, and scalar fields.
- **Maturity & adoption (2025–2026):** Widely used industry reference desktop tool (**v2.13.2** stable released 2024-07-11; active daily master development toward 2.14 through 2026-11-28; 4.9k stars) [16].
- **License:** **CloudCompare app & CLI: GPL-2.0-or-later**; **`CCCoreLib`: LGPL-2.0-or-later** (note: enabling `CCCORELIB_USE_CGAL` brings GPL compliance obligations) [16].
- **Fit for local Electron/Node/worker app:** **Architectural inspiration (Standard/IO/GL plugin split), NOT a direct embedded dependency** unless the app is GPL-compatible; invoking a user-installed CloudCompare CLI externally is possible, whereas linking `CloudCompare` code directly triggers GPL-2.0+ (`INFERRED`) [16].

---

### 1.3 Columnar and Log Formats for 3D and Autonomous-Driving Data

#### Apache Arrow, Parquet, and GeoParquet (1.1 → 2.0)
- **What they are:**
  - **Apache Arrow:** Language-independent columnar in-memory format and zero-copy IPC stream/file wire protocol (`.arrow`/`.feather`) [17].
  - **Apache Parquet:** Compressed, row-group-chunked columnar on-disk storage format with per-row-group min/max statistics enabling predicate pushdown and column pruning [17, 19].
  - **GeoParquet:** OGC/cloud-native geospatial specification over Parquet; **Apache Parquet format v2.11 (March 2025)** added native `GEOMETRY` and `GEOGRAPHY` logical types with spatial bbox statistics, and **GeoParquet v2.0.0 (2026-11-05)** builds directly on those native Parquet types (evolving from GeoParquet 1.1's covering bbox metadata and GeoArrow alignment) [19].
- **Problem they solve (why modern):** Eliminate row-wise serialization overhead (JSON/CSV/Protobuf) and enable **column projection** (load only `x, y, z` for rendering without reading 20 ML feature/return columns) plus **row-group spatial pruning** (skip irrelevant 3D chunks via min/max stats) [17, 19].
- **Maturity & adoption (2025–2026):** Core backbone of modern data/ML stacks: Apache Arrow **v26.0.1** (2026-11-03; npm `apache-arrow` **v21.2.0**, 2026-07-21), `parquet-wasm` **v0.9.0** (2026-09-25), pure-JS `hyparquet` **v1.33.2** (2026-11-24), GeoParquet **v2.0.0** (2026-11-05) [17, 18, 19]. For raw dense point clouds, plain Parquet files are typically larger than LAZ/COPC unless sorted spatially (Morton/Hilbert) and quantized, though Parquet dominates ML training tables and multimodal metadata (`INFERRED`) [1, 19].
- **License:** Apache Arrow & GeoParquet **Apache-2.0** [17, 19]; `parquet-wasm` **MIT OR Apache-2.0** [18]; `hyparquet` **MIT**.
- **Fit for local Electron/Node/worker app:** **Top-tier internal IPC and ML-export format (`INFERRED`).** `apache-arrow` JS + `parquet-wasm` (Rust→WASM) run directly in Node 24 worker threads (and browsers), passing Arrow `RecordBatch` buffers to Python workers or three.js typed arrays with near-zero deserialization cost [17, 18, 39].

#### Waymo Open Dataset v2 (Parquet Components)
- **What it is:** Modular, relational redesign of the Waymo Open Dataset replacing monolithic TFRecord/Protobuf blobs with per-modality **Apache Parquet component tables** (`LiDARComponent`, `LiDARBoxComponent`, `LiDARCameraProjectionComponent`, `CameraImageComponent`, `CameraToLiDARBoxAssociationComponent`, etc.) joined via keys (`key.segment_context_name`, `key.frame_timestamp_micros`, `key.laser_name`) [20].
- **Problem it solves (why modern):** Decouples storage from TensorFlow/Protobuf and lets ML pipelines download or read only required modalities/columns via PyArrow, Dask, or DuckDB instead of unpacking multi-GB scene files containing unused camera frames [20].
- **Maturity & adoption (2025–2026):** Production standard for Waymo Perception v2 (`waymo-research/waymo-open-dataset` commits through 2026-01-08) [20].
- **License:** SDK code **Apache-2.0** (except `src/waymo_open_dataset/wdl_limited` under BSD-3 + limited terms); **dataset data itself is non-commercial** under Waymo Dataset License Agreement [20].
- **Fit for local Electron/Node/worker app:** **Great architectural template for the app's own multi-sensor project workspace (`INFERRED`),** and natively readable in Node workers via `parquet-wasm` or in Python via `pyarrow` without TensorFlow [18, 20].

#### Argoverse 2 (Apache Feather / Arrow IPC)
- **What it is:** Multi-modal autonomous driving dataset suite (Sensor, LiDAR, Motion Forecasting, Map Change) storing LiDAR sweeps, 3D cuboid annotations, sensor calibrations, and ego poses as **Apache Arrow Feather** (`.feather`) and Parquet files [21].
- **Problem it solves (why modern):** Provides memory-mapped, near-instant random access to per-sweep point clouds and tabular box annotations directly into NumPy/PyArrow/Pandas without custom binary decoders or text parsing [21].
- **Maturity & adoption (2025–2026):** Widely used academic/industry AV benchmark; official `av2-api` **v0.3.6** (2026-02-19) [21].
- **License:** `av2-api` code **MIT** [21]; dataset under CC BY-NC-SA 4.0 (research/non-commercial).
- **Fit for local Electron/Node/worker app:** **Trivial zero-dependency ingest in Node workers** via `apache-arrow` JS (Feather v2 is Arrow IPC File format) [17, 21].

#### MCAP
- **What it is:** Self-contained, append-only, chunked and indexed binary container format (`\x89MCAP0\r\n`) created by Foxglove for heterogeneous multimodal time-series robotics logs (LiDAR `PointCloud2`, camera images, TF transforms, IMU, Protobuf/CDR/FlatBuffers/JSON payloads) [22].
- **Problem it solves (why modern):** Replaced SQLite3 `.db3` as the **default ROS 2 bag format** (since ROS 2 Iron). Embeds all message schemas inside the file (no external ROS workspace needed), compresses per-time-window chunks with **Zstd or LZ4**, remains crash-safe during append-only recording, and writes a footer Summary section (`ChunkIndex`, `MessageIndex`) enabling **O(1) topic/timestamp seeking** without scanning the whole file [22].
- **Maturity & adoption (2025–2026):** Dominant robotics log container. Official libraries actively maintained across TypeScript (`@mcap/core` **v2.4.0**, 2026-10-26), Python (`mcap` **v1.6.0**, 2026-10-19), C++, Rust, and Go [22].
- **License:** **MIT** [22].
- **Fit for local Electron/Node/worker app:** **First-class native JS/TS fit!** `@mcap/core` runs directly in Node 24 worker threads using byte-range reads on the footer index to stream individual LiDAR/camera frames on demand for frame-by-frame 3D labeling (`INFERRED`) [22].

#### Zarr (v3.1) and TileDB (Sparse Arrays / TileDB-PDAL)
- **What they are:**
  - **Zarr (Core Spec v3.1):** Cloud-native chunked, compressed N-dimensional typed array format; v3 introduces extensible codec pipelines and **sharding** (`sharding_indexed`) to pack many small inner chunks into larger single storage objects [23].
  - **TileDB:** Embeddable C++ multi-dimensional dense and **sparse array** storage engine with Hilbert/Morton space-filling-curve tiling, ACID time-travel versioning, and direct PDAL integration (`readers.tiledb` / `writers.tiledb`) [13, 24].
- **Problem they solve (why modern):**
  - Zarr v3 solves dense volumetric/voxel-grid and raster tensor storage with cloud sharding (eliminating small-file bloat) [23].
  - TileDB solves **native 3D/4D sparse spatial slicing** on irregular point clouds (querying arbitrary `(X, Y, Z, T)` bounding boxes directly on disk/S3 without unpacking whole files) [24].
- **Maturity & adoption (2025–2026):** Zarr Core Spec **v3.1** (Python `zarr` **v3.4.2**, 2026-10-27) is booming in scientific imaging/geospatial/ML; **TileDB** core **v2.30.1** (2026-02-25; Python `tiledb` v0.36.1) is mature in enterprise geospatial/genomics [23, 24]. Unstructured raw point clouds fit TileDB sparse arrays much better than dense-grid Zarr unless voxelized (`INFERRED`) [23, 24].
- **License:** Zarr spec **CC-BY-4.0**, `zarr-python` **MIT** [23]; TileDB core & Python **MIT** [24].
- **Fit for local Electron/Node/worker app:**
  - **Zarr:** Useful if exporting voxelized 3D occupancy/segmentation tensors to Python ML training (`INFERRED`) [23].
  - **TileDB:** Native C++/Python engine (no first-class Node/WASM library); overkill for a single-user local desktop labeling tool unless managing TB-scale point-cloud repositories via Python/PDAL workers (`INFERRED`) [24].

---

### 1.4 Annotation and Dataset Interchange

#### ASAM OpenLABEL 1.0.0
- **What it is:** Global automotive/robotics JSON-Schema standard for **multi-sensor 3D/2D data labeling** and **scenario tagging**, defining explicit `coordinate_systems` (and rigid transforms between sensor/ego/global frames), asynchronous multi-rate `streams` (e.g., 30 Hz camera + 10 Hz LiDAR mapped to master frames), and typed geometric primitives including 3D cuboids (`x, y, z, qx, qy, qz, qw, sx, sy, sz` or Euler) [25].
- **Problem it solves (why modern):** Replaces ad-hoc, undocumented per-dataset JSON/TXT label formats by encoding **coordinate frame trees, extrinsics/intrinsics, multi-sensor synchronization, and object-track persistence** directly inside the annotation schema [25].
- **Maturity & adoption (2025–2026):** Stable **v1.0.0** (released 2021-11-12; free online standard & JSON Schema) widely adopted across AV labeling platforms (Kognic, Scale, Deepen, CVAT/Datumaro pipelines, European OEMs) [25].
- **License:** ASAM grants a **free, basic, non-exclusive, unlimited license** to use the ASAM OpenLABEL v1.0.0 standard [25].
- **Fit for local Electron/Node/worker app:** **Ideal canonical annotation interchange export/import format (`INFERRED`).** Pure JSON Schema validates natively in Node/TS (`ajv`); caveat: for huge sequences (tens of thousands of frames), a single monolithic OpenLABEL JSON file can approach V8's string limit, so stream/chunk per-scene or store internal active state in SQLite/Parquet/NDJSON and serialize OpenLABEL per sequence on export (`INFERRED`) [25].

#### KITTI vs. nuScenes vs. Waymo Box Conventions & MMDetection3D Coordinate Refactor
- **What it is:** The three most pervasive 3D detection label conventions—and **MMDetection3D's v1.0/v1.1+ coordinate-system refactor** that unified them into three strictly **right-handed** canonical systems (`LiDAR`, `Camera`, `Depth`) [26]:

| Convention | Axes (`+X, +Y, +Z`) | Gravity Axis | Native Box Center | Native Size Order | Native Yaw (`0` & Sign) | Units |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **KITTI (raw Camera)** | Right, Down, Front [26] | `+Y` down | Bottom center (`y` at base) [26] | `(h, w, l)` in label txt (mapped via converter) [26] | `rot_y` around `+Y` (CW from top / left-handed in BEV; `0` along `+X`) [26] | meters, rad |
| **nuScenes (LiDAR / Ego)** | Front, Left, Up (ego) / Right-Front-Up (raw LiDAR before ego transform) | `+Z` up | Geometric center | `(w, l, h)` in `Box` class (`dy, dx, dz`) [26] | Quaternion (`w, x, y, z`); CCW around `+Z` | meters, quat/rad |
| **Waymo (Vehicle / LiDAR)** | Front, Left, Up [20, 26] | `+Z` up | Geometric center [20] | `(l, w, h)` (`dx, dy, dz`) | Heading CCW around `+Z`, `0` along `+X` | meters, rad |
| **MMDet3D v1.1+ LiDAR** | Front, Left, Up [26] | `+Z` up | Bottom center (with `.gravity_center` helper) [26] | `(dx, dy, dz)` = `(l, w, h)` along `yaw=0` (`+X`) [26] | Right-handed CCW around `+Z`, `0` along `+X` [26] | meters, rad |
| **MMDet3D v1.1+ Camera** | Right, Down, Front [26] | `+Y` down | Bottom center [26] | `(dx, dy, dz)` [26] | Right-handed CCW around `-Y` (up), `0` along `+X` [26] | meters, rad |
| **MMDet3D v1.1+ Depth** | Right, Front, Up [26] | `+Z` up | Bottom center [26] | `(dx, dy, dz)` [26] | Right-handed CCW around `+Z`, `0` along `+X` [26] | meters, rad |

- **Problem it solves (why modern):** Prior to MMDet3D's refactor (which broke backward compatibility across v1.0/v1.1 and updated Waymo in v1.4.0), legacy pipelines like SECOND mixed left-handed yaw with `(w, l, h)` sizing, causing silent 90° box rotations and mirrored headings across datasets [26]. Explicit right-handed axes + coupled `(dx, dy, dz)`-to-`yaw=0` semantics eliminate conversion bugs [26].
- **Maturity & adoption (2025–2026):** MMDetection3D's three-frame taxonomy is the mental model across 3D detection papers, though **`open-mmlab/mmdetection3d` itself stalled after v1.4.0 (released 2024-01-08, last push 2024-07-10)** [26].
- **License:** **Apache-2.0** [26].
- **Fit for local Electron/Node/worker app:** **Critical design blueprint (`INFERRED`).** The app's internal cuboid model should enforce ONE canonical right-handed frame (e.g., `+X` forward, `+Y` left, `+Z` up, geometric center + quaternion or right-handed yaw, `(dx, dy, dz)` aligned with `yaw=0`) and implement unit-tested pure-TS converters to/from KITTI, nuScenes, Waymo, OpenLABEL, and three.js's Y-up (`+X` right, `+Y` up, `-Z` forward) scene frame (`INFERRED`) [25, 26, 39].

#### Datumaro 3D Data Model
- **What it is:** Open-source dataset management framework and CLI (originating with CVAT/Intel, now under `open-edge-platform/datumaro`) for importing, validating, transforming, and exporting multimodal datasets [27].
- **Problem it solves (why modern):** Decouples dataset I/O from annotation tools via an intermediate `DatasetItem` graph: 3D samples use a `PointCloud` media element (optionally paired with calibrated `extra_images`) and `Cuboid3d` annotations (`[x, y, z, rx, ry, rz, sx, sy, sz]`) supporting KITTI Raw/Velodyne and Supervisely Point Cloud conversions [27].
- **Maturity & adoption (2025–2026):** Actively maintained (**v1.13.14** released 2026-11-26) [27]. Strong on 2D and basic 3D cuboids; less comprehensive on dense per-point segmentation or large multi-mesh 3D scenes compared to specialized 3D engines (`INFERRED`) [27].
- **License:** **MIT** [27].
- **Fit for local Electron/Node/worker app:** **Optional Python worker converter** for KITTI/Supervisely/CVAT dataset import/export; no JS/WASM runtime [27].

#### FiftyOne 3D Data Model (`.fo3d` & Grouped Datasets)
- **What it is:** Voxel51's Python + MongoDB + web-app dataset curation platform with a dedicated 3D scene representation (`fiftyone.core.threed` / `.fo3d` JSON scene graph) and **grouped datasets** linking synchronized slices across modalities (e.g., 3D point cloud + 6 surround cameras) [28].
- **Problem it solves (why modern):** Separates **3D scene composition** (`.fo3d` n-ary tree referencing external `.glb`/`.obj`/`.ply`/`.stl`/`.fbx` meshes, `.pcd` point clouds, Gaussian splats via `fiftyone.core.threed.splat`, transforms, cameras, lighting) from **queryable annotations** (3D `Detections`/cuboids and `Polylines` stored on dataset samples for fast filtering/QA) [28].
- **Maturity & adoption (2025–2026):** Very active and widely adopted (**v1.22.1** released 2026-09-29; active commits 2026-11-28; 11.3k stars) [28].
- **License:** **Apache-2.0** (core open-source) [28].
- **Fit for local Electron/Node/worker app:** **Python + MongoDB service — too heavy to embed directly (`INFERRED`),** but `.fo3d` is a clean reference pattern for separating lightweight JSON scene manifests from large binary 3D assets and queryable label stores, and a worthwhile optional export target [28].

#### Dataset Unification: Pointcept Preprocessing, `trajdata`, and ScenarioNet
- **What they are:** Three influential ML-side unification systems addressing multi-dataset heterogeneity:
  - **Pointcept (`Point Transformer V3`, Sonata, Concerto, Utonia):** PyTorch 3D perception codebase whose dataset preprocessors (`pointcept/datasets/preprocessing/`) normalize heterogeneous indoor/outdoor point clouds (ScanNet, ScanNet++, S3DIS, SemanticKITTI, nuScenes, Waymo) into flat **per-attribute `.npy` column files** per scene (`coord.npy`, `color.npy`, `normal.npy`, `segment20.npy`, `instance.npy`) and serialize point clouds via **space-filling curves (Z-order/Hilbert)** instead of expensive KNN graphs [29].
  - **`trajdata` (NVIDIA):** Unified Python data interface and preprocessed cache for multi-agent AV/pedestrian trajectory & vector-map datasets (nuScenes, Waymo Motion, Lyft, INTERACTION) [30].
  - **ScenarioNet:** Unified traffic scenario description format and simulation platform ingesting Waymo, nuScenes, nuPlan, and Argoverse logs into a standardized scenario representation [31].
- **Problem they solve (why modern):** Eliminate per-dataset training glue code by establishing a **canonical preprocessed cache** (columnar binary arrays, normalized axes/units, unified label taxonomies) once at preparation time rather than on every training epoch [29, 30, 31].
- **Maturity & adoption (2025–2026):**
  - **Pointcept** is booming (**v1.7.0**, 2026-04-02; commits 2026-11-03; powers PTv3 CVPR 2024 through Utonia ICML 2026) [29].
  - **`trajdata`** (NeurIPS 2023; PyPI v1.4.0, GitHub pushed 2026-10-14) and **ScenarioNet** (NeurIPS 2023; GitHub pushed 2026-03-09) are established AV research standards [30, 31].
- **License:** Pointcept **MIT** [29]; `trajdata` **Apache-2.0** [30]; ScenarioNet **Apache-2.0** [31].
- **Fit for local Electron/Node/worker app:** **Pointcept's columnar per-attribute `.npy` / Arrow export convention is directly actionable (`INFERRED`)**—a Node worker can trivially write standard NumPy `.npy` headers + raw TypedArray bytes (`coord.npy`, `color.npy`, `segment.npy`) for instant zero-friction handoff to modern 3D segmentation training (`INFERRED`) [29].

---

### 1.5 Mesh Pipelines and Emerging 3D Formats

#### glTF 2.0 with Draco (`KHR_draco_mesh_compression`) and Meshopt (`EXT_meshopt_compression`)
- **What it is:** The Khronos Group's royalty-free 3D runtime transmission format (`.gltf`/`.glb`) paired with its two ratified geometry compression extensions: **Draco** (Google's Edgebreaker connectivity + attribute compression for static meshes) and **Meshopt** (Arseny Kapoulkine's `meshoptimizer` buffer-view codec covering meshes, animations, morph targets, and instancing) [32].
- **Problem it solves (why modern):** Replaces bloated text formats (`.obj`, `.dae`, ASCII `.ply`) with GPU-ready binary buffers that upload nearly verbatim to WebGL/WebGPU buffers. Draco maximizes static mesh compression ratio; Meshopt decodes significantly faster (often 5–10x faster in WASM, `INFERRED`) and preserves vertex/attribute generality (including morphs and animations) when paired with Zstd/Gzip [32].
- **Maturity & adoption (2025–2026):** Universal web & real-time 3D runtime standard (`KhronosGroup/glTF` active through 2026-11-25; `google/draco` **v1.5.9** 2026-10-16; `zeux/meshoptimizer` **v1.3.0** 2026-09-25) [32].
- **License:** glTF 2.0 spec royalty-free (Khronos); Draco **Apache-2.0**; `meshoptimizer` **MIT** [32].
- **Fit for local Electron/Node/worker app:** **Primary runtime mesh format for three.js labeling (`INFERRED`).** Both Draco and Meshopt decoders/encoders ship as lightweight WASM modules usable in Node workers and the renderer. **Important caveat for mesh labeling:** Draco reorders vertices/triangles during compression; if face/vertex label indices must remain stable across save/reload, either store labels via `EXT_mesh_features` / custom vertex attributes *before* compression or prefer `EXT_meshopt_compression` (which can preserve index mapping or be decoded deterministically) (`INFERRED`) [7, 32].

#### glTF-Transform
- **What it is:** Modular TypeScript/Node.js SDK and CLI (`@gltf-transform/core`, `@gltf-transform/functions`, `@gltf-transform/extensions`) for reading, inspecting, optimizing, quantizing, simplifying (via `meshoptimizer`), compressing (Draco/Meshopt), and writing glTF 2.0 / GLB assets [33].
- **Problem it solves (why modern):** Provides a clean, spec-compliant Document/Scene Graph API in pure JS/TS so Node workers can normalize, weld, simplify, quantize, and strip/attach custom attributes on `.glb` meshes without shelling out to Blender or C++ binaries [33].
- **Maturity & adoption (2025–2026):** De facto JS/TS glTF processing toolchain (`@gltf-transform/core` **v4.5.1** published 2026-09-28; 2.1k stars) [33].
- **License:** **MIT** [33].
- **Fit for local Electron/Node/worker app:** **Native first-class fit in Node 24 worker threads!** Runs in-process with zero Python dependency; watch heap usage on very large multi-hundred-MB meshes because `Document` holds the asset in memory (`INFERRED`) [33].

#### OpenUSD (Universal Scene Description)
- **What it is:** Pixar's hierarchical 3D scene composition, layering, and interchange framework (`.usda` ASCII, `.usdc` Crate binary, `.usdz` zip archive) standardized by the **Alliance for OpenUSD (AOUSD)** [34].
- **Problem it solves (why modern):** Enables non-destructive collaborative scene assembly (layers, references, variants, overrides, physics/materials/synthetic-data schemas) at movie and robotics-simulation scale (e.g., NVIDIA Isaac Sim, Omniverse, Apple VisionOS) [34].
- **Maturity & adoption (2025–2026):** Major milestone: AOUSD announced **OpenUSD Core Specification 1.0 on 2025-12-17** [34]; `PixarAnimationStudios/OpenUSD` is at **v26.11.1** (2026-10-21) [34].
- **License:** OpenUSD codebase uses the **Tomorrow Open Source Technology License 1.0 (TOST-1.0)** (renamed from Modified Apache 2.0 in v24.08); AOUSD specifications are CC-BY-ND-4.0 [34].
- **Fit for local Electron/Node/worker app:** **Optional Python worker (`usd-core`) import/export only (`INFERRED`).** OpenUSD's C++ library is huge and JS/WASM support remains immature/incomplete for full composition; best handled by converting `.usd`/`.usdc`/`.usdz` meshes/scenes to `.glb` via an optional Python worker when needed (`INFERRED`) [34].

#### 3D Gaussian Splatting (3DGS) Formats: `.ply`, `.splat`, `.spz`, and `KHR_gaussian_splatting`
- **What they are:** Storage formats for radiance fields represented as millions of 3D anisotropic Gaussians (position, scale, rotation quaternion, opacity, spherical harmonics) introduced by Kerbl et al. (SIGGRAPH 2023) [35]:
  - **`.ply` (Inria baseline):** Uncompressed binary PLY storing every Gaussian as a vertex with ~59–62 float32 properties (~236–248 bytes/splat; hundreds of MB to GBs per scene) [35].
  - **`.splat` (antimatter15):** Headerless 32-byte/splat streaming layout (`3×float32` pos, `3×float32` scale, `4×unorm8` RGBA, `4×unorm8` quaternion; drops view-dependent SH > degree 0).
  - **`.spz` (Niantic Spatial):** Open-source quantized, columnar, gzip-compressed binary format achieving ~10x size reduction over `.ply` with negligible visual loss; defaults to OpenGL/three.js RUB coordinates and supports `SPZ_ADOBE_coordinate_system` [36].
  - **`KHR_gaussian_splatting` (Khronos glTF 2.0):** **Ratified in 2026** by The Khronos Group (contributors: Cesium, Niantic Spatial, Esri, Nvidia, Autodesk, Khronos) [32]. Stores splats as glTF `POINTS` primitives (`KHR_gaussian_splatting:ROTATION`, `SCALE`, `OPACITY`, `SH_DEGREE_*`) with graceful point-cloud fallback, alongside SPZ compression ecosystem integration [32, 36]. *(PlayCanvas's `.sog` image-packed format also targets 15–20x web compression.)*
- **Problem they solve (why modern):** 3DGS is rapidly emerging alongside point clouds and photogrammetry meshes as a capture modality for labeling/digital twins; `.spz` and `KHR_gaussian_splatting` resolve `.ply`'s huge size and `.splat`'s lack of metadata/coordinate-system headers [32, 35, 36].
- **Maturity & adoption (2025–2026):** Rapidly consolidating in 2026: **Niantic `spz` v3.0.0** (2026-05-05) and **ratified Khronos `KHR_gaussian_splatting`** (2026) establish the emerging industry baseline [32, 36]. FiftyOne already added `fiftyone.core.threed.splat` [28].
- **License:** `nianticlabs/spz` **MIT** [36]; `KHR_gaussian_splatting` spec **CC-BY-4.0** [32]; `antimatter15/splat` **MIT**; caution: the original Inria 3DGS *training code* carries a non-commercial research license (does not restrict the PLY data format itself) (`INFERRED`) [35].
- **Fit for local Electron/Node/worker app:** **Plan for ingest + preview as a first-class future slot (`INFERRED`).** Binary `.ply` and `.splat` parse cleanly in chunked Node workers; `.spz` (C++ MIT library, easily compiled to WASM or N-API) and glTF `KHR_gaussian_splatting` align cleanly with three.js / WebGPU splat renderers (`INFERRED`) [32, 36, 39].

---

### 1.6 Browser and JavaScript Ecosystem

#### `loaders.gl`
- **What it is:** Framework-agnostic TypeScript/JS suite of streaming loaders and writers (vis.gl / OpenJS Foundation) for 3D geospatial and tabular formats (`@loaders.gl/las`, `@loaders.gl/3d-tiles`, `@loaders.gl/draco`, `@loaders.gl/gltf`, `@loaders.gl/arrow`, `@loaders.gl/ply`) with worker-pool orchestration [38].
- **Problem it solves (why modern):** Standardizes binary decoding across browser Web Workers and Node.js into **Apache Arrow** / columnar TypedArray tables rather than GC-heavy arrays of JS objects, with built-in worker batching and streaming parsers [38].
- **Maturity & adoption (2025–2026):** Actively evolving through a major **v5 transition**: `@loaders.gl/core` reached **v5.0.3** (2026-11-28, delegating Arrow SQL/filtering and streaming Arrow schema inference to `math.gl` 5.x), while `@loaders.gl/las` and `@loaders.gl/3d-tiles` sit at **v4.5.5** (2026-11-17) [38].
- **License:** **MIT** (explicitly forbids copyleft/GPL upstream dependencies) [38].
- **Fit for local Electron/Node/worker app:** **Strong modular building block**, especially `@loaders.gl/3d-tiles`, `@loaders.gl/ply`, and `@loaders.gl/las` in Node workers or renderer; pin module versions carefully during the v4→v5 transition (`INFERRED`) [38].

#### `copc.js` & `laz-perf` WASM
- **What it is:** Lightweight TypeScript COPC reader (`copc` by Connor Manning) that executes byte-range reads (local file or HTTP) over COPC headers, hierarchy pages, and compressed octree nodes, delegating LAZ 1.4 decompression to `laz-perf` compiled to WebAssembly [3, 37].
- **Problem it solves (why modern):** Lets pure Node.js and browser apps stream arbitrary spatial slices of multi-GB `.copc.laz` files with zero native C++ addons [3, 37].
- **Maturity & adoption (2025–2026):** Focused, stable, and maintained (`copc` **v0.0.9** released 2026-08-10; `laz-perf` npm **v0.0.7** released 2025-02-19) [3, 37].
- **License:** `copc.js` **MIT** [37]; `laz-perf` **Apache-2.0** [3].
- **Fit for local Electron/Node/worker app:** **Best zero-native-build reader for COPC in Electron Node 24 worker threads (`INFERRED`).** Supply a custom `Getter` backed by Node `FileHandle.read` so Electron's main-process worker reads local disk ranges directly without HTTP servers or whole-file reads (`INFERRED`) [37].

#### `three.js` Point Rendering Limits & `WebGPURenderer`
- **What it is:** The renderer's 3D engine (`mrdoob/three.js` **r187**, released 2026-10-30), supporting WebGL 2 and a production `WebGPURenderer` with TSL (Three.js Shading Language) compute shaders [39, 40].
- **Problem & limits (why it shapes data prep):**
  - **Buffer & VRAM limits:** W3C WebGPU sets a default `maxBufferSize` of **256 MiB** (`268,435,456` bytes) unless higher adapter limits are explicitly requested at device init [40]. Even on WebGL 2, uploading a single monolithic `BufferGeometry` >5–10M points causes long main-thread stalls, float32 precision jitter far from origin (large UTM coordinates), and `WEBGL_lose_context` crashes (`INFERRED`) [39, 40].
  - **`gl_PointSize` hardware caps:** WebGL/ANGLE/Vulkan drivers silently clamp hardware point sizes (and on WebGPU `point-list` primitives are strictly **1×1 pixel**, with no variable `gl_PointSize` at all!), forcing either instanced screen-aligned quads or **compute-shader software rasterization** when variable point sizes or huge densities are needed (`INFERRED`) [10, 39, 40].
  - **Coordinate precision:** Raw geospatial coordinates (e.g., UTM `X = 500,000.123`) lose millimeter precision in 32-bit GPU floats (`float32` has ~7 significant digits); data prep **must shift to a local float64 origin offset** per tile/scene before uploading `Float32Array` positions to three.js (`INFERRED`).
- **License:** **MIT** [39].
- **Fit for local Electron/Node/worker app:** Data preparation **must** output spatially chunked LOD tiles (e.g., 50k–250k points per node, local float32 relative to tile/scene origin) so three.js only holds the visible point budget (typically 2M–10M points in WebGL, or much higher with WebGPU compute) in GPU buffers at once (`INFERRED`) [9, 10, 39, 40].

#### WebGPU Compute Rasterization of Large Point Clouds (Schütz et al.)
- **What it is:** GPU compute-shader pipelines that bypass fixed-function `GL_POINTS` / triangle rasterization entirely—projecting batches of points in compute workgroups and writing 64-bit packed `(depth, color)` via `atomicMin` into a storage-buffer framebuffer, followed by a resolve pass [10, 11, 12].
- **Problem it solves (why modern):** Fixed-function point primitives suffer severe throughput collapse on sub-pixel dense clouds and lack variable point sizes on WebGPU. Schütz et al. (2022) demonstrated 10x–100x speedups (rendering up to 2 billion points in real time on desktop GPUs) and extended it in **SimLOD (2024)** to build LOD hierarchies on-the-fly on the GPU during streaming [10, 11]. `Potree-Next` brings this compute-rasterizer architecture to browsers via WebGPU [12].
- **Maturity & adoption (2025–2026):** Proven in native CUDA/OpenGL/Vulkan papers (2022–2024) [10, 11]; WebGPU browser implementations (such as `Potree-Next` and WebGPU 3DGS compute pipelines) are emerging/experimental in 2025–2026, partly constrained by WGSL's lack of native 64-bit atomics on all adapters (requiring 32-bit depth/two-pass or packed fallbacks) (`INFERRED`) [12, 40].
- **License:** Research papers are open; **`Potree-Next` code is AGPL-3.0** (do not copy code into a non-AGPL app; implement independently from the papers if needed) [10, 11, 12].
- **Fit for local Electron/Node/worker app:** Electron 45 ships modern Chromium with WebGPU enabled (`INFERRED`), making a custom MIT-licensed WGSL/TSL compute point renderer inside three.js `WebGPURenderer` a viable Phase 2 upgrade once the point-cloud labeling viewport outgrows 5M–10M active WebGL points (`INFERRED`) [10, 39, 40].

---

## 2. Papers and Specifications

1. **Schütz, M., Ohrhallinger, S., & Wimmer, M. (2020).** *Fast Out-of-Core Octree Generation for Massive Point Clouds.* Computer Graphics Forum (Pacific Graphics 2020), 39(7), 155–167. DOI: `10.1111/cgf.14134`. Link: [TU Wien Publication](https://www.cg.tuwien.ac.at/research/publications/2020/SCHUETZ-2020-MPC/) [9].
   - **Takeaway:** Shows how an out-of-core hierarchical counting sort + bottom-up blue-noise subsampling builds billion-point LOD octrees at 6–9M pts/s while collapsing storage into a single byte-indexed data file (`octree.bin`). Directly informs how our local desktop worker can pre-index huge scans without exceeding 4 GiB RAM.

2. **Schütz, M., Kerbl, B., & Wimmer, M. (2022).** *Software Rasterization of 2 Billion Points in Real Time.* Proceedings of the ACM on Computer Graphics and Interactive Techniques (HPG 2022), 5(3), 1–17. DOI: `10.1145/3543863`. Link: [arXiv:2204.01287](https://arxiv.org/abs/2204.01287) [10].
   - **Takeaway:** Demonstrates that compute-shader rasterization with quantized/batch-relative coordinates and atomic depth-color writes massively outperforms fixed-function hardware point pipelines. Crucial blueprint if our Electron 45 WebGPU three.js viewport needs to display tens of millions of points smoothly during labeling.

3. **Schütz, M., Herzberger, L., & Wimmer, M. (2024).** *SimLOD: Simultaneous LOD Generation and Rendering for Point Clouds.* Proceedings of the ACM on Computer Graphics and Interactive Techniques (I3D 2024), 7(1), 1–20. DOI: `10.1145/3651287`. Link: [arXiv:2310.03567](https://arxiv.org/abs/2310.03567) [11].
   - **Takeaway:** Eliminates long offline preprocessing waits by streaming raw point batches straight to the GPU and constructing LOD octrees concurrently with rendering. Relevant for instant "open file and start inspecting" UX in a local desktop labeler while full COPC/octree indexing finishes in the background.

4. **Kerbl, B., Kopanas, G., Leimkühler, T., & Drettakis, G. (2023).** *3D Gaussian Splatting for Real-Time Radiance Field Rendering.* ACM Transactions on Graphics (SIGGRAPH 2023), 42(4), 1–14. DOI: `10.1145/3592433`. Link: [arXiv:2308.04079](https://arxiv.org/abs/2308.04079) [35].
   - **Takeaway:** Established 3DGS as a mainstream photorealistic 3D representation alongside point clouds and meshes, spawning `.ply`/`.splat`/`.spz`/`KHR_gaussian_splatting` formats. Our data-prep pipeline should reserve an explicit schema slot for Gaussian attributes (scale, quaternion, opacity, SH) rather than hardcoding only `XYZ+RGB`.

5. **Wu, X., Jiang, L., Wang, P.-S., Liu, Z., Liu, X., Qiao, Y., Ouyang, W., He, T., & Zhao, H. (2024).** *Point Transformer V3: Simpler, Faster, Stronger.* IEEE/CVF Conference on Computer Vision and Pattern Recognition (CVPR 2024). Link: [arXiv:2312.10035](https://arxiv.org/abs/2312.10035) [29].
   - **Takeaway:** Proves that serializing point clouds along space-filling curves (Z-order/Hilbert) replaces expensive KNN queries and scales unified multi-dataset 3D training (Pointcept). Sorting exported point chunks along Morton/Hilbert curves benefits *both* compression/spatial-pruning and downstream ML training locality.

6. **Ivanovic, B., Song, G., Gilitschenski, I., & Pavone, M. (2023).** *trajdata: A Unified Interface to Multiple Human Trajectory Datasets.* NeurIPS 2023 Track on Datasets and Benchmarks. Link: [arXiv:2307.13924](https://arxiv.org/abs/2307.13924) [30].
   - **Takeaway:** Shows the value of compiling heterogeneous raw sensor/trajectory formats once into a unified, memory-mappable local cache with standardized coordinate frames and units. Mirrors the intermediate-representation pattern our local 3D prep pipeline needs between raw imports and labeling/export.

7. **Li, Q., Peng, Z., Feng, L., Xue, Z., Liu, Z., Duan, C., Mo, W., & Zhou, B. (2023).** *ScenarioNet: Open-Source Platform for Large-Scale Traffic Scenario Simulation and Modeling.* NeurIPS 2023. Link: [arXiv:2306.12241](https://arxiv.org/abs/2306.12241) [31].
   - **Takeaway:** Demonstrates decoupling raw multi-vendor driving datasets (Waymo, nuScenes, nuPlan) from downstream tools via a single canonical scenario description. Reinforces designing dataset importers as thin adapters into one internal scene+annotation schema.

8. **Wilson, B., Qi, W., Agarwal, T., Lambert, J., Singh, J., Khandelwal, S., Pan, B., Kumar, R., Hartnett, A., Pontes, J. K., Ramanan, D., Carr, P., & Hays, J. (2021/2023).** *Argoverse 2: Next Generation Datasets for Self-Driving Perception and Forecasting.* NeurIPS Track on Datasets and Benchmarks. Link: [arXiv:2301.00493](https://arxiv.org/abs/2301.00493) [21].
   - **Takeaway:** Popularized Apache Arrow Feather/Parquet as a first-class container for LiDAR sweeps, 3D cuboids, and HD vector maps. Confirms that Node 24 workers with `apache-arrow` can natively ingest modern AV datasets without Python or C++ bindings.

9. **Hobu, Inc. (2021).** *Cloud Optimized Point Cloud (COPC) Specification — Version 1.0.* Link: [copc.io](https://copc.io/) [1].
   - **Takeaway:** Defines the single-file LAZ 1.4 octree layout (`info` VLR + `hierarchy` EVLR + variably chunked point pages) enabling byte-range LOD reads. Provides our strongest candidate for a lossless, streamable local point-cloud preparation & viewing cache.

10. **Cozzi, P., & Lilley, S. (Eds.), Open Geospatial Consortium (2023).** *OGC 3D Tiles Specification 1.1 (OGC 22-025r4).* Published 2023-01-12. Link: [OGC 22-025r4](https://docs.ogc.org/cs/22-025r4/22-025r4.html) [7].
    - **Takeaway:** Retires custom `.pnts`/`.b3dm` payloads in favor of glTF 2.0 `.glb` tiles with implicit octree/quadtree tiling, `EXT_mesh_features`, and `EXT_structural_metadata`. Gives our app a single standard path whenever a labeling project combines large meshes, point clouds, and semantic feature tables.

11. **ASAM e.V. (2021).** *ASAM OpenLABEL v1.0.0 — Annotation Format and Labeling Methods for Multi-Sensor Data and Scenario Tagging.* Released 2021-11-12. Link: [asam.net/standards/detail/openlabel](https://www.asam.net/standards/detail/openlabel/) [25].
    - **Takeaway:** Provides a free-to-use JSON Schema standard encoding multi-rate sensor streams, explicit coordinate-frame transform trees, and 3D cuboids. Strongest candidate for interoperable multi-sensor 3D annotation export/import across industry labeling tools.

12. **OGC / GeoParquet Contributors (2026).** *GeoParquet Specification v2.0.0.* Released 2026-11-05 (building on Apache Parquet Format v2.11+ native `GEOMETRY`/`GEOGRAPHY` types, March 2025). Link: [opengeospatial/geoparquet](https://github.com/opengeospatial/geoparquet) [19].
    - **Takeaway:** Standardizes native Parquet spatial types and row-group bounding-box statistics so SQL/Arrow engines prune spatial chunks without custom index files. Directly useful for storing per-tile manifests, 3D cuboid catalogs, and tabular point attributes alongside binary geometry.

13. **Zarr Developers (2026).** *Zarr Core Format Specification v3.1.* Link: [zarr-specs v3](https://zarr-specs.readthedocs.io/en/latest/v3/core/index.html) [23].
    - **Takeaway:** Adds composable codec pipelines and indexed **sharding** (`sharding_indexed`) to pack many small array chunks into larger files. Key reference if our labeling module outputs dense voxel grids, occupancy grids, or multi-resolution 3D segmentation masks for PyTorch training.

14. **Foxglove Technologies (2022–2026).** *MCAP Format Specification.* Link: [mcap.dev/spec](https://mcap.dev/spec) [22].
    - **Takeaway:** Defines an append-only, Zstd/LZ4-chunked, footer-indexed container with embedded schemas that is now ROS 2's default recording format. Lets our Node 24 workers seek arbitrary LiDAR/camera timestamps in O(1) directly from user-picked robotics bag files via `@mcap/core`.

15. **Alliance for OpenUSD (2025).** *OpenUSD Core Specification 1.0.* Announced 2025-12-17. Link: [aousd.org announcement](https://aousd.org/news/core-spec-announcement/) [34].
    - **Takeaway:** Formalizes USD's data model, composition semantics, and `.usda`/`.usdc`/`.usdz` interchange formats for simulation and digital-twin pipelines. Signals that USD import/export will matter for robotics/sim users, best isolated in an optional Python `usd-core` worker that converts to/from glTF.

16. **The Khronos Group (2026).** *glTF 2.0 Specification & Ratified `KHR_gaussian_splatting` Extension (with `KHR_draco_mesh_compression` and `EXT_meshopt_compression`).* Link: [KhronosGroup/glTF](https://github.com/KhronosGroup/glTF) [32].
    - **Takeaway:** Unifies triangles, compressed buffers, point primitives, and (as of 2026) 3D Gaussian splats inside one royalty-free `.glb` container. Makes glTF 2.0 + `glTF-Transform` the clear backbone for our mesh and emerging 3DGS viewing/delivery pipeline.

17. **W3C GPU for the Web Working Group (2026).** *WebGPU Specification.* Link: [w3.org/TR/webgpu](https://www.w3.org/TR/webgpu/) [40].
    - **Takeaway:** Exposes compute shaders to Chromium/Electron 45 while enforcing strict default buffer caps (`maxBufferSize = 256 MiB`). Dictates that our data-prep layer must cap individual GPU-bound tile buffers well below 256 MiB and enables compute-based point rendering in three.js `WebGPURenderer`.

---

## 3. Recurring Architecture Patterns

1. **Separate Processing/Archive Formats from Viewing/Streaming Formats**
   - *Pattern:* Keep lossless, editable, or ML-friendly data in one format (LAZ/COPC, Parquet/Arrow, `.npy`, raw `.ply`) while generating GPU-ready, LOD-chunked, quantized, origin-shifted tiles for interactive rendering (`octree.bin`, COPC LOD nodes, `.glb` with Meshopt/Draco, `.spz`).
   - *Tools using it:* Potree (`LAS/LAZ` → Potree 2.0 octree) [8, 9], Cesium/3D Tiles (`LAS/OBJ` → `.glb` tileset) [7], FiftyOne (`.fo3d` scene manifest pointing to `.glb`/`.pcd` + MongoDB label store) [28], 3DGS pipelines (`.ply` master → `.spz` / `KHR_gaussian_splatting` delivery) [32, 36].
   - *App implication (`INFERRED`):* Never mutate raw user files in place or feed raw `.las`/`.obj`/`.ply` directly to three.js. Prepare a local project cache pairing a lossless attribute store (COPC or Arrow/Parquet) with GPU-ready chunks.

2. **Single-File / Sharded Indexed Containers (Eliminating Small-File Explosion)**
   - *Pattern:* Pack hierarchical chunks into one (or very few) files with an embedded byte-offset index footer or header VLR/EVLR so readers perform O(1) range reads without creating millions of tiny files.
   - *Tools using it:* COPC (single `.copc.laz` replacing EPT folders) [1, 2], Potree 2.0 (3 files replacing Potree 1.x millions of files) [8, 9], MCAP (chunked log + footer `ChunkIndex`) [22], Zarr v3.1 (`sharding_indexed` codec) [23], 3D Tiles 1.1 implicit subtree files [7].

3. **Columnar Attributes & Zero-Copy Binary IPC**
   - *Pattern:* Store per-point/per-box attributes as contiguous typed column arrays (Structure-of-Arrays) rather than interleaved JS objects/JSON records, enabling column pruning, SIMD/WASM/GPU upload, and zero-copy transfer between Node workers, Python workers, and three.js `BufferAttribute`.
   - *Tools using it:* Apache Arrow / Parquet / GeoParquet [17, 19], Waymo Open Dataset v2 [20], Argoverse 2 Feather [21], `loaders.gl` v4/v5 [38], Niantic SPZ [36], Pointcept per-attribute `.npy` layout [29].

4. **Pull-Based Chunked / Streaming Execution with Capability Negotiation**
   - *Pattern:* Push fixed-size point/message batches (10k–100k items) through a streaming pipeline in bounded RAM; explicitly detect non-streamable operations (global ICP, Poisson surface reconstruction, statistical outlier removal) and route them to tiled out-of-core or native/Python batch executors.
   - *Tools using it:* PDAL (`execute_streaming` + `streamable` negotiation) [13], MCAP chunk readers [22], `parquet-wasm` row-group readers [18], `copc.js` node-by-node reads [37].

5. **Space-Filling Curves (Morton / Hilbert) for Locality Across Storage, Rendering, and ML**
   - *Pattern:* Reorder unordered 3D points along Z-order (Morton) or Hilbert curves so spatially adjacent points live contiguously in disk chunks, compression blocks, GPU cache lines, and transformer patches.
   - *Tools using it:* TileDB sparse 3D arrays [24], PotreeConverter / Schütz octree & compute rasterizers [9, 10], Point Transformer V3 / Pointcept [29], GeoParquet spatial sorting [19].

6. **Explicit Canonical Intermediate Representation (IR) & Coordinate-Frame Registry**
   - *Pattern:* Define one strict internal scene + coordinate-frame + cuboid contract (explicit handedness, up/forward axes, center origin, yaw sign, units, local double-precision origin shift) and isolate every dataset format (KITTI, nuScenes, Waymo, OpenLABEL, Datumaro, FiftyOne) behind stateless import/export adapters.
   - *Tools using it:* ASAM OpenLABEL (`coordinate_systems` + `streams`) [25], MMDetection3D v1.1+ (`LiDAR`/`Camera`/`Depth` unified right-handed boxes) [26], Datumaro [27], `trajdata` [30], ScenarioNet [31], Niantic SPZ (`SPZ_ADOBE_coordinate_system`) [36].

---

## 4. Risks and Trade-offs

1. **Licensing Traps (Copyleft & Proprietary Splits)**
   - **`LAStools` is dual-part / mostly proprietary:** `LAStools/LAStools` `LICENSE.txt` explicitly separates a small open-source core (`LASzip`, `LASlib`, `las2las`, `lasinfo`, `lascopcindex`) from closed-source processing tools that require paid commercial/government licenses and cap max point counts in free evaluation mode [6]. **Mitigation:** Never depend on closed `LAStools`; use Apache-2.0 `LASzip`/`laz-perf`/`laz-rs` + BSD-3 `PDAL` [3, 4, 5, 13].
   - **GPL / AGPL contagion:** `CloudCompare` is **GPL-2.0-or-later** (`CCCoreLib` is LGPL-2.0+, turning GPL if built with CGAL) [16]; `Entwine` is **LGPL-2.0** [2]; **`Potree-Next` is AGPL-3.0** [12]. **Mitigation:** Do not link or copy code from CloudCompare or Potree-Next into a permissive/commercial Electron app; prefer MIT/BSD/Apache-2.0 tools (`PDAL`, `Open3D`, `PotreeConverter` BSD-2, `copc.js`, `loaders.gl`, `glTF-Transform`, `three.js`, `spz`, `mcap`).
   - **Dataset-code vs. dataset-data licenses:** Waymo's SDK is mostly Apache-2.0 (excluding `wdl_limited`), while Waymo/Argoverse datasets themselves are non-commercial [20, 21]; Inria's original 3DGS training code is non-commercial [35]. Keep adapters clean and never bundle non-commercial sample assets or training code.

2. **WASM vs. Native vs. JS Speed and Memory Ceilings**
   - **V8 string & worker heap limits:** Node 24's `MAX_STRING_LENGTH` (~512 MiB) crashes naive ASCII `.ply`/`.obj`/`.pcd` or monolithic OpenLABEL JSON parsers; worker heaps near 4 GiB fail on whole-file `Float32Array` allocations of >50–100M points (`INFERRED`).
   - **WASM32 limits & throughput:** `laz-perf` WASM and `parquet-wasm` eliminate C++ packaging headaches and are fast enough for interactive COPC node/chunk streaming (`INFERRED`) [3, 18, 37], but WASM32 linear memory is bounded at 2–4 GiB and single-threaded WASM lags native multi-core Rust (`laz-rs` + Rayon) or C++ (`PDAL`/`PotreeConverter`) by ~3x–10x on multi-GB bulk indexing (`INFERRED`) [4, 8, 13].
   - **WebGPU / WebGL GPU caps:** WebGPU defaults `maxBufferSize` to 256 MiB [40] and has 1px-only hardware points (`INFERRED`). Without LOD chunking + local float64-to-float32 origin recentering, three.js will either lose GPU context or show severe jitter on georeferenced LiDAR (`INFERRED`) [39, 40].

3. **Python Dependency Weight & Desktop Packaging**
   - Shipping an embedded Python environment with `open3d` + `pdal` + `pyarrow` + `torch`/CUDA easily bloats an Electron installer by **1–5+ GB** and creates Windows DLL/MSVC/CUDA version fragility (`INFERRED`) [13, 14, 29].
   - **Trade-off (`INFERRED`):** Keep the **core Electron + Node 24 + WASM pipeline self-contained** (`copc.js` + `laz-perf`, `glTF-Transform` + Draco/Meshopt, `@mcap/core`, `apache-arrow` + `parquet-wasm`, chunked binary PLY/PCD/OBJ parsers) so 80% of prep/viewing works out of the box with a tiny install footprint, and treat Python (`PDAL`, `Open3D`, `Datumaro`, `usd-core`) or native CLI binaries (`PotreeConverter`, `PDAL`) as **optional/detected external workers** for heavy geometry ops (Poisson meshing, ICP, USD conversion, massive COPC indexing).

4. **Coordinate-System, Yaw-Sign, and Mesh-Reindexing Bugs**
   - Mixing KITTI (camera Y-down, bottom center, left-handed `rot_y`), nuScenes (`(w, l, h)`, geometric center, quaternion), Waymo (`(l, w, h)`, geometric center, Z-up), OpenLABEL (often Y-forward cuboids), and three.js (Y-up, `-Z` forward) causes silent 90°/mirrored box corruption—the exact class of bug that forced MMDetection3D's breaking v1.1 refactor [25, 26, 39].
   - Similarly, Draco mesh compression reorders vertices/triangles, breaking external vertex/face segmentation label arrays unless labels travel as glTF attributes (`EXT_mesh_features`) or index-preserving codecs (`EXT_meshopt_compression`) are used (`INFERRED`) [7, 32].

5. **Ecosystem Churn (3DGS & `loaders.gl` v5 & Stalled Repos)**
   - 3DGS formats were fragmented across `.ply`, `.splat`, `.ksplat`, `.sog`, and `.spz`, only stabilizing around `spz` v3.0 and ratified `KHR_gaussian_splatting` in 2026 [32, 36].
   - `loaders.gl` is mid-transition between v4.5.x (`@loaders.gl/las`, `@loaders.gl/3d-tiles`) and v5.0.x (`@loaders.gl/core`) [38], and `mmdetection3d` has had no commits since July 2024 [26]. Pin versions and wrap third-party readers behind internal interfaces (`INFERRED`).

---

## 5. Sources

1. Hobu, Inc. — Cloud Optimized Point Cloud (COPC) Specification v1.0 (2021; repo updated 2026-08-18): https://copc.io/
2. Manning, C. / Hobu, Inc. — Entwine v3.2.1 (released 2025-10-15; updated 2026-11-16): https://github.com/connormanning/entwine
3. Hobu, Inc. — laz-perf C++ v3.4.0 & WASM (released 2023-08-23; npm v0.0.7, 2025-02-19; updated 2026-10-18): https://github.com/hobuinc/laz-perf
4. laz-rs Contributors — laz-rs (`laz` crate v0.14.0, 2026-11-15; PyPI `lazrs` v0.9.0, 2026-11-16): https://github.com/laz-rs/laz-rs
5. rapidlasso / LASzip Contributors — LASzip v3.5.0 (released 2025-12-08; updated 2026-10-26): https://github.com/LASzip/LASzip
6. rapidlasso GmbH — LAStools v2.0.5 & `LICENSE.txt` (updated 2026-11-23): https://github.com/LAStools/LAStools
7. Cozzi, P., & Lilley, S. (Eds.), OGC — 3D Tiles Specification 1.1 (OGC 22-025r4, published 2023-01-12): https://docs.ogc.org/cs/22-025r4/22-025r4.html
8. Schütz, M. / Potree Contributors — PotreeConverter v2.1.5 (released 2026-09-23): https://github.com/potree/PotreeConverter
9. Schütz, M., Ohrhallinger, S., & Wimmer, M. — *Fast Out-of-Core Octree Generation for Massive Point Clouds*, Computer Graphics Forum 39(7), pp. 155–167 (2020-10): https://www.cg.tuwien.ac.at/research/publications/2020/SCHUETZ-2020-MPC/
10. Schütz, M., Kerbl, B., & Wimmer, M. — *Software Rasterization of 2 Billion Points in Real Time*, PACMCGIT 5(3), pp. 1–17 (2022-07-25): https://arxiv.org/abs/2204.01287
11. Schütz, M., Herzberger, L., & Wimmer, M. — *SimLOD: Simultaneous LOD Generation and Rendering for Point Clouds*, PACMCGIT 7(1), pp. 1–20 (2024-05-11; arXiv 2023-10-05): https://arxiv.org/abs/2310.03567
12. Schütz, M. — Potree-Next WebGPU Rewrite (AGPL-3.0; updated 2025-10-07): https://github.com/m-schuetz/Potree-Next
13. Hobu, Inc. / PDAL Contributors — PDAL v2.10.2 (released 2026-06-12; PyPI `pdal` v3.5.5, 2026-07-31; updated 2026-11-23): https://github.com/PDAL/PDAL
14. Open3D Contributors — Open3D v0.20.0 (released 2026-09-16; updated 2026-11-14): https://github.com/isl-org/Open3D
15. Point Cloud Library Contributors — PCL v1.15.1 (released 2025-08-26; updated 2026-11-14): https://github.com/PointCloudLibrary/pcl
16. CloudCompare Contributors — CloudCompare v2.13.2 & `CCCoreLib` (stable 2024-07-11; updated 2026-11-28): https://github.com/CloudCompare/CloudCompare
17. Apache Software Foundation — Apache Arrow v26.0.1 (released 2026-11-03; npm `apache-arrow` v21.2.0, 2026-07-21): https://github.com/apache/arrow
18. Barron, K. — parquet-wasm v0.9.0 (released 2026-09-25; updated 2026-11-23): https://github.com/kylebarron/parquet-wasm
19. OGC / GeoParquet Contributors — GeoParquet Specification v2.0.0 (released 2026-11-05): https://github.com/opengeospatial/geoparquet
20. Waymo LLC — Waymo Open Dataset v2 Parquet SDK (updated 2026-01-08): https://github.com/waymo-research/waymo-open-dataset
21. Wilson, B., et al. — *Argoverse 2: Next Generation Datasets for Self-Driving Perception and Forecasting*, NeurIPS D&B (arXiv 2023-01-02; `av2` v0.3.6, 2026-02-19): https://arxiv.org/abs/2301.00493
22. Foxglove Technologies — MCAP Format Specification (`@mcap/core` v2.4.0, 2026-10-26; Python `mcap` v1.6.0, 2026-10-19): https://mcap.dev/spec
23. Zarr Developers — Zarr Core Specification v3.1 (Python `zarr` v3.4.2, 2026-10-27; updated 2026-11-17): https://zarr-specs.readthedocs.io/en/latest/v3/core/index.html
24. TileDB, Inc. — TileDB v2.30.1 (released 2026-02-25; updated 2026-10-20): https://github.com/TileDB-Inc/TileDB
25. ASAM e.V. — ASAM OpenLABEL v1.0.0 Specification (released 2021-11-12): https://www.asam.net/standards/detail/openlabel/
26. OpenMMLab — MMDetection3D v1.4.0 & `coord_sys_tutorial.md` (released 2024-01-08; updated 2024-07-10): https://github.com/open-mmlab/mmdetection3d
27. Open Edge Platform / Datumaro Contributors — Datumaro v1.13.14 (released 2026-11-26): https://github.com/open-edge-platform/datumaro
28. Voxel51 — FiftyOne v1.22.1 & `fiftyone.core.threed` / `.fo3d` (released 2026-09-29; updated 2026-11-28): https://github.com/voxel51/fiftyone
29. Wu, X., et al. — *Point Transformer V3: Simpler, Faster, Stronger*, CVPR 2024 (arXiv 2023-12-15; Pointcept v1.7.0, 2026-04-02): https://arxiv.org/abs/2312.10035
30. Ivanovic, B., Song, G., Gilitschenski, I., & Pavone, M. — *trajdata: A Unified Interface to Multiple Human Trajectory Datasets*, NeurIPS 2023 D&B (arXiv 2023-07-26): https://arxiv.org/abs/2307.13924
31. Li, Q., et al. — *ScenarioNet: Open-Source Platform for Large-Scale Traffic Scenario Simulation and Modeling*, NeurIPS 2023 (arXiv 2023-06-21): https://arxiv.org/abs/2306.12241
32. The Khronos Group — glTF 2.0, `KHR_draco_mesh_compression`, `EXT_meshopt_compression`, and ratified `KHR_gaussian_splatting` (updated 2026-11-25): https://github.com/KhronosGroup/glTF
33. McCurdy, D. — glTF-Transform (`@gltf-transform/core` v4.5.1, 2026-09-28): https://gltf-transform.dev/
34. Alliance for OpenUSD — OpenUSD Core Specification 1.0 Announcement (2025-12-17; updated 2026-08-11; OpenUSD v26.11.1, 2026-10-21): https://aousd.org/news/core-spec-announcement/
35. Kerbl, B., Kopanas, G., Leimkühler, T., & Drettakis, G. — *3D Gaussian Splatting for Real-Time Radiance Field Rendering*, ACM TOG 42(4) / SIGGRAPH 2023 (2023-07-26): https://arxiv.org/abs/2308.04079
36. Niantic Spatial — SPZ v3.0.0 Compressed 3D Gaussian Splat Format (released 2026-05-05; updated 2026-11-14): https://github.com/nianticlabs/spz
37. Manning, C. — copc.js v0.0.9 (released 2026-08-10): https://github.com/connormanning/copc.js
38. vis.gl / OpenJS Foundation — loaders.gl v5.0.3 (`@loaders.gl/core` v5.0.3, 2026-11-28; `@loaders.gl/las` & `@loaders.gl/3d-tiles` v4.5.5, 2026-11-17): https://github.com/visgl/loaders.gl
39. Cabello, R. (mrdoob) & Contributors — three.js r187 (released 2026-10-30; updated 2026-11-28): https://github.com/mrdoob/three.js
40. W3C GPU for the Web Working Group — WebGPU Specification (`maxBufferSize` & compute pipeline limits, 2026): https://www.w3.org/TR/webgpu/
