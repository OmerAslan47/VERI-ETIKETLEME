// Zero-dependency WebGL2 point cloud + cuboid wireframe + per-face mesh renderer with offscreen ID picking.
// Renders strictly on demand (coalesced with one requestAnimationFrame per change).
import { cameraMvp, cameraView, type CameraState } from './camera.ts';
import type { Mat4, Vec3 } from './math.ts';
import { INTERACTION_BUDGET, INTERACTION_SETTLE_MS, buildStridePermutation } from './subsample.ts';
import { CUBOID_EDGES, cuboidCorners, cuboidFrontCenter, type CuboidRecord } from '../pc3d-core.ts';

export type ColorMode = 'class' | 'height' | 'intensity' | 'rgb';

const MESH_LABEL_TEX_W = 4096;
const ZERO_U32 = new Uint32Array([0, 0, 0, 0]);

const COLOR_MODE_ID: Record<ColorMode, number> = {
  class: 0,
  height: 1,
  intensity: 2,
  rgb: 3,
};

const POINT_VS = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec3 aPos;
layout(location = 1) in uint aLabel;
layout(location = 2) in float aIntensity;
layout(location = 3) in vec3 aRgb;
layout(location = 4) in float aHidden;

uniform mat4 uMvp;
uniform float uPointSize;
uniform int uColorMode;
uniform vec2 uZRange;
uniform vec2 uIntensityRange;
uniform vec2 uZClip;
uniform int uHideLabeled;
uniform int uHighlightUnlabeled;
uniform sampler2D uPalette;

out vec3 vColor;
out float vDiscard;

vec3 heightRamp(float t) {
  t = clamp(t, 0.0, 1.0);
  vec3 c0 = vec3(0.18, 0.34, 0.78);
  vec3 c1 = vec3(0.10, 0.72, 0.85);
  vec3 c2 = vec3(0.24, 0.82, 0.38);
  vec3 c3 = vec3(0.96, 0.84, 0.22);
  vec3 c4 = vec3(0.92, 0.28, 0.22);
  if (t < 0.25) return mix(c0, c1, t * 4.0);
  if (t < 0.50) return mix(c1, c2, (t - 0.25) * 4.0);
  if (t < 0.75) return mix(c2, c3, (t - 0.50) * 4.0);
  return mix(c3, c4, (t - 0.75) * 4.0);
}

void main() {
  uint classId = aLabel & 0xFFFFu;
  bool clipped = (aHidden > 0.5)
    || (aPos.z < uZClip.x)
    || (aPos.z > uZClip.y)
    || (uHideLabeled == 1 && classId != 0u);
  if (clipped) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vDiscard = 1.0;
    vColor = vec3(0.0);
    return;
  }

  vDiscard = 0.0;
  gl_Position = uMvp * vec4(aPos, 1.0);
  gl_PointSize = uPointSize;

  vec3 col;
  if (uColorMode == 0) {
    if (classId == 0u) {
      float zt = (aPos.z - uZRange.x) / max(1e-5, uZRange.y - uZRange.x);
      vec3 hr = heightRamp(zt);
      float lum = dot(hr, vec3(0.299, 0.587, 0.114));
      col = mix(vec3(lum), hr, 0.45) * 0.52;
    } else {
      int idx = int(min(classId, 255u));
      col = texelFetch(uPalette, ivec2(idx, 0), 0).rgb;
    }
  } else if (uColorMode == 1) {
    float zt = (aPos.z - uZRange.x) / max(1e-5, uZRange.y - uZRange.x);
    col = heightRamp(zt);
  } else if (uColorMode == 2) {
    float it = clamp((aIntensity - uIntensityRange.x) / max(1e-5, uIntensityRange.y - uIntensityRange.x), 0.0, 1.0);
    col = mix(vec3(0.20, 0.26, 0.34), vec3(0.98, 0.90, 0.52), it);
  } else {
    col = aRgb;
  }

  if (uHighlightUnlabeled == 1 && classId == 0u) {
    col = vec3(1.0, 0.24, 0.24);
  }
  vColor = col;
}
`;

const POINT_FS = `#version 300 es
precision highp float;
in vec3 vColor;
in float vDiscard;
out vec4 outColor;
void main() {
  if (vDiscard > 0.5) discard;
  outColor = vec4(vColor, 1.0);
}
`;

const LINE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aColor;
uniform mat4 uMvp;
out vec3 vColor;
void main() {
  gl_Position = uMvp * vec4(aPos, 1.0);
  vColor = aColor;
}
`;

const LINE_FS = `#version 300 es
precision highp float;
in vec3 vColor;
out vec4 outColor;
void main() {
  outColor = vec4(vColor, 1.0);
}
`;

const MESH_VS = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec3 aPos;
layout(location = 1) in uint aFaceId;
layout(location = 2) in vec3 aColor;

uniform mat4 uMvp;
uniform mat4 uView;

flat out uint vFaceId;
out vec3 vViewPos;
out vec3 vColor;

void main() {
  gl_Position = uMvp * vec4(aPos, 1.0);
  vFaceId = aFaceId;
  vViewPos = (uView * vec4(aPos, 1.0)).xyz;
  vColor = aColor;
}
`;

const MESH_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;

flat in uint vFaceId;
in vec3 vViewPos;
in vec3 vColor;

uniform usampler2D uFaceLabels;
uniform sampler2D uPalette;
uniform float uLabelOpacity;

out vec4 outColor;

void main() {
  vec3 dx = dFdx(vViewPos);
  vec3 dy = dFdy(vViewPos);
  vec3 n = cross(dx, dy);
  float len = length(n);
  n = len > 1e-12 ? (n / len) : vec3(0.0, 0.0, 1.0);

  vec3 keyDir = normalize(vec3(0.32, 0.52, 0.79));
  vec3 fillDir = normalize(vec3(-0.45, -0.30, 0.84));
  float shade = 0.28 + 0.54 * abs(dot(n, keyDir)) + 0.18 * abs(dot(n, fillDir));

  int tx = int(vFaceId & 4095u);
  int ty = int(vFaceId >> 12u);
  uint packed = texelFetch(uFaceLabels, ivec2(tx, ty), 0).r;
  uint classId = packed & 0xFFFFu;

  vec3 baseCol = vColor;
  if (classId != 0u) {
    vec3 labelCol = texelFetch(uPalette, ivec2(int(min(classId, 255u)), 0), 0).rgb;
    baseCol = mix(baseCol, labelCol, clamp(uLabelOpacity, 0.0, 1.0));
  }
  outColor = vec4(baseCol * shade, 1.0);
}
`;

