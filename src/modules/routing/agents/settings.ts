// Pure, DOM-free settings load/validate/save for the routing agent avatars (localStorage key: agents.v1).

import { AGENT_IDS, LOOKS, type AgentId } from './sprites.ts';

export const SETTINGS_STORAGE_KEY = 'agents.v1';

export type AgentScope = 'everywhere' | 'agents-page';
export type AgentSize = 1.5 | 2 | 3;

export interface AgentCustomization {
  name: string;
  color: string;
  accessory: boolean;
  roam: boolean;
}

export interface AgentSettings {
  enabled: boolean;
  scope: AgentScope;
  size: AgentSize;
  speed: number;
  meetings: boolean;
  reactions: boolean;
  agents: Record<AgentId, AgentCustomization>;
}

export const COLOR_SWATCHES = [
  { id: 'emerald', hex: '#34c178' },
  { id: 'violet', hex: '#9b6cf6' },
  { id: 'blue', hex: '#3d8bfd' },
  { id: 'coral', hex: '#ff6b5b' },
  { id: 'amber', hex: '#f6b23c' },
  { id: 'teal', hex: '#14b8a6' },
  { id: 'pink', hex: '#ec4899' },
  { id: 'slate', hex: '#64748b' },
] as const;

export type ColorSwatchId = (typeof COLOR_SWATCHES)[number]['id'];

export const MAX_NAME_LENGTH = 20;
export const MIN_SPEED = 0.5;
export const MAX_SPEED = 2;

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    const g = globalThis as { localStorage?: StorageLike };
    return g.localStorage ?? null;
  } catch {
    return null;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

export function defaultAgentCustomization(): AgentCustomization {
  return { name: '', color: '', accessory: true, roam: true };
}

export function defaultSettings(): AgentSettings {
  const agents = {} as Record<AgentId, AgentCustomization>;
  for (const id of AGENT_IDS) {
    agents[id] = defaultAgentCustomization();
  }
  return {
    enabled: true,
    scope: 'everywhere',
    size: 1.5,
    speed: 1,
    meetings: true,
    reactions: true,
    agents,
  };
}

function sanitizeAgent(raw: unknown): AgentCustomization {
  const out = defaultAgentCustomization();
  if (!isRecord(raw)) return out;

  if (typeof raw.name === 'string' && raw.name.length <= MAX_NAME_LENGTH && !CONTROL_CHARS.test(raw.name)) {
    out.name = raw.name.trim().length === 0 ? '' : raw.name;
  }
  if (typeof raw.color === 'string') {
    if (raw.color === '') out.color = '';
    else if (HEX_COLOR.test(raw.color)) out.color = raw.color.toLowerCase();
  }
  if (typeof raw.accessory === 'boolean') out.accessory = raw.accessory;
  if (typeof raw.roam === 'boolean') out.roam = raw.roam;
  return out;
}

/** Validate raw stored JSON field by field; invalid fields fall back to defaults. */
export function sanitizeSettings(raw: unknown): AgentSettings {
  const out = defaultSettings();
  if (!isRecord(raw)) return out;

  if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled;
  if (raw.scope === 'everywhere' || raw.scope === 'agents-page') out.scope = raw.scope;
  if (raw.size === 1.5 || raw.size === 2 || raw.size === 3) out.size = raw.size;
  else if (raw.size === 4) out.size = 3;
  if (typeof raw.speed === 'number' && Number.isFinite(raw.speed) && raw.speed >= MIN_SPEED && raw.speed <= MAX_SPEED) {
    out.speed = Math.round(raw.speed * 100) / 100;
  }
  if (typeof raw.meetings === 'boolean') out.meetings = raw.meetings;
  if (typeof raw.reactions === 'boolean') out.reactions = raw.reactions;

  if (isRecord(raw.agents)) {
    for (const id of AGENT_IDS) {
      out.agents[id] = sanitizeAgent(raw.agents[id]);
    }
  }
  return out;
}

export function loadSettings(storage: StorageLike | null = defaultStorage()): AgentSettings {
  if (!storage) return defaultSettings();
  try {
    const text = storage.getItem(SETTINGS_STORAGE_KEY);
    if (!text) return defaultSettings();
    return sanitizeSettings(JSON.parse(text));
  } catch {
    return defaultSettings();
  }
}

export function saveSettings(settings: AgentSettings, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(sanitizeSettings(settings)));
  } catch {
    // Ignore quota / private storage errors.
  }
}

export function resolveAgentColor(agent: AgentId, settings: AgentSettings): string {
  return settings.agents[agent].color || LOOKS[agent].color;
}
