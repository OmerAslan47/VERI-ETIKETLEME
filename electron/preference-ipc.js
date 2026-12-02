// IPC for the preference / RLHF data editor (module `text-multimodal`, slot `preference`).
// The dataset path, sidecar path, rubric path, hook process and output directory stay in the main process:
// the page only sends sessionId + item index + validated edits, never file paths.
import { BrowserWindow, app, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import { createUniqueDir } from './frames.js';
import {
  DEFAULT_ASPECTS,
  EXPORT_FORMATS,
  buildHookPredictRequest,
  checkPrefPrediction,
  checkPreferenceEdit,
  defaultRubricPath,
  deterministicOrder,
  exportPreferenceDataset,
  indexDataset,
  isLabelNonEmpty,
  readIndexedRecord,
  readRubricFile,
  readSidecar,
  validatePrefInfo,
  writeSidecarItem,
} from './preference.js';
import { checkHookUrl, httpHook, stdioHook } from './prelabel.js';

const HOOK_TIMEOUT_MS = 10 * 60_000;
const PUBLIC = [
  'PREF_BAD_REQUEST',
  'PREF_UNREADABLE',
  'PREF_INVALID',
  'PREF_NO_RECORDS',
  'RUBRIC_TOO_LARGE',
  'RUBRIC_UNREADABLE',
  'LABEL_INVALID',
  'LABEL_UNREADABLE',
  'LABEL_CONFLICT',
  'LABEL_SAVE_FAILED',
  'HOOK_UNREACHABLE',
  'HOOK_INVALID_RESPONSE',
  'HOOK_ERROR',
  'HOOK_START_FAILED',
  'HOOK_URL_INVALID',
];

const FATAL_HOOK_CODES = ['HOOK_UNREACHABLE', 'HOOK_START_FAILED', 'HOOK_INVALID_RESPONSE'];

/**
 * @typedef {{
 *   id: number,
 *   filePath: string,
 *   indexed: Awaited<ReturnType<typeof indexDataset>>,
 *   sidecar: Awaited<ReturnType<typeof readSidecar>>,
 *   readOnly: boolean,
 *   readOnlyError: string | null,
 *   rubricName: string | null,
 *   rubricText: string | null,
 *   rubricAspects: string[] | null,
 * }} PrefSession
 */

/** @type {PrefSession | null} */
let session = null;
let nextSessionId = 1;
/** @type {import('./prelabel.js').PrelabelHook | null} */
let hook = null;
/** @type {ReturnType<typeof validatePrefInfo> | null} */
let hookInfo = null;
let scriptPath = '';
let pythonPath = '';
let busy = false;
let lastOutput = '';

/**
 * @param {string} channel
 * @param {(event: Electron.IpcMainInvokeEvent, request: any) => Promise<unknown> | unknown} fn
 */
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, request) => {
    try {
      return await fn(event, request);
    } catch (err) {
      const name = err instanceof Error ? err.message : '';
      throw new Error(PUBLIC.some((code) => name === code || name.startsWith(`${code}:`)) ? name : 'PREF_FAILED');
    }
  });
}

/** @param {Electron.IpcMainInvokeEvent} event @param {Electron.OpenDialogOptions} options */
async function pick(event, options) {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || busy) return null;
  busy = true;
  try {
    const picked = await dialog.showOpenDialog(win, options);
    return picked.canceled ? null : picked.filePaths[0];
  } finally {
    busy = false;
  }
}

function closeHook() {
  const prev = hook;
  hook = null;
  hookInfo = null;
  try {
    prev?.close();
  } catch {}
}

/** @param {unknown} request @returns {PrefSession} */
function requireSession(request) {
  const sid = /** @type {{ sessionId?: unknown }} */ (request ?? {}).sessionId;
  if (!session || sid !== session.id) throw new Error('PREF_BAD_REQUEST');
  return session;
}

/** @param {PrefSession} s */
function summarizeItems(s) {
  let labeledCount = 0;
  const items = s.indexed.entries.map((e) => {
    const lbl = s.sidecar.items[e.itemId];
    const labeled = Boolean(lbl && isLabelNonEmpty(lbl));
    const pending = Boolean(lbl && lbl.review === 'pending');
    if (labeled && !pending) labeledCount++;
    return {
      itemId: e.itemId,
      preview: e.preview,
      labeled,
      pending,
      candidateCount: e.candidateCount,
    };
  });
  return { items, labeledCount };
}

