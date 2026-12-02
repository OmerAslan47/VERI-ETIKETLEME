// Pure DOM-free types and helpers for the VLM & agent data editor (slot `vlm-agent`; tests: vlm-helpers.test.ts).
import type { Point } from '../image-2d/geometry.ts';

export type VlmMode = 'image-chat' | 'trajectory';
export type VlmTool = 'select' | 'bbox' | 'point';
export type VlmTask = 'caption' | 'vqa' | 'grounding' | 'trajectory-judge';
export type VlmExportFormat =
  | 'llava'
  | 'sharegpt'
  | 'openai'
  | 'qwen25vl'
  | 'qwen3vl'
  | 'florence2'
  | 'osatlas'
  | 'trajectories';

export type VlmRegion = {
  id: string;
  type: 'bbox' | 'point';
  points: Point[];
  label: string;
  source: 'manual' | 'auto';
  review: 'accepted' | 'pending';
  score?: number;
};

export type VlmMessageRole = 'user' | 'assistant' | 'tool';

export type VlmMessage = {
  id: string;
  role: VlmMessageRole;
  text: string;
  regionIds: string[];
  source?: 'manual' | 'auto';
  review?: 'accepted' | 'pending';
  score?: number;
};

export type AgentActionType =
  | 'click'
  | 'double_click'
  | 'right_click'
  | 'type'
  | 'scroll'
  | 'drag'
  | 'key'
  | 'wait'
  | 'finish'
  | 'tool';

export const AGENT_ACTION_TYPES: readonly AgentActionType[] = [
  'click',
  'double_click',
  'right_click',
  'type',
  'scroll',
  'drag',
  'key',
  'wait',
  'finish',
  'tool',
];

export type AgentAction = {
  type: AgentActionType;
  point?: Point | null;
  bbox?: [number, number, number, number] | null;
  to?: Point | null;
  text?: string | null;
  toolCall?: { name: string; arguments: string } | null;
  toolResult?: string | null;
};

export type TrajectoryStep = {
  stepIndex: number;
  image: string;
  thought: string;
  action: AgentAction;
};

export type StepVerdict = 'correct' | 'incorrect' | 'unsure' | null;
export type StepErrorType = 'wrong_target' | 'wrong_action' | 'hallucination' | 'loop' | 'other' | null;

export const STEP_ERROR_TYPES: readonly Exclude<StepErrorType, null>[] = [
  'wrong_target',
  'wrong_action',
  'hallucination',
  'loop',
  'other',
];

export type StepReview = {
  stepIndex: number;
  verdict: StepVerdict;
  errorType: StepErrorType;
  correctedAction: AgentAction | null;
  note: string;
  source?: 'manual' | 'auto';
  review?: 'accepted' | 'pending';
  score?: number;
};

/** Generates the next unique region id (`r1`, `r2`, ...). */
export function nextRegionId(regions: readonly { id: string }[]): string {
  const taken = new Set(regions.map((r) => r.id));
  let n = 1;
  while (taken.has(`r${n}`)) n++;
  return `r${n}`;
}

/** Generates the next unique message id (`m1`, `m2`, ...). */
export function nextMessageId(messages: readonly { id: string }[]): string {
  const taken = new Set(messages.map((m) => m.id));
  let n = 1;
  while (taken.has(`m${n}`)) n++;
  return `m${n}`;
}

/** Extracts `[r1]` style region ids referenced in a message text, filtered to valid existing ids if provided. */
export function extractRegionChips(text: string, validIds?: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const re = /\[([A-Za-z0-9_-]{1,64})\]/g;
  for (const m of text.matchAll(re)) {
    const id = m[1];
    if (validIds && !validIds.has(id)) continue;
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** Inserts `[regionId]` chip into a message and adds regionId to regionIds. */
export function insertRegionChip(msg: VlmMessage, regionId: string): VlmMessage {
  const chip = `[${regionId}]`;
  const sep = msg.text.length === 0 || /\s$/.test(msg.text) ? '' : ' ';
  const text = `${msg.text}${sep}${chip}`;
  const regionIds = msg.regionIds.includes(regionId) ? msg.regionIds : [...msg.regionIds, regionId];
  return { ...msg, text, regionIds };
}

/** Compact one-line summary of an AgentAction for the trajectory step strip. */
export function summarizeAction(action: AgentAction): string {
  const parts: string[] = [action.type];
  if (action.point) parts.push(`(${Math.round(action.point[0])},${Math.round(action.point[1])})`);
  if (action.to) parts.push(`->(${Math.round(action.to[0])},${Math.round(action.to[1])})`);
  if (action.text) {
    const clean = action.text.replace(/\s+/g, ' ').trim();
    parts.push(`"${clean.length > 24 ? `${clean.slice(0, 23)}…` : clean}"`);
  }
  if (action.toolCall) parts.push(`${action.toolCall.name}()`);
  return parts.join(' ');
}

/** Hit-tests image-chat regions at image point `p`. Points win over bboxes; smallest bbox wins. */
export function hitVlmRegion(regions: readonly VlmRegion[], p: Point, pointRadiusImg: number): VlmRegion | null {
  for (let i = regions.length - 1; i >= 0; i--) {
    const r = regions[i];
    if (r.type !== 'point') continue;
    const [px, py] = r.points[0];
    if (Math.hypot(p[0] - px, p[1] - py) <= pointRadiusImg) return r;
  }
  let best: VlmRegion | null = null;
  let bestArea = Infinity;
  for (const r of regions) {
    if (r.type !== 'bbox') continue;
    const [[x1, y1], [x2, y2]] = r.points;
    if (p[0] >= x1 && p[0] <= x2 && p[1] >= y1 && p[1] <= y2) {
      const a = (x2 - x1) * (y2 - y1);
      if (a <= bestArea) {
        best = r;
        bestArea = a;
      }
    }
  }
  return best;
}

/** Stable vibrant HSL color for a region id/label. */
export function regionColor(key: string): string {
  let hue = 0;
  for (const ch of key) hue = (hue * 37 + ch.codePointAt(0)!) % 360;
  return `hsl(${hue} 78% 48%)`;
}

/** Counts pending items (regions, messages, caption) in image-chat mode. */
export function countImagePending(
  regions: readonly VlmRegion[],
  messages: readonly VlmMessage[],
  caption: string,
  captionReview: 'accepted' | 'pending',
): number {
  let n = 0;
  for (const r of regions) if (r.review === 'pending') n++;
  for (const m of messages) if (m.review === 'pending') n++;
  if (caption && captionReview === 'pending') n++;
  return n;
}

/** Finds the first step index with verdict === 'incorrect' (or -1). */
export function firstErrorStep(review: readonly StepReview[]): number {
  return review.findIndex((r) => r.verdict === 'incorrect');
}
