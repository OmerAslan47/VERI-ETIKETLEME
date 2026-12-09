// Module-level store for the quality screen so state survives switching modules.
import {
  bridge,
  type GateId,
  type GateResult,
  type QualityCleanChoices,
  type QualityCleanResult,
  type QualityFormat,
  type QualityLimits,
  type QualityProgress,
  type QualityReport,
  type QualitySaveReportResult,
  type QualitySource,
} from '../../bridge.ts';
import type { Key } from '../../i18n/index.ts';
import { DEFAULT_LIMITS, cleanUnionCount, loadLimits, saveLimits } from './gates.ts';

export type QualityTab = 'duplicates' | 'split-leakage' | 'label-consistency' | 'class-balance' | 'threshold';

export type QualityState = {
  source: QualitySource | null;
  format: QualityFormat;
  nearThreshold: number;
  nearThresholdDraft: string;
  tab: QualityTab;
  busy: boolean;
  busyOp: 'pick' | 'analyze' | 'clean' | 'save' | null;
  progress: QualityProgress | null;
  cancelled: boolean;
  error: Key | null;
  noticeTarget: 'dataset' | 'clean';
  report: QualityReport | null;
  limits: QualityLimits;
  choices: QualityCleanChoices;
  cleanResult: QualityCleanResult | null;
  savedReport: QualitySaveReportResult | null;
};

const ERROR_CODES = ['QUALITY_INVALID', 'NO_CLASSES', 'COCO_TOO_LARGE', 'SOURCE_LOST', 'QUALITY_FAILED'] as const;

function parseErrorCode(err: unknown): string {
  const text = String(err ?? '');
  const idx = text.lastIndexOf('Error: ');
  const tail = (idx >= 0 ? text.slice(idx + 7) : text).trim();
  if (tail === 'CANCELLED') return 'CANCELLED';
  for (const code of ERROR_CODES) {
    if (tail === code || tail.startsWith(`${code}:`)) return code;
  }
  return ERROR_CODES.find((code) => text.includes(code)) ?? 'QUALITY_FAILED';
}

const errorKey = (code: string): Key =>
  `screen.quality.error.${(ERROR_CODES as readonly string[]).includes(code) ? code : 'QUALITY_FAILED'}` as Key;

const EMPTY_CHOICES: QualityCleanChoices = { exact: false, near: false, leaks: false, labelErrors: false };

let state: QualityState = {
  source: null,
  format: 'yolo',
  nearThreshold: 10,
  nearThresholdDraft: '10',
  tab: 'duplicates',
  busy: false,
  busyOp: null,
  progress: null,
  cancelled: false,
  error: null,
  noticeTarget: 'dataset',
  report: null,
  limits: loadLimits(),
  choices: { ...EMPTY_CHOICES },
  cleanResult: null,
  savedReport: null,
};

const listeners = new Set<() => void>();
const set = (patch: Partial<QualityState>) => {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
};

export const subscribeQuality = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const getQualityState = () => state;

bridge?.quality?.onProgress((progress) => {
  if (state.busy) set({ progress });
});

export function parseNearThreshold(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 0 && n <= 32 ? n : null;
}

export function setFormat(format: QualityFormat) {
  set({ format, error: null });
}

export function setNearThresholdDraft(raw: string) {
  const parsed = parseNearThreshold(raw);
  set(parsed !== null ? { nearThresholdDraft: raw, nearThreshold: parsed, error: null } : { nearThresholdDraft: raw });
}

export function setTab(tab: QualityTab) {
  set({ tab });
}

export function setLimit(id: GateId, value: number) {
  if (!Number.isFinite(value) || value < 0) return;
  const limits: QualityLimits = { ...state.limits, [id]: value };
  saveLimits(limits);
  set({ limits });
}

export function resetLimits() {
  const limits: QualityLimits = { ...DEFAULT_LIMITS };
  saveLimits(limits);
  set({ limits });
}

export function setChoice(key: keyof QualityCleanChoices, checked: boolean) {
  set({ choices: { ...state.choices, [key]: checked } });
}

export async function pickFolder() {
  if (state.busy) return;
  set({ busy: true, busyOp: 'pick', error: null, cancelled: false, noticeTarget: 'dataset', progress: null });
  try {
    const source = await bridge.quality.pick();
    if (source) {
      set({
        source,
        format: source.format,
        report: null,
        cleanResult: null,
        savedReport: null,
        choices: { ...EMPTY_CHOICES },
        error: null,
        cancelled: false,
      });
    }
  } catch (err) {
    const code = parseErrorCode(err);
    if (code === 'CANCELLED') set({ cancelled: true });
    else set({ error: errorKey(code) });
  } finally {
    set({ busy: false, busyOp: null, progress: null });
  }
}

export async function runAnalysis() {
  if (state.busy || !state.source) return;
  const nearThreshold = parseNearThreshold(state.nearThresholdDraft);
  if (nearThreshold === null) return;
  set({
    busy: true,
    busyOp: 'analyze',
    error: null,
    cancelled: false,
    noticeTarget: 'dataset',
    progress: null,
    report: null,
    cleanResult: null,
    savedReport: null,
  });
  try {
    const report = await bridge.quality.run({ format: state.format, nearThreshold });
    set({ report, choices: { ...EMPTY_CHOICES } });
  } catch (err) {
    const code = parseErrorCode(err);
    if (code === 'CANCELLED') set({ cancelled: true });
    else set({ error: errorKey(code) });
  } finally {
    set({ busy: false, busyOp: null, progress: null });
  }
}

export function cancelQuality() {
  if (!state.busy) return;
  void bridge.quality.cancel();
}

export async function runClean() {
  if (state.busy || !state.report) return;
  if (cleanUnionCount(state.report.cleanPlan, state.choices) === 0) return;
  set({
    busy: true,
    busyOp: 'clean',
    error: null,
    cancelled: false,
    noticeTarget: 'clean',
    progress: null,
    cleanResult: null,
  });
  try {
    const cleanResult = await bridge.quality.clean(state.choices);
    set({ cleanResult });
  } catch (err) {
    const code = parseErrorCode(err);
    if (code === 'CANCELLED') set({ cancelled: true });
    else if (code === 'SOURCE_LOST') set({ report: null, cleanResult: null, savedReport: null, noticeTarget: 'dataset', error: errorKey(code) });
    else set({ error: errorKey(code) });
  } finally {
    set({ busy: false, busyOp: null, progress: null });
  }
}

export async function saveQualityReport(gates: GateResult[], pass: boolean) {
  if (state.busy || !state.report) return;
  set({ busy: true, busyOp: 'save', error: null, cancelled: false, noticeTarget: 'clean', savedReport: null });
  try {
    const savedReport = await bridge.quality.saveReport({ limits: state.limits, gates, pass });
    if (savedReport) set({ savedReport });
  } catch (err) {
    const code = parseErrorCode(err);
    if (code === 'SOURCE_LOST') set({ report: null, cleanResult: null, savedReport: null, noticeTarget: 'dataset', error: errorKey(code) });
    else set({ error: errorKey(code) });
  } finally {
    set({ busy: false, busyOp: null });
  }
}

export function openCleanOutput() {
  void bridge.quality.openOutput();
}
