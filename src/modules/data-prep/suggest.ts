// Duration-based suggestion for how many frames to extract. A rule of thumb, not a model: consecutive frames are
// near-duplicates, so longer videos get fewer frames per second. Up to 10 s: 5 per second, up to 1 min: 2,
// up to 10 min: 1, longer: 0.5. Never more than 1000 frames or than the video has, never fewer than 1.
export function suggestFrames(durationSec: number, frameCount: number) {
  const perSecond = durationSec <= 10 ? 5 : durationSec <= 60 ? 2 : durationSec <= 600 ? 1 : 0.5;
  const count = Math.max(1, Math.min(frameCount, 1000, Math.round(durationSec * perSecond)));
  return { count, perSecond: count / durationSec };
}
