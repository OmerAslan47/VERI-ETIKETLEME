// Module-level store for the versioning screen so state survives switching modules.
import {
  bridge,
  type VersioningAutoMinutes,
  type VersioningDiffEntry,
  type VersioningHealthResult,
  type VersioningLogEntry,
  type VersioningMutableStatus,
  type VersioningOpenedFolder,
  type VersioningRepairResult,
  type VersioningRestoreResult,
  type VersioningTrackedFolder,
  type VersioningVersionSummary,
} from '../../bridge.ts';
import type { Key } from '../../i18n/index.ts';
import { MAX_NOTE_LEN, STATUS_PAGE_SIZE, parseVersioningError, type StatusFilter } from './helpers.ts';

export type VersioningTab = 'review-status' | 'history' | 'local-save';

export type SnapshotNotice = { kind: 'created'; id: string } | { kind: 'unchanged' } | null;

export type VersioningState = {
  initialized: boolean;
  folders: VersioningTrackedFolder[];
  busy: boolean;
  busyOp:
    | 'list'
    | 'add'
    | 'remove'
    | 'auto'
    | 'open'
    | 'status'
    | 'snapshot'
    | 'restore'
    | 'health'
    | 'repair'
    | null;
  error: Key | null;
  errorTarget: 'folders' | 'open';

  opened: VersioningOpenedFolder | null;
  tab: VersioningTab;

  statusFilter: StatusFilter;
  kindFilter: string;
  search: string;
  visibleLimit: number;
  selectedRels: string[];

  versions: VersioningVersionSummary[];
  log: VersioningLogEntry[];
  noteDraft: string;
  snapshotNotice: SnapshotNotice;
  diffVersionId: string | null;
  diffEntries: VersioningDiffEntry[] | null;
  diffLoading: boolean;
  diffSelectedRels: string[];
  restoreResult: VersioningRestoreResult | null;

  health: VersioningHealthResult | null;
  selectedTemps: string[];
  selectedBroken: string[];
  repairResult: VersioningRepairResult | null;
};

let state: VersioningState = {
  initialized: false,
  folders: [],
  busy: false,
  busyOp: null,
  error: null,
  errorTarget: 'folders',

  opened: null,
  tab: 'review-status',

  statusFilter: 'all',
  kindFilter: 'all',
  search: '',
  visibleLimit: STATUS_PAGE_SIZE,
  selectedRels: [],

  versions: [],
  log: [],
  noteDraft: '',
  snapshotNotice: null,
  diffVersionId: null,
  diffEntries: null,
  diffLoading: false,
  diffSelectedRels: [],
  restoreResult: null,

  health: null,
  selectedTemps: [],
  selectedBroken: [],
  repairResult: null,
};

let openSeq = 0;
let diffSeq = 0;

const listeners = new Set<() => void>();
const set = (patch: Partial<VersioningState>) => {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
};

export const subscribeVersioning = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const getVersioningState = () => state;

function clearedOpenPatch(): Partial<VersioningState> {
  return {
    opened: null,
    statusFilter: 'all',
    kindFilter: 'all',
    search: '',
    visibleLimit: STATUS_PAGE_SIZE,
    selectedRels: [],
    versions: [],
    log: [],
    noteDraft: '',
    snapshotNotice: null,
    diffVersionId: null,
    diffEntries: null,
    diffLoading: false,
    diffSelectedRels: [],
    restoreResult: null,
    health: null,
    selectedTemps: [],
    selectedBroken: [],
    repairResult: null,
  };
}

async function handleChangedEvent(key: string) {
  try {
    const folders = await bridge.versioning.list();
    set({ folders, initialized: true });
  } catch {
    // Background refresh failure is silent.
  }

  const current = state.opened;
  if (!current || current.key !== key) return;
  const seq = ++openSeq;
  try {
    const [opened, versions, log] = await Promise.all([
      bridge.versioning.open(key),
      bridge.versioning.versions(key),
      bridge.versioning.log(key),
    ]);
    if (seq !== openSeq || state.opened?.key !== key) return;
    const validRels = new Set(opened.items.map((item) => item.rel));
    set({
      opened,
      versions,
      log,
      selectedRels: state.selectedRels.filter((r) => validRels.has(r)),
    });
  } catch {
    // Background refresh failure is silent.
  }
}

