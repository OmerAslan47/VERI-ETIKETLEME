// Typed view of window.bridge from electron/preload.cjs. The page never passes file paths to it.
// The audio region types live with the timeline helpers, so Node tests can use them without this DOM-only file.
import type { AudioLane, AudioPeaks, AudioRegion } from './modules/audio/timeline.ts';
export type { AudioLane, AudioPeaks, AudioRegion };

export interface VideoInfo {
  name: string;
  durationSec: number;
  fps: number;
  width: number;
  height: number;
  frameCount: number;
  /** Folder that receives a new <video name>_frames folder. */
  outputParent: string;
}

export interface ExtractionResult {
  written: number;
  /** The frame count that was asked for; a video with undecodable frames can yield fewer. */
  requested: number;
  cancelled: boolean;
  outDir: string;
}

export interface AudioInfo {
  name: string;
  durationSec: number;
  sampleRate: number;
  channels: number;
  codec: string;
  /** Folder that receives a new <file name>_audio folder. */
  outputParent: string;
}

export interface AudioPlanOptions {
  mode: 'fixed' | 'silence';
  lengthSec: number;
  noiseDb: number;
  minSilenceSec: number;
}

export interface AudioPlan {
  count: number;
  totalSec: number;
  shortestSec: number;
  longestSec: number;
}

export type ConvertFrom = 'coco' | 'yolo' | 'labelme';
export type ConvertTarget = 'yolo' | 'yolo-obb' | 'coco';

/** Counts of everything a reader or writer skipped or simplified (see electron/convert.js WARNINGS). */
export type ConvertWarnings = Record<
  | 'missingImage' | 'unknownClass' | 'badBox' | 'badPolygon' | 'crowd' | 'rle' | 'keypoints' | 'multiPolygon'
  | 'noSize' | 'noLabels' | 'duplicateName' | 'badName' | 'boxPolygon'
  | 'points' | 'otherShape' | 'imageFlags' | 'badLabelFile' | 'polygonAsBox' | 'obbClipped',
  number
>;

export interface ConvertSource {
  name: string;
  images: number;
  objects: number;
  polygons: number;
  obb: number;
  categories: number;
  warnings: ConvertWarnings;
  /** Folder that receives a new <source name>_yolo, _yolo-obb or _coco folder. */
  outputParent: string;
}

export interface ConvertResult {
  images: number;
  objects: number;
  warnings: ConvertWarnings;
  outDir: string;
}

export type PointTarget = 'bin' | 'npy' | 'pcd' | 'ply';

/** Counts of what a point cloud conversion dropped or simplified (see electron/pointcloud.js WARNINGS). */
export type PointWarnings = Record<
  'fieldDropped' | 'intensityFilled' | 'nonFinite' | 'typeNarrowed' | 'elementsIgnored' | 'organized' | 'viewpoint' | 'duplicateName',
  number
>;

export interface PointSource {
  name: string;
  /** Point cloud files found; a folder is not searched below its top level. */
  frames: number;
  /** Files per format (the same names as the targets). */
  formats: Record<PointTarget, number>;
  /** Suggested column count of .bin files: 5 when every .bin is named *.pcd.bin (nuScenes), else 4. */
  binColumns: 4 | 5;
  /** Folder that receives a new <source name>_<target> folder. */
  outputParent: string;
}

export interface PointResult {
  frames: number;
  points: number;
  /** Field names as written in the files. */
  fields: string[];
  /** Source fields the target could not carry. */
  dropped: string[];
  warnings: PointWarnings;
  outDir: string;
}

export interface ClassMapSpec {
  schemaVersion: 1;
  rules: Record<string, string | null>;
  targetClasses?: string[];
  defaultAction?: 'keep' | 'drop';
  emptyImages?: 'keep' | 'drop';
}

export interface MapSource {
  name: string;
  from: 'coco' | 'yolo';
  images: number;
  objects: number;
  polygons: number;
  categories: number;
  classes: { name: string; objects: number }[];
  collisions: string[][];
  warnings: ConvertWarnings;
  /** Folder that receives a new <source name>_mapped_<target> folder. */
  outputParent: string;
}

export interface MapPreview {
  classes: { name: string; objects: number }[];
  sources: { name: string; objects: number; target: string | null }[];
  droppedObjects: number;
  unusedRules: string[];
  emptyTargets: string[];
}

export interface MapResult {
  images: number;
  objects: number;
  warnings: ConvertWarnings;
  mapping: MapPreview & { becameEmpty: number; droppedImages: number };
  outDir: string;
}

export type HookTransport = 'http' | 'stdio';

