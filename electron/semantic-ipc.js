// IPC for semantic masks in the 2D image editor. Shares the open folder of image2d-ipc.js via getOpenFolder;
// the page never sends file paths and every IPC argument is validated here.
import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import { getOpenFolder } from './image2d-ipc.js';
import {
  exportSemantic,
  MAX_MASK_SIDE,
  readMask,
  readSemanticSchema,
  writeMask,
  writeSemanticSchema,
} from './semantic.js';

let lastOutput = '';

/** @param {unknown} request */
function resolveImage(request) {
  const { folderId, index } = /** @type {{ folderId?: unknown, index?: unknown }} */ (request ?? {});
  const folder = getOpenFolder(folderId);
  if (!folder || !Number.isInteger(index) || Number(index) < 0 || Number(index) >= folder.images.length) {
    throw new Error('IMAGE2D_BAD_REQUEST');
  }
  return { folder, image: folder.images[Number(index)] };
}

export function registerSemanticHandlers() {
  ipcMain.handle('semantic:read-schema', async (_event, folderId) => {
    const folder = getOpenFolder(folderId);
    if (!folder) throw new Error('IMAGE2D_BAD_REQUEST');
    return readSemanticSchema(folder.dir).then(
      (schema) => ({ schema }),
      (/** @type {Error} */ err) => ({ schema: null, error: err.message }),
    );
  });

  ipcMain.handle('semantic:save-schema', async (_event, request) => {
    const { folderId, schema } = /** @type {{ folderId?: unknown, schema?: unknown }} */ (request ?? {});
    const folder = getOpenFolder(folderId);
    if (!folder) throw new Error('IMAGE2D_BAD_REQUEST');
    // Refuse to overwrite an existing invalid semantic.json on disk.
    await readSemanticSchema(folder.dir);
    return writeSemanticSchema(folder.dir, schema);
  });

  ipcMain.handle('semantic:open', async (_event, request) => {
    const { image } = resolveImage(request);
    const { width, height } = /** @type {{ width?: unknown, height?: unknown }} */ (request ?? {});
    if (
      typeof width !== 'number' || !Number.isInteger(width) || width < 1 || width > MAX_MASK_SIDE ||
      typeof height !== 'number' || !Number.isInteger(height) || height < 1 || height > MAX_MASK_SIDE
    ) {
      throw new Error('IMAGE2D_BAD_REQUEST');
    }
    return readMask(image.file, width, height).then(
      ({ labels, stamp }) => ({ labels, stamp }),
      (/** @type {Error} */ err) => ({ error: err.message }),
    );
  });

  ipcMain.handle('semantic:save', async (_event, request) => {
    const { folder, image } = resolveImage(request);
    const schema = await readSemanticSchema(folder.dir);
    const result = await writeMask(
      image.file,
      /** @type {{ edit?: unknown }} */ (request ?? {}).edit,
      schema?.classes ?? [],
    );
    image.masked = result.stamp !== null;
    return result;
  });

  ipcMain.handle('semantic:export', async (event, folderId) => {
    const folder = getOpenFolder(folderId);
    if (!folder) throw new Error('IMAGE2D_BAD_REQUEST');
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return null;
    // Validate schema before opening the folder dialog so a broken semantic.json reports right away.
    await readSemanticSchema(folder.dir);
    const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    if (picked.canceled) return null;
    const parentDir = picked.filePaths[0];
    try {
      const result = await exportSemantic(folder.dir, folder.images, parentDir);
      lastOutput = result.outDir;
      return {
        dir: path.basename(result.outDir),
        masks: result.masks,
        annotations: result.annotations,
        yoloFiles: result.yoloFiles,
        skipped: result.skipped,
        warnings: result.warnings,
      };
    } catch (err) {
      if (err instanceof Error && err.message === 'SEMANTIC_SCHEMA_INVALID') throw err;
      throw new Error('SEMANTIC_EXPORT_FAILED');
    }
  });

  ipcMain.handle('semantic:open-output', () => (lastOutput ? shell.openPath(lastOutput) : ''));
}
