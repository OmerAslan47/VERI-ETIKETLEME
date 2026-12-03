"""Independent verification of all 9 3D labeling export formats using numpy and plyfile.

Runs scripts/verify-pc3d-run.mjs in a temp directory, reads every exported file independently,
verifies values (including OpenPCDet's boxes3d_kitti_camera_to_lidar inverse transform, nuScenes
quaternion->yaw, SemanticKITTI bit split, Pointcept dense indices, PLY labels, OBJ/MTL groups,
and NumPy dtypes/shapes), and proves 3 deliberately corrupted copies are caught.

Usage: C:\\venvs\\v3d\\Scripts\\python scripts/verify-pc3d.py [--keep]
"""
from __future__ import annotations

import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from plyfile import PlyData

REPO = Path(__file__).resolve().parent.parent


def wrap_pi(a: float) -> float:
    return (a + math.pi) % (2 * math.pi) - math.pi


def angle_diff(a: float, b: float) -> float:
    return abs(wrap_pi(a - b))


def parse_kitti_calib(path: Path) -> dict[str, np.ndarray]:
    mats: dict[str, np.ndarray] = {}
    for line in path.read_text("utf-8").splitlines():
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        vals = np.fromstring(v.strip(), sep=" ", dtype=np.float64)
        if k.strip() == "R0_rect":
            mats["R0"] = vals.reshape(3, 3)
        elif k.strip() in ("P2", "Tr_velo_to_cam"):
            mats[k.strip()] = vals.reshape(3, 4)
    return mats


def boxes3d_kitti_camera_to_lidar(boxes_cam: np.ndarray, calib: dict[str, np.ndarray]) -> np.ndarray:
    """Reimplementation of OpenPCDet's boxes3d_kitti_camera_to_lidar.

    boxes_cam: (N, 7) [x, y, z (bottom center in rect cam), l, h, w, ry]
    Returns: (N, 7) [x, y, z (geometric center in lidar), dx=l, dy=w, dz=h, yaw]
    """
    R0 = np.eye(4, dtype=np.float64)
    R0[:3, :3] = calib["R0"]
    Tr = np.eye(4, dtype=np.float64)
    Tr[:3, :4] = calib["Tr_velo_to_cam"]
    C2V = np.linalg.inv(R0 @ Tr)

    xyz_cam = boxes_cam[:, 0:3]
    l, h, w, ry = boxes_cam[:, 3:4], boxes_cam[:, 4:5], boxes_cam[:, 5:6], boxes_cam[:, 6:7]
    pts_h = np.hstack([xyz_cam, np.ones((len(boxes_cam), 1), dtype=np.float64)])
    xyz_lidar = (pts_h @ C2V.T)[:, :3]
    xyz_lidar[:, 2] += h[:, 0] / 2.0
    yaw = -(ry + np.pi / 2.0)
    return np.concatenate([xyz_lidar, l, w, h, yaw], axis=1)


def parse_obj_and_mtl(obj_path: Path, mtl_path: Path):
    mtls: dict[str, tuple[float, float, float]] = {}
    cur_mtl = None
    for line in mtl_path.read_text("utf-8").splitlines():
        t = line.strip()
        if not t or t.startswith("#"):
            continue
        parts = t.split()
        if parts[0] == "newmtl":
            cur_mtl = parts[1]
        elif parts[0] == "Kd" and cur_mtl is not None:
            mtls[cur_mtl] = (float(parts[1]), float(parts[2]), float(parts[3]))

    verts: list[tuple[float, float, float]] = []
    groups: dict[str, list[list[int]]] = {}
    cur_group = None
    cur_usemtl = None
    mtllib_seen = None
    for line in obj_path.read_text("utf-8").splitlines():
        t = line.strip()
        if not t or t.startswith("#"):
            continue
        parts = t.split()
        if parts[0] == "mtllib":
            mtllib_seen = parts[1]
        elif parts[0] == "v":
            verts.append((float(parts[1]), float(parts[2]), float(parts[3])))
        elif parts[0] == "g":
            cur_group = parts[1]
        elif parts[0] == "usemtl":
            cur_usemtl = parts[1]
        elif parts[0] == "f":
            assert cur_group == cur_usemtl and cur_group is not None, f"mismatched g/usemtl: {cur_group} vs {cur_usemtl}"
            idx = [int(tok.split("/")[0]) for tok in parts[1:]]
            groups.setdefault(cur_group, []).append(idx)
    return mtllib_seen, verts, groups, mtls