const MESH_ID_VS = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec3 aPos;
layout(location = 1) in uint aFaceId;

uniform mat4 uMvp;

flat out uint vFaceId;

void main() {
  gl_Position = uMvp * vec4(aPos, 1.0);
  vFaceId = aFaceId;
}
`;

const MESH_ID_FS = `#version 300 es
precision highp float;
precision highp int;

flat in uint vFaceId;

layout(location = 0) out uint outId;

void main() {
  outId = vFaceId + 1u;
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('WebGL2 createShader failed');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) ?? 'shader compile error';
    gl.deleteShader(shader);
    throw new Error(info);
  }
  return shader;
}

function linkProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error('WebGL2 createProgram failed');
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) ?? 'program link error';
    gl.deleteProgram(prog);
    throw new Error(info);
  }
  return prog;
}

function parseHexRgb01(hex: string): [number, number, number] {
  if (/^#[0-9a-fA-F]{6}$/.test(hex)) {
    return [
      parseInt(hex.slice(1, 3), 16) / 255,
      parseInt(hex.slice(3, 5), 16) / 255,
      parseInt(hex.slice(5, 7), 16) / 255,
    ];
  }
  return [0.35, 0.82, 0.60];
}

export interface CloudUploadData {
  rows: number;
  visibleRows: number;
  positions: Float32Array;
  hidden: Uint8Array | null;
  intensity: Float32Array | null;
  rgb: Uint8Array | null;
  labels: Uint32Array | null;
  bounds: { min: Vec3; max: Vec3 };
}

export interface MeshUploadData {
  vertexCount: number;
  faceCount: number;
  triangleCount: number;
  positions: Float32Array;
  colors: Uint8Array | null;
  indices: Uint32Array;
  triFace: Uint32Array;
  labels: Uint32Array | null;
}

export interface RendererClassColor {
  id: number;
  name: string;
  color: string;
}

function mvpEquals(a: Float32Array, b: Float32Array): boolean {
  for (let i = 0; i < 16; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function distToSegSq2D(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-9) return wx * wx + wy * wy;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / lenSq));
  const dx = px - (ax + t * vx);
  const dy = py - (ay + t * vy);
  return dx * dx + dy * dy;
}

