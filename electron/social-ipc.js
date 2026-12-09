// IPC for local social profile & project showcase (module `marketplace`, slots `feed`, `profile`, `my-datasets`).
// Stores everything under `<userData>/social/`; registers `veri-media://social/<uuid>.jpg` for avatars and covers.
// Full folder paths stay in main; external links are always opened from the stored profile record.
import { BrowserWindow, app, dialog, ipcMain, nativeImage, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { registerMediaHost } from './media-protocol.js';
import { LINK_KEYS, MEDIA_FILE_RE, SocialStore } from './social.js';

// nativeImage decodes only PNG and JPEG here (WebP and BMP came back empty in Electron 45, measured).
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg'];
const AVATAR_SIZE = 256;
const COVER_MAX_WIDTH = 1280;
const JPEG_QUALITY = 85;

const PUBLIC = [
  'SOCIAL_INVALID_INPUT',
  'SOCIAL_FORBIDDEN',
  'SOCIAL_NO_PROFILE',
  'SOCIAL_NOT_FOUND',
  'SOCIAL_FOLDER_UNREADABLE',
  'SOCIAL_MEDIA_FAILED',
  'SOCIAL_SAVE_FAILED',
  'SOCIAL_BAD_REQUEST',
];

/** @type {SocialStore | null} */
let store = null;
let dialogBusy = false;

/** @returns {SocialStore} */
function getStore() {
  if (!store) {
    store = new SocialStore(path.join(app.getPath('userData'), 'social'));
  }
  return store;
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
function isRecord(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** @param {unknown} v */
function requireId(v) {
  if (typeof v !== 'string' || !v.trim()) throw new Error('SOCIAL_BAD_REQUEST');
  return v;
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
      const msg = err instanceof Error ? err.message : '';
      throw new Error(PUBLIC.some((code) => msg === code || msg.startsWith(`${code}:`)) ? msg : 'SOCIAL_FAILED');
    }
  });
}

/** @param {Electron.IpcMainInvokeEvent} event @param {Electron.OpenDialogOptions} options */
async function pickPath(event, options) {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || dialogBusy) return null;
  dialogBusy = true;
  try {
    const res = await dialog.showOpenDialog(win, options);
    return res.canceled ? null : res.filePaths[0] ?? null;
  } finally {
    dialogBusy = false;
  }
}

/**
 * Processes an image file via nativeImage and saves it atomically as `<mediaDir>/<uuid>.jpg`.
 * @param {string} mediaDir
 * @param {string} sourcePath
 * @param {'avatar' | 'cover'} kind
 * @returns {Promise<string>}
 */
async function saveProcessedImage(mediaDir, sourcePath, kind) {
  let img;
  try {
    img = nativeImage.createFromPath(sourcePath);
  } catch {
    throw new Error('SOCIAL_MEDIA_FAILED');
  }
  if (img.isEmpty()) throw new Error('SOCIAL_MEDIA_FAILED');
  const { width, height } = img.getSize();
  if (width <= 0 || height <= 0) throw new Error('SOCIAL_MEDIA_FAILED');

  let out;
  if (kind === 'avatar') {
    const side = Math.min(width, height);
    const x = Math.floor((width - side) / 2);
    const y = Math.floor((height - side) / 2);
    out = img.crop({ x, y, width: side, height: side }).resize({
      width: AVATAR_SIZE,
      height: AVATAR_SIZE,
      quality: 'good',
    });
  } else {
    out = width > COVER_MAX_WIDTH ? img.resize({ width: COVER_MAX_WIDTH, quality: 'good' }) : img;
  }

  const jpg = out.toJPEG(JPEG_QUALITY);
  if (!jpg || jpg.length === 0) throw new Error('SOCIAL_MEDIA_FAILED');

  await mkdir(mediaDir, { recursive: true });
  const filename = `${randomUUID()}.jpg`;
  const dest = path.join(mediaDir, filename);
  const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmp, jpg);
    await rename(tmp, dest);
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
    throw new Error('SOCIAL_MEDIA_FAILED');
  }
  return filename;
}