def verify_openpcdet(out_dir: Path, manifest: dict) -> None:
    root = out_dir / "openpcdet"
    all_txt = (root / "ImageSets" / "all.txt").read_text("utf-8").splitlines()
    assert all_txt == ["000000", "000001_nocalib"], f"unexpected ImageSets: {all_txt}"

    accepted = [c for c in manifest["cloud1"]["cuboids"] if c.get("review") != "pending"]
    lines = (root / "labels" / "000000.txt").read_text("utf-8").splitlines()
    assert len(lines) == len(accepted), f"expected {len(accepted)} openpcdet boxes, got {len(lines)}"
    for line, exp in zip(lines, accepted):
        toks = line.split()
        assert len(toks) == 8
        vals = [float(x) for x in toks[:7]]
        expected_vals = exp["center"] + exp["size"] + [exp["yaw"]]
        assert np.allclose(vals, expected_vals, atol=1e-5), f"openpcdet box mismatch: {vals} vs {expected_vals}"
        assert toks[7] == exp["label"].replace(" ", "_")

    pts = np.load(root / "points" / "000000.npy")
    finite_src = [p for p in manifest["cloud1"]["points"] if isinstance(p["x"], (int, float)) and isinstance(p["y"], (int, float))]
    assert pts.dtype == np.float32 and pts.shape == (len(finite_src), 4), f"bad openpcdet npy: {pts.dtype} {pts.shape}"
    for row, src in zip(pts, finite_src):
        assert np.allclose(row, [src["x"], src["y"], src["z"], src["intensity"]], atol=1e-5)


def verify_kitti(kitti_root: Path, manifest: dict) -> None:
    assert manifest["result"]["skipped"]["noCalib"] == 1
    assert not (kitti_root / "label_2" / "000001_nocalib.txt").exists()

    calib = parse_kitti_calib(kitti_root / "calib" / "000000.txt")
    vel = np.fromfile(kitti_root / "velodyne" / "000000.bin", dtype="<f4").reshape(-1, 4)
    assert vel.shape == (4, 4), f"expected 4 finite rows in kitti velodyne, got {vel.shape}"

    accepted = [c for c in manifest["cloud1"]["cuboids"] if c.get("review") != "pending"]
    lines = (kitti_root / "label_2" / "000000.txt").read_text("utf-8").splitlines()
    assert len(lines) == len(accepted), f"expected {len(accepted)} kitti boxes, got {len(lines)}"

    cam_boxes = []
    img_w, img_h = manifest["cloud1"]["imageSize"]
    for line, exp in zip(lines, accepted):
        t = line.split()
        assert len(t) == 15
        assert t[0] == exp["label"].replace(" ", "_")
        assert t[1] == "0.00" and t[2] == "0"
        alpha = float(t[3])
        x1, y1, x2, y2 = map(float, t[4:8])
        h, w, l = map(float, t[8:11])
        lx, ly, lz = map(float, t[11:14])
        ry = float(t[14])

        assert 0.0 <= x1 <= x2 <= img_w and 0.0 <= y1 <= y2 <= img_h, f"2D box outside image: {(x1,y1,x2,y2)}"
        exp_alpha = wrap_pi(ry - math.atan2(lx, lz))
        assert angle_diff(alpha, exp_alpha) < 1e-3, f"alpha mismatch: {alpha} vs {exp_alpha}"
        cam_boxes.append([lx, ly, lz, l, h, w, ry])

    lidar_rec = boxes3d_kitti_camera_to_lidar(np.array(cam_boxes, dtype=np.float64), calib)
    for rec, exp in zip(lidar_rec, accepted):
        exp_xyz = np.array(exp["center"], dtype=np.float64)
        exp_dxdydz = np.array(exp["size"], dtype=np.float64)
        assert np.max(np.abs(rec[:3] - exp_xyz)) < 2e-3, f"KITTI xyz mismatch: {rec[:3]} vs {exp_xyz}"
        assert np.max(np.abs(rec[3:6] - exp_dxdydz)) < 2e-3, f"KITTI size mismatch: {rec[3:6]} vs {exp_dxdydz}"
        assert angle_diff(float(rec[6]), float(exp["yaw"])) < 2e-3, f"KITTI yaw mismatch: {rec[6]} vs {exp['yaw']}"