export class Pc3dRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private contextLost = false;
  private disposed = false;
  private rafId = 0;

  private pointProg: WebGLProgram | null = null;
  private lineProg: WebGLProgram | null = null;
  private meshProg: WebGLProgram | null = null;
  private meshIdProg: WebGLProgram | null = null;
  private pointVao: WebGLVertexArrayObject | null = null;
  private lineVao: WebGLVertexArrayObject | null = null;
  private meshVao: WebGLVertexArrayObject | null = null;

  private posBuf: WebGLBuffer | null = null;
  private labelBuf: WebGLBuffer | null = null;
  private intensityBuf: WebGLBuffer | null = null;
  private rgbBuf: WebGLBuffer | null = null;
  private hiddenBuf: WebGLBuffer | null = null;
  private indexBuf: WebGLBuffer | null = null;
  private lineBuf: WebGLBuffer | null = null;
  private meshPosBuf: WebGLBuffer | null = null;
  private meshFaceBuf: WebGLBuffer | null = null;
  private meshColorBuf: WebGLBuffer | null = null;
  private paletteTex: WebGLTexture | null = null;
  private faceLabelTex: WebGLTexture | null = null;
  private faceLabelTexH = 0;
  private faceLabelRowScratch = new Uint32Array(MESH_LABEL_TEX_W);

  private idFbo: WebGLFramebuffer | null = null;
  private idColorTex: WebGLTexture | null = null;
  private idDepthRb: WebGLRenderbuffer | null = null;
  private idPassDirty = true;
  private idPassW = 0;
  private idPassH = 0;
  private idPassMvp = new Float32Array(16);
  private idReadRed = false;
  private idReadBuf = new Uint32Array(0);
  private seenStamp = new Uint32Array(0);
  private seenToken = 0;

  private hasMesh = false;
  private meshFaceCount = 0;
  private meshTriCount = 0;
  private labelOpacity = 0.6;

  private labelBufRows = 0;
  private totalRows = 0;
  private visibleRows = 0;
  private indexBufReady = false;
  private lineVertCount = 0;
  private lastCamPose: {
    tx: number;
    ty: number;
    tz: number;
    yaw: number;
    pitch: number;
    distance: number;
    orthoHalfHeight: number;
    mode: CameraState['mode'];
  } | null = null;
  private interactingUntil = 0;
  private settleTimer: ReturnType<typeof setTimeout> | undefined;

  private uPointMvp: WebGLUniformLocation | null = null;
  private uPointSize: WebGLUniformLocation | null = null;
  private uColorMode: WebGLUniformLocation | null = null;
  private uZRange: WebGLUniformLocation | null = null;
  private uIntensityRange: WebGLUniformLocation | null = null;
  private uZClip: WebGLUniformLocation | null = null;
  private uHideLabeled: WebGLUniformLocation | null = null;
  private uHighlightUnlabeled: WebGLUniformLocation | null = null;
  private uPalette: WebGLUniformLocation | null = null;
  private uLineMvp: WebGLUniformLocation | null = null;
  private uMeshMvp: WebGLUniformLocation | null = null;
  private uMeshView: WebGLUniformLocation | null = null;
  private uMeshFaceLabels: WebGLUniformLocation | null = null;
  private uMeshPalette: WebGLUniformLocation | null = null;
  private uMeshLabelOpacity: WebGLUniformLocation | null = null;
  private uMeshIdMvp: WebGLUniformLocation | null = null;

  private zRange: [number, number] = [-2, 2];
  private intensityRange: [number, number] = [0, 1];
  private zClip: [number, number] = [-1e9, 1e9];
  private pointSize = 2;
  private colorMode: ColorMode = 'height';
  private hideLabeled = false;
  private highlightUnlabeled = false;
  private lastMvp: Mat4 | null = null;
  private camera: CameraState | null = null;
  private onContextLostCb: (() => void) | null;
  private handleContextLost: (e: Event) => void;

  constructor(canvas: HTMLCanvasElement, onContextLost?: () => void) {
    this.canvas = canvas;
    this.onContextLostCb = onContextLost ?? null;
    this.handleContextLost = (e: Event) => {
      e.preventDefault();
      this.contextLost = true;
      if (this.rafId !== 0) {
        cancelAnimationFrame(this.rafId);
        this.rafId = 0;
      }
      if (this.settleTimer !== undefined) {
        clearTimeout(this.settleTimer);
        this.settleTimer = undefined;
      }
      this.onContextLostCb?.();
    };
    this.canvas.addEventListener('webglcontextlost', this.handleContextLost, false);

    const gl = canvas.getContext('webgl2', {
      antialias: true,
      alpha: false,
      depth: true,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      this.contextLost = true;
      this.onContextLostCb?.();
      return;
    }
    this.gl = gl;
    this.initGl(gl);
  }

  get isLost(): boolean {
    return this.contextLost || !this.gl;
  }

  get mvp(): Mat4 | null {
    return this.lastMvp;
  }

  private initGl(gl: WebGL2RenderingContext): void {
    try {
      this.pointProg = linkProgram(gl, POINT_VS, POINT_FS);
      this.lineProg = linkProgram(gl, LINE_VS, LINE_FS);
      this.meshProg = linkProgram(gl, MESH_VS, MESH_FS);
      this.meshIdProg = linkProgram(gl, MESH_ID_VS, MESH_ID_FS);
    } catch {
      this.contextLost = true;
      this.onContextLostCb?.();
      return;
    }

    this.uPointMvp = gl.getUniformLocation(this.pointProg, 'uMvp');
    this.uPointSize = gl.getUniformLocation(this.pointProg, 'uPointSize');
    this.uColorMode = gl.getUniformLocation(this.pointProg, 'uColorMode');
    this.uZRange = gl.getUniformLocation(this.pointProg, 'uZRange');
    this.uIntensityRange = gl.getUniformLocation(this.pointProg, 'uIntensityRange');
    this.uZClip = gl.getUniformLocation(this.pointProg, 'uZClip');
    this.uHideLabeled = gl.getUniformLocation(this.pointProg, 'uHideLabeled');
    this.uHighlightUnlabeled = gl.getUniformLocation(this.pointProg, 'uHighlightUnlabeled');
    this.uPalette = gl.getUniformLocation(this.pointProg, 'uPalette');
    this.uLineMvp = gl.getUniformLocation(this.lineProg, 'uMvp');
    this.uMeshMvp = gl.getUniformLocation(this.meshProg, 'uMvp');
    this.uMeshView = gl.getUniformLocation(this.meshProg, 'uView');
    this.uMeshFaceLabels = gl.getUniformLocation(this.meshProg, 'uFaceLabels');
    this.uMeshPalette = gl.getUniformLocation(this.meshProg, 'uPalette');
    this.uMeshLabelOpacity = gl.getUniformLocation(this.meshProg, 'uLabelOpacity');
    this.uMeshIdMvp = gl.getUniformLocation(this.meshIdProg, 'uMvp');

    this.pointVao = gl.createVertexArray();
    this.lineVao = gl.createVertexArray();
    this.meshVao = gl.createVertexArray();
    this.posBuf = gl.createBuffer();
    this.labelBuf = gl.createBuffer();
    this.intensityBuf = gl.createBuffer();
    this.rgbBuf = gl.createBuffer();
    this.hiddenBuf = gl.createBuffer();
    this.indexBuf = gl.createBuffer();
    this.lineBuf = gl.createBuffer();
    this.meshPosBuf = gl.createBuffer();
    this.meshFaceBuf = gl.createBuffer();
    this.meshColorBuf = gl.createBuffer();

    // 256 x 1 RGBA8 class palette texture
    this.paletteTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.setPalette([]);

    // 4096 x H R32UI per-face label texture
    this.faceLabelTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.faceLabelTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // Line VAO layout: interleaved [x, y, z, r, g, b] = 24 bytes per vertex
    gl.bindVertexArray(this.lineVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindVertexArray(null);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.clearColor(0.08, 0.1, 0.12, 1.0);
  }

  setCamera(cam: CameraState): void {
    this.camera = cam;
  }

  setOptions(opts: {
    pointSize?: number;
    colorMode?: ColorMode;
    zClip?: [number, number];
    hideLabeled?: boolean;
    highlightUnlabeled?: boolean;
  }): void {
    if (opts.pointSize !== undefined) this.pointSize = Math.max(1, Math.min(8, opts.pointSize));
    if (opts.colorMode !== undefined) this.colorMode = opts.colorMode;
    if (opts.zClip !== undefined) this.zClip = opts.zClip;
    if (opts.hideLabeled !== undefined) this.hideLabeled = opts.hideLabeled;
    if (opts.highlightUnlabeled !== undefined) this.highlightUnlabeled = opts.highlightUnlabeled;
  }

  setMeshOptions(opts: { labelOpacity?: number }): void {
    if (opts.labelOpacity !== undefined && Number.isFinite(opts.labelOpacity)) {
      this.labelOpacity = Math.max(0, Math.min(1, opts.labelOpacity));
    }
  }

  setPalette(classes: readonly RendererClassColor[]): void {
    const gl = this.gl;
    if (!gl || !this.paletteTex || this.contextLost) return;
    const data = new Uint8Array(256 * 4);
    // Class 0 = unlabeled neutral cool gray
    data[0] = 158;
    data[1] = 172;
    data[2] = 186;
    data[3] = 255;
    // Default fallback for unmapped class ids 1..255
    for (let i = 1; i < 256; i++) {
      data[i * 4] = 100;
      data[i * 4 + 1] = 195;
      data[i * 4 + 2] = 148;
      data[i * 4 + 3] = 255;
    }
    for (const c of classes) {
      if (c.id >= 1 && c.id <= 255 && /^#[0-9a-fA-F]{6}$/.test(c.color)) {
        const o = c.id * 4;
        data[o] = parseInt(c.color.slice(1, 3), 16);
        data[o + 1] = parseInt(c.color.slice(3, 5), 16);
        data[o + 2] = parseInt(c.color.slice(5, 7), 16);
        data[o + 3] = 255;
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  }

  setCloud(cloud: CloudUploadData | null): void {
    const gl = this.gl;
    if (!gl || this.contextLost || !this.pointVao) return;

    if (this.settleTimer !== undefined) {
      clearTimeout(this.settleTimer);
      this.settleTimer = undefined;
    }
    this.lastCamPose = null;
    this.interactingUntil = 0;

    if (!cloud || cloud.rows === 0) {
      this.totalRows = 0;
      this.visibleRows = 0;
      this.labelBufRows = 0;
      this.indexBufReady = false;
      return;
    }

    this.totalRows = cloud.rows;
    this.visibleRows = cloud.visibleRows;
    this.zRange = [cloud.bounds.min[2], cloud.bounds.max[2]];

    // Estimate intensity range cheaply (sampled for huge clouds)
    if (cloud.intensity && cloud.intensity.length >= cloud.rows) {
      const stride = Math.max(1, Math.floor(cloud.rows / 200_000));
      let minI = Infinity;
      let maxI = -Infinity;
      const arr = cloud.intensity;
      const hid = cloud.hidden;
      for (let i = 0; i < cloud.rows; i += stride) {
        if (hid && hid[i] !== 0) continue;
        const v = arr[i];
        if (!Number.isFinite(v)) continue;
        if (v < minI) minI = v;
        if (v > maxI) maxI = v;
      }
      this.intensityRange = minI <= maxI ? [minI, maxI === minI ? minI + 1 : maxI] : [0, 1];
    } else {
      this.intensityRange = [0, 1];
    }

    gl.bindVertexArray(this.pointVao);

    // 0: position (vec3 float)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, cloud.positions, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    // 1: label (uint32 via vertexAttribIPointer)
    if (cloud.labels && cloud.labels.length === cloud.rows) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.labelBuf);
      gl.bufferData(gl.ARRAY_BUFFER, cloud.labels, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_INT, 0, 0);
      this.labelBufRows = cloud.rows;
    } else {
      gl.disableVertexAttribArray(1);
      gl.vertexAttribI4ui(1, 0, 0, 0, 0);
      this.labelBufRows = 0;
    }

    // 2: intensity (float)
    if (cloud.intensity && cloud.intensity.length >= cloud.rows) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.intensityBuf);
      gl.bufferData(gl.ARRAY_BUFFER, cloud.intensity, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 0, 0);
    } else {
      gl.disableVertexAttribArray(2);
      gl.vertexAttrib1f(2, 0.5);
    }

    // 3: rgb (uint8 normalized -> vec3)
    if (cloud.rgb && cloud.rgb.length >= cloud.rows * 3) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.rgbBuf);
      gl.bufferData(gl.ARRAY_BUFFER, cloud.rgb, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 3, gl.UNSIGNED_BYTE, true, 0, 0);
    } else {
      gl.disableVertexAttribArray(3);
      gl.vertexAttrib3f(3, 0.72, 0.76, 0.82);
    }

    // 4: hidden mask (uint8 non-normalized -> float)
    if (cloud.hidden && cloud.hidden.length >= cloud.rows) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.hiddenBuf);
      gl.bufferData(gl.ARRAY_BUFFER, cloud.hidden, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(4);
      gl.vertexAttribPointer(4, 1, gl.UNSIGNED_BYTE, false, 0, 0);
    } else {
      gl.disableVertexAttribArray(4);
      gl.vertexAttrib1f(4, 0.0);
    }

    // Element index buffer for uniform interaction subsampling on clouds > 1.5M points.
    if (cloud.rows > INTERACTION_BUDGET && this.indexBuf) {
      const perm = buildStridePermutation(cloud.rows);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, perm, gl.STATIC_DRAW);
      this.indexBufReady = true;
    } else {
      if (this.indexBufReady && this.indexBuf) {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuf);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, 0, gl.STATIC_DRAW);
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
      this.indexBufReady = false;
    }

    gl.bindVertexArray(null);
  }

  /** Uploads only the modified slice [start, end) of point labels via bufferSubData. */
  updateLabels(labels: Uint32Array, start: number, end: number): void {
    const gl = this.gl;
    if (!gl || this.contextLost || !this.pointVao || !this.labelBuf) return;
    if (this.totalRows === 0 || labels.length !== this.totalRows) return;
    const s = Math.max(0, Math.min(this.totalRows, start));
    const e = Math.max(s, Math.min(this.totalRows, end));
    if (this.labelBufRows !== this.totalRows) {
      gl.bindVertexArray(this.pointVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.labelBuf);
      gl.bufferData(gl.ARRAY_BUFFER, labels, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_INT, 0, 0);
      gl.bindVertexArray(null);
      this.labelBufRows = this.totalRows;
    } else if (e > s) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.labelBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, s * 4, labels.subarray(s, e));
    }
    this.requestRender();
  }

  setCuboids(
    cuboids: readonly CuboidRecord[],
    selectedId: number | null,
    classColorByName: ReadonlyMap<string, string>,
  ): void {
    const gl = this.gl;
    if (!gl || this.contextLost || !this.lineBuf) return;
    if (cuboids.length === 0) {
      this.lineVertCount = 0;
      return;
    }
    // 12 edges (24 verts) + 1 heading tick (2 verts) = 26 verts per cuboid, 6 floats per vert
    const data = new Float32Array(cuboids.length * 26 * 6);
    let o = 0;
    for (const c of cuboids) {
      const selected = c.id === selectedId;
      const baseHex = classColorByName.get(c.label) ?? '#5ad19a';
      const [br, bg, bb] = parseHexRgb01(baseHex);
      const r = selected ? Math.min(1, br * 0.45 + 0.55) : br;
      const g = selected ? Math.min(1, bg * 0.45 + 0.55) : bg;
      const b = selected ? Math.min(1, bb * 0.45 + 0.55) : bb;

      const corners = cuboidCorners(c);
      for (let e = 0; e < CUBOID_EDGES.length; e++) {
        const [a, bIdx] = CUBOID_EDGES[e];
        const pa = corners[a];
        const pb = corners[bIdx];
        data[o++] = pa[0]; data[o++] = pa[1]; data[o++] = pa[2];
        data[o++] = r;     data[o++] = g;     data[o++] = b;
        data[o++] = pb[0]; data[o++] = pb[1]; data[o++] = pb[2];
        data[o++] = r;     data[o++] = g;     data[o++] = b;
      }

      // Heading tick: center -> front (+x) face center (brighter yellow-white for clear heading cue)
      const front = cuboidFrontCenter(c);
      const hr = selected ? 1.0 : Math.min(1, r + 0.35);
      const hg = selected ? 0.96 : Math.min(1, g + 0.35);
      const hb = selected ? 0.35 : Math.min(1, b + 0.2);
      data[o++] = c.center[0]; data[o++] = c.center[1]; data[o++] = c.center[2];
      data[o++] = hr;          data[o++] = hg;          data[o++] = hb;
      data[o++] = front[0];    data[o++] = front[1];    data[o++] = front[2];
      data[o++] = hr;          data[o++] = hg;          data[o++] = hb;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    this.lineVertCount = cuboids.length * 26;
  }

  private uploadFaceLabelRows(labels: Uint32Array | null, rowStart: number, rowEnd: number): void {
    const gl = this.gl;
    if (!gl || !this.faceLabelTex || this.faceLabelTexH <= 0) return;
    const rs = Math.max(0, Math.min(this.faceLabelTexH - 1, rowStart));
    const re = Math.max(rs, Math.min(this.faceLabelTexH - 1, rowEnd));
    gl.bindTexture(gl.TEXTURE_2D, this.faceLabelTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);

    if (!labels || labels.length === 0) {
      this.faceLabelRowScratch.fill(0);
      for (let r = rs; r <= re; r++) {
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          r,
          MESH_LABEL_TEX_W,
          1,
          gl.RED_INTEGER,
          gl.UNSIGNED_INT,
          this.faceLabelRowScratch,
        );
      }
      return;
    }

    const totalFullRows = Math.floor(labels.length / MESH_LABEL_TEX_W);
    const fullEnd = Math.min(re, totalFullRows - 1);
    if (fullEnd >= rs) {
      const count = fullEnd - rs + 1;
      const slice = labels.subarray(rs * MESH_LABEL_TEX_W, (fullEnd + 1) * MESH_LABEL_TEX_W);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        rs,
        MESH_LABEL_TEX_W,
        count,
        gl.RED_INTEGER,
        gl.UNSIGNED_INT,
        slice,
      );
    }

    // Handle any partial tail row (or rows beyond labels.length).
    for (let r = Math.max(rs, fullEnd + 1); r <= re; r++) {
      this.faceLabelRowScratch.fill(0);
      const base = r * MESH_LABEL_TEX_W;
      if (base < labels.length) {
        const tail = Math.min(MESH_LABEL_TEX_W, labels.length - base);
        this.faceLabelRowScratch.set(labels.subarray(base, base + tail), 0);
      }
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        r,
        MESH_LABEL_TEX_W,
        1,
        gl.RED_INTEGER,
        gl.UNSIGNED_INT,
        this.faceLabelRowScratch,
      );
    }
  }

  /** Expands indexed triangles to non-indexed vertices with per-vertex source-face uint id and uploads to GPU. */
  setMesh(mesh: MeshUploadData | null): void {
    const gl = this.gl;
    if (!gl || this.contextLost || !this.meshVao) return;

    this.idPassDirty = true;

    if (!mesh || mesh.triangleCount === 0) {
      this.hasMesh = mesh !== null;
      this.meshFaceCount = mesh?.faceCount ?? 0;
      this.meshTriCount = 0;
      this.faceLabelTexH = 0;
      this.seenStamp = new Uint32Array(0);
      this.seenToken = 0;
      return;
    }

    const triCount = mesh.triangleCount;
    const faceCount = mesh.faceCount;
    const vertCount = triCount * 3;
    const srcPos = mesh.positions;
    const srcIdx = mesh.indices;
    const srcTriFace = mesh.triFace;
    const srcCol = mesh.colors;

    const expPos = new Float32Array(vertCount * 3);
    const expFace = new Uint32Array(vertCount);
    const expCol = srcCol ? new Uint8Array(vertCount * 3) : null;

    for (let t = 0; t < triCount; t++) {
      const ti = t * 3;
      const i0 = srcIdx[ti] * 3;
      const i1 = srcIdx[ti + 1] * 3;
      const i2 = srcIdx[ti + 2] * 3;
      const po = ti * 3;

      expPos[po] = srcPos[i0];
      expPos[po + 1] = srcPos[i0 + 1];
      expPos[po + 2] = srcPos[i0 + 2];
      expPos[po + 3] = srcPos[i1];
      expPos[po + 4] = srcPos[i1 + 1];
      expPos[po + 5] = srcPos[i1 + 2];
      expPos[po + 6] = srcPos[i2];
      expPos[po + 7] = srcPos[i2 + 1];
      expPos[po + 8] = srcPos[i2 + 2];

      const f = srcTriFace[t];
      expFace[ti] = f;
      expFace[ti + 1] = f;
      expFace[ti + 2] = f;

      if (expCol && srcCol) {
        expCol[po] = srcCol[i0];
        expCol[po + 1] = srcCol[i0 + 1];
        expCol[po + 2] = srcCol[i0 + 2];
        expCol[po + 3] = srcCol[i1];
        expCol[po + 4] = srcCol[i1 + 1];
        expCol[po + 5] = srcCol[i1 + 2];
        expCol[po + 6] = srcCol[i2];
        expCol[po + 7] = srcCol[i2 + 1];
        expCol[po + 8] = srcCol[i2 + 2];
      }
    }

    gl.bindVertexArray(this.meshVao);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.meshPosBuf);
    gl.bufferData(gl.ARRAY_BUFFER, expPos, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.meshFaceBuf);
    gl.bufferData(gl.ARRAY_BUFFER, expFace, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_INT, 0, 0);

    if (expCol) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.meshColorBuf);
      gl.bufferData(gl.ARRAY_BUFFER, expCol, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 3, gl.UNSIGNED_BYTE, true, 0, 0);
    } else {
      gl.disableVertexAttribArray(2);
      gl.vertexAttrib3f(2, 0.74, 0.77, 0.81);
    }

    gl.bindVertexArray(null);

    const texH = Math.max(1, Math.ceil(faceCount / MESH_LABEL_TEX_W));
    this.faceLabelTexH = texH;
    gl.bindTexture(gl.TEXTURE_2D, this.faceLabelTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R32UI,
      MESH_LABEL_TEX_W,
      texH,
      0,
      gl.RED_INTEGER,
      gl.UNSIGNED_INT,
      null,
    );
    this.uploadFaceLabelRows(mesh.labels, 0, texH - 1);

    this.hasMesh = true;
    this.meshFaceCount = faceCount;
    this.meshTriCount = triCount;
    this.seenStamp = new Uint32Array(faceCount);
    this.seenToken = 0;
  }

  /** Uploads only the touched rows of the 4096-wide R32UI face-label texture via texSubImage2D. */
  updateFaceLabels(labels: Uint32Array, start: number, end: number): void {
    const gl = this.gl;
    if (!gl || this.contextLost || !this.faceLabelTex || this.meshFaceCount === 0) return;
    if (labels.length !== this.meshFaceCount) return;
    const minFace = Math.max(0, Math.min(this.meshFaceCount - 1, start));
    const maxFace = Math.max(-1, Math.min(this.meshFaceCount - 1, end - 1));
    if (maxFace < minFace) return;
    const rowStart = minFace >>> 12;
    const rowEnd = maxFace >>> 12;
    this.uploadFaceLabelRows(labels, rowStart, rowEnd);
    this.requestRender();
  }

  private nextSeenToken(): number {
    this.seenToken = (this.seenToken + 1) >>> 0;
    if (this.seenToken === 0) {
      this.seenStamp.fill(0);
      this.seenToken = 1;
    }
    return this.seenToken;
  }

  private ensureIdPass(): { w: number; h: number; cssW: number; cssH: number } | null {
    const gl = this.gl;
    if (this.disposed || this.contextLost || !gl || !this.camera || !this.meshIdProg || !this.meshVao) {
      return null;
    }
    if (!this.hasMesh || this.meshTriCount === 0) return null;

    this.resize();
    const w = this.canvas.width;
    const h = this.canvas.height;
    const cssW = Math.max(1, this.canvas.clientWidth);
    const cssH = Math.max(1, this.canvas.clientHeight);
    if (w <= 0 || h <= 0) return null;

    const mvp = cameraMvp(this.camera, cssW / cssH);
    if (!this.idPassDirty && this.idFbo && this.idPassW === w && this.idPassH === h && mvpEquals(this.idPassMvp, mvp)) {
      return { w, h, cssW, cssH };
    }

    if (!this.idFbo) this.idFbo = gl.createFramebuffer();
    if (!this.idColorTex) {
      this.idColorTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.idColorTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    if (!this.idDepthRb) this.idDepthRb = gl.createRenderbuffer();

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.idFbo);
    if (this.idPassW !== w || this.idPassH !== h) {
      gl.bindTexture(gl.TEXTURE_2D, this.idColorTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32UI, w, h, 0, gl.RED_INTEGER, gl.UNSIGNED_INT, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.idColorTex, 0);

      gl.bindRenderbuffer(gl.RENDERBUFFER, this.idDepthRb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.idDepthRb);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);

      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return null;
      }
      const implFmt = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT);
      const implType = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE);
      this.idReadRed = implFmt === gl.RED_INTEGER && implType === gl.UNSIGNED_INT;
    }

    gl.viewport(0, 0, w, h);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.clearBufferuiv(gl.COLOR, 0, ZERO_U32);
    gl.clear(gl.DEPTH_BUFFER_BIT);

    gl.useProgram(this.meshIdProg);
    gl.uniformMatrix4fv(this.uMeshIdMvp, false, mvp);
    gl.bindVertexArray(this.meshVao);
    gl.drawArrays(gl.TRIANGLES, 0, this.meshTriCount * 3);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this.idPassW = w;
    this.idPassH = h;
    this.idPassMvp.set(mvp);
    this.idPassDirty = false;
    return { w, h, cssW, cssH };
  }

  private readIdRect(rx: number, ry: number, rw: number, rh: number): { buf: Uint32Array; stride: number } {
    const gl = this.gl!;
    const stride = this.idReadRed ? 1 : 4;
    const needed = rw * rh * stride;
    if (this.idReadBuf.length < needed) {
      this.idReadBuf = new Uint32Array(Math.max(needed, this.idReadBuf.length * 2));
    }
    const target = this.idReadBuf.subarray(0, needed);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.idFbo);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 4);
    gl.readPixels(
      rx,
      ry,
      rw,
      rh,
      this.idReadRed ? gl.RED_INTEGER : gl.RGBA_INTEGER,
      gl.UNSIGNED_INT,
      target,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { buf: target, stride };
  }

  /** Picks the visible source face at CSS pixel (cssX, cssY), or null if background. */
  pickFaceAt(cssX: number, cssY: number): number | null {
    const pass = this.ensureIdPass();
    if (!pass) return null;
    const { w, h, cssW, cssH } = pass;
    const px = Math.floor((cssX / cssW) * w);
    const py = h - 1 - Math.floor((cssY / cssH) * h);
    if (px < 0 || px >= w || py < 0 || py >= h) return null;
    const { buf } = this.readIdRect(px, py, 1, 1);
    const id = buf[0];
    if (id === 0) return null;
    const face = id - 1;
    return face < this.meshFaceCount ? face : null;
  }

  /** Picks unique visible source faces inside a CSS-pixel circle via ID FBO readback. */
  pickFacesInCircle(cssX: number, cssY: number, radiusCss: number): Uint32Array {
    return this.pickFacesInCapsule(cssX, cssY, cssX, cssY, radiusCss);
  }

  /** Picks unique visible source faces inside a CSS-pixel capsule swept from (x0,y0) to (x1,y1). */
  pickFacesInCapsule(x0: number, y0: number, x1: number, y1: number, radiusCss: number): Uint32Array {
    const pass = this.ensureIdPass();
    if (!pass) return new Uint32Array(0);
    const { w, h, cssW, cssH } = pass;
    const r = Math.max(0.5, radiusCss);
    const minCssX = Math.min(x0, x1) - r;
    const maxCssX = Math.max(x0, x1) + r;
    const minCssY = Math.min(y0, y1) - r;
    const maxCssY = Math.max(y0, y1) + r;

    const sx = w / cssW;
    const sy = h / cssH;
    const rx0 = Math.max(0, Math.floor(minCssX * sx));
    const rx1 = Math.min(w, Math.ceil(maxCssX * sx));
    const ry0 = Math.max(0, Math.floor(h - maxCssY * sy));
    const ry1 = Math.min(h, Math.ceil(h - minCssY * sy));
    const rw = rx1 - rx0;
    const rh = ry1 - ry0;
    if (rw <= 0 || rh <= 0) return new Uint32Array(0);

    const { buf, stride } = this.readIdRect(rx0, ry0, rw, rh);
    const token = this.nextSeenToken();
    const seen = this.seenStamp;
    const faceCount = this.meshFaceCount;
    const rSq = r * r;
    const invSx = cssW / w;
    const invSy = cssH / h;
    const isCircle = Math.hypot(x1 - x0, y1 - y0) < 0.5;

    let cap = 256;
    let out = new Uint32Array(cap);
    let count = 0;

    for (let gy = 0; gy < rh; gy++) {
      const cy = (h - 0.5 - (ry0 + gy)) * invSy;
      const rowOff = gy * rw * stride;
      for (let gx = 0; gx < rw; gx++) {
        const id = buf[rowOff + gx * stride];
        if (id === 0) continue;
        const face = id - 1;
        if (face >= faceCount || seen[face] === token) continue;
        const cx = (rx0 + gx + 0.5) * invSx;
        const dSq = isCircle
          ? (cx - x1) * (cx - x1) + (cy - y1) * (cy - y1)
          : distToSegSq2D(cx, cy, x0, y0, x1, y1);
        if (dSq > rSq) continue;
        seen[face] = token;
        if (count === cap) {
          cap <<= 1;
          const next = new Uint32Array(cap);
          next.set(out);
          out = next;
        }
        out[count++] = face;
      }
    }
    return count === 0 ? new Uint32Array(0) : out.slice(0, count);
  }

  /** Picks unique visible source faces inside a CSS-pixel polygon via tight bbox ID FBO readback. */
  pickFacesInPolygon(polyCss: readonly (readonly [number, number])[]): Uint32Array {
    const nVerts = polyCss.length;
    if (nVerts < 3) return new Uint32Array(0);
    const pass = this.ensureIdPass();
    if (!pass) return new Uint32Array(0);
    const { w, h, cssW, cssH } = pass;

    let minCssX = Infinity;
    let maxCssX = -Infinity;
    let minCssY = Infinity;
    let maxCssY = -Infinity;
    for (let k = 0; k < nVerts; k++) {
      const vx = polyCss[k][0];
      const vy = polyCss[k][1];
      if (vx < minCssX) minCssX = vx;
      if (vx > maxCssX) maxCssX = vx;
      if (vy < minCssY) minCssY = vy;
      if (vy > maxCssY) maxCssY = vy;
    }
    if (!Number.isFinite(minCssX) || maxCssX <= minCssX || maxCssY <= minCssY) return new Uint32Array(0);

    const sx = w / cssW;
    const sy = h / cssH;
    const rx0 = Math.max(0, Math.floor(minCssX * sx));
    const rx1 = Math.min(w, Math.ceil(maxCssX * sx));
    const ry0 = Math.max(0, Math.floor(h - maxCssY * sy));
    const ry1 = Math.min(h, Math.ceil(h - minCssY * sy));
    const rw = rx1 - rx0;
    const rh = ry1 - ry0;
    if (rw <= 0 || rh <= 0) return new Uint32Array(0);

    const ex0 = new Float64Array(nVerts);
    const ey0 = new Float64Array(nVerts);
    const ey1 = new Float64Array(nVerts);
    const eSlope = new Float64Array(nVerts);
    let edgeCount = 0;
    for (let k = 0, prev = nVerts - 1; k < nVerts; prev = k++) {
      const x1 = polyCss[k][0];
      const y1 = polyCss[k][1];
      const x2 = polyCss[prev][0];
      const y2 = polyCss[prev][1];
      if (y1 === y2) continue;
      ex0[edgeCount] = x1;
      ey0[edgeCount] = y1;
      ey1[edgeCount] = y2;
      eSlope[edgeCount] = (x2 - x1) / (y2 - y1);
      edgeCount++;
    }
    if (edgeCount === 0) return new Uint32Array(0);

    const { buf, stride } = this.readIdRect(rx0, ry0, rw, rh);
    const token = this.nextSeenToken();
    const seen = this.seenStamp;
    const faceCount = this.meshFaceCount;
    const invSy = cssH / h;
    const xs: number[] = [];

    let cap = 256;
    let out = new Uint32Array(cap);
    let count = 0;

    for (let gy = 0; gy < rh; gy++) {
      const cy = (h - 0.5 - (ry0 + gy)) * invSy;
      xs.length = 0;
      for (let e = 0; e < edgeCount; e++) {
        const y0 = ey0[e];
        const y1 = ey1[e];
        if ((y0 > cy) !== (y1 > cy)) {
          xs.push(ex0[e] + (cy - y0) * eSlope[e]);
        }
      }
      if (xs.length < 2) continue;
      xs.sort((a, b) => a - b);
      const rowOff = gy * rw * stride;
      for (let p = 0; p + 1 < xs.length; p += 2) {
        const gxStart = Math.max(0, Math.ceil(xs[p] * sx - 0.5 - rx0));
        const gxEnd = Math.min(rw - 1, Math.floor(xs[p + 1] * sx - 0.5 - rx0));
        for (let gx = gxStart; gx <= gxEnd; gx++) {
          const id = buf[rowOff + gx * stride];
          if (id === 0) continue;
          const face = id - 1;
          if (face >= faceCount || seen[face] === token) continue;
          seen[face] = token;
          if (count === cap) {
            cap <<= 1;
            const next = new Uint32Array(cap);
            next.set(out);
            out = next;
          }
          out[count++] = face;
        }
      }
    }
    return count === 0 ? new Uint32Array(0) : out.slice(0, count);
  }

  resize(): boolean {
    const cssW = this.canvas.clientWidth;
    const cssH = this.canvas.clientHeight;
    if (cssW <= 0 || cssH <= 0) return false;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      return true;
    }
    return false;
  }

  requestRender(): void {
    if (this.disposed || this.contextLost || !this.gl) return;
    if (this.rafId !== 0) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
      this.render();
    });
  }

  render(): void {
    const gl = this.gl;
    if (this.disposed || this.contextLost || !gl || !this.camera) return;
    this.resize();
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (w <= 0 || h <= 0) return;

    const cssW = Math.max(1, this.canvas.clientWidth);
    const cssH = Math.max(1, this.canvas.clientHeight);
    const dpr = w / cssW;
    const aspect = cssW / cssH;
    const cam = this.camera;
    const mvp = cameraMvp(cam, aspect);
    this.lastMvp = mvp;

    const now = performance.now();
    const prev = this.lastCamPose;
    const camMoved =
      prev !== null &&
      prev.mode === cam.mode &&
      (prev.tx !== cam.target[0] ||
        prev.ty !== cam.target[1] ||
        prev.tz !== cam.target[2] ||
        prev.yaw !== cam.yaw ||
        prev.pitch !== cam.pitch ||
        prev.distance !== cam.distance ||
        prev.orthoHalfHeight !== cam.orthoHalfHeight);
    this.lastCamPose = {
      tx: cam.target[0],
      ty: cam.target[1],
      tz: cam.target[2],
      yaw: cam.yaw,
      pitch: cam.pitch,
      distance: cam.distance,
      orthoHalfHeight: cam.orthoHalfHeight,
      mode: cam.mode,
    };

    if (camMoved && this.totalRows > INTERACTION_BUDGET && this.indexBufReady) {
      this.interactingUntil = now + INTERACTION_SETTLE_MS;
      if (this.settleTimer !== undefined) clearTimeout(this.settleTimer);
      this.settleTimer = setTimeout(() => {
        this.settleTimer = undefined;
        this.interactingUntil = 0;
        this.requestRender();
      }, INTERACTION_SETTLE_MS);
    }

    const useBudget =
      this.totalRows > INTERACTION_BUDGET && this.indexBufReady && now < this.interactingUntil;
    let drawnPoints = this.visibleRows;

    gl.viewport(0, 0, w, h);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    if (this.hasMesh) {
      if (this.meshTriCount > 0 && this.meshProg && this.meshVao) {
        const view = cameraView(cam);
        gl.useProgram(this.meshProg);
        gl.uniformMatrix4fv(this.uMeshMvp, false, mvp);
        gl.uniformMatrix4fv(this.uMeshView, false, view);
        gl.uniform1f(this.uMeshLabelOpacity, this.labelOpacity);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
        gl.uniform1i(this.uMeshPalette, 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.faceLabelTex);
        gl.uniform1i(this.uMeshFaceLabels, 1);

        gl.bindVertexArray(this.meshVao);
        gl.drawArrays(gl.TRIANGLES, 0, this.meshTriCount * 3);
        gl.bindVertexArray(null);
      }

      this.canvas.dataset.faces = String(this.meshFaceCount);
      this.canvas.dataset.triangles = String(this.meshTriCount);
      this.canvas.dataset.mvp = JSON.stringify(Array.from(mvp));
      return;
    }

    if (this.totalRows > 0 && this.pointProg && this.pointVao) {
      gl.useProgram(this.pointProg);
      gl.uniformMatrix4fv(this.uPointMvp, false, mvp);
      gl.uniform1f(this.uPointSize, this.pointSize * dpr);
      gl.uniform1i(this.uColorMode, COLOR_MODE_ID[this.colorMode]);
      gl.uniform2f(this.uZRange, this.zRange[0], this.zRange[1]);
      gl.uniform2f(this.uIntensityRange, this.intensityRange[0], this.intensityRange[1]);
      gl.uniform2f(this.uZClip, this.zClip[0], this.zClip[1]);
      gl.uniform1i(this.uHideLabeled, this.hideLabeled ? 1 : 0);
      gl.uniform1i(this.uHighlightUnlabeled, this.highlightUnlabeled ? 1 : 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
      gl.uniform1i(this.uPalette, 0);

      gl.bindVertexArray(this.pointVao);
      if (useBudget) {
        const count = Math.min(this.totalRows, INTERACTION_BUDGET);
        gl.drawElements(gl.POINTS, count, gl.UNSIGNED_INT, 0);
        drawnPoints =
          this.visibleRows === this.totalRows
            ? count
            : Math.min(this.visibleRows, Math.round(count * (this.visibleRows / this.totalRows)));
      } else {
        gl.drawArrays(gl.POINTS, 0, this.totalRows);
      }
      gl.bindVertexArray(null);
    }

    if (this.lineVertCount > 0 && this.lineProg && this.lineVao) {
      gl.useProgram(this.lineProg);
      gl.uniformMatrix4fv(this.uLineMvp, false, mvp);
      gl.bindVertexArray(this.lineVao);
      gl.drawArrays(gl.LINES, 0, this.lineVertCount);
      gl.bindVertexArray(null);
    }

    // Test contract attributes on canvas (report 6.3).
    this.canvas.dataset.points = String(drawnPoints);
    this.canvas.dataset.pointsTotal = String(this.visibleRows);
    this.canvas.dataset.mvp = JSON.stringify(Array.from(mvp));
    this.canvas.dataset.mode = cam.mode;
    this.canvas.dataset.colorMode = this.colorMode;
  }

  dispose(): void {
    this.disposed = true;
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.settleTimer !== undefined) {
      clearTimeout(this.settleTimer);
      this.settleTimer = undefined;
    }
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost, false);
    const gl = this.gl;
    if (gl && !this.contextLost) {
      if (this.posBuf) gl.deleteBuffer(this.posBuf);
      if (this.labelBuf) gl.deleteBuffer(this.labelBuf);
      if (this.intensityBuf) gl.deleteBuffer(this.intensityBuf);
      if (this.rgbBuf) gl.deleteBuffer(this.rgbBuf);
      if (this.hiddenBuf) gl.deleteBuffer(this.hiddenBuf);
      if (this.indexBuf) gl.deleteBuffer(this.indexBuf);
      if (this.lineBuf) gl.deleteBuffer(this.lineBuf);
      if (this.meshPosBuf) gl.deleteBuffer(this.meshPosBuf);
      if (this.meshFaceBuf) gl.deleteBuffer(this.meshFaceBuf);
      if (this.meshColorBuf) gl.deleteBuffer(this.meshColorBuf);
      if (this.paletteTex) gl.deleteTexture(this.paletteTex);
      if (this.faceLabelTex) gl.deleteTexture(this.faceLabelTex);
      if (this.idColorTex) gl.deleteTexture(this.idColorTex);
      if (this.idDepthRb) gl.deleteRenderbuffer(this.idDepthRb);
      if (this.idFbo) gl.deleteFramebuffer(this.idFbo);
      if (this.pointVao) gl.deleteVertexArray(this.pointVao);
      if (this.lineVao) gl.deleteVertexArray(this.lineVao);
      if (this.meshVao) gl.deleteVertexArray(this.meshVao);
      if (this.pointProg) gl.deleteProgram(this.pointProg);
      if (this.lineProg) gl.deleteProgram(this.lineProg);
      if (this.meshProg) gl.deleteProgram(this.meshProg);
      if (this.meshIdProg) gl.deleteProgram(this.meshIdProg);
    }
    this.gl = null;
  }
}
