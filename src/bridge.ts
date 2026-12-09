// Typed view of window.bridge from electron/preload.cjs. The page never passes file paths to it.
// The audio region types live with the timeline helpers, so Node tests can use them without this DOM-only file.
import type { AudioLane, AudioPeaks, AudioRegion } from './modules/audio/timeline.ts';
import type { GateId, GateOp, GateResult, QualityLimits } from './modules/quality/gates.ts';
import type { RelationDirection, TextDirection, TextRelation, TextSpan } from './modules/text-multimodal/offsets.ts';
import type {
  TsChannelMeta,
  TsRegion,
  TsRegionKind,
  TsSourceFormat,
  TsTask,
  TsTimeAxis,
  TsTimeMode,
  TsWarnings,
  TsWindowData,
} from './modules/text-multimodal/ts-timeline.ts';
import type {
  AgentAction,
  AgentActionType,
  StepErrorType,
  StepReview,
  StepVerdict,
  TrajectoryStep,
  VlmExportFormat,
  VlmMessage,
  VlmMessageRole,
  VlmMode,
  VlmRegion,
  VlmTask,
  VlmTool,
} from './modules/text-multimodal/vlm-helpers.ts';
export type {
  AgentAction,
  AgentActionType,
  AudioLane,
  AudioPeaks,
  AudioRegion,
  GateId,
  GateOp,
  GateResult,
  QualityLimits,
  RelationDirection,
  StepErrorType,
  StepReview,
  StepVerdict,
  TextDirection,
  TextRelation,
  TextSpan,
  TrajectoryStep,
  TsChannelMeta,
  TsRegion,
  TsRegionKind,
  TsSourceFormat,
  TsTask,
  TsTimeAxis,
  TsTimeMode,
  TsWarnings,
  TsWindowData,
  VlmExportFormat,
  VlmMessage,
  VlmMessageRole,
  VlmMode,
  VlmRegion,
  VlmTask,
  VlmTool,
};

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
  images: { name: string; labeled: boolean; masked: boolean; shared: boolean }[];
  truncated: boolean;
  /** The folder's keypoints.json, validated (null: none or invalid); schemaError: its error code when invalid. */
  schema: KeypointSchema | null;
  schemaError?: string;
  /** The folder's semantic.json, validated (null: none or invalid); semanticSchemaError: its error code when invalid. */
  semanticSchema: SemanticSchema | null;
  semanticSchemaError?: string;
}

export interface SemanticClass {
  id: number;
  name: string;
  color: string;
}

export interface SemanticSchema {
  schemaVersion: 1;
  classes: SemanticClass[];
}

export interface MaskStamp {
  mtimeMs: number;
  size: number;
}

export type OpenedMask =
  | { labels: Uint8Array<ArrayBuffer> | null; stamp: MaskStamp | null }
  | { error: string };

export interface SemanticExportResult {
  dir: string;
  masks: number;
  annotations: number;
  yoloFiles: number;
  skipped: number;
  warnings: { holeDropped: number; unknownClass: number };
}

