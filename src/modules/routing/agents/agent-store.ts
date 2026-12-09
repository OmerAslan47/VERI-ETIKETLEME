// Module-level shared store for agent settings and live 2-D brain state.
// Keeps React/SVG out so App.tsx can subscribe to enabled/scope without eagerly loading AgentLayer.

import {
  agentFromHash,
  agentPos,
  createBrain,
  isAgentId,
  needsSurfacePlan,
  nextWakeAt,
  onError,
  onNavigate,
  onPoke,
  onSuccess,
  onUserActive,
  onUserIdle,
  setMood,
  startMeeting,
  step,
  surfaceTag,
  syncSurfaces,
  updateConfig,
  type BrainState,
  type Surface,
  type SurfaceTag,
} from './brain.ts';
import {
  defaultSettings,
  loadSettings,
  sanitizeSettings,
  saveSettings,
  type AgentCustomization,
  type AgentSettings,
} from './settings.ts';
import { AGENT_IDS, MOODS, SIZE, type AgentId, type Mood } from './sprites.ts';

export interface SurfaceSnapshot {
  surfaces: Surface[];
  viewWidth: number;
  viewHeight: number;
  rtl: boolean;
  durationMs: number;
}

export interface AgentsDebugApi {
  meet(): void;
  mood(id: string, mood: string): void;
  state(): {
    enabled: boolean;
    scope: AgentSettings['scope'];
    floorWidth: number;
    worldWidth: number;
    worldHeight: number;
    spriteWidth: number;
    surfaceCount: number;
    lastCollectMs: number;
    reducedMotion: boolean;
    userIdle: boolean;
    meeting: { phase: 'gather' | 'talk'; centerX: number; participants: AgentId[] } | null;
    agents: Record<
      AgentId,
      {
        x: number;
        y: number;
        surface: SurfaceTag;
        surfaceKey: string;
        path: number;
        action: string;
        mood: Mood;
        emote: string;
        facing: 1 | -1;
        roam: boolean;
        bubble: boolean;
      }
    >;
  };
}

declare global {
  interface Window {
    __agents?: AgentsDebugApi;
  }
}

export interface AgentSnapshot {
  settings: AgentSettings;
  brain: BrainState;
}

type Listener = () => void;
type SurfaceCollector = () => SurfaceSnapshot;

const listeners = new Set<Listener>();
let settings: AgentSettings = loadSettings();

