// IPC for the VLM & agent data editor (module `text-multimodal`, slot `vlm-agent`).
// Chosen folders, file paths, parsed trajectory screenshot paths, hook handles and last export directory stay here:
// the page sends only folderId, item/step index, and validated edits/options.
import { BrowserWindow, app, dialog, ipcMain, shell } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createUniqueDir } from './frames.js';
import { checkHookUrl, httpHook, stdioHook } from './prelabel.js';
import {
  EXPORT_FORMATS,
  VLM_TASKS,
  checkTrajectoryEdit,
  checkVlmEdit,
  checkVlmPrediction,
  exportImageChat,
  exportTrajectories,
  listTrajectories,
  listVlmImages,
  probeImageSize,
  readTrajectory,
  readTrajectoryReview,
  readVlmLabels,
  validateVlmInfo,
  writeTrajectoryReview,
  writeVlmLabels,
} from './vlm-agent.js';

const HOOK_TIMEOUT_MS = 180_000;
const MAX_PROMPT_LEN = 10_000;
const MAX_TRAJ_CACHE = 16;

const PUBLIC = [
  'VLM_BAD_REQUEST',
  'VLM_FOLDER_UNREADABLE',
  'VLM_NO_FILES',
  'VLM_UNREADABLE',
  'TRAJ_INVALID',
  'TRAJ_IMAGE_OUTSIDE',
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

const FATAL_HOOK = ['HOOK_UNREACHABLE', 'HOOK_START_FAILED', 'HOOK_INVALID_RESPONSE'];

/**
 * @typedef {{ id: number, dir: string, mode: 'image-chat' | 'trajectory', items: { rel: string, file: string, labeled: boolean }[], trajCache: Map<number, Awaited<ReturnType<typeof readTrajectory>> & { stepSizes: Map<number, { width: number, height: number }> }> }} OpenVlmFolder
 */

/** @type {OpenVlmFolder | null} */
let folder = null;
let nextId = 1;
/** @type {import('./prelabel.js').PrelabelHook | null} */
let hook = null;
/** @type {ReturnType<typeof validateVlmInfo> | null} */
let hookInfo = null;
let scriptPath = '';
let pythonPath = '';
let busy = false;
let lastOutput = '';

/**
 * @param {unknown} request
 * @param {'image-chat' | 'trajectory'} [wantMode]
 */
function itemAt(request, wantMode) {
  const { folderId, index } = /** @type {{ folderId?: unknown, index?: unknown }} */ (request ?? {});
  if (
    !folder ||
    folderId !== folder.id ||
    (wantMode && folder.mode !== wantMode) ||
    !Number.isInteger(index) ||
    Number(index) < 0 ||
    Number(index) >= folder.items.length
  ) {
    throw new Error('VLM_BAD_REQUEST');
  }
  return { open: folder, entry: folder.items[Number(index)], index: Number(index) };
}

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
      throw new Error(PUBLIC.some((code) => name === code || name.startsWith(`${code}:`)) ? name : 'VLM_FAILED');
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

/** @param {unknown} err */
function isFatalHookError(err) {
  const msg = err instanceof Error ? err.message : '';
  return FATAL_HOOK.some((code) => msg === code || msg.startsWith(`${code}:`));
}

/**
 * Loads or returns cached parsed trajectory for `open.items[index]`.
 * @param {OpenVlmFolder} open
 * @param {number} index
 */
async function ensureTrajectory(open, index) {
  const cached = open.trajCache.get(index);
  if (cached) return cached;
  const parsed = await readTrajectory(open.items[index].file, open.dir);
  const full = { ...parsed, stepSizes: new Map() };
  open.trajCache.set(index, full);
  if (open.trajCache.size > MAX_TRAJ_CACHE) {
    const firstKey = open.trajCache.keys().next().value;
    if (firstKey !== undefined) open.trajCache.delete(firstKey);
  }
  return full;
}

export function registerVlmAgentHandlers() {
  app.on('will-quit', closeHook);

  handle('vlm:pick-folder', async (event, request) => {
    const mode = request?.mode;
    if (mode !== 'image-chat' && mode !== 'trajectory') throw new Error('VLM_BAD_REQUEST');
    const dir = await pick(event, { properties: ['openDirectory'] });
    if (!dir) return null;
    const { items, truncated } = mode === 'image-chat' ? await listVlmImages(dir) : await listTrajectories(dir);
    if (items.length === 0) throw new Error('VLM_NO_FILES');
    folder = { id: nextId++, dir, mode, items, trajCache: new Map() };
    return {
      folderId: folder.id,
      name: path.basename(dir) || dir,
      mode,
      items: items.map(({ rel, labeled }) => ({ rel, labeled })),
      truncated,
    };
  });

  handle('vlm:open-image', async (_event, request) => {
    const { entry } = itemAt(request, 'image-chat');
    const bytes = await readFile(entry.file).catch(() => {
      throw new Error('VLM_UNREADABLE');
    });
    const size = await probeImageSize(entry.file);
    const width = size?.width ?? 0;
    const height = size?.height ?? 0;
    try {
      const read = await readVlmLabels(entry.file, size ?? undefined);
      return {
        bytes,
        width: width || read.width || 0,
        height: height || read.height || 0,
        labels: {
          caption: read.caption,
          captionReview: read.captionReview,
          regions: read.regions,
          messages: read.messages,
          kept: read.kept,
        },
        stamp: read.stamp,
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'LABEL_UNREADABLE';
      return {
        bytes,
        width,
        height,
        labels: { caption: '', captionReview: 'accepted', regions: [], messages: [], kept: 0 },
        stamp: null,
        readOnlyReason: reason,
      };
    }
  });

  handle('vlm:save-image', async (_event, request) => {
    const { entry } = itemAt(request, 'image-chat');
    const edit = checkVlmEdit(request?.edit);
    const result = await writeVlmLabels(entry.file, edit);
    entry.labeled = result.stamp !== null;
    return result;
  });

  handle('vlm:open-trajectory', async (_event, request) => {
    const { open, entry, index } = itemAt(request, 'trajectory');
    open.trajCache.delete(index); // reload from disk on explicit open/reload
    const parsed = await ensureTrajectory(open, index);
    const publicSteps = parsed.steps.map(({ stepIndex, image, thought, action }) => ({
      stepIndex,
      image,
      thought,
      action,
    }));
    try {
      const rev = await readTrajectoryReview(entry.file, parsed.steps.length);
      return {
        goal: parsed.goal,
        steps: publicSteps,
        review: rev.steps,
        stamp: rev.stamp,
        kept: rev.kept,
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'LABEL_UNREADABLE';
      const emptyReview = publicSteps.map((s) => ({
        stepIndex: s.stepIndex,
        verdict: null,
        errorType: null,
        correctedAction: null,
        note: '',
      }));
      return {
        goal: parsed.goal,
        steps: publicSteps,
        review: emptyReview,
        stamp: null,
        kept: 0,
        readOnlyReason: reason,
      };
    }
  });

  handle('vlm:open-step-image', async (_event, request) => {
    const { open, index } = itemAt(request, 'trajectory');
    const stepIndex = request?.stepIndex;
    const parsed = await ensureTrajectory(open, index);
    if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= parsed.steps.length) {
      throw new Error('VLM_BAD_REQUEST');
    }
    const step = parsed.steps[stepIndex];
    const bytes = await readFile(step.imagePath).catch(() => {
      throw new Error('VLM_UNREADABLE');
    });
    const size = await probeImageSize(step.imagePath);
    if (size) parsed.stepSizes.set(stepIndex, size);
    return { bytes, width: size?.width ?? 0, height: size?.height ?? 0 };
  });

  handle('vlm:save-trajectory', async (_event, request) => {
    const { open, entry, index } = itemAt(request, 'trajectory');
    const parsed = await ensureTrajectory(open, index);
    const edit = checkTrajectoryEdit(request?.edit, parsed.steps.length);
    const stepsWithSizes = parsed.steps.map((s, i) => {
      const sz = parsed.stepSizes.get(i);
      return sz ? { ...s, width: sz.width, height: sz.height } : s;
    });
    const result = await writeTrajectoryReview(entry.file, edit, { goal: parsed.goal, steps: stepsWithSizes });
    entry.labeled = result.stamp !== null;
    return result;
  });

  handle('vlm:pick-script', async (event, filterName) => {
    const file = await pick(event, {
      properties: ['openFile'],
      filters: [{ name: String(filterName ?? 'Python'), extensions: ['py'] }],
    });
    if (file) scriptPath = file;
    return file ? path.basename(file) : null;
  });

  handle('vlm:pick-python', async (event, filterName) => {
    const file = await pick(event, {
      properties: ['openFile'],
      filters: [{ name: String(filterName ?? 'Python'), extensions: ['exe'] }],
    });
    if (file) pythonPath = file;
    return file ? path.basename(file) : null;
  });

  handle('vlm:connect', async (_event, options) => {
    const { transport, url } = options ?? {};
    if (busy || (transport !== 'http' && transport !== 'stdio')) throw new Error('VLM_BAD_REQUEST');
    if (transport === 'stdio' && !scriptPath) throw new Error('HOOK_START_FAILED');
    busy = true;
    closeHook();
    try {
      const [command, ...args] = pythonPath
        ? [pythonPath, '-u', scriptPath, '--stdio']
        : ['py', '-3.12', '-u', scriptPath, '--stdio'];
      hook =
        transport === 'http'
          ? httpHook(checkHookUrl(url), { timeoutMs: HOOK_TIMEOUT_MS, validate: validateVlmInfo })
          : stdioHook({ command, args, cwd: path.dirname(scriptPath), timeoutMs: HOOK_TIMEOUT_MS, validate: validateVlmInfo });
      hookInfo = /** @type {ReturnType<typeof validateVlmInfo>} */ (/** @type {unknown} */ (await hook.info()));
      return hookInfo;
    } catch (err) {
      closeHook();
      throw err;
    } finally {
      busy = false;
    }
  });

  handle('vlm:disconnect', () => closeHook());

  handle('vlm:predict', async (_event, request) => {
    const { open, entry, index } = itemAt(request);
    const [current, info] = [hook, hookInfo];
    if (!current || !info) throw new Error('HOOK_UNREACHABLE');

    const prompt = request?.prompt;
    if (prompt !== undefined && (typeof prompt !== 'string' || prompt.length > MAX_PROMPT_LEN)) {
      throw new Error('VLM_BAD_REQUEST');
    }

    let task = request?.task;
    if (task !== undefined) {
      if (typeof task !== 'string' || !VLM_TASKS.includes(task) || !info.tasks.includes(/** @type {any} */ (task))) {
        throw new Error('VLM_BAD_REQUEST');
      }
    } else if (open.mode === 'trajectory') {
      task = info.tasks.includes('trajectory-judge') ? 'trajectory-judge' : info.tasks[0];
    } else {
      task = info.tasks.find((t) => t !== 'trajectory-judge') ?? info.tasks[0];
    }

    let itemId = entry.rel;
    let imagePath = entry.file;
    let width = 0;
    let height = 0;

    if (open.mode === 'image-chat') {
      const size = await probeImageSize(entry.file);
      width = size?.width ?? (Number.isInteger(request?.width) && request.width > 0 ? request.width : 1);
      height = size?.height ?? (Number.isInteger(request?.height) && request.height > 0 ? request.height : 1);
    } else {
      const stepIndex = request?.stepIndex;
      const parsed = await ensureTrajectory(open, index);
      if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= parsed.steps.length) {
        throw new Error('VLM_BAD_REQUEST');
      }
      const step = parsed.steps[stepIndex];
      itemId = `${entry.rel}#${stepIndex}`;
      imagePath = step.imagePath;
      const size = parsed.stepSizes.get(stepIndex) ?? (await probeImageSize(step.imagePath));
      width = size?.width ?? (Number.isInteger(request?.width) && request.width > 0 ? request.width : 1);
      height = size?.height ?? (Number.isInteger(request?.height) && request.height > 0 ? request.height : 1);
    }

    try {
      const reply = await current.predict(
        /** @type {any} */ ({
          schemaVersion: 1,
          kind: 'vlm',
          itemId,
          imagePath,
          width,
          height,
          ...(prompt ? { prompt } : {}),
          task,
        }),
      );
      return checkVlmPrediction(reply, info, { width, height });
    } catch (err) {
      if (isFatalHookError(err)) closeHook();
      throw err;
    }
  });

  handle('vlm:export', async (event, request) => {
    const { folderId, formats, options } = /** @type {{ folderId?: unknown, formats?: unknown, options?: any }} */ (request ?? {});
    if (!folder || folderId !== folder.id) throw new Error('VLM_BAD_REQUEST');

    const chosen =
      formats === undefined
        ? EXPORT_FORMATS
        : Array.isArray(formats) && formats.length > 0 && formats.every((f) => typeof f === 'string' && EXPORT_FORMATS.includes(f))
          ? [...new Set(formats)]
          : null;
    if (!chosen) throw new Error('VLM_BAD_REQUEST');

    const embedImages = options?.embedImages === undefined ? true : Boolean(options.embedImages);
    const parent = await pick(event, { properties: ['openDirectory', 'createDirectory'] });
    if (!parent) return null;

    const dir = await createUniqueDir(path.join(parent, 'vlm-labels'));
    const open = folder;

    if (open.mode === 'image-chat') {
      /** @type {Parameters<typeof exportImageChat>[0]} */
      const items = [];
      let unreadableSkipped = 0;
      for (const entry of open.items.filter((x) => x.labeled)) {
        try {
          const size = await probeImageSize(entry.file);
          const read = await readVlmLabels(entry.file, size ?? undefined);
          if (read.stamp === null) continue;
          const width = size?.width ?? read.width ?? 0;
          const height = size?.height ?? read.height ?? 0;
          items.push({
            rel: entry.rel,
            file: entry.file,
            width,
            height,
            caption: read.caption,
            captionReview: read.captionReview,
            regions: read.regions,
            messages: read.messages,
          });
        } catch {
          unreadableSkipped++;
        }
      }
      const res = await exportImageChat(items, dir, { formats: chosen, embedImages });
      lastOutput = dir;
      return {
        dir: path.basename(dir),
        written: res.written,
        exportedCount: res.exportedCount,
        rejectedCount: res.rejectedCount,
        skippedCount: res.skippedCount + unreadableSkipped,
        pendingCount: res.pendingCount,
        warnings: res.warnings,
      };
    }

    /** @type {Parameters<typeof exportTrajectories>[0]} */
    const trajItems = [];
    let unreadableSkipped = 0;
    for (const entry of open.items) {
      try {
        const parsed = await readTrajectory(entry.file, open.dir);
        const rev = await readTrajectoryReview(entry.file, parsed.steps.length);
        trajItems.push({
          rel: entry.rel,
          goal: parsed.goal,
          extra: parsed.extra,
          steps: parsed.steps,
          reviewSteps: rev.steps,
        });
      } catch {
        unreadableSkipped++;
      }
    }
    const res = await exportTrajectories(trajItems, dir);
    lastOutput = dir;
    return {
      dir: path.basename(dir),
      written: res.written,
      exportedCount: res.exportedCount,
      rejectedCount: res.rejectedCount,
      skippedCount: res.skippedCount + unreadableSkipped,
      pendingCount: res.pendingCount,
      warnings: res.warnings,
    };
  });

  handle('vlm:open-output', () => (lastOutput ? shell.openPath(lastOutput) : ''));
}
