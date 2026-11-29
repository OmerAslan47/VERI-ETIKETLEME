"""Checks the point cloud converter (data-prep format-3d, stage 1) with independent writers and readers, outside `npm test`.

1. numpy, pypcd4 and plyfile write the source frames: KITTI .bin (4 columns), nuScenes .pcd.bin (5 columns), OpenPCDet
   .npy (float32 and float64), PCD binary and binary_compressed with PCL's packed rgb field (the binary one also has three
   points without a position), PCD ASCII as pypcd4 writes it and as PCL writes it (rgb as TYPE U, CRLF lines), and PLY
   ASCII, binary little and big endian with CloudCompare's scalar_intensity name and a face element, plus an x, y, z PLY.
2. The app's converter (verify-3d-run.mjs) turns every source into every target: .bin, .npy, PCD binary, PLY binary.
3. numpy (np.fromfile, np.load), pypcd4 and plyfile read every output back. Values, types and field names must equal
   what the same readers see in the source (for the PCL-style file: what the script wrote), less the points without a
   position; the converter's summary must name exactly what each pair loses.
--big also converts an ASCII PCD larger than V8's string limit (about 650 MB) to .bin and checks every value with numpy.

Setup (once; plyfile, pypcd4 and their dependencies, about 3 MB; numpy comes from the system Python):
    py -3.12 -m venv --system-site-packages C:\\venvs\\v3d
    C:\\venvs\\v3d\\Scripts\\python -m pip install -r scripts/requirements-verify-3d.txt
Run from the project folder (Node must be on PATH):
    C:\\venvs\\v3d\\Scripts\\python scripts/verify-3d.py [--big] [--keep]
Exit code 0 when every check passed.
"""
import atexit, io, json, os, shutil, subprocess, sys, tempfile, time

import numpy as np
from numpy.lib.recfunctions import repack_fields
from plyfile import PlyData, PlyElement
from pypcd4 import Encoding, PointCloud

sys.stdout.reconfigure(encoding='utf-8')
big, keep = '--big' in sys.argv, '--keep' in sys.argv
tmp = tempfile.mkdtemp(prefix='verify-3d-')
if keep:
    print('work folder:', tmp, file=sys.stderr)
else:  # removed on every exit, including a failed check or an exception
    atexit.register(shutil.rmtree, tmp, ignore_errors=True)
here = os.path.dirname(os.path.abspath(__file__))
src = os.path.join(tmp, 'src')
os.makedirs(src)
fails = []


def check(ok, msg):
    if not ok:
        fails.append(msg)


def at(name):
    return os.path.join(src, name)


def convert(jobs):
    """Runs the app's converter on [{file, binColumns, target, outDir}] and returns what verify-3d-run.mjs reported."""
    jobs_file, out_file = os.path.join(tmp, 'jobs.json'), os.path.join(tmp, 'out.json')
    with open(jobs_file, 'w', encoding='utf-8') as f:
        json.dump(jobs, f)
    r = subprocess.run(['node', os.path.join(here, 'verify-3d-run.mjs'), jobs_file, out_file], capture_output=True, text=True, encoding='utf-8')
    if r.returncode:
        print('the converter failed:', r.stderr[-1500:])
        sys.exit(1)
    with open(out_file, encoding='utf-8') as f:
        return json.load(f)


# ---------- source frames, written by the reference tools
rng = np.random.default_rng(7)
N = 1000
x, y, z = (rng.uniform(-80, 80, N).astype(np.float32) for _ in range(3))
intensity = rng.uniform(0, 1, N).astype(np.float32)
ring = rng.integers(0, 32, N).astype(np.uint16)
rgb = rng.integers(0, 256, (N, 3)).astype(np.uint8)
xyzi = np.stack([x, y, z, intensity], 1)
F4 = np.float32

xyzi.astype('<f4').tofile(at('kitti.bin'))
np.hstack([xyzi, ring[:, None].astype(F4)]).astype('<f4').tofile(at('nusc.pcd.bin'))
np.save(at('npy_f4.npy'), xyzi.astype('<f4'))
np.save(at('npy_f8.npy'), xyzi.astype('<f8') + 1e-9)  # not exact in float32: .bin and .npy must round it and say so