function detectReducedMotion(): boolean {
  if (typeof matchMedia !== 'function') return false;
  return matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function detectRtl(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.dir === 'rtl';
}

function initialWorldWidth(): number {
  if (typeof window === 'undefined') return 800;
  return Math.max(200, window.innerWidth);
}

function initialWorldHeight(): number {
  if (typeof window === 'undefined') return 560;
  return Math.max(200, window.innerHeight);
}

function roamMapFrom(s: AgentSettings): Record<AgentId, boolean> {
  const out = {} as Record<AgentId, boolean>;
  for (const id of AGENT_IDS) out[id] = s.agents[id].roam;
  return out;
}

let brain: BrainState = createBrain({
  worldWidth: initialWorldWidth(),
  worldHeight: initialWorldHeight(),
  spriteWidth: Math.round(SIZE * settings.size),
  speed: settings.speed,
  meetingsEnabled: settings.meetings,
  reactionsEnabled: settings.reactions,
  reducedMotion: detectReducedMotion(),
  rtl: detectRtl(),
  roam: roamMapFrom(settings),
  now: Date.now(),
  rand: Math.random,
});

let snapshot: AgentSnapshot = { settings, brain };
let wakeTimer: number | null = null;
let layerMounted = false;
let previewMounted = false;
let currentModuleId = '';
let surfaceCollector: SurfaceCollector | null = null;
let lastCollectMs = 0;
let hidden = typeof document !== 'undefined' ? document.hidden : false;

function emit(): void {
  snapshot = { settings, brain };
  for (const fn of listeners) fn();
}

function clearWake(): void {
  if (wakeTimer !== null) {
    clearTimeout(wakeTimer);
    wakeTimer = null;
  }
}

function pullSurfaces(now: number): void {
  if (!surfaceCollector) return;
  const collected = surfaceCollector();
  lastCollectMs = Math.round(collected.durationMs * 100) / 100;
  brain = syncSurfaces(
    brain,
    collected.surfaces,
    collected.viewWidth,
    collected.viewHeight,
    Math.round(SIZE * settings.size),
    now,
    collected.rtl,
  );
}

function nextPreviewMoodWake(state: BrainState, now: number): number | null {
  let earliest = Infinity;
  for (const id of AGENT_IDS) {
    const a = state.agents[id];
    if (!state.userIdle && a.mood !== 'neutral' && Number.isFinite(a.moodUntil) && a.moodUntil < earliest) {
      earliest = a.moodUntil;
    }
    if (!state.userIdle && a.emote !== null && Number.isFinite(a.emoteUntil) && a.emoteUntil < earliest) {
      earliest = a.emoteUntil;
    }
    if (a.action === 'jump' && Number.isFinite(a.actionUntil) && a.actionUntil < earliest) {
      earliest = a.actionUntil;
    }
  }
  return Number.isFinite(earliest) ? Math.max(now, earliest) : null;
}

function schedule(): void {
  clearWake();
  if (typeof window === 'undefined' || hidden) return;

  const now = Date.now();
  let wake: number | null = null;
  if (layerMounted && settings.enabled) {
    wake = nextWakeAt(brain, now);
  } else if (previewMounted) {
    wake = nextPreviewMoodWake(brain, now);
  }
  if (wake === null) return;

  const delay = Math.max(20, wake - now);
  wakeTimer = window.setTimeout(() => {
    wakeTimer = null;
    if (hidden) return;
    if (layerMounted && settings.enabled) {
      const t = Date.now();
      if (needsSurfacePlan(brain, t)) {
        pullSurfaces(t);
      }
      brain = step(brain, t, Math.random);
      emit();
      schedule();
    } else if (previewMounted) {
      const t = Date.now();
      let changed = false;
      const nextAgents = { ...brain.agents };
      for (const id of AGENT_IDS) {
        const a = brain.agents[id];
        let nextA = a;
        if (!brain.userIdle && a.mood !== 'neutral' && t >= a.moodUntil) {
          nextA = { ...nextA, mood: 'neutral' };
          changed = true;
        }
        if (!brain.userIdle && a.emote !== null && t >= a.emoteUntil) {
          nextA = { ...nextA, emote: null, bubble: false };
          changed = true;
        }
        if (a.action === 'jump' && t >= a.actionUntil) {
          nextA = { ...nextA, action: 'idle', actionUntil: Infinity };
          changed = true;
        }
        nextAgents[id] = nextA;
      }
      if (changed) {
        brain = { ...brain, agents: nextAgents };
        emit();
      }
      schedule();
    }
  }, delay);
}

export function syncDebugHook(): void {
  if (typeof window === 'undefined') return;
  let debug = false;
  try {
    debug = localStorage.getItem('agents.debug') === '1';
  } catch {
    debug = false;
  }
  if (!debug) {
    if ('__agents' in window) delete window.__agents;
    return;
  }
  window.__agents = {
    meet() {
      triggerMeeting();
    },
    mood(id: string, mood: string) {
      if (!isAgentId(id)) return;
      if (!(MOODS as readonly string[]).includes(mood)) return;
      testAgentMood(id, mood as Mood, 6_000);
    },
    state() {
      const now = Date.now();
      const agents = {} as ReturnType<AgentsDebugApi['state']>['agents'];
      for (const id of AGENT_IDS) {
        const a = brain.agents[id];
        const pos = agentPos(a, now);
        agents[id] = {
          x: Math.round(pos.x),
          y: Math.round(pos.y),
          surface: surfaceTag(brain, a),
          surfaceKey: a.surfaceKey,
          path: a.path.length,
          action: a.action,
          mood: a.mood,
          emote: a.emote ?? '',
          facing: a.facing,
          roam: a.roam,
          bubble: a.bubble,
        };
      }
      return {
        enabled: settings.enabled,
        scope: settings.scope,
        floorWidth: brain.worldWidth,
        worldWidth: brain.worldWidth,
        worldHeight: brain.worldHeight,
        spriteWidth: brain.spriteWidth,
        surfaceCount: brain.surfaces.length,
        lastCollectMs,
        reducedMotion: brain.reducedMotion,
        userIdle: brain.userIdle,
        meeting: brain.meeting
          ? {
              phase: brain.meeting.phase,
              centerX: brain.meeting.centerX,
              participants: [...brain.meeting.participants],
            }
          : null,
        agents,
      };
    },
  };
}

// Attach debug hook immediately if enabled before first paint.
syncDebugHook();

export function subscribeAgents(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getAgentSnapshot(): AgentSnapshot {
  return snapshot;
}

export function setSurfaceCollector(collector: SurfaceCollector | null): void {
  surfaceCollector = collector;
}

export function refreshSurfaces(): void {
  const now = Date.now();
  pullSurfaces(now);
  emit();
  schedule();
}

export function setLayerMounted(active: boolean): void {
  layerMounted = active;
  if (active) {
    hidden = typeof document !== 'undefined' ? document.hidden : false;
    syncDebugHook();
    brain = { ...brain, lastUserInputAt: Date.now() };
    schedule();
  } else {
    schedule();
  }
}

export function setPreviewMounted(active: boolean): void {
  previewMounted = active;
  schedule();
}

export function setDocumentHidden(isHidden: boolean): void {
  hidden = isHidden;
  if (hidden) {
    clearWake();
  } else {
    schedule();
  }
}

export function updateSettings(updater: (prev: AgentSettings) => AgentSettings): void {
  const next = sanitizeSettings(updater(settings));
  settings = next;
  saveSettings(settings);

  const now = Date.now();
  const nextSpriteWidth = Math.round(SIZE * settings.size);
  if (nextSpriteWidth !== brain.spriteWidth) {
    if (surfaceCollector) {
      pullSurfaces(now);
    } else {
      brain = syncSurfaces(brain, brain.surfaces, brain.worldWidth, brain.worldHeight, nextSpriteWidth, now, brain.rtl);
    }
  }
  brain = updateConfig(
    brain,
    {
      speed: settings.speed,
      meetingsEnabled: settings.meetings,
      reactionsEnabled: settings.reactions,
      roam: roamMapFrom(settings),
    },
    now,
    Math.random,
  );
  emit();
  schedule();
}

export function updateAgentCustom(id: AgentId, patch: Partial<AgentCustomization>): void {
  updateSettings((prev) => ({
    ...prev,
    agents: {
      ...prev.agents,
      [id]: { ...prev.agents[id], ...patch },
    },
  }));
}

export function resetAllSettings(): void {
  updateSettings(() => defaultSettings());
}

export function toggleAgentsEnabled(): void {
  updateSettings((prev) => ({ ...prev, enabled: !prev.enabled }));
}

export function setReducedMotion(reduced: boolean): void {
  if (reduced === brain.reducedMotion) return;
  brain = updateConfig(brain, { reducedMotion: reduced }, Date.now(), Math.random);
  emit();
  schedule();
}

export function triggerMeeting(): void {
  // Asking for a meeting is user activity: without this, agents asleep after 90 s idle went straight back to
  // sleep and dropped the meeting when the button was pressed by keyboard (no pointer event to wake them).
  notifyUserActivity();
  const now = Date.now();
  pullSurfaces(now);
  brain = startMeeting(brain, now, Math.random);
  emit();
  schedule();
}

export function pokeAgent(id: AgentId): void {
  brain = onPoke(brain, id, Date.now());
  emit();
  schedule();
}

export function testAgentMood(id: AgentId, mood: Mood, durationMs = 6_000): void {
  brain = setMood(brain, id, mood, durationMs, Date.now());
  emit();
  schedule();
}

export function setCurrentModule(moduleId: string): void {
  currentModuleId = moduleId;
}

function activeTargetAgent(): AgentId | null {
  const fromHash = typeof location !== 'undefined' ? agentFromHash(location.hash) : null;
  if (fromHash) return fromHash;
  return isAgentId(currentModuleId) ? currentModuleId : null;
}

export function notifyAppError(): void {
  if (!settings.reactions) return;
  const now = Date.now();
  pullSurfaces(now);
  brain = onError(brain, activeTargetAgent(), now, Math.random);
  emit();
  schedule();
}

export function notifyAppSuccess(): void {
  if (!settings.reactions) return;
  const now = Date.now();
  pullSurfaces(now);
  brain = onSuccess(brain, activeTargetAgent(), now, Math.random);
  emit();
  schedule();
}

export function notifyNavigate(moduleId: string): void {
  if (!settings.reactions) return;
  if (!isAgentId(moduleId)) return;
  const now = Date.now();
  pullSurfaces(now);
  brain = onNavigate(brain, moduleId, now, Math.random);
  emit();
  schedule();
}

export function notifyUserActivity(): void {
  const now = Date.now();
  if (brain.userIdle) {
    brain = onUserActive(brain, now, Math.random);
    emit();
    schedule();
  } else if (now - brain.lastUserInputAt >= 1_000) {
    brain = { ...brain, lastUserInputAt: now };
    schedule();
  }
}

export function forceUserIdle(): void {
  brain = onUserIdle(brain, Date.now());
  emit();
  schedule();
}