export interface HookInfo {
  transport: HookTransport;
  modelId: string;
  modelVersion: string;
  runtime?: string;
  tasks: ('bbox' | 'polygon')[];
  classes: string[];
}

export interface PrelabelSource {
  name: string;
  images: number;
  /** Folder that receives a new <source name>_prelabels folder. */
  outputParent: string;
}

export type PrelabelWarnings = Record<'noSize' | 'unknownClass' | 'badScore' | 'badBox' | 'badPolygon' | 'hookError', number>;

export interface PrelabelResult {
  outDir: string;
  resumed: boolean;
  skipped: number;
  images: number;
  detections: number;
  belowThreshold: number;
  total: number;
  warnings: PrelabelWarnings;
  hookErrorDetail: string;
}

/** 2D image editor: a folder of images with LabelMe/AnyLabeling label files next to them. */
export interface ImageFolder {
  id: number;
  name: string;
  /** name: path relative to the folder ('/'); shared: another image writes the same label file (a.jpg, a.png). */
  images: { name: string; labeled: boolean; shared: boolean }[];
  truncated: boolean;
  /** The folder's keypoints.json, validated (null: none or invalid); schemaError: its error code when invalid. */
  schema: KeypointSchema | null;
  schemaError?: string;
}

/** Keypoint skeleton schema (keypoints.json, electron/keypoints.js): per instance class its keypoint names and the
 * skeleton edges between them. */
export interface KeypointSchema {
  classes: Record<string, { keypoints: string[]; skeleton: [string, string][] }>;
}

export type Point = [number, number];

/** src: index of the shape in the label file (null: drawn here). A rectangle is [min corner, max corner]; a rotation
 * (oriented box, X-AnyLabeling) its 4 corners; a point its single [x, y]. group: group_id (a keypoint instance:
 * its box and its points share it); difficult: an occluded keypoint (X-AnyLabeling). */
export interface LabelShape {
  src: number | null;
  kind: 'rectangle' | 'polygon' | 'rotation' | 'point';
  label: string;
  points: Point[];
  group: number | null;
  difficult: boolean;
}

/** stamp: label file modification time (null: no file), passed back on save; kept: shapes the editor leaves as they are. */
export interface ImageLabels {
  stamp: number | null;
  width: number | null;
  height: number | null;
  shapes: LabelShape[];
  kept: number;
  /** Image-level classes: the boolean entries of the file's top-level `flags` (LabelMe). */
  flags: Record<string, boolean>;
}

export interface OpenedImage {
  bytes: Uint8Array<ArrayBuffer>;
  labels: ImageLabels | { error: string };
}

/** Audio editor (module audio): a folder of audio files with a label file next to each (<file name>.json). */
export interface AudioFolder {
  id: number;
  name: string;
  /** name: path relative to the folder ('/'). */
  files: { name: string; labeled: boolean }[];
  truncated: boolean;
  /** Labels used in the folder's label files, for the pick lists. */
  vocab: Record<'speech' | 'event' | 'scene' | 'emotion' | 'tags', string[]>;
}

export interface AudioLabels {
  stamp: number | null;
  scene: string;
  regions: AudioRegion[];
  /** Stored regions the editor leaves as they are. */
  kept: number;
  duration: number | null;
}

export interface OpenedAudio {
  media: { durationSec: number; sampleRate: number; channels: number; codec: string };
  labels: AudioLabels | { error: string };
  /** veri-media: address the <audio> element plays (byte ranges). */
  url: string;
}

export interface AudioHookInfo {
  modelId: string;
  modelVersion: string;
  runtime?: string;
  tasks: string[];
}

export interface AudioExportResult {
  dir: string;
  written: string[];
  files: number;
  regions: number;
  pending: number;
  skipped: number;
}