# pypcd4 writes ASCII floats as %.10f, which turns a packed rgb into 0, so its ASCII file has no rgb.
PointCloud.from_points([x, y, z, intensity, ring], ('x', 'y', 'z', 'intensity', 'ring'), (F4, F4, F4, F4, np.uint16)).save(
    at('pcd_ascii.pcd'), encoding=Encoding.ASCII)
packed = PointCloud.encode_rgb(rgb)  # PCL's rgb: the bits 0x00RRGGBB in a float32
nan_x = x.copy()
nan_x[[3, 500, 999]] = np.nan  # three points without a position: the converter drops them
FIELDS6, TYPES6 = ('x', 'y', 'z', 'intensity', 'ring', 'rgb'), (F4, F4, F4, F4, np.uint16, F4)
PointCloud.from_points([nan_x, y, z, intensity, ring, packed], FIELDS6, TYPES6).save(at('pcd_binary.pcd'), encoding=Encoding.BINARY)
PointCloud.from_points([x, y, z, intensity, ring, packed], FIELDS6, TYPES6).save(at('pcd_compressed.pcd'), encoding=Encoding.BINARY_COMPRESSED)
# PCL's own ASCII writer declares rgb as TYPE U and writes its bits as an integer (pcd_io.cpp, generateHeaderASCII).
rgb_u32 = (rgb[:, 0].astype(np.uint32) << 16) | (rgb[:, 1].astype(np.uint32) << 8) | rgb[:, 2]
with open(at('pcd_pcl_ascii.pcd'), 'w', newline='\r\n') as f:
    f.write('# .PCD v0.7 - Point Cloud Data file format\nVERSION 0.7\nFIELDS x y z intensity rgb\nSIZE 4 4 4 4 4\nTYPE F F F F U\n'
            f'COUNT 1 1 1 1 1\nWIDTH {N}\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS {N}\nDATA ascii\n')
    for i in range(N):  # 9 significant digits bring a float32 back exactly
        f.write(f'{x[i]:.9g} {y[i]:.9g} {z[i]:.9g} {intensity[i]:.9g} {rgb_u32[i]}\n')

vertex = np.empty(N, [('x', '<f4'), ('y', '<f4'), ('z', '<f4'), ('scalar_intensity', '<f4'), ('red', 'u1'), ('green', 'u1'), ('blue', 'u1')])
for k, v in zip(vertex.dtype.names, (x, y, z, intensity, rgb[:, 0], rgb[:, 1], rgb[:, 2])):
    vertex[k] = v
face = np.empty(2, [('vertex_indices', 'O')])
face[0], face[1] = (np.array([0, 1, 2], 'i4'),), (np.array([2, 3, 4], 'i4'),)
faces = PlyElement.describe(face, 'face', len_types={'vertex_indices': 'u1'}, val_types={'vertex_indices': 'i4'})
for name, text, order in [('ply_ascii.ply', True, '='), ('ply_le.ply', False, '<'), ('ply_be.ply', False, '>')]:
    PlyData([PlyElement.describe(vertex, 'vertex'), faces], text=text, byte_order=order).write(at(name))
# A multi-field view keeps the other fields' bytes as unnamed padding, which plyfile rejects: repack it first.
PlyData([PlyElement.describe(repack_fields(vertex[['x', 'y', 'z']]), 'vertex')], text=True).write(at('ply_xyz.ply'))  # no intensity


# ---------- the sources as the independent readers see them
XYZI = ['x', 'y', 'z', 'intensity']


def columns(a, names):
    return {n: a[:, i] for i, n in enumerate(names)}


def from_pcd(file):
    data = PointCloud.from_path(file).pc_data
    d = {f: data[f] for f in data.dtype.names if f != 'rgb'}
    if 'rgb' in data.dtype.names:
        c = PointCloud.decode_rgb(data['rgb'])
        d.update(red=c[:, 0], green=c[:, 1], blue=c[:, 2])
    return d


