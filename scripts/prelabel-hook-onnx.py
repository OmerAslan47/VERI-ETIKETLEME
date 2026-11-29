#!/usr/bin/env python3
"""Reference YOLOX ONNX pre-labeling hook (schemaVersion 1, CPU onnxruntime).

Install (Python 3.12):
  py -3.12 -m pip install -r scripts/requirements-prelabel-onnx.txt

Download a YOLOX COCO ONNX file (e.g. yolox_s.onnx, yolox_nano.onnx) from:
  https://github.com/Megvii-BaseDetection/YOLOX/releases
Put the single *.onnx next to this script, or pass --model PATH, or set PRELABEL_ONNX_MODEL.

Usage:
  HTTP : py -3.12 scripts/prelabel-hook-onnx.py [--port 8765] [--model PATH]
         Then connect the app to http://127.0.0.1:8765
  stdio: Pick this script in the app (runs `<python> -u <script> --stdio`).

License: YOLOX code and weights are Apache-2.0. This script downloads nothing.
"""
import argparse, base64, binascii, hashlib, http.server, io, json, math, os, pathlib, sys

SCHEMA_VERSION, MODEL_ID, NMS_IOU, MAX_DETS = 1, "yolox-onnx", 0.45, 300
MAX_BODY_BYTES = 128 * 1024 * 1024
ALLOWED_MIMES = frozenset({"image/jpeg", "image/png", "image/bmp", "image/webp", "image/tiff"})

# Official 80 COCO classes in exact order from Megvii-BaseDetection/YOLOX:
# yolox/data/datasets/coco_classes.py (COCO_CLASSES)
COCO_CLASSES = (
    "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck", "boat", "traffic light",
    "fire hydrant", "stop sign", "parking meter", "bench", "bird", "cat", "dog", "horse", "sheep", "cow",
    "elephant", "bear", "zebra", "giraffe", "backpack", "umbrella", "handbag", "tie", "suitcase", "frisbee",
    "skis", "snowboard", "sports ball", "kite", "baseball bat", "baseball glove", "skateboard", "surfboard", "tennis racket", "bottle",
    "wine glass", "cup", "fork", "knife", "spoon", "bowl", "banana", "apple", "sandwich", "orange",
    "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair", "couch", "potted plant", "bed",
    "dining table", "toilet", "tv", "laptop", "mouse", "remote", "keyboard", "cell phone", "microwave", "oven",
    "toaster", "sink", "refrigerator", "book", "clock", "vase", "scissors", "teddy bear", "hair drier", "toothbrush",
)


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _err(msg):
    return {"schemaVersion": SCHEMA_VERSION, "error": str(msg)}


def _die(msg):
    print(f"error: {msg}", file=sys.stderr)
    sys.exit(2)


# Pre/post-processing follows Megvii-BaseDetection/YOLOX official ONNXRuntime demo:
# - demo/ONNXRuntime/onnx_inference.py (main inference, score = obj * cls, xyxy / ratio)
# - yolox/data/data_augment.py (preproc: letterbox pad 114 bottom/right, BGR, float32 CHW)
# - yolox/utils/demo_utils.py (demo_postprocess, multiclass_nms_class_aware, nms)
# Two deliberate differences: the resize uses Pillow's bilinear filter (the demo uses cv2.INTER_LINEAR, so scores can
# differ slightly), and NMS is the demo's class-aware variant (its default is class-agnostic). Class-aware NMS keeps
# overlapping objects of different classes, so one object can also come back under two classes (car and truck).
def preprocess(rgb_image, input_size, np, Image):
    ih, iw = input_size
    w, h = rgb_image.size
    ratio = min(ih / h, iw / w)
    nw, nh = max(1, min(iw, int(w * ratio))), max(1, min(ih, int(h * ratio)))
    bgr = np.asarray(rgb_image.resize((nw, nh), Image.Resampling.BILINEAR), dtype=np.uint8)[:, :, ::-1]
    padded = np.full((ih, iw, 3), 114, dtype=np.uint8)
    padded[:nh, :nw] = bgr
    return np.ascontiguousarray(padded.transpose(2, 0, 1), dtype=np.float32), ratio


