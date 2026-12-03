// IPC for the 3D labeling module (`pointcloud-3d`: bbox-3d, segmentation-3d, mesh).
// Folder path, file paths, open row/face counts, and last output path stay in the main process:
// the page sends only folderId, index, and validated edits, never file paths.
import { BrowserWindow, app, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import { readMesh, readMeshLabels, checkMeshEdit, writeMeshLabels } from './mesh.js';
import { PC3D_EXPORT_FORMATS, exportPc3d } from './pc3d-export.js';
import {
  LIMITS,
  checkPc3dEdit,
  createClassesTemplate,
  listPc3dFolder,
  packCloud,
  readClasses,
  readPc3dLabels,
  writeClasses,
  writePc3dLabels,
} from './pc3d.js';
import { readPointCloud } from './pointcloud.js';

const READ_CHUNK_BYTES = 4 * 1024 * 1024;

const PUBLIC = [
  'PC3D_BAD_REQUEST',
  'PC3D_FOLDER_UNREADABLE',
  'PC3D_NO_FILES',
  'PC_INVALID',
  'PC_UNSUPPORTED',
  'PC_BIN_SIZE',
  'PC_TOO_LARGE',
  'MESH_INVALID',
  'MESH_UNSUPPORTED',
  'MESH_TOO_LARGE',
  'CLASSES_INVALID',
  'CLASSES_EXISTS',
  'CLASSES_SAVE_FAILED',
  'LABEL_INVALID',
  'LABEL_UNREADABLE',
  'LABEL_CONFLICT',
  'LABEL_SAVE_FAILED',
  'CANCELLED',
  'AbortError',
];

/** @type {Record<'cloud' | 'mesh', {
 *   id: number,
 *   dir: string,
 *   kind: 'cloud' | 'mesh',
 *   files: import('./pc3d.js').Pc3dFolderEntry[],
 * } | null>} */
const folders = { cloud: null, mesh: null };
let nextId = 1;
let busy = false;
let lastOutput = '';

/** @type {Map<string, number>} cloud file path -> authoritative row count */
const cloudRows = new Map();
/** @type {Map<string, { faceCount: number, vertexCount: number }>} mesh file path -> authoritative counts */
const meshCounts = new Map();
/** @type {Record<'open' | 'export', AbortController | null>} */
const jobs = { open: null, export: null };

/** @param {string} channel @param {(event: Electron.IpcMainInvokeEvent, request: any) => Promise<unknown> | unknown} fn */
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, request) => {
    try {
      return await fn(event, request);
    } catch (err) {
      const name = err instanceof Error ? (err.name === 'AbortError' ? 'AbortError' : err.message) : '';
      throw new Error(PUBLIC.some((code) => name === code || name.startsWith(`${code}:`)) ? name : 'PC3D_FAILED');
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

/** @param {Electron.WebContents} sender @param {'open' | 'export'} phase @param {number} done @param {number} total */
function sendProgress(sender, phase, done, total) {
  if (!sender.isDestroyed()) sender.send('pc3d:progress', { phase, done, total });
}

/** @param {unknown} request @param {'cloud' | 'mesh'} [expectedKind] */
function requireFolder(request, expectedKind) {
  const folderId = /** @type {{ folderId?: unknown } | null} */ (request)?.folderId;
  if (typeof folderId !== 'number') throw new Error('PC3D_BAD_REQUEST');
  const cur =
    folders.cloud?.id === folderId
      ? folders.cloud
      : folders.mesh?.id === folderId
        ? folders.mesh
        : null;
  if (!cur) throw new Error('PC3D_BAD_REQUEST');
  if (expectedKind && cur.kind !== expectedKind) throw new Error('PC3D_BAD_REQUEST');
  return cur;
}

/** @param {unknown} request @param {'cloud' | 'mesh'} expectedKind */
function entryAt(request, expectedKind) {
  const cur = requireFolder(request, expectedKind);
  const index = /** @type {{ index?: unknown }} */ (request).index;
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= cur.files.length) {
    throw new Error('PC3D_BAD_REQUEST');
  }
  const entry = cur.files[index];
  return { cur, entry, filePath: path.join(cur.dir, entry.name) };
}

/** @param {unknown} stamp */
function checkBaseStamp(stamp) {
  if (stamp === null) return null;
  if (typeof stamp === 'string' && stamp.length > 0 && stamp.length <= 128) return stamp;
  throw new Error('PC3D_BAD_REQUEST');
}

export function registerPc3dHandlers() {
  app.on('will-quit', () => {
    jobs.open?.abort();
    jobs.export?.abort();
  });

  handle('pc3d:pick-folder', async (event, kind) => {
    if (kind !== 'cloud' && kind !== 'mesh') throw new Error('PC3D_BAD_REQUEST');
    const dir = await pick(event, { properties: ['openDirectory'] });
    if (!dir) return null;

    const { files, truncated } = await listPc3dFolder(dir, kind);
    if (files.length === 0) throw new Error('PC3D_NO_FILES');

    /** @type {import('./pc3d.js').Pc3dClass[] | null} */
    let classes = null;
    /** @type {string | null} */
    let classesError = null;
    try {
      classes = await readClasses(dir);
    } catch (err) {
      classesError = err instanceof Error ? err.message : 'CLASSES_INVALID';
    }

    jobs.open?.abort();
    if (kind === 'cloud') cloudRows.clear();
    else meshCounts.clear();
    const folderKind = /** @type {'cloud' | 'mesh'} */ (kind);
    const openedFolder = { id: nextId++, dir, kind: folderKind, files };
    folders[folderKind] = openedFolder;

    return {
      folderId: openedFolder.id,
      folderName: path.basename(dir) || dir,
      kind,
      files: files.map(({ name, size, labeled }) => ({ name, size, labeled })),
      truncated,
      classes,
      classesError,
    };
  });

  handle('pc3d:create-classes', async (_event, request) => {
    const cur = requireFolder(request);
    return await createClassesTemplate(cur.dir);
  });

  handle('pc3d:save-classes', async (_event, request) => {
    const cur = requireFolder(request);
    return await writeClasses(cur.dir, request?.classes);
  });

  handle('pc3d:open-cloud', async (event, request) => {
    const { cur, entry, filePath } = entryAt(request, 'cloud');
    const id = cur.id;

    let binColumns = request?.binColumns;
    if (binColumns !== undefined) {
      if (binColumns !== 4 && binColumns !== 5) throw new Error('PC3D_BAD_REQUEST');
    } else {
      binColumns = /\.pcd\.bin$/i.test(entry.name) ? 5 : 4;
    }

    // Fast-fail oversized .bin before allocating typed arrays.
    if (path.extname(entry.name).toLowerCase() === '.bin') {
      const recBytes = binColumns * 4;
      if (entry.size % recBytes === 0 && entry.size / recBytes > LIMITS.MAX_EDITOR_POINTS) {
        throw new Error('PC_TOO_LARGE');
      }
    }

    jobs.open?.abort();
    const controller = new AbortController();
    jobs.open = controller;

    try {
      const cloud = await readPointCloud(filePath, {
        binColumns,
        chunkBytes: READ_CHUNK_BYTES,
        keepNonFinite: true,
        signal: controller.signal,
        onBytes: (done) => sendProgress(event.sender, 'open', done, entry.size),
      });
      if (controller.signal.aborted) throw new DOMException('aborted', 'AbortError');
      if (!folders.cloud || folders.cloud.id !== id) throw new Error('CANCELLED');
      if (cloud.count > LIMITS.MAX_EDITOR_POINTS) throw new Error('PC_TOO_LARGE');

      const packed = packCloud(cloud, cloud.count);
      cloudRows.set(filePath, cloud.count);

      /** @type {import('./pc3d.js').Pc3dCuboid[]} */
      let cuboids = [];
      /** @type {import('./pc3d.js').Pc3dInstance[]} */
      let instances = [];
      /** @type {Uint32Array | null} */
      let labels = null;
      /** @type {string | null} */
      let stamp = null;
      /** @type {string | undefined} */
      let labelError;

      try {
        const read = await readPc3dLabels(filePath, cloud.count);
        cuboids = read.cuboids;
        instances = read.instances;
        labels = read.labels;
        stamp = read.stamp;
      } catch (err) {
        labelError = err instanceof Error ? err.message : 'LABEL_INVALID';
      }

      /** @type {string[]} */
      const warnings = [...cloud.ignored];
      if (cloud.dropped.length > 0) warnings.push('fieldDropped');
      if (cloud.nonFinite > 0) warnings.push('nonFinite');

      return {
        name: entry.name,
        ...packed,
        cuboids,
        instances,
        labels,
        stamp,
        warnings,
        ...(labelError ? { labelError } : {}),
      };
    } finally {
      if (jobs.open === controller) jobs.open = null;
    }
  });

  handle('pc3d:save-cloud', async (_event, request) => {
    const { entry, filePath } = entryAt(request, 'cloud');
    const rows = cloudRows.get(filePath);
    if (rows === undefined) throw new Error('PC3D_BAD_REQUEST');
    const baseStamp = checkBaseStamp(request?.baseStamp);
    const edit = checkPc3dEdit(request?.edit, rows);
    const result = await writePc3dLabels(filePath, edit, baseStamp);
    entry.labeled = result.stamp !== null;
    return { stamp: result.stamp };
  });

  handle('pc3d:read-cuboids', async (_event, request) => {
    const { filePath } = entryAt(request, 'cloud');
    const read = await readPc3dLabels(filePath);
    return read.cuboids;
  });

  handle('pc3d:open-mesh', async (event, request) => {
    const { cur, entry, filePath } = entryAt(request, 'mesh');
    const id = cur.id;

    jobs.open?.abort();
    const controller = new AbortController();
    jobs.open = controller;

    try {
      const mesh = await readMesh(filePath, {
        chunkBytes: READ_CHUNK_BYTES,
        signal: controller.signal,
        onBytes: (done) => sendProgress(event.sender, 'open', done, entry.size),
      });
      if (controller.signal.aborted) throw new DOMException('aborted', 'AbortError');
      if (!folders.mesh || folders.mesh.id !== id) throw new Error('CANCELLED');

      meshCounts.set(filePath, { faceCount: mesh.faceCount, vertexCount: mesh.vertexCount });

      /** @type {import('./pc3d.js').Pc3dInstance[]} */
      let instances = [];
      /** @type {Uint32Array | null} */
      let labels = null;
      /** @type {string | null} */
      let stamp = null;
      /** @type {string | undefined} */
      let labelError;

      try {
        const read = await readMeshLabels(filePath, mesh.faceCount);
        instances = read.instances;
        labels = read.labels;
        stamp = read.stamp;
      } catch (err) {
        labelError = err instanceof Error ? err.message : 'LABEL_INVALID';
      }

      return {
        name: entry.name,
        ...mesh,
        instances,
        labels,
        stamp,
        ...(labelError ? { labelError } : {}),
      };
    } finally {
      if (jobs.open === controller) jobs.open = null;
    }
  });

  handle('pc3d:save-mesh', async (_event, request) => {
    const { entry, filePath } = entryAt(request, 'mesh');
    const counts = meshCounts.get(filePath);
    if (!counts) throw new Error('PC3D_BAD_REQUEST');
    const baseStamp = checkBaseStamp(request?.baseStamp);
    const edit = checkMeshEdit(request?.edit, counts.faceCount);
    const result = await writeMeshLabels(filePath, { ...edit, vertices: counts.vertexCount }, baseStamp);
    entry.labeled = result.stamp !== null;
    return { stamp: result.stamp };
  });

  handle('pc3d:export', async (event, request) => {
    const cur = requireFolder(request);
    const rawFormats = request?.formats;
    if (
      !Array.isArray(rawFormats) ||
      rawFormats.length === 0 ||
      !rawFormats.every((f) => typeof f === 'string' && /** @type {readonly string[]} */ (PC3D_EXPORT_FORMATS).includes(f))
    ) {
      throw new Error('PC3D_BAD_REQUEST');
    }
    const formats = /** @type {import('./pc3d-export.js').Pc3dExportFormat[]} */ ([...new Set(rawFormats)]);

    const parent = await pick(event, { properties: ['openDirectory', 'createDirectory'] });
    if (!parent) return null;

    const classes = (await readClasses(cur.dir)) ?? [];
    const items = cur.files.map((f) => ({
      file: path.join(cur.dir, f.name),
      kind: cur.kind,
    }));

    jobs.export?.abort();
    const controller = new AbortController();
    jobs.export = controller;

    try {
      const result = await exportPc3d(items, parent, {
        formats,
        classes,
        signal: controller.signal,
        onProgress: (done, total) => sendProgress(event.sender, 'export', done, total),
      });
      lastOutput = result.outDir;
      return {
        ...result,
        outDir: path.basename(result.outDir),
      };
    } finally {
      if (jobs.export === controller) jobs.export = null;
    }
  });

  handle('pc3d:open-output', () => (lastOutput ? shell.openPath(lastOutput) : ''));

  handle('pc3d:cancel', () => {
    jobs.open?.abort();
    jobs.export?.abort();
  });
}