bridge?.versioning?.onChanged(({ key }) => {
  void handleChangedEvent(key);
});

export async function loadFolders() {
  if (state.busy) return;
  set({ busy: true, busyOp: 'list', error: null, errorTarget: 'folders' });
  try {
    const folders = await bridge.versioning.list();
    set({ folders, initialized: true });
  } catch (err) {
    set({ initialized: true, error: parseVersioningError(err), errorTarget: 'folders' });
  } finally {
    set({ busy: false, busyOp: null });
  }
}

export async function addFolder() {
  if (state.busy) return;
  set({ busy: true, busyOp: 'add', error: null, errorTarget: 'folders' });
  try {
    const folders = await bridge.versioning.add();
    if (folders) set({ folders, initialized: true });
  } catch (err) {
    set({ error: parseVersioningError(err), errorTarget: 'folders' });
  } finally {
    set({ busy: false, busyOp: null });
  }
}

export async function removeFolder(key: string, deleteHistory: boolean) {
  if (state.busy) return;
  set({ busy: true, busyOp: 'remove', error: null, errorTarget: 'folders' });
  try {
    const folders = await bridge.versioning.remove(key, deleteHistory);
    if (state.opened?.key === key) {
      openSeq += 1;
      diffSeq += 1;
      set({ folders, ...clearedOpenPatch() });
    } else {
      set({ folders });
    }
  } catch (err) {
    set({ error: parseVersioningError(err), errorTarget: 'folders' });
  } finally {
    set({ busy: false, busyOp: null });
  }
}

export async function setFolderAuto(key: string, enabled: boolean, minutes: VersioningAutoMinutes) {
  if (state.busy) return;
  set({ busy: true, busyOp: 'auto', error: null, errorTarget: 'folders' });
  try {
    const folders = await bridge.versioning.setAuto(key, { enabled, minutes });
    set({ folders });
  } catch (err) {
    set({ error: parseVersioningError(err), errorTarget: 'folders' });
  } finally {
    set({ busy: false, busyOp: null });
  }
}

export async function openFolder(key: string, preserveView = false) {
  if (state.busy) return;
  const seq = ++openSeq;
  diffSeq += 1;
  set({
    busy: true,
    busyOp: 'open',
    error: null,
    errorTarget: preserveView ? 'open' : 'folders',
    ...(preserveView
      ? { diffLoading: false }
      : {
          statusFilter: 'all',
          kindFilter: 'all',
          search: '',
          visibleLimit: STATUS_PAGE_SIZE,
          selectedRels: [],
          noteDraft: '',
          snapshotNotice: null,
          diffVersionId: null,
          diffEntries: null,
          diffLoading: false,
          diffSelectedRels: [],
          restoreResult: null,
          health: null,
          selectedTemps: [],
          selectedBroken: [],
          repairResult: null,
        }),
  });
  try {
    const [opened, versions, log, folders] = await Promise.all([
      bridge.versioning.open(key),
      bridge.versioning.versions(key),
      bridge.versioning.log(key),
      bridge.versioning.list(),
    ]);
    if (seq !== openSeq) return;
    const validRels = new Set(opened.items.map((item) => item.rel));
    set({
      folders,
      opened,
      versions,
      log,
      selectedRels: preserveView ? state.selectedRels.filter((r) => validRels.has(r)) : [],
    });
  } catch (err) {
    if (seq !== openSeq) return;
    set({ error: parseVersioningError(err), errorTarget: preserveView ? 'open' : 'folders' });
  } finally {
    if (seq === openSeq) set({ busy: false, busyOp: null });
  }
}

export function setTab(tab: VersioningTab) {
  set({ tab });
}

export function setStatusFilter(statusFilter: StatusFilter) {
  set({ statusFilter, visibleLimit: STATUS_PAGE_SIZE });
}

export function setKindFilter(kindFilter: string) {
  set({ kindFilter, visibleLimit: STATUS_PAGE_SIZE });
}

export function setSearch(search: string) {
  set({ search, visibleLimit: STATUS_PAGE_SIZE });
}

