# Tools landscape: 3D data preparation and conversion

Claude's own research, 2026-11-28. Scope: programs that read, convert, clean, tile or package point clouds and meshes, and the 3D labeling tools whose import and export layouts a converter must meet. Facts come from web searches and page reads on 2026-11-28; dates are as the source shows them. "License: known" means taken from memory and not re-checked in this session; licenses that decide what the app may bundle are re-checked in the spot-check step.

## 1. Point cloud engines and libraries

- **PDAL** (C++ library, CLI, Python bindings). Pipelines of stages (readers, filters, writers); stream mode for stages that support it. Newest release 2.10.2 ("12 Jun"); 2.10.0 on "13 Feb" (the page shows no year; a March 2026 mailing-list thread already discusses 2.10.0, so 2026). 2.9.0 on 2025-06-19. Has `readers.arrow` (2.10.2 registers XYZ dims), `readers/writers.copc`, `readers.ept`; 2.10.0 lets `writers.copc` write `pdal_metadata`. Reported problems: `writers.copc` changing global encoding under 2.10.0 (March 2026 list thread); `pdal_wrench` failing on COPC input in QGIS with PDAL 2.9.0 (OSGeo4W ticket #898, Dec 2025). License: BSD (LICENSE.txt, checked). Fit: native binaries only (conda, OSGeo4W); no npm or WASM build. [1][2][3][4][5][52]
- **Open3D** (C++, Python). v0.19.0 on 2025-01-08: experimental SYCL GPU support, Python 3.12, NumPy 2. v0.20.0 on 2026-09-16 (asset timestamps): reads Gaussian splats from PLY, SPLAT and SPZ as tensor point clouds; the wheel is about 335 MB smaller; Open3D-ML dependencies moved to `open3d[ml]`; Python 3.10-3.14; Windows CUDA and XPU wheels are previews; OpenMP replaced by TBB. License: MIT (checked). Fit: optional Python worker only. [6][7][8][52]
- **CloudCompare** (C++/Qt desktop with a command-line mode and plugins). Latest stable 2.13.2 "Kharkiv" (2024-07-08); 2.14.beta on 2026-11-21. License: known GPL. Fit: a desktop tool users may already own; cannot be bundled or linked into a non-GPL app. [9]
- **laspy** (Python LAS/LAZ). 2.6.0 on 2025-07-06, 2.6.1 on 2025-07-07, 2.7.0 on 2026-01-14. COPC through `CopcReader` needs the optional `lazrs` backend (`pip install laspy[lazrs]`). License: known BSD. [10][11]
- **laz-perf** (C++ with a WASM UMD build that runs in Node and browsers; `npm install laz-perf`). Decoder behind most JS LAZ/COPC readers. License: Apache-2.0 (checked). [12][52]
- **copc.js** (TypeScript, ES module). Reads LAS/LAZ/COPC/EPT headers, hierarchy and points; decodes with laz-perf. Used by giro3d's COPC and LAS sources. License: MIT (checked). The README shows `Copc.create(filename)` and says a getter can be passed instead of a filename; it does not state the runtime (Node or browser). Source (`src/utils/getter.ts`): `type Getter = (begin, end) => Promise<Uint8Array>` with `end` exclusive; `create(arg: string | Getter)` returns a passed function unchanged, sends http(s) strings to a Range-request getter and any other string to `getFsGetter`, which reads `fs.createReadStream(filename, { start: begin, end: end - 1 })`. So local files work in Node with ranged reads. Points are decoded per chunk with laz-perf's `ChunkDecoder` (`decompressChunk`) or per file with `LASZip` (`decompressFile`), copying bytes into the WASM heap and calling `getPoint` per point. laz-perf's JS entry is `createLazPerf()`, exposing `LASZip` and `ChunkDecoder`. [13][14][52][53]
- **@loaders.gl/las** 4.4.1: LAS/LAZ loader, depends on an old `laz-perf ^0.0.6`; COPC support not confirmed. [15]
- **PotreeConverter 2.x**: latest release 2.1.5 (23 Sep; the apprentice dates it 2026-09-23), after 2.1.4 (22 Sep) and 2.1.3 (22 Jun; adds point data format 8). My first pass saw only 2.1.3; corrected on 2026-11-28 from the releases page. 2.0 was a rewrite for streaming massive clouds. **Potree-Next** is the WebGPU viewer; the project says it ships as Potree 3.0 once WebGPU works on Linux and mobile (netidee final report, Oct 2025). License: PotreeConverter known BSD-2; Potree-Next is AGPL-3.0 (LICENSE file read 2026-11-28), so its code cannot be copied into this app. [16][17][54]
- **Rerun** (Rust SDK and viewer). Data is column-oriented Apache Arrow record batches in chunks, stored as `.rrd` or streamed over gRPC; version 0.32/0.33 in 2026. The README warns that multi-million point clouds can be slow. License: known MIT/Apache-2.0. [18][19]
- **Lichtblick**: MPL-2.0 fork of Foxglove Studio (BMW AG, 2024), made after Foxglove 2.0 stopped publishing Studio as open source; reads MCAP, ROS 1/2 and Velodyne data. [20][21]

## 2. Mesh and splat tools

- **MeshLab 2025.07** (2025-07-22): ARM64 Linux/macOS builds, 3MF support; PyMeshLab 2025.7 (post1 on 2026-01-30). License: known GPL-3.0. [22][23]
- **Assimp 6.0** (6.0.0 on 2025-05-31, 6.0.2 on 2025-06-08; latest release v6.0.6, from the releases/latest redirect on 2026-11-28; the apprentice's audit dates it 2026-11-09): reads about 57 formats (Wikipedia) or "40+" (README). License: known BSD-3. Native library. [24]
- **glTF-Transform 4.x** (`@gltf-transform/cli`; 4.2.0 stable, 4.4.0 alpha seen): `optimize` now defaults to Meshopt compression; Draco still available. Pure JS/TS, so it runs inside Node. License: MIT (checked); its codecs meshoptimizer (MIT) and Draco (Apache-2.0) checked too. [25][26][52]
- **Gaussian splats**: Khronos announced `KHR_gaussian_splatting` at SIGGRAPH 2025 with OGC, Niantic Spatial, Cesium and Esri; release candidate in February 2026. The extension README in the KhronosGroup/glTF repository now says "Complete, Ratified by the Khronos Group" (read 2026-11-28; no ratification date or press release found). Companion `KHR_gaussian_splatting_compression_spz`; SPZ (Niantic Spatial, MIT) is up to 90% smaller than PLY. Segments.ai documents that PLY splat files are not supported; Open3D 0.20 reads them. [27][28][29][8]

## 3. Dataset and label converters

- **Datumaro** (now under the open-edge-platform org; CVAT keeps its own fork): 3D formats `kitti_raw` (`velodyne_points/` .pcd + `tracklet_labels.xml`, Cuboid3d tracks) and `sly_pointcloud` (`ds0/ann`, `ds0/pointcloud`, `key_id_map.json`, `meta.json`; cuboid_3d with `track_id`); converts between them. CLI flags changed between versions (`--save-images` became `--save-media`). [30][31]
- **MMDetection3D**: last release v1.4.0 (2024-01-08). An ecosyste.ms scorecard from 2025-08-11 found no commits or issue activity in 90 days. Its `create_data` converters (KITTI, nuScenes, Waymo, Lyft) are still the de facto reference, but stale. OpenPCDet status not established. [32][33]
- **Pointcept**: preprocessing scripts per dataset (ScanNet; nuScenes info generation adapted from OpenPCDet; Waymo listed); Sonata self-supervised pretraining (CVPR 2025) shipped with Pointcept v1.6.0. [34]
- **FiftyOne**: `.fo3d` scene files since 0.24; meshes GLTF, OBJ, PLY, STL, FBX 7.x+; point clouds PCD via `fo.PointCloud` (path must end in .pcd); PLY point clouds through `PlyMesh(is_point_cloud=True)`; point-cloud-only datasets supported. [35][36]
- **VCD (Vicomtech)**: reference toolkit for ASAM OpenLABEL 1.0.0; Python `vcd` 6.0.3 (2023-11-27, MIT); TypeScript `vcd-ts` on npm. Other OpenLABEL libraries: `aveas-openlabel`, `uai-openlabel`. [37][38]

## 4. 3D labeling tools: what they take in and give out

- **CVAT** (MIT): 3D tasks support cuboids only (shape and track modes); no point segmentation in the official docs. Point cloud formats come from Datumaro (KITTI Raw, Supervisely Point Cloud); the CVAT format page itself lists only KITTI 1.0 with a 3D tag. [39][40]
- **Xtreme1** (Apache-2.0): the repo says the development team has disbanded and the project is no longer developed; BasicAI is the commercial continuation. [41]
- **labelCloud**: lightweight 3D box tool; reads .pcd, .ply, .pts, .xyzrgb, .xyz, .xyzn, .bin; many label export formats; newest PyPI version 1.1.1. License: GPL-3.0 (checked). [42][52]
- **SUSTechPOINTS** (GPL-3.0): binary/pcd point clouds plus jpg/png images; about 900 stars; no releases published. [43][44]
- **ParaLabel** (Kitware, 2025-03-03, Apache-2.0): ParaView plugin for 3D oriented-box annotation at scale; labels go into one XML file, a KITTI3D variant without time; the demo used IGN LiDAR HD tiles converted to .vtu. [45]
- **SALT** (repo created March 2025): semi-automatic LiDAR labeling, early stage (about 20 stars). [46]
- **Supervisely** (commercial, community edition): native .pcd, .ply, .las, .laz for point clouds and episodes (the PLY app converts to PCD); nuScenes (.bin + json under LIDAR_TOP), KITTI 3D (app), KITTI-360 episodes (.bin + .xml), Lyft. [47][48]
- **Segments.ai** (commercial): KITTI/nuScenes binary .bin point clouds; PLY splats unsupported; export notes on adding back the first frame's ego position. Acquired by Uber on 2025-10-02 (Uber AI Solutions). [29][49]
- Others seen: Encord (PCD projects), AWS SageMaker Ground Truth (point cloud sequence manifests), MathWorks Lidar Labeler; Label Studio has only limited 3D support through a community plugin. [50][51]

## 5. Observations (Claude)

1. No single open tool covers convert + validate + package for 3D labeling. Engines (PDAL, Open3D, CloudCompare) handle geometry; dataset tools (Datumaro, mmdet3d, Pointcept) handle labels for specific datasets; each labeling tool accepts a few fixed layouts. A local tool can fill that gap with one intermediate model, per-format readers and writers, and checks (frames, units, box conventions, point counts).
2. Two flagship open projects stalled (Xtreme1 disbanded; mmdetection3d without a release since January 2024) and one commercial player was absorbed (Segments.ai into Uber). Building on specifications (LAS/COPC, PCD, KITTI, nuScenes, OpenLABEL, glTF) is safer than depending on any one tool.
3. JS-native options exist for the Electron main process: laz-perf (WASM) and copc.js for LAS/LAZ/COPC, glTF-Transform for glTF with Meshopt/Draco, three.js loaders for PCD/PLY in the page. PDAL and Open3D fit only as optional native or Python workers.
4. CloudCompare, MeshLab, labelCloud and SUSTechPOINTS are GPL: reference or user-installed tools, never bundled.

## Sources

1. https://lists.osgeo.org/pipermail/pdal/2025-June/002908.html (2025-06-19)
2. https://github.com/PDAL/PDAL/releases (read 2026-11-28)
3. https://newreleases.io/project/github/PDAL/PDAL/release/2.10.0
4. https://lists.osgeo.org/pipermail/pdal/2026-March.txt (2026-03)
5. https://lists.osgeo.org/pipermail/osgeo4w-dev/2025-December/005175.html (2025-12)
6. https://github.com/isl-org/Open3D/releases (read 2026-11-28)
7. https://sycl.tech/news/2025/01/08/open3d-v0-19-brings-cross-platform-gpu-support-via-sycl (2025-01-08)
8. https://newreleases.io/project/github/isl-org/Open3D/release/v0.20.0
9. https://www.cloudcompare.org/release/ (read 2026-11-28)
10. https://pypi.org/project/laspy/ (read 2026-11-28)
11. https://laspy.readthedocs.io/en/latest/installation.html
12. https://github.com/hobuinc/laz-perf
13. https://github.com/KatapultDevelopment/katapult-copc.js
14. https://app.unpkg.com/@giro3d/giro3d@2.0.3/files/src/sources/COPCSource.ts
15. https://cdn.jsdelivr.net/npm/@loaders.gl/las@4.4.1/package.json
16. https://github.com/potree/PotreeConverter/releases
17. https://www.netidee.at/sites/default/files/2025-10/prj6863_Call18_Endbericht_V02.pdf (2025-10)
18. https://raw.githubusercontent.com/rerun-io/rerun/main/README.md
19. https://raw.githubusercontent.com/rerun-io/rerun/main/ARCHITECTURE.md
20. https://raw.githubusercontent.com/lichtblick-suite/lichtblick/develop/LICENSE
21. https://discourse.openrobotics.org/t/foxglove-2-0-integrated-ui-new-pricing-and-open-source-changes/36583
22. https://en.wikipedia.org/wiki/MeshLab
23. https://zenodo.org/records/16314742 (2025-07-22)
24. https://en.wikipedia.org/wiki/Open_Asset_Import_Library
25. https://www.github.com/donmccurdy/glTF-Transform/blob/main/CHANGELOG.md
26. https://gltf-transform.dev/cli
27. https://www.ogc.org/blog-article/ogc-khronos-and-geospatial-leaders-add-3d-gaussian-splats-to-the-gltf-asset-standard/ (2025)
28. https://www.cgchannel.com/2026/02/3d-gaussian-splats-are-being-added-to-the-gltf-standard/ (2026-02-05)
29. https://docs.segments.ai/reference/sample-types/supported-file-formats
30. https://open-edge-platform.github.io/datumaro/latest/docs/data-formats/formats/kitti_raw.html
31. https://open-edge-platform.github.io/datumaro/latest/docs/data-formats/formats/sly_pointcloud.html
32. https://github.com/open-mmlab/mmdetection3d (read 2026-11-28)
33. https://awesome.ecosyste.ms/api/v1/projects/github.com%2Fopen-mmlab%2Fmmdetection3d (snapshot 2025-08-11)
34. https://www.github.com/Pointcept/Pointcept
35. https://docs.voxel51.com/getting_started/threed_visual_ai/01_getting_started_3d.html
36. https://voxel51.com/blog/announcing-fiftyone-0-24-with-3d-meshes-and-custom-workspaces
37. https://pypi.org/project/vcd/ (read 2026-11-28)
38. https://vcd.vicomtech.org/documentation/documentation-vcd
39. https://docs.cvat.ai/docs/annotation/manual-annotation/modes/3d-object-annotation/ (read 2026-11-28)
40. https://docs.cvat.ai/docs/dataset_management/formats/ (read 2026-11-28)
41. https://github.com/xtreme1-io/xtreme1
42. https://pypi.org/project/labelCloud
43. https://github.com/naurril/SUSTechPOINTS (read 2026-11-28)
44. https://relatedrepos.com/gh/naurril/SUSTechPOINTS
45. https://www.kitware.com/paralabel-a-paraview-plugin-for-3d-object-detection-annotation-at-scale/ (2025-03-03)
46. https://awesome.ecosyste.ms/projects/github.com%2FCavendish518%2FSALT
47. https://docs.supervisely.com/import-and-export/import/supported-annotation-formats/pointclouds
48. https://docs.supervisely.com/import-and-export/import/supported-annotation-formats/pointcloud_episodes
49. https://www.bloomberg.com/news/articles/2025-10-02/uber-buys-data-labeling-startup-in-push-to-sell-ai-services (2025-10-02)
50. https://docs.encord.com/platform-documentation/Annotate/annotate-projects/project-pcd
51. https://encord.com/blog/best-tools-labeling-3d-files-2026
52. License checks on 2026-11-28 (GitHub repo pages and LICENSE files): https://github.com/hobuinc/laz-perf, https://github.com/connormanning/copc.js, https://github.com/donmccurdy/glTF-Transform, https://github.com/PDAL/PDAL/blob/master/LICENSE.txt, https://github.com/isl-org/Open3D/blob/main/LICENSE, https://github.com/ch-sa/labelCloud, https://github.com/zeux/meshoptimizer, https://github.com/google/draco
53. https://github.com/connormanning/copc.js/blob/master/src/utils/getter.ts and https://github.com/connormanning/copc.js/blob/master/src/las/point-data.ts (read 2026-11-28); https://github.com/hobuinc/laz-perf (README)
54. Corrections on 2026-11-28: https://raw.githubusercontent.com/m-schuetz/Potree-Next/main/LICENSE (AGPL-3.0); https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_gaussian_splatting (status line); https://github.com/potree/PotreeConverter/releases (2.1.5); https://github.com/assimp/assimp/releases/latest (v6.0.6); https://pypi.org/pypi/pdal/json (3.5.5, sdist only: no Windows wheel); npm three-e57-loader 1.2.0 (MIT, depends on web-e57 1.2.0, Apache-2.0)
