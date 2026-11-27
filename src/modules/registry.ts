import type { ModuleManifest } from './types.ts';
import image2d from './image-2d/index.ts';
import audio from './audio/index.ts';
import pointcloud3d from './pointcloud-3d/index.ts';
import video from './video/index.ts';
import textMultimodal from './text-multimodal/index.ts';
import dataPrep from './data-prep/index.ts';
import quality from './quality/index.ts';
import versioning from './versioning/index.ts';
import routing from './routing/index.ts';
import marketplace from './marketplace/index.ts';

// Every module slot. Menu order follows this array.
// New module: one import + one entry here (skill: .agents/skills/add-module).
export const MODULES: readonly ModuleManifest[] = [
  image2d,
  audio,
  pointcloud3d,
  video,
  textMultimodal,
  dataPrep,
  quality,
  versioning,
  routing,
  marketplace,
];