def verify_nuscenes(ns_root: Path, manifest: dict) -> None:
    anns = json.loads((ns_root / "sample_annotation.json").read_text("utf-8"))
    cats = json.loads((ns_root / "category.json").read_text("utf-8"))
    assert len(cats) >= 12
    expected = (
        [("000000", c) for c in manifest["cloud1"]["cuboids"] if c.get("review") != "pending"]
        + [("000001_nocalib", c) for c in manifest["cloud2"]["cuboids"]]
    )
    assert len(anns) == len(expected), f"nuscenes ann count {len(anns)} != {len(expected)}"
    for ann, (base, exp) in zip(anns, expected):
        assert ann["token"] == f"{base}_{exp['id']}"
        assert ann["sample_token"] == base
        assert ann["instance_token"] == str(exp["id"])
        assert ann["category_name"] == exp["label"]
        assert ann["frame"] == "sensor"
        assert np.allclose(ann["translation"], exp["center"], atol=1e-6)
        # nuScenes size order: [w=dy, l=dx, h=dz]
        assert np.allclose(ann["size"], [exp["size"][1], exp["size"][0], exp["size"][2]], atol=1e-6)
        qw, qx, qy, qz = ann["rotation"]
        assert abs(qx) < 1e-9 and abs(qy) < 1e-9
        yaw_back = 2.0 * math.atan2(qz, qw)
        assert angle_diff(yaw_back, exp["yaw"]) < 1e-6, f"nuScenes yaw mismatch: {yaw_back} vs {exp['yaw']}"


def verify_semantickitti(sk_root: Path, manifest: dict) -> None:
    lbl_map = json.loads((sk_root / "label_map.json").read_text("utf-8"))
    assert lbl_map["1"] == "car" and lbl_map["4"] == "pedestrian"

    vel = np.fromfile(sk_root / "sequences" / "00" / "velodyne" / "000000.bin", dtype="<f4").reshape(-1, 4)
    lbl = np.fromfile(sk_root / "sequences" / "00" / "labels" / "000000.label", dtype="<u4")
    exp_labels = np.array(manifest["cloud1"]["labels"], dtype=np.uint32)
    assert len(vel) == len(exp_labels) == 6, f"semantickitti must keep all rows including non-finite: {len(vel)}"
    assert np.array_equal(lbl, exp_labels), f"semantickitti labels mismatch: {lbl} vs {exp_labels}"
    assert np.isnan(vel[1, 0]) and np.isinf(vel[4, 1]), "non-finite rows must stay in velodyne .bin"
    # Verify bit split on non-finite row 1: class=4, inst=2
    assert (lbl[1] & 0xFFFF) == 4 and (lbl[1] >> 16) == 2


def verify_pointcept(out_dir: Path, manifest: dict) -> None:
    root = out_dir / "pointcept"
    classes = json.loads((root / "classes.json").read_text("utf-8"))
    dense_by_id = {c["id"]: c["index"] for c in classes}

    fdir = root / "000000"
    coord = np.load(fdir / "coord.npy")
    seg = np.load(fdir / "segment.npy")
    inst = np.load(fdir / "instance.npy")
    strength = np.load(fdir / "strength.npy")
    color = np.load(fdir / "color.npy")

    finite_indices = [
        i for i, p in enumerate(manifest["cloud1"]["points"])
        if isinstance(p["x"], (int, float)) and isinstance(p["y"], (int, float))
    ]
    m = len(finite_indices)
    assert coord.dtype == np.float32 and coord.shape == (m, 3)
    assert seg.dtype == np.int32 and seg.shape == (m,)
    assert inst.dtype == np.int32 and inst.shape == (m,)
    assert strength.dtype == np.float32 and strength.shape == (m, 1)
    assert color.dtype == np.uint8 and color.shape == (m, 3)

    for k, src_idx in enumerate(finite_indices):
        p = manifest["cloud1"]["points"][src_idx]
        raw_lbl = manifest["cloud1"]["labels"][src_idx]
        cid = raw_lbl & 0xFFFF
        iid = raw_lbl >> 16
        assert np.allclose(coord[k], [p["x"], p["y"], p["z"]], atol=1e-5)
        assert seg[k] == dense_by_id.get(cid, -1), f"dense segment mismatch at {k}: {seg[k]}"
        assert inst[k] == (iid if iid > 0 else -1)
        assert np.isclose(strength[k, 0], p["intensity"], atol=1e-5)
        assert list(color[k]) == p["rgb"]


