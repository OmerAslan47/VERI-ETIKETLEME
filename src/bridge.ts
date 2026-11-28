// Typed view of window.bridge from electron/preload.cjs. The page never passes file paths to it.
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

/** Counts of everything a reader or writer skipped or simplified (see electron/convert.js WARNINGS). */
export type ConvertWarnings = Record<
  | 'missingImage' | 'unknownClass' | 'badBox' | 'badPolygon' | 'crowd' | 'rle' | 'keypoints' | 'multiPolygon'
  | 'noSize' | 'noLabels' | 'duplicateName' | 'badName' | 'boxPolygon',
  number
>;

export interface ConvertSource {
  name: string;
  images: number;
  objects: number;
  polygons: number;
  categories: number;
  warnings: ConvertWarnings;
  /** Folder that receives a new <source name>_yolo or _coco folder. */
  outputParent: string;
}

export interface ConvertResult {
  images: number;
  objects: number;
  warnings: ConvertWarnings;
  outDir: string;
}

export interface Bridge {
  pickConvertSource(options: { from: 'coco' | 'yolo'; filterName: string }): Promise<ConvertSource | null>;
  pickConvertOutputFolder(): Promise<string | null>;
  runConvert(options: { polygons: boolean }): Promise<ConvertResult>;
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
