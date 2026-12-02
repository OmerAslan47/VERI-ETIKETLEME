// IPC for the 2D image editor. The chosen folder and its image paths stay here; the page sends only a folder id
// and an image index, and its shapes, which are checked (labelme.js checkEdit) before anything is written.
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createSchema, readSchema } from './keypoints.js';
import { checkEdit, listImages, readLabels, writeLabels } from './labelme.js';
import { readSemanticSchema } from './semantic.js';

/**
 * `bases`: per image index, the shapes as read when the page last opened it; a save's `src` points into these
 * (labelme.js writeLabels). Only the latest opens are kept: the page saves only the image it shows.
 * `dir`: the folder itself, for its keypoint and semantic schemas.
 * @type {{ id: number, dir: string, images: Awaited<ReturnType<typeof listImages>>['images'], bases: Map<number, unknown[]> } | null}
 */
let folder = null;
let nextId = 1;
const MAX_BASES = 32;

/** Shares the currently open 2D folder with semantic-ipc.js without duplicating the image list. @param {unknown} folderId */
export function getOpenFolder(folderId) {
  return folder && folderId === folder.id ? folder : null;
}

/** @param {unknown} request */
function imageAt(request) {
  const { folderId, index } = /** @type {{ folderId?: unknown, index?: unknown }} */ (request ?? {});
  // A request for a folder that is no longer open is refused, so it cannot reach another folder's image.
  if (!folder || folderId !== folder.id || !Number.isInteger(index) || Number(index) < 0 || Number(index) >= folder.images.length)
    throw new Error('IMAGE2D_BAD_REQUEST');
  return folder.images[Number(index)];
}

export function registerImage2dHandlers() {
  ipcMain.handle('image2d:pick-folder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return null;
    const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    if (picked.canceled) return null;
    const dir = picked.filePaths[0];
    const { images, truncated } = await listImages(dir);
    if (images.length === 0) throw new Error('IMAGE2D_NO_IMAGES');
    folder = { id: nextId++, dir, images, bases: new Map() };
    // Missing schemas are not errors; invalid ones are reported and the editor works on accordingly.
    const [keypoints, semantic] = await Promise.all([
      readSchema(dir).then(
        (schema) => ({ schema }),
        (/** @type {Error} */ err) => ({ schema: null, schemaError: err.message }),
      ),
      readSemanticSchema(dir).then(
        (semanticSchema) => ({ semanticSchema }),
        (/** @type {Error} */ err) => ({ semanticSchema: null, semanticSchemaError: err.message }),
      ),
    ]);
    return {
      id: folder.id,
      name: path.basename(dir) || dir,
      images: images.map(({ rel, labeled, masked, shared }) => ({ name: rel, labeled, masked, shared })),
      truncated,
      ...keypoints,
      ...semantic,
    };
  });

  // Writes the COCO-17 template keypoints.json into the open folder (never over an existing file).
  ipcMain.handle('image2d:create-keypoint-schema', async (_event, folderId) => {
    if (!folder || folderId !== folder.id) throw new Error('IMAGE2D_BAD_REQUEST');
    return createSchema(folder.dir);
  });

  // The image bytes and its labels. A label file that cannot be read does not stop the image from opening;
  // the page shows it read-only, and a save would be refused anyway (writeLabels reads the file again).
  ipcMain.handle('image2d:open', async (_event, request) => {
    const image = imageAt(request);
    const { bases } = /** @type {NonNullable<typeof folder>} */ (folder); // this folder, even if another is picked meanwhile
    const index = /** @type {{ index: number }} */ (request).index;
    const [bytes, read] = await Promise.all([
      readFile(image.file).catch(() => {
        throw new Error('IMAGE2D_UNREADABLE');
      }),
      readLabels(image.file).catch((/** @type {Error} */ err) => ({ error: err.message })),
    ]);
    if ('error' in read) {
      bases.delete(index);
      return { bytes, labels: read };
    }
    const { base, ...labels } = read;
    bases.delete(index);
    bases.set(index, base);
    if (bases.size > MAX_BASES) bases.delete(/** @type {number} */ (bases.keys().next().value));
    return { bytes, labels };
  });

  ipcMain.handle('image2d:save', async (_event, request) => {
    const image = imageAt(request);
    if (image.shared) throw new Error('LABEL_SHARED');
    const edit = checkEdit(/** @type {{ edit?: unknown }} */ (request).edit);
    // Without the shapes read at open, `src` would point into a file whose order the last save changed.
    const base = folder?.bases.get(/** @type {{ index: number }} */ (request).index);
    if (!base) throw new Error('IMAGE2D_BAD_REQUEST');
    const result = await writeLabels(image.file, edit, { version: app.getVersion(), base });
    image.labeled = result.stamp !== null;
    return result;
  });
}