def from_ply(file):
    v = PlyData.read(file)['vertex'].data
    return {('intensity' if f == 'scalar_intensity' else f): v[f] for f in v.dtype.names}


SOURCES = {  # name -> (binColumns, fields as the reference reader sees them)
    'kitti.bin': (4, columns(np.fromfile(at('kitti.bin'), '<f4').reshape(-1, 4), XYZI)),
    'nusc.pcd.bin': (5, columns(np.fromfile(at('nusc.pcd.bin'), '<f4').reshape(-1, 5), XYZI + ['ring'])),
    'npy_f4.npy': (4, columns(np.load(at('npy_f4.npy')), XYZI)),
    'npy_f8.npy': (4, columns(np.load(at('npy_f8.npy')), XYZI)),
    'pcd_ascii.pcd': (4, from_pcd(at('pcd_ascii.pcd'))),
    'pcd_binary.pcd': (4, from_pcd(at('pcd_binary.pcd'))),
    'pcd_compressed.pcd': (4, from_pcd(at('pcd_compressed.pcd'))),
    'pcd_pcl_ascii.pcd': (4, {'x': x, 'y': y, 'z': z, 'intensity': intensity, 'red': rgb[:, 0], 'green': rgb[:, 1], 'blue': rgb[:, 2]}),
    'ply_ascii.ply': (4, from_ply(at('ply_ascii.ply'))),
    'ply_le.ply': (4, from_ply(at('ply_le.ply'))),
    'ply_be.ply': (4, from_ply(at('ply_be.ply'))),
    'ply_xyz.ply': (4, from_ply(at('ply_xyz.ply'))),
}
TARGETS = ['bin', 'npy', 'pcd', 'ply']


def base(name):
    return name[:-len('.pcd.bin')] if name.endswith('.pcd.bin') else os.path.splitext(name)[0]


pairs = [(s, t) for s in SOURCES for t in TARGETS]
result = convert([{'file': at(s), 'binColumns': SOURCES[s][0], 'target': t, 'outDir': os.path.join(tmp, 'out', f'{base(s)}_{t}')}
                  for s, t in pairs])

# ---------- every output, read back by the reference readers
for (s, t), job in zip(pairs, result['jobs']):
    name = f'{s} -> {t}'
    if 'error' in job:
        check(False, f'{name}: {job["error"]}')
        continue
    ref = SOURCES[s][1]
    finite = np.isfinite(ref['x']) & np.isfinite(ref['y']) & np.isfinite(ref['z'])
    ref = {k: v[finite] for k, v in ref.items()}
    n = int(finite.sum())
    out_file = os.path.join(tmp, 'out', f'{base(s)}_{t}', f'{base(s)}.{t}')
    summary, w = job['summary'], job['summary']['warnings']
    if t in ('bin', 'npy'):
        if t == 'bin':
            a = np.fromfile(out_file, '<f4')
            check(a.size % 4 == 0, f'{name}: {a.size} values, not whole records of 4')
            a = a.reshape(-1, 4)
        else:
            a = np.load(out_file)
            check(a.dtype == np.dtype('<f4') and a.ndim == 2 and a.shape[1] == 4, f'{name}: npy {a.dtype} {a.shape}')
        out, written = columns(a, XYZI), XYZI
        expect = {k: (ref[k] if k in ref else np.zeros(n, F4)).astype(F4) for k in XYZI}
        dropped = [k for k in ref if k not in XYZI]
        narrowed = any(not np.array_equal(ref[k].astype(F4).astype(ref[k].dtype), ref[k]) for k in XYZI if k in ref)
        lost = {'fieldDropped': int(bool(dropped)), 'intensityFilled': int('intensity' not in ref), 'typeNarrowed': int(narrowed)}
        check(list(out) == list(expect), f'{name}: fields {list(out)}')
    else:
        if t == 'pcd':
            out, cloud = from_pcd(out_file), PointCloud.from_path(out_file)
            written = list(cloud.fields)
            if 'red' in ref:  # packed back into one PCL rgb field: TYPE F, SIZE 4
                check(cloud.pc_data.dtype['rgb'] == np.dtype('<f4'), f'{name}: rgb stored as {cloud.pc_data.dtype["rgb"]}')
        else:
            ply = PlyData.read(out_file)
            check(not ply.text and ply.byte_order == '<', f'{name}: PLY written as text={ply.text} byte_order={ply.byte_order}')
            out, written = from_ply(out_file), list(ply['vertex'].data.dtype.names)
        expect, dropped = ref, []
        lost = {'fieldDropped': 0, 'intensityFilled': 0, 'typeNarrowed': 0}
        check(set(out) == set(expect), f'{name}: fields {sorted(out)}, expected {sorted(expect)}')
        for k in expect:  # the same kind and size (byte order aside: the big-endian PLY source is read as >f4)
            if k in out:
                check((out[k].dtype.kind, out[k].dtype.itemsize) == (expect[k].dtype.kind, expect[k].dtype.itemsize),
                      f'{name}: {k} stored as {out[k].dtype}, source {expect[k].dtype}')
    for k in expect:
        if k in out:
            check(np.array_equal(out[k], expect[k]), f'{name}: values of {k} differ')
    lost.update(nonFinite=N - n, elementsIgnored=int(s.endswith('.ply') and s != 'ply_xyz.ply'), organized=0, viewpoint=0, duplicateName=0)
    check(w == lost, f'{name}: warnings {w}, expected {lost}')
    check(summary['dropped'] == dropped, f'{name}: dropped {summary["dropped"]}, expected {dropped}')
    check(summary['fields'] == written, f'{name}: summary fields {summary["fields"]}, file has {written}')
    check(summary['frames'] == 1 and summary['points'] == n, f'{name}: {summary["frames"]} frames, {summary["points"]} points, expected 1 and {n}')
