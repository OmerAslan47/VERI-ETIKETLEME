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

export interface Bridge {
  pickVideo(filterName: string): Promise<VideoInfo | null>;
  pickOutputFolder(): Promise<string | null>;
  extractFrames(options: { count: number; format: 'jpg' | 'png' }): Promise<ExtractionResult>;
  cancelExtraction(): Promise<void>;
  openOutputFolder(): Promise<string>;
  onExtractionProgress(callback: (written: number) => void): () => void;
}

export const bridge = (window as unknown as { bridge: Bridge }).bridge;