/** @param {PrefSession} s @param {string} itemId @param {string[]} candIds */
function resolveDisplayOrder(s, itemId, candIds) {
  const existing = s.sidecar.items[itemId]?.displayOrder;
  if (
    Array.isArray(existing) &&
    existing.length === candIds.length &&
    candIds.every((id) => existing.includes(id))
  ) {
    return existing;
  }
  return deterministicOrder(candIds, s.sidecar.shuffleSeed, itemId);
}

export function registerPreferenceHandlers() {
  app.on('will-quit', closeHook);

  handle('pref:pick-dataset', async (event, options) => {
    const filterName = typeof options?.filterName === 'string' && options.filterName.trim() ? options.filterName : 'JSONL / JSON';
    const filePath = await pick(event, {
      properties: ['openFile'],
      filters: [{ name: filterName, extensions: ['jsonl', 'json'] }],
    });
    if (!filePath) return null;

    const indexed = await indexDataset(filePath);

    let readOnly = false;
    /** @type {string | null} */
    let readOnlyError = null;
    /** @type {Awaited<ReturnType<typeof readSidecar>>} */
    let sidecar;
    try {
      sidecar = await readSidecar(filePath);
    } catch (err) {
      const code = err instanceof Error ? err.message : 'LABEL_UNREADABLE';
      readOnly = true;
      readOnlyError = code === 'LABEL_INVALID' ? 'LABEL_INVALID' : 'LABEL_UNREADABLE';
      sidecar = {
        stamp: null,
        shuffleSeed: '00000000',
        annotatorId: 'local-default',
        rubricFile: null,
        aspects: [...DEFAULT_ASPECTS],
        scale: { min: 0, max: 4 },
        items: {},
        keptItems: 0,
      };
    }

    /** @type {string | null} */
    let rubricName = null;
    /** @type {string | null} */
    let rubricText = null;
    /** @type {string[] | null} */
    let rubricAspects = null;
    /** @type {string | null} */
    let rubricError = null;
    try {
      const rub = await readRubricFile(defaultRubricPath(filePath));
      if (rub) {
        rubricName = rub.name;
        rubricText = rub.text;
        rubricAspects = rub.aspects;
      }
    } catch (err) {
      rubricError = err instanceof Error ? err.message : 'RUBRIC_UNREADABLE';
    }

    session = {
      id: nextSessionId++,
      filePath,
      indexed,
      sidecar,
      readOnly,
      readOnlyError,
      rubricName,
      rubricText,
      rubricAspects,
    };

    const { items, labeledCount } = summarizeItems(session);
    const activeAspects = rubricAspects ?? sidecar.aspects ?? [...DEFAULT_ASPECTS];

    return {
      sessionId: session.id,
      fileName: path.basename(filePath),
      count: indexed.entries.length,
      formatDetected: indexed.formatDetected,
      labeledCount,
      items,
      aspects: activeAspects,
      hasRubric: rubricText !== null,
      rubricName,
      rubricText,
      stamp: sidecar.stamp,
      readOnly,
      readOnlyError,
      keptItems: sidecar.keptItems,
      warnings: {
        badLines: indexed.badLines,
        truncated: indexed.truncated,
        rubricError,
      },
    };
  });

  handle('pref:pick-rubric', async (event, request) => {
    const s = requireSession(request);
    const filterName = typeof request?.filterName === 'string' && request.filterName.trim() ? request.filterName : 'Markdown / Text';
    const filePath = await pick(event, {
      properties: ['openFile'],
      filters: [{ name: filterName, extensions: ['md', 'txt'] }],
    });
    if (!filePath) return null;
    const rub = await readRubricFile(filePath);
    if (!rub) throw new Error('RUBRIC_UNREADABLE');
    s.rubricName = rub.name;
    s.rubricText = rub.text;
    s.rubricAspects = rub.aspects;
    return {
      name: rub.name,
      text: rub.text,
      aspects: rub.aspects ?? [...DEFAULT_ASPECTS],
    };
  });

  handle('pref:open-item', async (_event, request) => {
    const s = requireSession(request);
    const index = request?.index;
    if (!Number.isInteger(index) || index < 0 || index >= s.indexed.entries.length) {
      throw new Error('PREF_BAD_REQUEST');
    }
    const rec = await readIndexedRecord(s.indexed, index);
    const canonicalIds = rec.candidates.map((c) => c.id);
    const displayOrder = resolveDisplayOrder(s, rec.itemId, canonicalIds);
    const byId = new Map(rec.candidates.map((c) => [c.id, c]));
    const orderedCandidates = displayOrder
      .map((id) => byId.get(id))
      .filter((c) => c !== undefined)
      .map((c) => ({ id: c.id, text: c.text, model: c.model }));
    const label = s.sidecar.items[rec.itemId] ?? null;

    return {
      index,
      itemId: rec.itemId,
      prompt: rec.prompt,
      candidates: orderedCandidates,
      canonicalIds,
      displayOrder,
      label,
      stamp: s.sidecar.stamp,
    };
  });

  handle('pref:save', async (_event, request) => {
    const s = requireSession(request);
    if (s.readOnly) throw new Error(s.readOnlyError ?? 'LABEL_INVALID');
    const { index, itemId, stamp, patch } = request ?? {};
    if (!Number.isInteger(index) || index < 0 || index >= s.indexed.entries.length) {
      throw new Error('PREF_BAD_REQUEST');
    }
    const entry = s.indexed.entries[index];
    if (typeof itemId !== 'string' || itemId !== entry.itemId) {
      throw new Error('PREF_BAD_REQUEST');
    }
    if (!(stamp === null || typeof stamp === 'string')) {
      throw new Error('PREF_BAD_REQUEST');
    }
    const rec = await readIndexedRecord(s.indexed, index);
    const validIds = rec.candidates.map((c) => c.id);
    const checked = patch === null ? null : checkPreferenceEdit(patch, validIds);

    const activeAspects = s.rubricAspects ?? s.sidecar.aspects;
    const res = await writeSidecarItem(s.filePath, {
      stamp,
      itemId,
      patch: checked,
      shuffleSeed: s.sidecar.shuffleSeed,
      rubricFile: s.rubricName,
      aspects: activeAspects,
      annotatorId: s.sidecar.annotatorId,
    });

    s.sidecar.stamp = res.stamp;
    if (checked === null) delete s.sidecar.items[itemId];
    else s.sidecar.items[itemId] = checked;

    return {
      stamp: res.stamp,
      labeled: checked !== null,
      pending: checked?.review === 'pending',
    };
  });

  handle('pref:reload', async (_event, request) => {
    const s = requireSession(request);
    try {
      const fresh = await readSidecar(s.filePath);
      s.sidecar = fresh;
      s.readOnly = false;
      s.readOnlyError = null;
    } catch (err) {
      const code = err instanceof Error ? err.message : 'LABEL_UNREADABLE';
      s.readOnly = true;
      s.readOnlyError = code === 'LABEL_INVALID' ? 'LABEL_INVALID' : 'LABEL_UNREADABLE';
    }
    const { items, labeledCount } = summarizeItems(s);
    const activeAspects = s.rubricAspects ?? s.sidecar.aspects ?? [...DEFAULT_ASPECTS];
    return {
      stamp: s.sidecar.stamp,
      labeledCount,
      items: items.map(({ itemId, labeled, pending }) => ({ itemId, labeled, pending })),
      aspects: activeAspects,
      readOnly: s.readOnly,
      readOnlyError: s.readOnlyError,
      keptItems: s.sidecar.keptItems,
    };
  });

  handle('pref:export', async (event, request) => {
    const s = requireSession(request);
    const formats = request?.formats;
    if (formats !== undefined && (!Array.isArray(formats) || !formats.every((f) => typeof f === 'string' && EXPORT_FORMATS.includes(f)))) {
      throw new Error('PREF_BAD_REQUEST');
    }
    const parent = await pick(event, { properties: ['openDirectory', 'createDirectory'] });
    if (!parent) return null;

    // Re-read from disk if writable so export reflects persisted labels.
    let sc = s.sidecar;
    if (!s.readOnly) {
      sc = await readSidecar(s.filePath);
    }
    const stem = path.parse(s.filePath).name || 'dataset';
    const dir = await createUniqueDir(path.join(parent, `${stem}_preference`));
    const result = await exportPreferenceDataset(s.indexed, sc, dir, { formats });
    lastOutput = dir;
    return { dir: path.basename(dir), ...result };
  });

  handle('pref:open-output', () => (lastOutput ? shell.openPath(lastOutput) : ''));

  handle('pref:open-external', async (_event, request) => {
    const urlStr = request?.url;
    if (typeof urlStr !== 'string' || urlStr.length > 4096) throw new Error('PREF_BAD_REQUEST');
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      throw new Error('PREF_BAD_REQUEST');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('PREF_BAD_REQUEST');
    }
    await shell.openExternal(parsed.toString());
    return true;
  });

  handle('pref:hook-pick-script', async (event, filterName) => {
    const file = await pick(event, {
      properties: ['openFile'],
      filters: [{ name: String(filterName ?? 'Python'), extensions: ['py'] }],
    });
    if (file) scriptPath = file;
    return file ? path.basename(file) : null;
  });

  handle('pref:hook-pick-python', async (event, filterName) => {
    const file = await pick(event, {
      properties: ['openFile'],
      filters: [{ name: String(filterName ?? 'Python'), extensions: ['exe'] }],
    });
    if (file) pythonPath = file;
    return file ? path.basename(file) : null;
  });

  handle('pref:hook-connect', async (_event, options) => {
    const { transport, url } = options ?? {};
    if (busy || (transport !== 'http' && transport !== 'stdio')) throw new Error('PREF_BAD_REQUEST');
    if (transport === 'stdio' && !scriptPath) throw new Error('HOOK_START_FAILED');
    busy = true;
    closeHook();
    try {
      const [command, ...args] = pythonPath ? [pythonPath, '-u', scriptPath, '--stdio'] : ['py', '-3.12', '-u', scriptPath, '--stdio'];
      hook =
        transport === 'http'
          ? httpHook(checkHookUrl(url), { timeoutMs: HOOK_TIMEOUT_MS, validate: validatePrefInfo })
          : stdioHook({ command, args, cwd: path.dirname(scriptPath), timeoutMs: HOOK_TIMEOUT_MS, validate: validatePrefInfo });
      hookInfo = /** @type {ReturnType<typeof validatePrefInfo>} */ (/** @type {unknown} */ (await hook.info()));
      return hookInfo;
    } catch (err) {
      closeHook();
      throw err;
    } finally {
      busy = false;
    }
  });

  handle('pref:hook-disconnect', () => closeHook());

  handle('pref:hook-predict', async (_event, request) => {
    const s = requireSession(request);
    const index = request?.index;
    if (!Number.isInteger(index) || index < 0 || index >= s.indexed.entries.length) {
      throw new Error('PREF_BAD_REQUEST');
    }
    const [current, info] = [hook, hookInfo];
    if (!current || !info) throw new Error('HOOK_UNREACHABLE');
    const rec = await readIndexedRecord(s.indexed, index);
    const canonicalIds = rec.candidates.map((c) => c.id);
    const displayOrder = resolveDisplayOrder(s, rec.itemId, canonicalIds);
    const activeAspects = s.rubricAspects ?? s.sidecar.aspects ?? [...DEFAULT_ASPECTS];
    const req = buildHookPredictRequest({
      itemId: rec.itemId,
      prompt: rec.prompt,
      candidates: rec.candidates,
      displayOrder,
      aspects: activeAspects,
      rubricText: s.rubricText,
      tasks: info.tasks,
    });
    try {
      const reply = await current.predict(/** @type {any} */ (req));
      return checkPrefPrediction(reply, info, canonicalIds, activeAspects);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (FATAL_HOOK_CODES.some((code) => msg === code || msg.startsWith(`${code}:`))) {
        closeHook();
      }
      throw err;
    }
  });
}