export function showMoreItems() {
  set({ visibleLimit: state.visibleLimit + STATUS_PAGE_SIZE });
}

export function toggleItemRel(rel: string, checked: boolean) {
  const next = new Set(state.selectedRels);
  if (checked) next.add(rel);
  else next.delete(rel);
  set({ selectedRels: [...next] });
}

export function setVisibleSelection(visibleRels: readonly string[], checked: boolean) {
  const next = new Set(state.selectedRels);
  for (const rel of visibleRels) {
    if (checked) next.add(rel);
    else next.delete(rel);
  }
  set({ selectedRels: [...next] });
}

export function clearItemSelection() {
  set({ selectedRels: [] });
}

export async function applyBulkStatus(status: VersioningMutableStatus, returned = false) {
  const opened = state.opened;
  if (state.busy || !opened || !opened.exists || state.selectedRels.length === 0) return;
  const key = opened.key;
  const rels = [...state.selectedRels];
  set({ busy: true, busyOp: 'status', error: null, errorTarget: 'open' });
  try {
    const res = await bridge.versioning.setStatus({ key, rels, status, returned });
    const log = await bridge.versioning.log(key);
    if (state.opened?.key === key) {
      const updated = res.updated ?? {};
      const items = state.opened.items.map((item) => {
        const patch = updated[item.rel];
        return patch ? { ...item, status: patch.status, at: patch.at } : item;
      });
      set({ opened: { ...state.opened, items }, selectedRels: [], log });
    }
  } catch (err) {
    set({ error: parseVersioningError(err), errorTarget: 'open' });
  } finally {
    set({ busy: false, busyOp: null });
  }
}

export function setNoteDraft(raw: string) {
  set({ noteDraft: raw.slice(0, MAX_NOTE_LEN) });
}

export async function takeSnapshot() {
  const opened = state.opened;
  if (state.busy || !opened || !opened.exists) return;
  const key = opened.key;
  const note = state.noteDraft.trim().slice(0, MAX_NOTE_LEN);
  set({ busy: true, busyOp: 'snapshot', error: null, errorTarget: 'open', snapshotNotice: null });
  try {
    const summary = await bridge.versioning.snapshot({ key, note });
    if (!summary) {
      set({ snapshotNotice: { kind: 'unchanged' } });
    } else {
      const [versions, log, folders] = await Promise.all([
        bridge.versioning.versions(key),
        bridge.versioning.log(key),
        bridge.versioning.list(),
      ]);
      if (state.opened?.key === key) {
        set({
          folders,
          versions,
          log,
          noteDraft: '',
          snapshotNotice: { kind: 'created', id: summary.id },
        });
      }
    }
  } catch (err) {
    set({ error: parseVersioningError(err), errorTarget: 'open' });
  } finally {
    set({ busy: false, busyOp: null });
  }
}

export async function toggleDiff(versionId: string) {
  const opened = state.opened;
  if (!opened || !opened.exists) return;
  if (state.diffVersionId === versionId) {
    diffSeq += 1;
    set({ diffVersionId: null, diffEntries: null, diffLoading: false, diffSelectedRels: [] });
    return;
  }
  const key = opened.key;
  const seq = ++diffSeq;
  set({
    diffVersionId: versionId,
    diffEntries: null,
    diffLoading: true,
    diffSelectedRels: [],
    error: null,
    errorTarget: 'open',
  });
  try {
    const entries = await bridge.versioning.diff({ key, id: versionId });
    if (seq !== diffSeq || state.opened?.key !== key) return;
    set({ diffEntries: entries, diffLoading: false });
  } catch (err) {
    if (seq !== diffSeq) return;
    set({
      diffVersionId: null,
      diffEntries: null,
      diffLoading: false,
      error: parseVersioningError(err),
      errorTarget: 'open',
    });
  }
}

export function toggleDiffRel(rel: string, checked: boolean) {
  const next = new Set(state.diffSelectedRels);
  if (checked) next.add(rel);
  else next.delete(rel);
  set({ diffSelectedRels: [...next] });
}

export function setAllDiffSelected(checked: boolean) {
  if (!state.diffEntries) return;
  set({ diffSelectedRels: checked ? state.diffEntries.map((d) => d.rel) : [] });
}