export interface SemanticBridge {
  readSchema(folderId: number): Promise<{ schema: SemanticSchema | null; error?: string }>;
  saveSchema(folderId: number, schema: SemanticSchema): Promise<SemanticSchema>;
  open(folderId: number, index: number, width: number, height: number): Promise<OpenedMask>;
  save(
    folderId: number,
    index: number,
    edit: { stamp: MaskStamp | null; width: number; height: number; labels: Uint8Array },
  ): Promise<{ stamp: MaskStamp | null }>;
  export(folderId: number): Promise<SemanticExportResult | null>;
  openOutput(): Promise<string>;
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

export type TextExportFormat = 'doccano' | 'labelstudio' | 'brat' | 'conll2003' | 'hf' | 'gliner';

/** Text NER & relation editor (module text-multimodal, slot nlp). */
export interface TextFolder {
  folderId: number;
  name: string;
  files: { rel: string; labeled: boolean }[];
  truncated: boolean;
  vocab: { spans: string[]; relations: string[] };
}

export interface TextLabels {
  stamp: number | null;
  direction: TextDirection;
  spans: TextSpan[];
  relations: TextRelation[];
  kept: number;
  reserved: { spans: string[]; relations: string[] };
  charLength: number | null;
}

export interface OpenedTextDoc {
  text: string;
  charLength: number;
  labels: TextLabels | { error: string };
}

export interface TextHookInfo {
  schemaVersion: 1;
  modelId: string;
  modelVersion: string;
  runtime?: string;
  tasks: ('ner' | 'relation')[];
  zeroShot?: boolean;
  classes?: string[];
  relationClasses?: string[];
}

export interface TextPredictionResult {
  spans: TextSpan[];
  relations: TextRelation[];
  droppedSpans: number;
  droppedRelations: number;
  dropped: number;
}

export interface TextExportResult {
  dir: string;
  written: string[];
  files: number;
  spans: number;
  relations: number;
  pending: number;
  skipped: number;
  warnings: { overlapsDropped: number; widenedSpans: number };
}

export interface TextlabBridge {
  pickFolder(): Promise<TextFolder | null>;
  open(folderId: number, index: number): Promise<OpenedTextDoc>;
  save(
    folderId: number,
    index: number,
    edit: { stamp: number | null; direction: TextDirection; spans: TextSpan[]; relations: TextRelation[] },
  ): Promise<{ stamp: number | null }>;
  pickScript(filterName: string): Promise<string | null>;
  pickPython(filterName: string): Promise<string | null>;
  connect(options: { transport: 'http'; url: string } | { transport: 'stdio' }): Promise<TextHookInfo>;
  disconnect(): Promise<void>;
  predict(
    folderId: number,
    index: number,
    options?: { labels?: string[]; relationLabels?: string[] },
  ): Promise<TextPredictionResult>;
  export(folderId: number, formats?: TextExportFormat[]): Promise<TextExportResult | null>;
  openOutput(): Promise<string>;
}

/** Time-series & sensor editor (module text-multimodal, slot time-series). */
export interface TsFolder {
  folderId: number;
  name: string;
  files: { rel: string; labeled: boolean }[];
  truncated: boolean;
  vocab: { labels: string[]; seriesLabels: string[] };
}

export interface TsLabels {
  stamp: number | null;
  seriesLabel: string | null;
  regions: TsRegion[];
  kept: number;
  reserved: string[];
  timeAxis: TsTimeAxis | null;
}

export interface OpenedTsFile {
  format: TsSourceFormat;
  delimiter: string;
  columns: string[];
  timeAxis: TsTimeAxis;
  channels: TsChannelMeta[];
  warnings: TsWarnings;
  overview: TsWindowData;
  labels: TsLabels | { error: string };
}

export interface TsHookInfo {
  schemaVersion: 1;
  modelId: string;
  modelVersion: string;
  runtime?: string;
  tasks: TsTask[];
}

export interface TsPredictionResult {
  regions: Omit<TsRegion, 'id'>[];
  seriesLabel: string | null;
  dropped: number;
}

export interface TsExportResult {
  dir: string;
  written: string[];
  files: number;
  regions: number;
  pending: number;
  skipped: number;
}

export interface TslabBridge {
  pickFolder(): Promise<TsFolder | null>;
  open(folderId: number, index: number, options?: { timeColumn?: string }): Promise<OpenedTsFile>;
  window(
    folderId: number,
    index: number,
    query: { start: number; end: number; widthPx: number; channels: string[] },
  ): Promise<TsWindowData>;
  save(
    folderId: number,
    index: number,
    edit: { stamp: number | null; seriesLabel: string | null; regions: TsRegion[] },
  ): Promise<{ stamp: number | null }>;
  export(folderId: number): Promise<TsExportResult | null>;
  openOutput(): Promise<string>;
  pickScript(filterName: string): Promise<string | null>;
  pickPython(filterName: string): Promise<string | null>;
  connect(options: { transport: 'http'; url: string } | { transport: 'stdio' }): Promise<TsHookInfo>;
  disconnect(): Promise<void>;
  predict(folderId: number, index: number): Promise<TsPredictionResult>;
  cancel(): Promise<void>;
  onProgress(callback: (progress: { kind: 'open' | 'export'; done: number; total: number }) => void): () => void;
}

/** VLM & agent data editor (module text-multimodal, slot vlm-agent). */
export interface VlmFolder {
  folderId: number;
  name: string;
  mode: VlmMode;
  items: { rel: string; labeled: boolean }[];
  truncated: boolean;
}

export interface OpenedVlmImage {
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
  labels: {
    caption: string;
    captionReview: 'accepted' | 'pending';
    regions: VlmRegion[];
    messages: VlmMessage[];
    kept: number;
  };
  stamp: number | null;
  readOnlyReason?: string;
}

export interface OpenedVlmTrajectory {
  goal: string;
  steps: TrajectoryStep[];
  review: StepReview[];
  stamp: number | null;
  kept: number;
  readOnlyReason?: string;
}

export interface OpenedStepImage {
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}

export interface VlmHookInfo {
  schemaVersion: 1;
  modelId: string;
  modelVersion: string;
  runtime?: string;
  tasks: VlmTask[];
}

export interface VlmPredictionResult {
  caption: string | null;
  answer: string | null;
  regions: Omit<VlmRegion, 'id'>[];
  stepVerdict: { verdict: 'correct' | 'incorrect' | 'unsure'; reason: string; score?: number } | null;
  dropped: number;
}

export interface VlmExportResult {
  dir: string;
  written: string[];
  exportedCount: number;
  rejectedCount: number;
  skippedCount: number;
  pendingCount: number;
  warnings: string[];
}

export interface VlmBridge {
  pickFolder(options: { mode: VlmMode }): Promise<VlmFolder | null>;
  openImage(folderId: number, index: number): Promise<OpenedVlmImage>;
  saveImage(
    folderId: number,
    index: number,
    edit: {
      stamp: number | null;
      width: number;
      height: number;
      caption: string;
      captionReview: 'accepted' | 'pending';
      regions: VlmRegion[];
      messages: VlmMessage[];
    },
  ): Promise<{ stamp: number | null }>;
  openTrajectory(folderId: number, index: number): Promise<OpenedVlmTrajectory>;
  openStepImage(folderId: number, index: number, stepIndex: number): Promise<OpenedStepImage>;
  saveTrajectory(
    folderId: number,
    index: number,
    edit: { stamp: number | null; steps: StepReview[] },
  ): Promise<{ stamp: number | null }>;
  pickScript(filterName: string): Promise<string | null>;
  pickPython(filterName: string): Promise<string | null>;
  connect(options: { transport: 'http'; url: string } | { transport: 'stdio' }): Promise<VlmHookInfo>;
  disconnect(): Promise<void>;
  predict(
    folderId: number,
    index: number,
    options?: { stepIndex?: number; task?: VlmTask; prompt?: string; width?: number; height?: number },
  ): Promise<VlmPredictionResult>;
  export(
    folderId: number,
    params?: { formats?: VlmExportFormat[]; options?: { embedImages?: boolean } },
  ): Promise<VlmExportResult | null>;
  openOutput(): Promise<string>;
}

/** Preference / RLHF data editor (module text-multimodal, slot preference). */
export type PrefDatasetFormat = 'generic' | 'trl-dpo' | 'trl-dpo-chat' | 'openai-dpo' | 'hh-rlhf';
export type PrefTask = 'pairwise' | 'ranking' | 'rating' | 'critique';
export type PrefExportFormat =
  | 'trl-dpo'
  | 'trl-dpo-chat'
  | 'trl-kto'
  | 'trl-reward'
  | 'openai-dpo'
  | 'helpsteer2'
  | 'sft';

export interface PrefChatMessage {
  role: string;
  content: string;
}

export interface PrefCandidate {
  id: string;
  text: string;
  model: string | null;
}

export interface PrefRankEntry {
  id: string;
  rank: number;
  bad: boolean;
}

export interface PrefSuggestion {
  modelId: string;
  modelVersion: string;
  winnerId?: string | null;
  strength?: number | null;
  ranking?: PrefRankEntry[] | null;
  ratings?: Record<string, Record<string, number>> | null;
  rationale?: string | null;
  score?: number | null;
}

export interface PrefItemLabel {
  displayOrder: string[];
  blindRevealed: boolean;
  decision: string | null;
  winnerId: string | null;
  strength: number | null;
  ranking: PrefRankEntry[];
  ratings: Record<string, Record<string, number>>;
  tags: string[];
  rationale: string;
  editedResponse: string | null;
  source: 'manual' | 'auto';
  review: 'accepted' | 'pending';
  updatedAt: string;
  suggestion?: PrefSuggestion | null;
}

export interface PrefItemSummary {
  itemId: string;
  preview: string;
  labeled: boolean;
  pending: boolean;
  candidateCount: number;
}

export interface PrefSession {
  sessionId: number;
  fileName: string;
  count: number;
  formatDetected: PrefDatasetFormat;
  labeledCount: number;
  items: PrefItemSummary[];
  aspects: string[];
  hasRubric: boolean;
  rubricName: string | null;
  rubricText: string | null;
  stamp: string | null;
  readOnly: boolean;
  readOnlyError: string | null;
  keptItems: number;
  warnings: {
    badLines: number;
    truncated: boolean;
    rubricError: string | null;
  };
}

export interface OpenedPrefItem {
  index: number;
  itemId: string;
  prompt: string | PrefChatMessage[];
  candidates: PrefCandidate[];
  canonicalIds: string[];
  displayOrder: string[];
  label: PrefItemLabel | null;
  stamp: string | null;
}

export interface PrefReloadResult {
  stamp: string | null;
  labeledCount: number;
  items: { itemId: string; labeled: boolean; pending: boolean }[];
  aspects: string[];
  readOnly: boolean;
  readOnlyError: string | null;
  keptItems: number;
}

export interface PrefHookInfo {
  schemaVersion: 1;
  modelId: string;
  modelVersion: string;
  runtime?: string;
  tasks: PrefTask[];
}

export interface PrefExportResult {
  dir: string;
  written: string[];
  counts: Record<string, number>;
  acceptedItems: number;
  warnings: {
    skippedTie: number;
    skippedBothBad: number;
    skippedSkip: number;
    skippedPending: number;
    skippedUnlabeled: number;
  };
}

export interface PrefBridge {
  pickDataset(options?: { filterName?: string }): Promise<PrefSession | null>;
  pickRubric(
    sessionId: number,
    filterName?: string,
  ): Promise<{ name: string; text: string; aspects: string[] } | null>;
  openItem(sessionId: number, index: number): Promise<OpenedPrefItem>;
  save(
    sessionId: number,
    index: number,
    itemId: string,
    stamp: string | null,
    patch: PrefItemLabel | null,
  ): Promise<{ stamp: string | null; labeled: boolean; pending: boolean }>;
  reload(sessionId: number): Promise<PrefReloadResult>;
  export(sessionId: number, formats?: PrefExportFormat[]): Promise<PrefExportResult | null>;
  openOutput(): Promise<string>;
  openExternal(url: string): Promise<boolean>;
  pickScript(filterName?: string): Promise<string | null>;
  pickPython(filterName?: string): Promise<string | null>;
  connect(options: { transport: 'http'; url: string } | { transport: 'stdio' }): Promise<PrefHookInfo>;
  disconnect(): Promise<void>;
  predict(sessionId: number, index: number): Promise<PrefSuggestion>;
}

/** Video editor (module video: temporal action, object tracking, spatiotemporal). */
export type VideoTask = 'temporal-action' | 'event' | 'tracking' | 'spatiotemporal' | 'video-classification';
export type VideoExportFormat = 'activitynet' | 'segments-csv' | 'per-frame' | 'mot' | 'cvat' | 'ava' | 'jsonl';
export type VideoBox = [number, number, number, number];

export interface VideoMeta {
  name: string;
  frames: number;
  fps: number;
  width: number;
  height: number;
  durationSec: number;
  vfr: boolean;
}

export interface VideoStreamInfo extends VideoMeta {
  codec: string;
  pixFmt: string;
  container: string;
  startTime: number;
  skippedPackets: number;
  playable: boolean;
}

export interface VideoSegment {
  id: string;
  label: string;
  start: number;
  end: number;
  note: string;
  source: 'manual' | 'auto';
  review: 'accepted' | 'pending';
  score?: number;
}

export interface VideoEvent {
  id: string;
  label: string;
  frame: number;
  note?: string;
  source: 'manual' | 'auto';
  review: 'accepted' | 'pending';
  score?: number;
}

export interface VideoTrackKeyframe {
  frame: number;
  box: VideoBox;
  outside: boolean;
  occluded: boolean;
}

export interface VideoTrackAction {
  id: string;
  label: string;
  start: number;
  end: number;
  source?: 'manual' | 'auto';
  review?: 'accepted' | 'pending';
  score?: number;
}

export interface VideoTrack {
  id: number;
  label: string;
  source: 'manual' | 'auto';
  review: 'accepted' | 'pending';
  score?: number;
  keyframes: VideoTrackKeyframe[];
  actions: VideoTrackAction[];
}

export interface VideoVocabulary {
  videoLabels: string[];
  segmentLabels: string[];
  eventLabels: string[];
  trackLabels: string[];
  actionLabels: string[];
}

export interface VideoFolder {
  folderId: number;
  name: string;
  files: { rel: string; labeled: boolean }[];
  truncated: boolean;
  vocab: VideoVocabulary;
}

export interface VideoLabels {
  stamp: string | null;
  video: VideoMeta | null;
  videoLabels: string[];
  segments: VideoSegment[];
  events: VideoEvent[];
  tracks: VideoTrack[];
  kept: { segments: number; events: number; tracks: number; keyframes: number; actions: number };
}

export interface OpenedVideo {
  info: VideoStreamInfo;
  pts: Float64Array<ArrayBuffer>;
  labels: VideoLabels | { error: string };
  mediaUrl: string;
  proxyUrl: string | null;
}

export interface VideoEdit {
  stamp: string | null;
  videoLabels: string[];
  segments: VideoSegment[];
  events: VideoEvent[];
  tracks: VideoTrack[];
}

export interface VideoHookInfo {
  schemaVersion: 1;
  modelId: string;
  modelVersion: string;
  runtime?: string;
  tasks: VideoTask[];
}

export interface VideoPredictionResult {
  videoLabels: string[];
  segments: Omit<VideoSegment, 'id'>[];
  events: Omit<VideoEvent, 'id'>[];
  tracks: VideoTrack[];
  dropped: number;
}

export interface VideoExportResult {
  dir: string;
  written: string[];
  files: number;
  segments: number;
  events: number;
  tracks: number;
  pending: number;
  openEndedTracks: number;
  skipped: number;
}

export interface VideoBridge {
  pickFolder(): Promise<VideoFolder | null>;
  open(folderId: number, index: number): Promise<OpenedVideo>;
  save(folderId: number, index: number, edit: VideoEdit): Promise<{ stamp: string | null }>;
  makeProxy(folderId: number, index: number): Promise<{ proxyUrl: string }>;
  cancel(): Promise<void>;
  export(folderId: number, formats?: VideoExportFormat[]): Promise<VideoExportResult | null>;
  openOutput(): Promise<string>;
  pickScript(filterName?: string): Promise<string | null>;
  pickPython(filterName?: string): Promise<string | null>;
  connect(options: { transport: 'http'; url: string } | { transport: 'stdio' }): Promise<VideoHookInfo>;
  disconnect(): Promise<void>;
  predict(folderId: number, index: number): Promise<VideoPredictionResult>;
  onProgress(callback: (progress: { kind: 'open' | 'proxy' | 'export'; done: number, total: number }) => void): () => void;
}

/** 3D labeling editor (module pointcloud-3d: bbox-3d, segmentation-3d, mesh). */
export type Pc3dKind = 'cloud' | 'mesh';
export type Pc3dExportFormat =
  | 'openpcdet'
  | 'kitti'
  | 'nuscenes'
  | 'semantickitti'
  | 'pointcept'
  | 'ply-labels'
  | 'mesh-ply'
  | 'mesh-obj'
  | 'mesh-npy';
export type Pc3dVec3 = [number, number, number];

export interface Pc3dClass {
  id: number;
  name: string;
  color: string;
}

export interface Pc3dInstance {
  id: number;
  classId: number;
}

export interface Pc3dCuboid {
  id: number;
  label: string;
  center: Pc3dVec3;
  size: Pc3dVec3;
  yaw: number;
  score?: number;
  source?: 'manual' | 'auto';
  review?: 'accepted' | 'pending';
  [key: string]: unknown;
}

export interface Pc3dFolderEntry {
  name: string;
  size: number;
  labeled: boolean;
}

export interface Pc3dFolder {
  folderId: number;
  folderName: string;
  kind: Pc3dKind;
  files: Pc3dFolderEntry[];
  truncated: boolean;
  classes: Pc3dClass[] | null;
  classesError: string | null;
}

export interface Pc3dCloud {
  name: string;
  rows: number;
  origin: Pc3dVec3;
  bounds: { min: Pc3dVec3; max: Pc3dVec3 };
  positions: Float32Array<ArrayBuffer>;
  hidden: Uint8Array<ArrayBuffer> | null;
  intensity: Float32Array<ArrayBuffer> | null;
  rgb: Uint8Array<ArrayBuffer> | null;
  fields: string[];
  cuboids: Pc3dCuboid[];
  instances: Pc3dInstance[];
  labels: Uint32Array<ArrayBuffer> | null;
  stamp: string | null;
  warnings: string[];
  labelError?: string;
}

export interface Pc3dMesh {
  name: string;
  vertexCount: number;
  faceCount: number;
  triangleCount: number;
  origin: Pc3dVec3;
  bounds: { min: Pc3dVec3; max: Pc3dVec3 };
  positions: Float32Array<ArrayBuffer>;
  colors: Uint8Array<ArrayBuffer> | null;
  faceStart: Uint32Array<ArrayBuffer>;
  faceVerts: Uint32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
  triFace: Uint32Array<ArrayBuffer>;
  warnings: string[];
  instances: Pc3dInstance[];
  labels: Uint32Array<ArrayBuffer> | null;
  stamp: string | null;
  labelError?: string;
}

export interface Pc3dCloudEdit {
  cuboids: Pc3dCuboid[];
  instances: Pc3dInstance[];
  labels: Uint32Array | null;
}

export interface Pc3dMeshEdit {
  instances: Pc3dInstance[];
  labels: Uint32Array | null;
}

export interface Pc3dExportResult {
  outDir: string;
  written: Record<string, number>;
  skipped: Record<string, number>;
}

export interface Pc3dBridge {
  pickFolder(kind: Pc3dKind): Promise<Pc3dFolder | null>;
  createClasses(folderId: number): Promise<Pc3dClass[]>;
  saveClasses(folderId: number, classes: Pc3dClass[]): Promise<Pc3dClass[]>;
  openCloud(folderId: number, index: number, binColumns?: 4 | 5): Promise<Pc3dCloud>;
  saveCloud(
    folderId: number,
    index: number,
    edit: Pc3dCloudEdit,
    baseStamp: string | null,
  ): Promise<{ stamp: string | null }>;
  readCuboids(folderId: number, index: number): Promise<Pc3dCuboid[]>;
  openMesh(folderId: number, index: number): Promise<Pc3dMesh>;
  saveMesh(
    folderId: number,
    index: number,
    edit: Pc3dMeshEdit,
    baseStamp: string | null,
  ): Promise<{ stamp: string | null }>;
  export(folderId: number, formats: Pc3dExportFormat[]): Promise<Pc3dExportResult | null>;
  openOutput(): Promise<string>;
  cancel(): Promise<void>;
  onProgress(callback: (progress: { phase: 'open' | 'export'; done: number; total: number }) => void): () => void;
}

/** Local social profile & project showcase (module marketplace: feed, profile, my-datasets). */
export type SocialModality = 'image-2d' | 'audio' | 'video' | 'pointcloud-3d' | 'text-multimodal' | 'other';
export type SocialLinkKey = 'github' | 'linkedin' | 'website';
export type SocialSort = 'new' | 'top';

export interface SocialProfileLinks {
  github?: string;
  linkedin?: string;
  website?: string;
}

export interface SocialProfileInput {
  handle: string;
  name: string;
  headline?: string;
  bio?: string;
  skills?: string[];
  links?: SocialProfileLinks;
}

export interface SocialProfileSummary {
  id: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
}

export interface SocialProfileView {
  id: string;
  handle: string;
  name: string;
  headline: string;
  bio: string;
  skills: string[];
  links: SocialProfileLinks;
  avatarUrl: string | null;
  createdAt: string;
  projectCount: number;
  likesReceived: number;
  commentsReceived: number;
  modalities: { modality: SocialModality; count: number }[];
}

export interface SocialState {
  me: string | null;
  profiles: SocialProfileView[];
  recovered: boolean;
}

export interface SocialFolderStats {
  total: number;
  labeled: number;
  truncated: boolean;
  scannedAt: string;
}

export interface SocialProjectInput {
  title: string;
  description?: string;
  modality: SocialModality;
  tags?: string[];
}

export interface SocialCommentView {
  id: string;
  projectId: string;
  profileId: string;
  author: SocialProfileSummary;
  text: string;
  createdAt: string;
  canDelete: boolean;
}

export interface SocialProjectView {
  id: string;
  ownerId: string;
  owner: SocialProfileSummary;
  title: string;
  description: string;
  modality: SocialModality;
  tags: string[];
  coverUrl: string | null;
  folder: { name: string; stats: SocialFolderStats } | null;
  createdAt: string;
  updatedAt: string;
  likeCount: number;
  likedByMe: boolean;
  commentCount: number;
  latestComments: SocialCommentView[];
}

export interface SocialBridge {
  getState(): Promise<SocialState>;
  createProfile(input: SocialProfileInput): Promise<SocialProfileView>;
  updateProfile(input: SocialProfileInput): Promise<SocialProfileView>;
  switchProfile(id: string): Promise<SocialState>;
  deleteProfile(id: string): Promise<SocialState>;
  pickAvatar(): Promise<string | null>;
  removeAvatar(): Promise<SocialProfileView>;
  listProjects(options?: { ownerId?: string; sort?: SocialSort }): Promise<SocialProjectView[]>;
  getComments(projectId: string): Promise<SocialCommentView[]>;
  createProject(input: SocialProjectInput): Promise<SocialProjectView>;
  updateProject(id: string, input: SocialProjectInput): Promise<SocialProjectView>;
  deleteProject(id: string): Promise<void>;
  pickCover(id: string): Promise<string | null>;
  removeCover(id: string): Promise<SocialProjectView>;
  linkFolder(id: string): Promise<SocialProjectView | null>;
  refreshStats(id: string): Promise<SocialProjectView>;
  unlinkFolder(id: string): Promise<SocialProjectView>;
  toggleLike(id: string): Promise<{ liked: boolean; likeCount: number }>;
  addComment(id: string, text: string): Promise<SocialCommentView>;
  deleteComment(commentId: string): Promise<void>;
  openLink(profileId: string, key: SocialLinkKey): Promise<void>;
}

/** Dataset cleaning and quality checks (module quality: YOLO, COCO, LabelMe). */
export type QualityFormat = 'yolo' | 'coco' | 'labelme';
export type QualitySplitName = 'train' | 'val' | 'test' | 'none';
export type QualityGroup = { items: number[]; distance: number; splits: QualitySplitName[] };
export type QualityIssue = { code: string; item: number | null; object?: number; detail?: string };
export type QualityReport = {
  runId: string; // added by the IPC side
  format: QualityFormat;
  categories: string[];
  items: { rel: string; split: 'train' | 'val' | 'test' | null; width: number; height: number; objects: number; skipped?: string }[];
  counts: { images: number; labeled: number; background: number; objects: number; unreadable: number; bySplit: Record<QualitySplitName, number> };
  nearThreshold: number;
  nearChecked: boolean;
  nearSkipReason?: 'FFMPEG_NOT_FOUND' | 'TOO_MANY';
  duplicates: { exact: QualityGroup[]; near: QualityGroup[] };
  leaks: QualityGroup[];
  issues: Record<string, { severity: 'error' | 'warning' | 'info'; count: number; samples: QualityIssue[] }>;
  balance: {
    classes: { name: string; instances: number; images: number; bySplit: Record<QualitySplitName, number> }[];
    imbalanceRatio: number | null; entropy: number | null; unused: number[];
    missingInSplit: { class: number; split: 'val' | 'test' }[];
  };
  metrics: { exactDupImages: number; nearDupImages: number; leakedImages: number; errorImages: number; warningImages: number;
    imbalanceRatio: number | null; minInstances: number | null; missingInVal: number };
  cleanPlan: { exact: number[]; near: number[]; leaks: number[]; labelErrors: number[] };
};

export type QualityPhase = 'read' | 'hash' | 'compare' | 'labels' | 'clean';
export type QualityProgress = { phase: QualityPhase; done: number; total: number };
export type QualitySource = { name: string; format: QualityFormat; images: number };
export type QualityCleanChoices = { exact: boolean; near: boolean; leaks: boolean; labelErrors: boolean };
export type QualityCleanResult = { folder: string; copied: number; removed: number };
export type QualitySaveReportResult = { folder: string; files: string[] };

export interface QualityBridge {
  pick(): Promise<QualitySource | null>;
  run(options: { format: QualityFormat; nearThreshold: number }): Promise<QualityReport>;
  cancel(): Promise<void>;
  onProgress(callback: (progress: QualityProgress) => void): () => void;
  clean(choices: QualityCleanChoices): Promise<QualityCleanResult>;
  saveReport(payload: { limits: QualityLimits; gates: GateResult[]; pass: boolean }): Promise<QualitySaveReportResult | null>;
  openOutput(): Promise<string>;
}

/** Review status, version history and local save safety (module versioning). */
export type VersioningAutoMinutes = 5 | 10 | 30 | 60;
export type VersioningStatus = 'unlabeled' | 'draft' | 'reviewed' | 'approved';
export type VersioningMutableStatus = 'draft' | 'reviewed' | 'approved';
export type VersioningVersionKind = 'manual' | 'auto' | 'before-restore';
export type VersioningDiffChange = 'modified' | 'deleted' | 'created';

export interface VersioningTrackedFolder {
  key: string;
  name: string;
  exists: boolean;
  auto: { enabled: boolean; minutes: VersioningAutoMinutes };
  addedAt: string | null;
  lastVersionAt: string | null;
  lastAutoAt: string | null;
  versionCount: number;
}

export interface VersioningItem {
  rel: string;
  kind: string;
  labeled: boolean;
  status: VersioningStatus;
  at: string | null;
}

export interface VersioningOpenedFolder {
  key: string;
  name: string;
  exists: boolean;
  items: VersioningItem[];
  labelFiles: number;
  tooLarge: number;
  truncated: boolean;
  recovered: boolean;
}

export interface VersioningStatusResult {
  updated: Record<string, { status: VersioningMutableStatus; at: string | null }>;
}

export interface VersioningVersionSummary {
  id: string;
  createdAt: string;
  kind: VersioningVersionKind;
  note: string;
  files: number;
  bytes: number;
  added: number;
  changed: number;
  removed: number;
}

export interface VersioningDiffEntry {
  rel: string;
  change: VersioningDiffChange;
}

export interface VersioningRestoreResult {
  restored: number;
  deleted: number;
  backupId: string | null;
}

export interface VersioningHealthTemp {
  rel: string;
  size: number;
  mtimeMs: number;
}

export interface VersioningHealthBroken {
  rel: string;
  reason: string;
}

export interface VersioningHealthResult {
  temps: VersioningHealthTemp[];
  broken: VersioningHealthBroken[];
}

export interface VersioningRepairResult {
  deleted: number;
  restored: number;
  unrecoverable: number;
  unrecoverableFiles: string[];
}

export interface VersioningLogEntry {
  at: string;
  type: string;
  status?: string;
  count?: number;
  returned?: boolean;
  kind?: string;
  id?: string;
  note?: string;
  files?: number;
  restored?: number;
  deleted?: number;
  backupId?: string | null;
  unrecoverable?: number;
}

export interface VersioningBridge {
  list(): Promise<VersioningTrackedFolder[]>;
  add(): Promise<VersioningTrackedFolder[] | null>;
  remove(key: string, deleteHistory: boolean): Promise<VersioningTrackedFolder[]>;
  setAuto(
    key: string,
    options: { enabled: boolean; minutes: VersioningAutoMinutes },
  ): Promise<VersioningTrackedFolder[]>;
  open(key: string): Promise<VersioningOpenedFolder>;
  setStatus(payload: {
    key: string;
    rels: string[];
    status: VersioningMutableStatus;
    returned?: boolean;
  }): Promise<VersioningStatusResult>;
  versions(key: string): Promise<VersioningVersionSummary[]>;
  snapshot(payload: { key: string; note?: string }): Promise<VersioningVersionSummary | null>;
  diff(payload: { key: string; id: string }): Promise<VersioningDiffEntry[]>;
  restore(payload: { key: string; id: string; rels?: string[] }): Promise<VersioningRestoreResult>;
  health(key: string): Promise<VersioningHealthResult>;
  repair(payload: { key: string; temps: string[]; broken: string[] }): Promise<VersioningRepairResult>;
  log(key: string): Promise<VersioningLogEntry[]>;
  onChanged(callback: (event: { key: string }) => void): () => void;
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
  textlab: TextlabBridge;
  tslab: TslabBridge;
  vlm: VlmBridge;
  pref: PrefBridge;
  video: VideoBridge;
  pc3d: Pc3dBridge;
  social: SocialBridge;
  quality: QualityBridge;
  versioning: VersioningBridge;
  pickImageFolder(): Promise<ImageFolder | null>;
  openImage(folderId: number, index: number): Promise<OpenedImage>;
  saveLabels(
    folderId: number,
    index: number,
    edit: { stamp: number | null; width: number; height: number; shapes: LabelShape[]; flags: Record<string, boolean> },
  ): Promise<{ stamp: number | null }>;
  /** Writes the COCO-17 template keypoints.json into the open folder; KEYPOINTS_EXISTS if there is one. */
  createKeypointSchema(folderId: number): Promise<KeypointSchema>;
  semantic: SemanticBridge;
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