print(f'{len(pairs)} source/target pairs checked')

# ---------- a large ASCII file: more characters than one V8 string can hold
if big:
    rows = 1_000_000
    i = np.arange(rows)
    block = np.stack([(i % 4096) * 0.25, (i % 1000) * 0.5 - 250, (i % 64) * 0.125, i % 256], 1).astype(F4)  # exact in float32
    buf = io.StringIO()
    np.savetxt(buf, block, fmt=['%.2f', '%.1f', '%.3f', '%d'])
    text = buf.getvalue().encode('ascii')
    reps = -(-650_000_000 // len(text))
    n = rows * reps
    file = os.path.join(tmp, 'big.pcd')
    with open(file, 'wb') as f:
        f.write(f'VERSION 0.7\nFIELDS x y z intensity\nSIZE 4 4 4 4\nTYPE F F F F\nCOUNT 1 1 1 1\nWIDTH {n}\nHEIGHT 1\nPOINTS {n}\nDATA ascii\n'.encode())
        for _ in range(reps):
            f.write(text)
    started = time.perf_counter()
    big_out = convert([{'file': file, 'binColumns': 4, 'target': 'bin', 'outDir': os.path.join(tmp, 'big_bin')}])
    seconds = time.perf_counter() - started
    job = big_out['jobs'][0]
    if 'error' in job:
        check(False, f'big ASCII: {job["error"]}')
    else:
        out_file = os.path.join(tmp, 'big_bin', 'big.bin')
        size_ok = os.path.getsize(out_file) == n * 16
        check(size_ok, f'big ASCII: {os.path.getsize(out_file) // 16} points written, expected {n}')
        if size_ok:
            with open(out_file, 'rb') as f:  # block by block, so the check needs little memory
                same = all(np.array_equal(np.fromfile(f, '<f4', rows * 4).reshape(-1, 4), block) for _ in range(reps))
            check(same, 'big ASCII: values differ')
        print(json.dumps({'big_ascii_mb': round(os.path.getsize(file) / 1e6), 'points': n, 'seconds': round(seconds, 1),
                          'node_peak_rss_mb': round(big_out['maxRssKb'] / 1024)}))

for m in fails:
    print('FAIL', m)
print('OK' if not fails else f'{len(fails)} checks failed')
sys.exit(1 if fails else 0)