def demo_postprocess(outputs, input_size, np):
    outputs = np.array(outputs, dtype=np.float32, copy=True)
    grids, strides_exp = [], []
    for s in (8, 16, 32):
        xv, yv = np.meshgrid(np.arange(input_size[1] // s), np.arange(input_size[0] // s))
        g = np.stack((xv, yv), 2).reshape(1, -1, 2)
        grids.append(g)
        strides_exp.append(np.full((*g.shape[:2], 1), s))
    grids, strides_exp = np.concatenate(grids, 1), np.concatenate(strides_exp, 1)
    if outputs.ndim != 3 or outputs.shape[0] != 1 or outputs.shape[1] != grids.shape[1]:
        raise RuntimeError(f"unexpected model output shape: {tuple(outputs.shape)}")
    outputs[..., :2] = (outputs[..., :2] + grids) * strides_exp
    outputs[..., 2:4] = np.exp(outputs[..., 2:4]) * strides_exp
    return outputs


def nms(boxes, scores, nms_thr, np):
    x1, y1, x2, y2 = boxes[:, 0], boxes[:, 1], boxes[:, 2], boxes[:, 3]
    areas, order, keep = (x2 - x1 + 1) * (y2 - y1 + 1), scores.argsort()[::-1], []
    while order.size > 0:
        i = order[0]
        keep.append(i)
        w = np.maximum(0.0, np.minimum(x2[i], x2[order[1:]]) - np.maximum(x1[i], x1[order[1:]]) + 1)
        h = np.maximum(0.0, np.minimum(y2[i], y2[order[1:]]) - np.maximum(y1[i], y1[order[1:]]) + 1)
        inter = w * h
        ovr = inter / (areas[i] + areas[order[1:]] - inter)
        order = order[np.where(ovr <= nms_thr)[0] + 1]
    return keep


def multiclass_nms_class_aware(boxes, scores, nms_thr, score_thr, np):
    dets = []
    for cls_ind in range(scores.shape[1]):
        cls_scores = scores[:, cls_ind]
        valid = cls_scores > score_thr
        if not np.any(valid):
            continue
        vb, vs = boxes[valid], cls_scores[valid]
        keep = nms(vb, vs, nms_thr, np)
        if keep:
            dets.append(np.concatenate([vb[keep], vs[keep, None], np.full((len(keep), 1), cls_ind, dtype=np.float32)], 1))
    return np.concatenate(dets, 0) if dets else None


class YoloxHook:
    def __init__(self, model_path, np, ort, Image, ImageOps):
        self.np, self.Image, self.ImageOps = np, Image, ImageOps
        if hasattr(ort, "set_default_logger_severity"):
            ort.set_default_logger_severity(3)
        with model_path.open("rb") as f:
            sha = hashlib.file_digest(f, "sha256").hexdigest()[:12]
        self.model_version = f"{model_path.name[:187]}@{sha}"
        self.session = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
        inp = self.session.get_inputs()[0]
        s = inp.shape
        if len(s) != 4 or not (_is_int(s[2]) and _is_int(s[3])) or s[2] <= 0 or s[3] <= 0 or s[2] % 32 or s[3] % 32:
            raise RuntimeError(f"unsupported model input shape: {s}")
        self.input_name, self.input_size = inp.name, (s[2], s[3])
        self.info = {
            "schemaVersion": SCHEMA_VERSION, "modelId": MODEL_ID, "modelVersion": self.model_version,
            "runtime": f"onnxruntime {ort.__version__} CPU", "tasks": ["bbox"], "classes": list(COCO_CLASSES),
        }

    def predict(self, req):
        if not isinstance(req, dict):
            raise ValueError("request must be a JSON object")
        if not (_is_int(req.get("schemaVersion")) and req["schemaVersion"] == SCHEMA_VERSION):
            raise ValueError("unsupported schemaVersion")
        w, h, thr, b64 = req.get("width"), req.get("height"), req.get("threshold"), req.get("imageBase64")
        if not isinstance(req.get("imageId"), str) or req.get("mime") not in ALLOWED_MIMES:
            raise ValueError("invalid imageId or mime")
        if not (_is_int(w) and w > 0 and _is_int(h) and h > 0):
            raise ValueError("invalid width or height")
        if not isinstance(b64, str) or not b64:
            raise ValueError("missing imageBase64")
        if not (isinstance(thr, (int, float)) and not isinstance(thr, bool) and math.isfinite(thr) and 0.0 <= thr <= 1.0):
            raise ValueError("threshold must be a number in 0..1")
        try:
            raw = base64.b64decode("".join(b64.split()), validate=True)
            with self.Image.open(io.BytesIO(raw)) as im:
                rgb = self.ImageOps.exif_transpose(im).convert("RGB")
        except (binascii.Error, ValueError, OSError) as exc:
            raise ValueError(f"failed to decode image: {exc}") from exc
        if rgb.size != (w, h):
            raise ValueError(f"image size {rgb.size[0]}x{rgb.size[1]} does not match request {w}x{h}")

        np = self.np
        blob, ratio = preprocess(rgb, self.input_size, np, self.Image)
        preds = demo_postprocess(self.session.run(None, {self.input_name: blob[None, :, :, :]})[0], self.input_size, np)[0]
        if preds.shape[1] != 5 + len(COCO_CLASSES):
            raise RuntimeError(f"expected {5 + len(COCO_CLASSES)} output channels, got {preds.shape[1]}")
        half = preds[:, 2:4] / 2.0
        boxes_xyxy = np.concatenate([preds[:, :2] - half, preds[:, :2] + half], axis=1) / ratio
        dets = multiclass_nms_class_aware(boxes_xyxy, preds[:, 4:5] * preds[:, 5:], NMS_IOU, float(thr), np)
        detections = []
        if dets is not None:
            fw, fh = float(w), float(h)
            for row in dets[np.argsort(-dets[:, 4])]:
                x1, x2 = round(max(0.0, min(fw, float(row[0]))), 2), round(max(0.0, min(fw, float(row[2]))), 2)
                y1, y2 = round(max(0.0, min(fh, float(row[1]))), 2), round(max(0.0, min(fh, float(row[3]))), 2)
                bw, bh = round(x2 - x1, 2), round(y2 - y1, 2)
                if bw <= 0.0 or bh <= 0.0:
                    continue
                detections.append({
                    "className": COCO_CLASSES[int(row[5])],
                    "score": round(max(0.0, min(1.0, float(row[4]))), 4),
                    "bbox": [x1, y1, bw, bh],
                })
                if len(detections) >= MAX_DETS:
                    break
        return {"schemaVersion": SCHEMA_VERSION, "modelId": MODEL_ID,
                "modelVersion": self.model_version, "detections": detections}


def run_stdio(hook):
    for s, kw in ((sys.stdin, {"encoding": "utf-8"}), (sys.stdout, {"encoding": "utf-8", "newline": "\n"}),
                  (sys.stderr, {"encoding": "utf-8", "errors": "replace"})):
        if hasattr(s, "reconfigure"):
            s.reconfigure(**kw)
    while (line := sys.stdin.readline()):
        if not line.strip():
            continue
        try:
            msg = json.loads(line)
            if not isinstance(msg, dict):
                raise ValueError("request must be a JSON object")
            op = msg.get("op")
            if op == "info":
                sv = msg.get("schemaVersion")
                if sv is not None and not (_is_int(sv) and sv == SCHEMA_VERSION):
                    raise ValueError("unsupported schemaVersion")
                reply = hook.info
            elif op == "predict":
                reply = hook.predict(msg)
            else:
                raise ValueError(f"unknown op: {op!r}")
        except Exception as exc:
            reply = _err(exc)
        try:
            sys.stdout.write(json.dumps(reply, ensure_ascii=False, allow_nan=False) + "\n")
            sys.stdout.flush()
        except BrokenPipeError:
            break


def run_http(hook, port):
    class Handler(http.server.BaseHTTPRequestHandler):
        def _send(self, status, payload):
            body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if getattr(self, "command", None) != "HEAD":
                self.wfile.write(body)

        def send_error(self, code, message=None, explain=None):
            status = 404 if code == 501 else code
            self._send(status, _err(message or f"HTTP {status}"))

        def log_message(self, fmt, *args):
            print(f"[http] {fmt % args}", file=sys.stderr, flush=True)

        def do_GET(self):
            if self.path.split("?", 1)[0] == "/info":
                self._send(200, hook.info)
            else:
                self._send(404, _err("not found"))

        def do_POST(self):
            if self.path.split("?", 1)[0] != "/predict":
                return self._send(404, _err("not found"))
            try:
                length = int(self.headers.get("Content-Length", ""))
                if not (0 <= length <= MAX_BODY_BYTES):
                    raise ValueError("invalid Content-Length")
                self._send(200, hook.predict(json.loads(self.rfile.read(length).decode("utf-8"))))
            except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
                self._send(400, _err(exc))
            except Exception as exc:
                self._send(500, _err(exc))

    server = http.server.HTTPServer(("127.0.0.1", port), Handler)
    print(f"prelabel-hook-onnx: http://127.0.0.1:{port} ({hook.model_version})", file=sys.stderr, flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


def resolve_model(cli_model):
    raw = cli_model if cli_model is not None else os.environ.get("PRELABEL_ONNX_MODEL")
    if cli_model is not None or raw:
        p = pathlib.Path(raw)
        if not raw or not p.is_file():
            _die(f"model file not found: {raw}")
        return p
    d = pathlib.Path(__file__).resolve().parent
    found = sorted(p for p in d.glob("*.onnx") if p.is_file())
    if len(found) == 1:
        return found[0]
    msg = f"no *.onnx model found in {d}" if not found else f"multiple *.onnx models in {d}: {', '.join(p.name for p in found)}"
    _die(f"{msg}; pass --model PATH or set PRELABEL_ONNX_MODEL")


def main(argv=None):
    parser = argparse.ArgumentParser(description="YOLOX ONNX pre-labeling hook (HTTP on 127.0.0.1 or stdio).")
    parser.add_argument("--stdio", action="store_true", help="Run JSON-lines protocol on stdin/stdout.")
    parser.add_argument("--port", type=int, default=8765, help="HTTP port on 127.0.0.1 (default: 8765).")
    parser.add_argument("--model", default=None, help="Path to YOLOX .onnx file (else PRELABEL_ONNX_MODEL or single *.onnx next to script).")
    args = parser.parse_args(argv)
    if not args.stdio and not (1 <= args.port <= 65535):
        _die(f"--port must be 1..65535, got {args.port}")
    missing, mods = [], {}
    for mod, pkg in (("numpy", "numpy"), ("onnxruntime", "onnxruntime"), ("PIL", "pillow")):
        try:
            mods[mod] = __import__(mod)
        except ImportError:
            missing.append(pkg)
    if missing:
        _die(f"missing package(s): {', '.join(missing)}. Install: py -3.12 -m pip install -r scripts/requirements-prelabel-onnx.txt")
    from PIL import Image, ImageOps
    model_path = resolve_model(args.model)
    try:
        hook = YoloxHook(model_path, mods["numpy"], mods["onnxruntime"], Image, ImageOps)
    except Exception as exc:
        _die(f"failed to load model {model_path}: {exc}")
    if args.stdio:
        run_stdio(hook)
    else:
        try:
            run_http(hook, args.port)
        except OSError as exc:
            _die(f"failed to start HTTP server on 127.0.0.1:{args.port}: {exc}")


if __name__ == "__main__":
    main()