export interface Bridge {
  pickAudioFolder(): Promise<AudioFolder | null>;
  openAudio(folderId: number, index: number): Promise<OpenedAudio>;
  audioPeaks(folderId: number, index: number): Promise<AudioPeaks>;
  audioSpectrogram(folderId: number, index: number, view: { start: number; end: number; width: number; height: number; maxHz: number }): Promise<Uint8Array<ArrayBuffer>>;
  saveAudioLabels(folderId: number, index: number, edit: { stamp: number | null; scene: string; regions: AudioRegion[] }): Promise<{ stamp: number | null }>;
  segmentAudio(folderId: number, index: number, options: { noiseDb: number; minSilenceSec: number }): Promise<{ start: number; end: number }[]>;
  pickAudioHookScript(filterName: string): Promise<string | null>;
  pickAudioHookPython(filterName: string): Promise<string | null>;
  connectAudioHook(options: { transport: 'http'; url: string } | { transport: 'stdio' }): Promise<AudioHookInfo>;
  disconnectAudioHook(): Promise<void>;
  predictAudio(folderId: number, index: number): Promise<{ regions: Omit<AudioRegion, 'id'>[]; scene: string; dropped: number }>;
  exportAudioLabels(): Promise<AudioExportResult | null>;
  openAudioExport(): Promise<string>;
  pickImageFolder(): Promise<ImageFolder | null>;
  openImage(folderId: number, index: number): Promise<OpenedImage>;
  saveLabels(
    folderId: number,
    index: number,
    edit: { stamp: number | null; width: number; height: number; shapes: LabelShape[]; flags: Record<string, boolean> },
  ): Promise<{ stamp: number | null }>;
  /** Writes the COCO-17 template keypoints.json into the open folder; KEYPOINTS_EXISTS if there is one. */
  createKeypointSchema(folderId: number): Promise<KeypointSchema>;
  pickHookScript(filterName?: string): Promise<string | null>;
  pickHookPython(filterName?: string): Promise<string | null>;
  connectHook(options: { transport: 'http'; url: string } | { transport: 'stdio' }): Promise<HookInfo>;
  disconnectHook(): Promise<void>;
  pickPrelabelSource(): Promise<PrelabelSource | null>;
  pickPrelabelOutput(): Promise<string | null>;
  runPrelabel(options: { threshold: number; resume: boolean }): Promise<PrelabelResult>;
  cancelPrelabel(): Promise<void>;
  openPrelabelOutput(): Promise<string>;
  onPrelabelProgress(callback: (progress: { done: number; total: number }) => void): () => void;
  pickMapSource(options: { from: 'coco' | 'yolo'; filterName: string }): Promise<MapSource | null>;
  pickMapOutputFolder(): Promise<string | null>;
  previewClassMap(options: { spec: ClassMapSpec }): Promise<MapPreview>;
  loadClassMap(options: { filterName: string }): Promise<ClassMapSpec | null>;
  saveClassMap(options: { spec: ClassMapSpec; filterName: string }): Promise<string | null>;
  runClassMap(options: { target: 'yolo' | 'coco'; polygons: boolean; spec: ClassMapSpec }): Promise<MapResult>;
  cancelClassMap(): Promise<void>;
  openMapOutputFolder(): Promise<string>;
  onMapProgress(callback: (progress: { done: number; total: number }) => void): () => void;
  pickPointSource(options: { folder: boolean; filterName: string }): Promise<PointSource | null>;
  pickPointOutputFolder(): Promise<string | null>;
  runPointConvert(options: { target: PointTarget; binColumns: 4 | 5 }): Promise<PointResult>;
  cancelPointConvert(): Promise<void>;
  /** done of total bytes read; total 0 right after the start. */
  onPointProgress(callback: (progress: { done: number; total: number }) => void): () => void;
  openPointOutputFolder(): Promise<string>;
  pickConvertSource(options: { from: ConvertFrom; filterName: string }): Promise<ConvertSource | null>;
  pickConvertOutputFolder(): Promise<string | null>;
  runConvert(options: { polygons: boolean; target: ConvertTarget }): Promise<ConvertResult>;
  cancelConvert(): Promise<void>;
  /** done of total images read or written; total 0 while the count is not known yet (a COCO file is parsed in one go). */
  onConvertProgress(callback: (progress: { done: number; total: number }) => void): () => void;
  openConvertOutputFolder(): Promise<string>;
  pickAudio(filterName: string): Promise<AudioInfo | null>;
  pickAudioOutputFolder(): Promise<string | null>;
  planAudio(options: AudioPlanOptions): Promise<AudioPlan>;
  /** sampleRate 0 keeps the original rate. */
  exportAudio(options: { sampleRate: number; mono: boolean }): Promise<ExtractionResult>;
  cancelAudioExport(): Promise<void>;
  openAudioOutputFolder(): Promise<string>;
  onAudioProgress(callback: (written: number) => void): () => void;
  pickVideo(filterName: string): Promise<VideoInfo | null>;
  pickOutputFolder(): Promise<string | null>;
  extractFrames(options: { count: number; format: 'jpg' | 'png' }): Promise<ExtractionResult>;
  cancelExtraction(): Promise<void>;
  openOutputFolder(): Promise<string>;
  onExtractionProgress(callback: (written: number) => void): () => void;
}

export const bridge = (window as unknown as { bridge: Bridge }).bridge;