def verify_ply_labels(out_dir: Path, manifest: dict) -> None:
    ply = PlyData.read(str(out_dir / "ply-labels" / "000000.ply"))
    v = ply["vertex"].data
    exp_labels = manifest["cloud1"]["labels"]
    class_colors = {c["id"]: tuple(int(c["color"][i:i+2], 16) for i in (1, 3, 5)) for c in manifest["classes"]}
    assert len(v) == len(exp_labels)
    for i, raw_lbl in enumerate(exp_labels):
        cid = raw_lbl & 0xFFFF
        iid = raw_lbl >> 16
        assert int(v["label"][i]) == cid
        assert int(v["instance"][i]) == iid
        exp_rgb = class_colors.get(cid, (128, 128, 128))
        assert (int(v["red"][i]), int(v["green"][i]), int(v["blue"][i])) == exp_rgb


def verify_mesh_exports(out_dir: Path, manifest: dict) -> None:
    # 1. mesh-ply
    for key in ("meshPly", "meshObj"):
        m = manifest[key]
        ply = PlyData.read(str(out_dir / "mesh-ply" / f"{m['base']}.ply"))
        faces = ply["face"].data
        assert len(faces) == len(m["faces"])
        for f_idx, (exp_verts, raw_lbl) in enumerate(zip(m["faces"], m["labels"])):
            assert list(faces["vertex_indices"][f_idx]) == exp_verts
            assert int(faces["label"][f_idx]) == (raw_lbl & 0xFFFF)
            assert int(faces["instance"][f_idx]) == (raw_lbl >> 16)

    # 2. mesh-obj + mtl
    mtllib, verts, groups, mtls = parse_obj_and_mtl(
        out_dir / "mesh-obj" / "scene_quad.obj",
        out_dir / "mesh-obj" / "scene_quad.mtl",
    )
    assert mtllib == "scene_quad.mtl"
    assert len(verts) == 5
    # Face 0 (quad, building id 8), face 1 (degenerate 2 verts -> skipped), face 2 (tri, unlabeled)
    assert groups == {"building": [[1, 2, 3, 4]], "unlabeled": [[1, 2, 5]]}, f"unexpected OBJ groups: {groups}"
    assert "unlabeled" in mtls and "building" in mtls
    assert manifest["result"]["skipped"]["degenerateFaces"] == 1

    _, verts2, groups2, _ = parse_obj_and_mtl(
        out_dir / "mesh-obj" / "neg_idx.obj",
        out_dir / "mesh-obj" / "neg_idx.mtl",
    )
    assert len(verts2) == 4
    assert groups2 == {"road": [[1, 2, 3, 4]], "vegetation": [[1, 2, 3]]}, f"unexpected neg_idx OBJ groups: {groups2}"

    # 3. mesh-npy
    for key in ("meshPly", "meshObj"):
        m = manifest[key]
        fl = np.load(out_dir / "mesh-npy" / f"{m['base']}_face_labels.npy")
        fi = np.load(out_dir / "mesh-npy" / f"{m['base']}_face_instances.npy")
        assert fl.dtype == np.int32 and fl.shape == (len(m["labels"]),)
        assert fi.dtype == np.int32 and fi.shape == (len(m["labels"]),)
        assert list(fl) == [v & 0xFFFF for v in m["labels"]]
        assert list(fi) == [v >> 16 for v in m["labels"]]