export async function restoreFromVersion(versionId: string, rels?: string[]) {
  const opened = state.opened;
  if (state.busy || !opened || !opened.exists) return;
  if (rels !== undefined && rels.length === 0) return;
  const key = opened.key;
  diffSeq += 1;
  set({
    busy: true,
    busyOp: 'restore',
    error: null,
    errorTarget: 'open',
    restoreResult: null,
    snapshotNotice: null,
  });
  try {
    const res = await bridge.versioning.restore({
      key,
      id: versionId,
      ...(rels !== undefined ? { rels } : {}),
    });
    const [freshOpened, versions, log, folders] = await Promise.all([
      bridge.versioning.open(key),
      bridge.versioning.versions(key),
      bridge.versioning.log(key),
      bridge.versioning.list(),
    ]);
    if (state.opened?.key === key) {
      const validRels = new Set(freshOpened.items.map((item) => item.rel));
      set({
        folders,
        opened: freshOpened,
        versions,
        log,
        selectedRels: state.selectedRels.filter((r) => validRels.has(r)),
        diffVersionId: null,
        diffEntries: null,
        diffLoading: false,
        diffSelectedRels: [],
        health: null,
        selectedTemps: [],
        selectedBroken: [],
        restoreResult: res,
      });
    }
  } catch (err) {
    set({ error: parseVersioningError(err), errorTarget: 'open' });
  } finally {
    set({ busy: false, busyOp: null });
  }
}

export async function runHealthCheck() {
  const opened = state.opened;
  if (state.busy || !opened || !opened.exists) return;
  const key = opened.key;
  set({
    busy: true,
    busyOp: 'health',
    error: null,
    errorTarget: 'open',
    repairResult: null,
    selectedTemps: [],
    selectedBroken: [],
  });
  try {
    const health = await bridge.versioning.health(key);
    if (state.opened?.key === key) {
      set({ health, selectedTemps: [], selectedBroken: [] });
    }
  } catch (err) {
    set({ error: parseVersioningError(err), errorTarget: 'open' });
  } finally {
    set({ busy: false, busyOp: null });
  }
}

export function toggleTempRel(rel: string, checked: boolean) {
  const next = new Set(state.selectedTemps);
  if (checked) next.add(rel);
  else next.delete(rel);
  set({ selectedTemps: [...next] });
}

export function setAllTempsSelected(checked: boolean) {
  if (!state.health) return;
  set({ selectedTemps: checked ? state.health.temps.map((t) => t.rel) : [] });
}

export function toggleBrokenRel(rel: string, checked: boolean) {
  const next = new Set(state.selectedBroken);
  if (checked) next.add(rel);
  else next.delete(rel);
  set({ selectedBroken: [...next] });
}

export function setAllBrokenSelected(checked: boolean) {
  if (!state.health) return;
  set({ selectedBroken: checked ? state.health.broken.map((b) => b.rel) : [] });
}

export async function runRepair() {
  const opened = state.opened;
  if (state.busy || !opened || !opened.exists) return;
  if (state.selectedTemps.length === 0 && state.selectedBroken.length === 0) return;
  const key = opened.key;
  const temps = [...state.selectedTemps];
  const broken = [...state.selectedBroken];
  set({ busy: true, busyOp: 'repair', error: null, errorTarget: 'open', repairResult: null });
  try {
    const repairResult = await bridge.versioning.repair({ key, temps, broken });
    const [health, freshOpened, log] = await Promise.all([
      bridge.versioning.health(key),
      bridge.versioning.open(key),
      bridge.versioning.log(key),
    ]);
    if (state.opened?.key === key) {
      const validRels = new Set(freshOpened.items.map((item) => item.rel));
      set({
        opened: freshOpened,
        health,
        log,
        selectedRels: state.selectedRels.filter((r) => validRels.has(r)),
        selectedTemps: [],
        selectedBroken: [],
        repairResult,
      });
    }
  } catch (err) {
    set({ error: parseVersioningError(err), errorTarget: 'open' });
  } finally {
    set({ busy: false, busyOp: null });
  }
}
