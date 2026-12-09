// Module-level shared store for agent settings and live brain state.
// Keeps React/SVG out so App.tsx can subscribe to enabled/scope without eagerly loading AgentLayer.

import {
  agentFromHash,
  agentX,
  createBrain,
  isAgentId,
  nextWakeAt,
  onError,
  onNavigate,
  onPoke,
  onSuccess,
  onUserActive,
  onUserIdle,
  resize,
  setMood,
  startMeeting,
  step,
  updateConfig,
  type BrainState,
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

export interface AgentsDebugApi {
  meet(): void;
  mood(id: string, mood: string): void;
  state(): {
    enabled: boolean;
    scope: AgentSettings['scope'];
    floorWidth: number;
    spriteWidth: number;
    reducedMotion: boolean;
    userIdle: boolean;
    meeting: { phase: 'gather' | 'talk'; centerX: number; participants: AgentId[] } | null;
    agents: Record<
      AgentId,
      {
        x: number;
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

function initialFloorWidth(): number {
  if (typeof window === 'undefined') return 600;
  return Math.max(200, window.innerWidth - 272);
}

function roamMapFrom(s: AgentSettings): Record<AgentId, boolean> {
  const out = {} as Record<AgentId, boolean>;
  for (const id of AGENT_IDS) out[id] = s.agents[id].roam;
  return out;
}

let brain: BrainState = createBrain({
  floorWidth: initialFloorWidth(),
  spriteWidth: SIZE * settings.size,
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
      brain = step(brain, Date.now(), Math.random);
      emit();
      schedule();
    } else if (previewMounted) {
      // Only expire preview moods/emotes/jumps when global layer is off.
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
      const limit = Math.max(0, brain.floorWidth - brain.spriteWidth);
      const agents = {} as ReturnType<AgentsDebugApi['state']>['agents'];
      for (const id of AGENT_IDS) {
        const a = brain.agents[id];
        agents[id] = {
          x: Math.round(agentX(a, now, limit)),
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
        floorWidth: brain.floorWidth,
        spriteWidth: brain.spriteWidth,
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
  const nextSpriteWidth = SIZE * settings.size;
  if (nextSpriteWidth !== brain.spriteWidth) {
    brain = resize(brain, brain.floorWidth, nextSpriteWidth, now, brain.rtl);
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

export function resizeWorld(floorWidth: number, rtl: boolean): void {
  const spriteWidth = SIZE * settings.size;
  if (floorWidth === brain.floorWidth && spriteWidth === brain.spriteWidth && rtl === brain.rtl) return;
  brain = resize(brain, floorWidth, spriteWidth, Date.now(), rtl);
  emit();
  schedule();
}

export function setReducedMotion(reduced: boolean): void {
  if (reduced === brain.reducedMotion) return;
  brain = updateConfig(brain, { reducedMotion: reduced }, Date.now(), Math.random);
  emit();
  schedule();
}

export function triggerMeeting(): void {
  brain = startMeeting(brain, Date.now(), Math.random);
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
  brain = onError(brain, activeTargetAgent(), Date.now(), Math.random);
  emit();
  schedule();
}

export function notifyAppSuccess(): void {
  if (!settings.reactions) return;
  brain = onSuccess(brain, activeTargetAgent(), Date.now(), Math.random);
  emit();
  schedule();
}

export function notifyNavigate(moduleId: string): void {
  if (!settings.reactions) return;
  if (!isAgentId(moduleId)) return;
  brain = onNavigate(brain, moduleId, Date.now());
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