def verify_corrupted_copies_caught(out_dir: Path, work_dir: Path, manifest: dict) -> None:
    # Corruption 1: KITTI swapped h and w
    bad_kitti = work_dir / "corrupt_kitti"
    shutil.copytree(out_dir / "kitti", bad_kitti)
    lbl_p = bad_kitti / "label_2" / "000000.txt"
    lines = lbl_p.read_text("utf-8").splitlines()
    t = lines[0].split()
    t[8], t[9] = t[9], t[8]  # swap h and w
    lines[0] = " ".join(t)
    lbl_p.write_text("\n".join(lines) + "\n", "utf-8")
    try:
        verify_kitti(bad_kitti, manifest)
    except AssertionError as exc:
        print(f"OK corrupted #1 caught (KITTI swapped h/w): {exc}")
    else:
        raise RuntimeError("FAILED to catch corrupted KITTI swapped h/w!")

    # Corruption 2: nuScenes flipped yaw sign (q = [w, 0, 0, -z])
    bad_ns = work_dir / "corrupt_nuscenes"
    shutil.copytree(out_dir / "nuscenes", bad_ns)
    ann_p = bad_ns / "sample_annotation.json"
    anns = json.loads(ann_p.read_text("utf-8"))
    anns[0]["rotation"][3] = -anns[0]["rotation"][3]
    ann_p.write_text(json.dumps(anns, indent=2), "utf-8")
    try:
        verify_nuscenes(bad_ns, manifest)
    except AssertionError as exc:
        print(f"OK corrupted #2 caught (nuScenes flipped yaw sign): {exc}")
    else:
        raise RuntimeError("FAILED to catch corrupted nuScenes flipped yaw sign!")

    # Corruption 3: SemanticKITTI label off by one
    bad_sk = work_dir / "corrupt_semantickitti"
    shutil.copytree(out_dir / "semantickitti", bad_sk)
    sk_p = bad_sk / "sequences" / "00" / "labels" / "000000.label"
    arr = np.fromfile(sk_p, dtype="<u4")
    arr[0] = np.uint32(int(arr[0]) + 1)
    arr.tofile(sk_p)
    try:
        verify_semantickitti(bad_sk, manifest)
    except AssertionError as exc:
        print(f"OK corrupted #3 caught (SemanticKITTI label off by one): {exc}")
    else:
        raise RuntimeError("FAILED to catch corrupted SemanticKITTI label off by one!")


def main() -> int:
    keep = "--keep" in sys.argv
    work_dir = Path(tempfile.mkdtemp(prefix="verify-pc3d-"))
    try:
        proc = subprocess.run(
            ["node", str(REPO / "scripts" / "verify-pc3d-run.mjs"), str(work_dir)],
            capture_output=True,
            text=True,
            check=True,
        )
        manifest = json.loads(proc.stdout)
        out_dir = Path(manifest["outDir"])

        checks = [
            ("openpcdet", lambda: verify_openpcdet(out_dir, manifest)),
            ("kitti (OpenPCDet boxes3d_kitti_camera_to_lidar)", lambda: verify_kitti(out_dir / "kitti", manifest)),
            ("nuscenes (quaternion -> yaw)", lambda: verify_nuscenes(out_dir / "nuscenes", manifest)),
            ("semantickitti (.label bit split + non-finite)", lambda: verify_semantickitti(out_dir / "semantickitti", manifest)),
            ("pointcept (dense indices + dtypes/shapes)", lambda: verify_pointcept(out_dir, manifest)),
            ("ply-labels (plyfile binary LE + colors)", lambda: verify_ply_labels(out_dir, manifest)),
            ("mesh-ply / mesh-obj / mesh-npy", lambda: verify_mesh_exports(out_dir, manifest)),
        ]
        for name, fn in checks:
            fn()
            print(f"PASS {name}")

        verify_corrupted_copies_caught(out_dir, work_dir, manifest)
        print("ALL PC3D VERIFICATIONS PASSED (9 formats + 3 corrupted-copy checks)")
        return 0
    finally:
        if not keep:
            shutil.rmtree(work_dir, ignore_errors=True)
        else:
            print(f"Kept temp dir: {work_dir}")


if __name__ == "__main__":
    raise SystemExit(main())