export function registerSocialHandlers() {
  const s = getStore();

  registerMediaHost('social', async (url) => {
    const raw = url.pathname.replace(/^\/+/, '');
    if (!MEDIA_FILE_RE.test(raw)) return null;
    const full = path.join(s.mediaDir, raw);
    if (path.dirname(full) !== s.mediaDir) return null;
    try {
      const st = await stat(full);
      if (!st.isFile()) return null;
    } catch {
      return null;
    }
    return { file: full, mime: 'image/jpeg' };
  });

  handle('social:get-state', () => s.getState());

  handle('social:create-profile', (_e, input) => {
    if (!isRecord(input)) throw new Error('SOCIAL_BAD_REQUEST');
    return s.createProfile(/** @type {any} */ (input));
  });

  handle('social:update-profile', (_e, input) => {
    if (!isRecord(input)) throw new Error('SOCIAL_BAD_REQUEST');
    return s.updateProfile(/** @type {any} */ (input));
  });

  handle('social:switch-profile', (_e, req) => {
    const id = requireId(isRecord(req) ? req.id : req);
    return s.switchProfile(id);
  });

  handle('social:delete-profile', (_e, req) => {
    const id = requireId(isRecord(req) ? req.id : req);
    return s.deleteProfile(id);
  });

  handle('social:pick-avatar', async (event) => {
    await s.assertHasMe();
    const picked = await pickPath(event, {
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: IMAGE_EXTENSIONS }],
    });
    if (!picked) return null;
    const filename = await saveProcessedImage(s.mediaDir, picked, 'avatar');
    try {
      return await s.setAvatar(filename);
    } catch (err) {
      await rm(path.join(s.mediaDir, filename), { force: true }).catch(() => {});
      throw err;
    }
  });

  handle('social:remove-avatar', () => s.removeAvatar());

  handle('social:list-projects', (_e, req) => {
    if (req !== undefined && req !== null && !isRecord(req)) throw new Error('SOCIAL_BAD_REQUEST');
    const opts = isRecord(req) ? req : {};
    const ownerId = opts.ownerId === undefined ? undefined : requireId(opts.ownerId);
    const sort = opts.sort === undefined ? 'new' : opts.sort;
    if (sort !== 'new' && sort !== 'top') throw new Error('SOCIAL_BAD_REQUEST');
    return s.listProjects({ ownerId, sort });
  });

  handle('social:get-comments', (_e, req) => {
    const projectId = requireId(isRecord(req) ? req.projectId : req);
    return s.getComments(projectId);
  });

  handle('social:create-project', (_e, input) => {
    if (!isRecord(input)) throw new Error('SOCIAL_BAD_REQUEST');
    return s.createProject(/** @type {any} */ (input));
  });

  handle('social:update-project', (_e, req) => {
    if (!isRecord(req) || !isRecord(req.input)) throw new Error('SOCIAL_BAD_REQUEST');
    const id = requireId(req.id);
    return s.updateProject(id, /** @type {any} */ (req.input));
  });

  handle('social:delete-project', (_e, req) => {
    const id = requireId(isRecord(req) ? req.id : req);
    return s.deleteProject(id);
  });

  handle('social:pick-cover', async (event, req) => {
    const id = requireId(isRecord(req) ? req.id : req);
    await s.assertProjectOwner(id);
    const picked = await pickPath(event, {
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: IMAGE_EXTENSIONS }],
    });
    if (!picked) return null;
    const filename = await saveProcessedImage(s.mediaDir, picked, 'cover');
    try {
      return await s.setCover(id, filename);
    } catch (err) {
      await rm(path.join(s.mediaDir, filename), { force: true }).catch(() => {});
      throw err;
    }
  });

  handle('social:remove-cover', (_e, req) => {
    const id = requireId(isRecord(req) ? req.id : req);
    return s.removeCover(id);
  });

  handle('social:link-folder', async (event, req) => {
    const id = requireId(isRecord(req) ? req.id : req);
    await s.assertProjectOwner(id, { requireFolderCapable: true });
    const dir = await pickPath(event, { properties: ['openDirectory'] });
    if (!dir) return null;
    return s.linkFolder(id, dir);
  });

  handle('social:refresh-stats', (_e, req) => {
    const id = requireId(isRecord(req) ? req.id : req);
    return s.refreshStats(id);
  });

  handle('social:unlink-folder', (_e, req) => {
    const id = requireId(isRecord(req) ? req.id : req);
    return s.unlinkFolder(id);
  });

  handle('social:toggle-like', (_e, req) => {
    const id = requireId(isRecord(req) ? req.id : req);
    return s.toggleLike(id);
  });

  handle('social:add-comment', (_e, req) => {
    if (!isRecord(req) || typeof req.text !== 'string') throw new Error('SOCIAL_BAD_REQUEST');
    const id = requireId(req.id);
    return s.addComment(id, req.text);
  });

  handle('social:delete-comment', (_e, req) => {
    const commentId = requireId(isRecord(req) ? req.commentId : req);
    return s.deleteComment(commentId);
  });

  handle('social:open-link', async (_e, req) => {
    if (!isRecord(req)) throw new Error('SOCIAL_BAD_REQUEST');
    const profileId = requireId(req.profileId);
    const key = req.key;
    if (typeof key !== 'string' || !LINK_KEYS.includes(/** @type {any} */ (key))) {
      throw new Error('SOCIAL_BAD_REQUEST');
    }
    const stored = await s.getProfileLink(profileId, /** @type {'github' | 'linkedin' | 'website'} */ (key));
    let parsed;
    try {
      parsed = new URL(stored);
    } catch {
      throw new Error('SOCIAL_INVALID_INPUT:links');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('SOCIAL_INVALID_INPUT:links');
    }
    await shell.openExternal(parsed.toString());
  });
}
