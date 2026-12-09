// Local social profile & project showcase store for module `marketplace` (Electron-free; tests: social.test.js).
// Stores profiles, projects, likes and comments in `<dir>/social.json` and images in `<dir>/media/<uuid>.jpg`.
// Enforces validation limits, ownership rules, serialized atomic writes, corrupt-file recovery, and linked-folder stats.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { listAudio } from './audio-labels.js';
import { listImages } from './labelme.js';
import { listPc3dFolder } from './pc3d.js';
import { listTextDocs } from './text-labels.js';
import { listVideos } from './video.js';

export const SOCIAL_FORMAT = 'veri-etiketleme-social';
export const SOCIAL_VERSION = 1;
export const MAX_STORE_BYTES = 20 * 1024 * 1024;
export const MODALITIES = /** @type {const} */ ([
  'image-2d',
  'audio',
  'video',
  'pointcloud-3d',
  'text-multimodal',
  'other',
]);
export const LINK_KEYS = /** @type {const} */ (['github', 'linkedin', 'website']);
export const MEDIA_FILE_RE = /^[0-9a-f-]{36}\.jpg$/;

export const LIMITS = {
  HANDLE_MIN: 3,
  HANDLE_MAX: 30,
  NAME_MIN: 1,
  NAME_MAX: 60,
  HEADLINE_MAX: 120,
  BIO_MAX: 1000,
  SKILLS_MAX: 30,
  SKILL_MIN: 1,
  SKILL_MAX: 40,
  LINK_MAX: 300,
  TITLE_MIN: 1,
  TITLE_MAX: 100,
  DESCRIPTION_MAX: 5000,
  TAGS_MAX: 20,
  TAG_MIN: 1,
  TAG_MAX: 30,
  COMMENT_MIN: 1,
  COMMENT_MAX: 2000,
  PROFILES_MAX: 50,
  PROJECTS_MAX: 2000,
};

const HANDLE_RE = /^[a-z0-9_-]{3,30}$/;
const MODALITY_SET = new Set(/** @type {readonly string[]} */ (MODALITIES));

/** @typedef {(typeof MODALITIES)[number]} Modality */
/** @typedef {(typeof LINK_KEYS)[number]} LinkKey */
/** @typedef {{ github?: string, linkedin?: string, website?: string }} ProfileLinks */
/** @typedef {{
 *   id: string,
 *   handle: string,
 *   name: string,
 *   headline: string,
 *   bio: string,
 *   skills: string[],
 *   links: ProfileLinks,
 *   avatar: string | null,
 *   createdAt: string,
 *   updatedAt?: string,
 * }} ProfileRecord */
/** @typedef {{ total: number, labeled: number, truncated: boolean, scannedAt: string }} FolderStats */
/** @typedef {{ path: string, name: string, stats: FolderStats }} LinkedFolder */
/** @typedef {{
 *   id: string,
 *   ownerId: string,
 *   title: string,
 *   description: string,
 *   modality: Modality,
 *   tags: string[],
 *   cover: string | null,
 *   folder: LinkedFolder | null,
 *   createdAt: string,
 *   updatedAt: string,
 * }} ProjectRecord */
/** @typedef {{ projectId: string, profileId: string, createdAt: string }} LikeRecord */
/** @typedef {{ id: string, projectId: string, profileId: string, text: string, createdAt: string }} CommentRecord */
/** @typedef {{
 *   format: typeof SOCIAL_FORMAT,
 *   version: typeof SOCIAL_VERSION,
 *   me: string | null,
 *   profiles: ProfileRecord[],
 *   projects: ProjectRecord[],
 *   likes: LikeRecord[],
 *   comments: CommentRecord[],
 * }} StoreData */
/** @typedef {{ id: string, handle: string, name: string, avatarUrl: string | null }} ProfileSummary */
/** @typedef {{
 *   id: string,
 *   handle: string,
 *   name: string,
 *   headline: string,
 *   bio: string,
 *   skills: string[],
 *   links: ProfileLinks,
 *   avatarUrl: string | null,
 *   createdAt: string,
 *   projectCount: number,
 *   likesReceived: number,
 *   commentsReceived: number,
 *   modalities: { modality: Modality, count: number }[],
 * }} ProfileView */
/** @typedef {{
 *   id: string,
 *   projectId: string,
 *   profileId: string,
 *   author: ProfileSummary,
 *   text: string,
 *   createdAt: string,
 *   canDelete: boolean,
 * }} CommentView */
/** @typedef {{
 *   id: string,
 *   ownerId: string,
 *   owner: ProfileSummary,
 *   title: string,
 *   description: string,
 *   modality: Modality,
 *   tags: string[],
 *   coverUrl: string | null,
 *   folder: { name: string, stats: FolderStats } | null,
 *   createdAt: string,
 *   updatedAt: string,
 *   likeCount: number,
 *   likedByMe: boolean,
 *   commentCount: number,
 *   latestComments: CommentView[],
 * }} ProjectView */
/** @typedef {{ me: string | null, profiles: ProfileView[], recovered: boolean }} SocialState */

/** @param {unknown} v @returns {v is Record<string, unknown>} */
function isRecord(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** @returns {StoreData} */
function emptyData() {
  return {
    format: SOCIAL_FORMAT,
    version: SOCIAL_VERSION,
    me: null,
    profiles: [],
    projects: [],
    likes: [],
    comments: [],
  };
}

/** @param {string} detail */
function invalid(detail) {
  return new Error(`SOCIAL_INVALID_INPUT:${detail}`);
}

/**
 * Validates and normalizes a handle (`[a-z0-9_-]`, 3–30 chars, case-insensitively unique).
 * Uppercase letters in input are normalized to lowercase so handles always satisfy `[a-z0-9_-]`
 * and collide case-insensitively with existing handles.
 * @param {unknown} raw
 */
export function checkHandle(raw) {
  if (typeof raw !== 'string') throw invalid('handle');
  const trimmed = raw.trim().toLowerCase();
  if (!HANDLE_RE.test(trimmed)) throw invalid('handle');
  return trimmed;
}

/**
 * @param {unknown} raw
 * @param {number} min
 * @param {number} max
 * @param {string} field
 */
function checkString(raw, min, max, field) {
  if (raw === undefined || raw === null) {
    if (min === 0) return '';
    throw invalid(field);
  }
  if (typeof raw !== 'string') throw invalid(field);
  const trimmed = raw.trim();
  if (trimmed.length < min || trimmed.length > max) throw invalid(field);
  return trimmed;
}

/**
 * @param {unknown} raw
 * @param {number} maxItems
 * @param {number} minLen
 * @param {number} maxLen
 * @param {string} field
 * @returns {string[]}
 */
function checkTokenList(raw, maxItems, minLen, maxLen, field) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw invalid(field);
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string') throw invalid(field);
    const trimmed = item.trim();
    if (trimmed.length < minLen || trimmed.length > maxLen) throw invalid(field);
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
      if (out.length > maxItems) throw invalid(field);
    }
  }
  return out;
}

/**
 * @param {unknown} raw
 * @returns {ProfileLinks}
 */
export function checkLinks(raw) {
  if (raw === undefined || raw === null) return {};
  if (!isRecord(raw)) throw invalid('links');
  /** @type {ProfileLinks} */
  const out = {};
  for (const key of Object.keys(raw)) {
    if (!LINK_KEYS.includes(/** @type {LinkKey} */ (key))) throw invalid('links');
    const val = raw[key];
    if (val === undefined || val === null || val === '') continue;
    if (typeof val !== 'string') throw invalid('links');
    const trimmed = val.trim();
    if (!trimmed) continue;
    if (trimmed.length > LIMITS.LINK_MAX) throw invalid('links');
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw invalid('links');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw invalid('links');
    out[/** @type {LinkKey} */ (key)] = trimmed;
  }
  return out;
}

/**
 * @param {unknown} raw
 * @returns {Modality}
 */
export function checkModality(raw) {
  if (typeof raw !== 'string') throw invalid('modality');
  const trimmed = raw.trim();
  if (!MODALITY_SET.has(trimmed)) throw invalid('modality');
  return /** @type {Modality} */ (trimmed);
}

/**
 * Validates profile input fields.
 * @param {unknown} input
 */
function validateProfileInput(input) {
  if (!isRecord(input)) throw invalid('profile');
  return {
    handle: checkHandle(input.handle),
    name: checkString(input.name, LIMITS.NAME_MIN, LIMITS.NAME_MAX, 'name'),
    headline: checkString(input.headline, 0, LIMITS.HEADLINE_MAX, 'headline'),
    bio: checkString(input.bio, 0, LIMITS.BIO_MAX, 'bio'),
    skills: checkTokenList(input.skills, LIMITS.SKILLS_MAX, LIMITS.SKILL_MIN, LIMITS.SKILL_MAX, 'skills'),
    links: checkLinks(input.links),
  };
}

/**
 * Validates project input fields.
 * @param {unknown} input
 */
function validateProjectInput(input) {
  if (!isRecord(input)) throw invalid('project');
  return {
    title: checkString(input.title, LIMITS.TITLE_MIN, LIMITS.TITLE_MAX, 'title'),
    description: checkString(input.description, 0, LIMITS.DESCRIPTION_MAX, 'description'),
    modality: checkModality(input.modality),
    tags: checkTokenList(input.tags, LIMITS.TAGS_MAX, LIMITS.TAG_MIN, LIMITS.TAG_MAX, 'tags'),
  };
}

/**
 * Scans a local dataset folder using the app's existing listers and returns summary stats.
 * @param {string} dir
 * @param {Modality} modality
 * @returns {Promise<FolderStats>}
 */
export async function scanFolderStats(dir, modality) {
  checkModality(modality);
  if (modality === 'other') throw invalid('modality');
  const scannedAt = new Date().toISOString();
  try {
    if (modality === 'image-2d') {
      const { images, truncated } = await listImages(dir);
      let labeled = 0;
      for (const img of images) if (img.labeled || img.masked) labeled++;
      return { total: images.length, labeled, truncated, scannedAt };
    }
    if (modality === 'audio') {
      const { files, truncated } = await listAudio(dir);
      let labeled = 0;
      for (const f of files) if (f.labeled) labeled++;
      return { total: files.length, labeled, truncated, scannedAt };
    }
    if (modality === 'video') {
      const { files, truncated } = await listVideos(dir);
      let labeled = 0;
      for (const f of files) if (f.labeled) labeled++;
      return { total: files.length, labeled, truncated, scannedAt };
    }
    if (modality === 'text-multimodal') {
      const { files, truncated } = await listTextDocs(dir);
      let labeled = 0;
      for (const f of files) if (f.labeled) labeled++;
      return { total: files.length, labeled, truncated, scannedAt };
    }
    // pointcloud-3d: combine cloud and mesh listings, deduplicating shared extensions like .ply
    const [clouds, meshes] = await Promise.all([listPc3dFolder(dir, 'cloud'), listPc3dFolder(dir, 'mesh')]);
    /** @type {Map<string, boolean>} */
    const seen = new Map();
    for (const f of clouds.files) {
      const k = f.name.toLowerCase();
      seen.set(k, Boolean(seen.get(k)) || f.labeled);
    }
    for (const f of meshes.files) {
      const k = f.name.toLowerCase();
      seen.set(k, Boolean(seen.get(k)) || f.labeled);
    }
    let labeled = 0;
    for (const isLab of seen.values()) if (isLab) labeled++;
    return {
      total: seen.size,
      labeled,
      truncated: clouds.truncated || meshes.truncated,
      scannedAt,
    };
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('SOCIAL_')) throw err;
    throw new Error('SOCIAL_FOLDER_UNREADABLE');
  }
}

/**
 * Builds a cache-busted `veri-media://social/<filename>?v=<ts>` URL.
 * @param {string | null} filename
 * @param {string} [version]
 */
export function buildMediaUrl(filename, version) {
  if (!filename || !MEDIA_FILE_RE.test(filename)) return null;
  const ts = version ? Date.parse(version) : Number.NaN;
  const v = Number.isFinite(ts) ? String(ts) : encodeURIComponent(version ?? '1');
  return `veri-media://social/${filename}?v=${v}`;
}

/**
 * Validates parsed store data read from disk; returns null if corrupt/incompatible.
 * @param {unknown} raw
 * @returns {StoreData | null}
 */
function parseStoreData(raw) {
  if (!isRecord(raw)) return null;
  if (raw.format !== SOCIAL_FORMAT || raw.version !== SOCIAL_VERSION) return null;
  if (raw.me !== null && typeof raw.me !== 'string') return null;
  if (
    !Array.isArray(raw.profiles) ||
    !Array.isArray(raw.projects) ||
    !Array.isArray(raw.likes) ||
    !Array.isArray(raw.comments)
  ) {
    return null;
  }

  /** @type {ProfileRecord[]} */
  const profiles = [];
  const profileIds = new Set();
  for (const p of raw.profiles) {
    if (
      !isRecord(p) ||
      typeof p.id !== 'string' ||
      !p.id ||
      typeof p.handle !== 'string' ||
      typeof p.name !== 'string' ||
      typeof p.headline !== 'string' ||
      typeof p.bio !== 'string' ||
      !Array.isArray(p.skills) ||
      !isRecord(p.links) ||
      (p.avatar !== null && typeof p.avatar !== 'string') ||
      typeof p.createdAt !== 'string'
    ) {
      return null;
    }
    const skills = p.skills.filter((s) => typeof s === 'string');
    if (skills.length !== p.skills.length) return null;
    /** @type {ProfileLinks} */
    let links;
    try {
      links = checkLinks(p.links);
    } catch {
      return null;
    }
    profileIds.add(p.id);
    profiles.push({
      id: p.id,
      handle: p.handle,
      name: p.name,
      headline: p.headline,
      bio: p.bio,
      skills,
      links,
      avatar: p.avatar && MEDIA_FILE_RE.test(p.avatar) ? p.avatar : null,
      createdAt: p.createdAt,
      ...(typeof p.updatedAt === 'string' ? { updatedAt: p.updatedAt } : {}),
    });
  }

  /** @type {ProjectRecord[]} */
  const projects = [];
  const projectIds = new Set();
  for (const pr of raw.projects) {
    if (
      !isRecord(pr) ||
      typeof pr.id !== 'string' ||
      !pr.id ||
      typeof pr.ownerId !== 'string' ||
      typeof pr.title !== 'string' ||
      typeof pr.description !== 'string' ||
      typeof pr.modality !== 'string' ||
      !MODALITY_SET.has(pr.modality) ||
      !Array.isArray(pr.tags) ||
      (pr.cover !== null && typeof pr.cover !== 'string') ||
      typeof pr.createdAt !== 'string' ||
      typeof pr.updatedAt !== 'string'
    ) {
      return null;
    }
    const tags = pr.tags.filter((s) => typeof s === 'string');
    if (tags.length !== pr.tags.length) return null;
    /** @type {LinkedFolder | null} */
    let folder = null;
    if (pr.folder !== null) {
      if (
        !isRecord(pr.folder) ||
        typeof pr.folder.path !== 'string' ||
        typeof pr.folder.name !== 'string' ||
        !isRecord(pr.folder.stats) ||
        typeof pr.folder.stats.total !== 'number' ||
        typeof pr.folder.stats.labeled !== 'number' ||
        typeof pr.folder.stats.truncated !== 'boolean' ||
        typeof pr.folder.stats.scannedAt !== 'string'
      ) {
        return null;
      }
      folder = {
        path: pr.folder.path,
        name: pr.folder.name,
        stats: {
          total: pr.folder.stats.total,
          labeled: pr.folder.stats.labeled,
          truncated: pr.folder.stats.truncated,
          scannedAt: pr.folder.stats.scannedAt,
        },
      };
    }
    projectIds.add(pr.id);
    projects.push({
      id: pr.id,
      ownerId: pr.ownerId,
      title: pr.title,
      description: pr.description,
      modality: /** @type {Modality} */ (pr.modality),
      tags,
      cover: pr.cover && MEDIA_FILE_RE.test(pr.cover) ? pr.cover : null,
      folder,
      createdAt: pr.createdAt,
      updatedAt: pr.updatedAt,
    });
  }

  /** @type {LikeRecord[]} */
  const likes = [];
  for (const l of raw.likes) {
    if (
      !isRecord(l) ||
      typeof l.projectId !== 'string' ||
      typeof l.profileId !== 'string' ||
      typeof l.createdAt !== 'string'
    ) {
      return null;
    }
    likes.push({ projectId: l.projectId, profileId: l.profileId, createdAt: l.createdAt });
  }

  /** @type {CommentRecord[]} */
  const comments = [];
  for (const c of raw.comments) {
    if (
      !isRecord(c) ||
      typeof c.id !== 'string' ||
      typeof c.projectId !== 'string' ||
      typeof c.profileId !== 'string' ||
      typeof c.text !== 'string' ||
      typeof c.createdAt !== 'string'
    ) {
      return null;
    }
    comments.push({
      id: c.id,
      projectId: c.projectId,
      profileId: c.profileId,
      text: c.text,
      createdAt: c.createdAt,
    });
  }

  const me = raw.me && profileIds.has(raw.me) ? raw.me : profiles[0]?.id ?? null;
  return { format: SOCIAL_FORMAT, version: SOCIAL_VERSION, me, profiles, projects, likes, comments };
}

/**
 * Local file-backed store for social profiles, projects, likes, and comments.
 * All writes are serialized and atomic (temp file + rename).
 */
export class SocialStore {
  /**
   * @param {string} dir
   * @param {{ maxBytes?: number }} [options]
   */
  constructor(dir, options = {}) {
    this.dir = path.resolve(dir);
    this.file = path.join(this.dir, 'social.json');
    this.mediaDir = path.join(this.dir, 'media');
    this.maxBytes = options.maxBytes ?? MAX_STORE_BYTES;
    /** @type {StoreData | null} */
    this._data = null;
    this._recoveredPending = false;
    /** @type {Promise<unknown>} */
    this._queue = Promise.resolve();
  }

  /**
   * Runs `fn` inside the serialized store queue so reads/writes never interleave.
   * @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  _enqueue(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.catch(() => {});
    return run;
  }

  /** @returns {Promise<StoreData>} */
  async _load() {
    if (this._data) return this._data;
    let st;
    try {
      st = await stat(this.file);
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
        this._data = emptyData();
        return this._data;
      }
      return this._recoverCorrupt();
    }
    if (!st.isFile() || st.size > this.maxBytes) {
      return this._recoverCorrupt();
    }
    try {
      const raw = await readFile(this.file, 'utf8');
      if (Buffer.byteLength(raw, 'utf8') > this.maxBytes) {
        return this._recoverCorrupt();
      }
      const parsed = parseStoreData(JSON.parse(raw));
      if (!parsed) return this._recoverCorrupt();
      this._data = parsed;
      return this._data;
    } catch {
      return this._recoverCorrupt();
    }
  }

  /** @returns {Promise<StoreData>} */
  async _recoverCorrupt() {
    const backup = path.join(this.dir, `social.json.corrupt-${Date.now()}`);
    try {
      await rename(this.file, backup);
    } catch (err) {
      // Could not set the file aside (locked, no permission): never start empty, the next save would overwrite it.
      if (!(err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT')) throw new Error('SOCIAL_STORE_LOCKED');
    }
    this._recoveredPending = true;
    this._data = emptyData();
    return this._data;
  }

  /** @param {StoreData} data */
  async _save(data) {
    await mkdir(this.dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    const payload = JSON.stringify(data, null, 2);
    try {
      await writeFile(tmp, payload, 'utf8');
      await rename(tmp, this.file);
    } catch {
      await rm(tmp, { force: true }).catch(() => {});
      // The caller already changed the cached data; drop it so the next call reads what is really on disk.
      this._data = null;
      throw new Error('SOCIAL_SAVE_FAILED');
    }
  }

  /** @param {string | null} filename */
  async _deleteMediaFile(filename) {
    if (!filename || !MEDIA_FILE_RE.test(filename)) return;
    const full = path.join(this.mediaDir, filename);
    await rm(full, { force: true }).catch(() => {});
  }

  /** @param {StoreData} data @returns {string} */
  _requireMe(data) {
    if (!data.me) throw new Error('SOCIAL_NO_PROFILE');
    return data.me;
  }

  /** @param {ProfileRecord} p @returns {ProfileSummary} */
  _profileSummary(p) {
    return {
      id: p.id,
      handle: p.handle,
      name: p.name,
      avatarUrl: buildMediaUrl(p.avatar, p.updatedAt ?? p.createdAt),
    };
  }

  /** @param {StoreData} data @param {ProfileRecord} p @returns {ProfileView} */
  _profileView(data, p) {
    const owned = data.projects.filter((pr) => pr.ownerId === p.id);
    const ownedIds = new Set(owned.map((pr) => pr.id));
    let likesReceived = 0;
    for (const l of data.likes) if (ownedIds.has(l.projectId)) likesReceived++;
    let commentsReceived = 0;
    for (const c of data.comments) if (ownedIds.has(c.projectId)) commentsReceived++;
    /** @type {Map<Modality, number>} */
    const modCounts = new Map();
    for (const pr of owned) {
      modCounts.set(pr.modality, (modCounts.get(pr.modality) ?? 0) + 1);
    }
    const modalities = [...modCounts.entries()]
      .map(([modality, count]) => ({ modality, count }))
      .sort((a, b) => b.count - a.count || a.modality.localeCompare(b.modality));

    return {
      id: p.id,
      handle: p.handle,
      name: p.name,
      headline: p.headline,
      bio: p.bio,
      skills: [...p.skills],
      links: { ...p.links },
      avatarUrl: buildMediaUrl(p.avatar, p.updatedAt ?? p.createdAt),
      createdAt: p.createdAt,
      projectCount: owned.length,
      likesReceived,
      commentsReceived,
      modalities,
    };
  }

  /** @param {StoreData} data @param {CommentRecord} c @param {ProjectRecord} project @returns {CommentView} */
  _commentView(data, c, project) {
    const authorRec = data.profiles.find((p) => p.id === c.profileId);
    const author = authorRec
      ? this._profileSummary(authorRec)
      : { id: c.profileId, handle: 'unknown', name: 'unknown', avatarUrl: null };
    return {
      id: c.id,
      projectId: c.projectId,
      profileId: c.profileId,
      author,
      text: c.text,
      createdAt: c.createdAt,
      canDelete: data.me !== null && (c.profileId === data.me || project.ownerId === data.me),
    };
  }

  /** @param {StoreData} data @param {ProjectRecord} pr @returns {ProjectView} */
  _projectView(data, pr) {
    const ownerRec = data.profiles.find((p) => p.id === pr.ownerId);
    const owner = ownerRec
      ? this._profileSummary(ownerRec)
      : { id: pr.ownerId, handle: 'unknown', name: 'unknown', avatarUrl: null };
    let likeCount = 0;
    let likedByMe = false;
    for (const l of data.likes) {
      if (l.projectId === pr.id) {
        likeCount++;
        if (data.me && l.profileId === data.me) likedByMe = true;
      }
    }
    const projComments = data.comments.filter((c) => c.projectId === pr.id);
    const latestComments = projComments.slice(-3).map((c) => this._commentView(data, c, pr));
    return {
      id: pr.id,
      ownerId: pr.ownerId,
      owner,
      title: pr.title,
      description: pr.description,
      modality: pr.modality,
      tags: [...pr.tags],
      coverUrl: buildMediaUrl(pr.cover, pr.updatedAt),
      folder: pr.folder ? { name: pr.folder.name, stats: { ...pr.folder.stats } } : null,
      createdAt: pr.createdAt,
      updatedAt: pr.updatedAt,
      likeCount,
      likedByMe,
      commentCount: projComments.length,
      latestComments,
    };
  }

  /** @param {StoreData} data @param {boolean} consumeRecovered @returns {SocialState} */
  _stateView(data, consumeRecovered) {
    const recovered = consumeRecovered ? this._recoveredPending : false;
    if (consumeRecovered) this._recoveredPending = false;
    return {
      me: data.me,
      profiles: data.profiles.map((p) => this._profileView(data, p)),
      recovered,
    };
  }

  /** @returns {Promise<string>} */
  assertHasMe() {
    return this._enqueue(async () => {
      const data = await this._load();
      return this._requireMe(data);
    });
  }

  /** @returns {Promise<SocialState>} */
  getState() {
    return this._enqueue(async () => {
      const data = await this._load();
      return this._stateView(data, true);
    });
  }

  /**
   * @param {{ handle: string, name: string, headline?: string, bio?: string, skills?: string[], links?: ProfileLinks }} input
   * @returns {Promise<ProfileView>}
   */
  createProfile(input) {
    return this._enqueue(async () => {
      const data = await this._load();
      if (data.profiles.length >= LIMITS.PROFILES_MAX) throw invalid('profiles_limit');
      const clean = validateProfileInput(input);
      if (data.profiles.some((p) => p.handle.toLowerCase() === clean.handle.toLowerCase())) {
        throw invalid('handle_taken');
      }
      const now = new Date().toISOString();
      /** @type {ProfileRecord} */
      const profile = {
        id: randomUUID(),
        handle: clean.handle,
        name: clean.name,
        headline: clean.headline,
        bio: clean.bio,
        skills: clean.skills,
        links: clean.links,
        avatar: null,
        createdAt: now,
        updatedAt: now,
      };
      data.profiles.push(profile);
      data.me = profile.id;
      await this._save(data);
      return this._profileView(data, profile);
    });
  }

  /**
   * Updates the active (`me`) profile. Rejects attempts to edit another profile id with `SOCIAL_FORBIDDEN`.
   * @param {{ id?: string, handle: string, name: string, headline?: string, bio?: string, skills?: string[], links?: ProfileLinks }} input
   * @returns {Promise<ProfileView>}
   */
  updateProfile(input) {
    return this._enqueue(async () => {
      const data = await this._load();
      const me = this._requireMe(data);
      if (isRecord(input) && input.id !== undefined && input.id !== me) {
        throw new Error('SOCIAL_FORBIDDEN');
      }
      const profile = data.profiles.find((p) => p.id === me);
      if (!profile) throw new Error('SOCIAL_NO_PROFILE');
      const clean = validateProfileInput(input);
      if (data.profiles.some((p) => p.id !== me && p.handle.toLowerCase() === clean.handle.toLowerCase())) {
        throw invalid('handle_taken');
      }
      profile.handle = clean.handle;
      profile.name = clean.name;
      profile.headline = clean.headline;
      profile.bio = clean.bio;
      profile.skills = clean.skills;
      profile.links = clean.links;
      profile.updatedAt = new Date().toISOString();
      await this._save(data);
      return this._profileView(data, profile);
    });
  }

  /**
   * @param {string} id
   * @returns {Promise<SocialState>}
   */
  switchProfile(id) {
    return this._enqueue(async () => {
      if (typeof id !== 'string' || !id) throw invalid('id');
      const data = await this._load();
      if (!data.profiles.some((p) => p.id === id)) throw new Error('SOCIAL_NOT_FOUND');
      data.me = id;
      await this._save(data);
      return this._stateView(data, false);
    });
  }

  /**
   * Deletes `id` (must be `me`). Cascades projects, likes, comments and removes media files best-effort.
   * @param {string} id
   * @returns {Promise<SocialState>}
   */
  deleteProfile(id) {
    return this._enqueue(async () => {
      if (typeof id !== 'string' || !id) throw invalid('id');
      const data = await this._load();
      const me = this._requireMe(data);
      if (id !== me) throw new Error('SOCIAL_FORBIDDEN');
      const idx = data.profiles.findIndex((p) => p.id === id);
      if (idx === -1) throw new Error('SOCIAL_NOT_FOUND');

      const removedProfile = data.profiles[idx];
      /** @type {string[]} */
      const mediaToDelete = [];
      if (removedProfile.avatar) mediaToDelete.push(removedProfile.avatar);

      const removedProjectIds = new Set();
      for (const pr of data.projects) {
        if (pr.ownerId === id) {
          removedProjectIds.add(pr.id);
          if (pr.cover) mediaToDelete.push(pr.cover);
        }
      }

      data.profiles.splice(idx, 1);
      data.projects = data.projects.filter((pr) => pr.ownerId !== id);
      data.likes = data.likes.filter((l) => l.profileId !== id && !removedProjectIds.has(l.projectId));
      data.comments = data.comments.filter((c) => c.profileId !== id && !removedProjectIds.has(c.projectId));
      if (data.me === id) {
        data.me = data.profiles[0]?.id ?? null;
      }

      await this._save(data);
      await Promise.all(mediaToDelete.map((f) => this._deleteMediaFile(f)));
      return this._stateView(data, false);
    });
  }

  /**
   * Sets the avatar filename (`<uuid>.jpg`) for `me`, deleting the previous avatar best-effort.
   * @param {string} filename
   * @returns {Promise<string>}
   */
  setAvatar(filename) {
    return this._enqueue(async () => {
      if (typeof filename !== 'string' || !MEDIA_FILE_RE.test(filename)) throw invalid('avatar');
      const data = await this._load();
      const me = this._requireMe(data);
      const profile = data.profiles.find((p) => p.id === me);
      if (!profile) throw new Error('SOCIAL_NO_PROFILE');
      const prev = profile.avatar;
      profile.avatar = filename;
      profile.updatedAt = new Date().toISOString();
      await this._save(data);
      if (prev && prev !== filename) await this._deleteMediaFile(prev);
      return /** @type {string} */ (buildMediaUrl(profile.avatar, profile.updatedAt));
    });
  }

  /** @returns {Promise<ProfileView>} */
  removeAvatar() {
    return this._enqueue(async () => {
      const data = await this._load();
      const me = this._requireMe(data);
      const profile = data.profiles.find((p) => p.id === me);
      if (!profile) throw new Error('SOCIAL_NO_PROFILE');
      const prev = profile.avatar;
      profile.avatar = null;
      profile.updatedAt = new Date().toISOString();
      await this._save(data);
      if (prev) await this._deleteMediaFile(prev);
      return this._profileView(data, profile);
    });
  }

  /**
   * Returns a stored external link for `profileId` and `key`, or throws `SOCIAL_NOT_FOUND`.
   * @param {string} profileId
   * @param {LinkKey} key
   * @returns {Promise<string>}
   */
  getProfileLink(profileId, key) {
    return this._enqueue(async () => {
      if (typeof profileId !== 'string' || !LINK_KEYS.includes(key)) throw invalid('links');
      const data = await this._load();
      const profile = data.profiles.find((p) => p.id === profileId);
      if (!profile) throw new Error('SOCIAL_NOT_FOUND');
      const url = profile.links[key];
      if (!url) throw new Error('SOCIAL_NOT_FOUND');
      return url;
    });
  }

  /**
   * @param {{ ownerId?: string, sort?: 'new' | 'top' }} [options]
   * @returns {Promise<ProjectView[]>}
   */
  listProjects(options = {}) {
    return this._enqueue(async () => {
      const sort = options.sort ?? 'new';
      if (sort !== 'new' && sort !== 'top') throw invalid('sort');
      if (options.ownerId !== undefined && typeof options.ownerId !== 'string') throw invalid('ownerId');
      const data = await this._load();
      const filtered = options.ownerId
        ? data.projects.filter((pr) => pr.ownerId === options.ownerId)
        : data.projects;
      const views = filtered.map((pr, idx) => ({ view: this._projectView(data, pr), idx }));
      views.sort((a, b) => {
        if (sort === 'top' && b.view.likeCount !== a.view.likeCount) {
          return b.view.likeCount - a.view.likeCount;
        }
        const dt = Date.parse(b.view.createdAt) - Date.parse(a.view.createdAt);
        if (dt !== 0) return dt;
        return b.idx - a.idx;
      });
      return views.map((v) => v.view);
    });
  }

  /**
   * @param {string} projectId
   * @returns {Promise<CommentView[]>}
   */
  getComments(projectId) {
    return this._enqueue(async () => {
      if (typeof projectId !== 'string' || !projectId) throw invalid('projectId');
      const data = await this._load();
      const project = data.projects.find((pr) => pr.id === projectId);
      if (!project) throw new Error('SOCIAL_NOT_FOUND');
      return data.comments
        .filter((c) => c.projectId === projectId)
        .map((c) => this._commentView(data, c, project));
    });
  }

  /**
   * @param {{ title: string, description?: string, modality: Modality, tags?: string[] }} input
   * @returns {Promise<ProjectView>}
   */
  createProject(input) {
    return this._enqueue(async () => {
      const data = await this._load();
      const me = this._requireMe(data);
      if (data.projects.length >= LIMITS.PROJECTS_MAX) throw invalid('projects_limit');
      const clean = validateProjectInput(input);
      const now = new Date().toISOString();
      /** @type {ProjectRecord} */
      const project = {
        id: randomUUID(),
        ownerId: me,
        title: clean.title,
        description: clean.description,
        modality: clean.modality,
        tags: clean.tags,
        cover: null,
        folder: null,
        createdAt: now,
        updatedAt: now,
      };
      data.projects.push(project);
      await this._save(data);
      return this._projectView(data, project);
    });
  }

  /**
   * @param {string} id
   * @param {{ title: string, description?: string, modality: Modality, tags?: string[] }} input
   * @returns {Promise<ProjectView>}
   */
  updateProject(id, input) {
    return this._enqueue(async () => {
      if (typeof id !== 'string' || !id) throw invalid('id');
      const data = await this._load();
      const me = this._requireMe(data);
      const project = data.projects.find((pr) => pr.id === id);
      if (!project) throw new Error('SOCIAL_NOT_FOUND');
      if (project.ownerId !== me) throw new Error('SOCIAL_FORBIDDEN');
      const clean = validateProjectInput(input);
      const prevModality = project.modality;
      project.title = clean.title;
      project.description = clean.description;
      project.modality = clean.modality;
      project.tags = clean.tags;
      if (project.modality === 'other') {
        project.folder = null;
      } else if (project.folder && project.modality !== prevModality) {
        try {
          project.folder.stats = await scanFolderStats(project.folder.path, project.modality);
        } catch {
          // Keep existing folder metadata if temporarily inaccessible; user can refresh later.
        }
      }
      project.updatedAt = new Date().toISOString();
      await this._save(data);
      return this._projectView(data, project);
    });
  }

  /**
   * @param {string} id
   * @returns {Promise<void>}
   */
  deleteProject(id) {
    return this._enqueue(async () => {
      if (typeof id !== 'string' || !id) throw invalid('id');
      const data = await this._load();
      const me = this._requireMe(data);
      const idx = data.projects.findIndex((pr) => pr.id === id);
      if (idx === -1) throw new Error('SOCIAL_NOT_FOUND');
      const project = data.projects[idx];
      if (project.ownerId !== me) throw new Error('SOCIAL_FORBIDDEN');
      const cover = project.cover;
      data.projects.splice(idx, 1);
      data.likes = data.likes.filter((l) => l.projectId !== id);
      data.comments = data.comments.filter((c) => c.projectId !== id);
      await this._save(data);
      if (cover) await this._deleteMediaFile(cover);
    });
  }

  /**
   * Verifies `me` owns `projectId` (and optionally checks modality for folder linking).
   * Used by IPC before opening native file/folder dialogs.
   * @param {string} projectId
   * @param {{ requireFolderCapable?: boolean }} [options]
   * @returns {Promise<Modality>}
   */
  assertProjectOwner(projectId, options = {}) {
    return this._enqueue(async () => {
      if (typeof projectId !== 'string' || !projectId) throw invalid('id');
      const data = await this._load();
      const me = this._requireMe(data);
      const project = data.projects.find((pr) => pr.id === projectId);
      if (!project) throw new Error('SOCIAL_NOT_FOUND');
      if (project.ownerId !== me) throw new Error('SOCIAL_FORBIDDEN');
      if (options.requireFolderCapable && project.modality === 'other') throw invalid('modality');
      return project.modality;
    });
  }

  /**
   * Sets the cover filename (`<uuid>.jpg`) for a project owned by `me`.
   * @param {string} id
   * @param {string} filename
   * @returns {Promise<string>}
   */
  setCover(id, filename) {
    return this._enqueue(async () => {
      if (typeof id !== 'string' || !id) throw invalid('id');
      if (typeof filename !== 'string' || !MEDIA_FILE_RE.test(filename)) throw invalid('cover');
      const data = await this._load();
      const me = this._requireMe(data);
      const project = data.projects.find((pr) => pr.id === id);
      if (!project) throw new Error('SOCIAL_NOT_FOUND');
      if (project.ownerId !== me) throw new Error('SOCIAL_FORBIDDEN');
      const prev = project.cover;
      project.cover = filename;
      project.updatedAt = new Date().toISOString();
      await this._save(data);
      if (prev && prev !== filename) await this._deleteMediaFile(prev);
      return /** @type {string} */ (buildMediaUrl(project.cover, project.updatedAt));
    });
  }

  /**
   * @param {string} id
   * @returns {Promise<ProjectView>}
   */
  removeCover(id) {
    return this._enqueue(async () => {
      if (typeof id !== 'string' || !id) throw invalid('id');
      const data = await this._load();
      const me = this._requireMe(data);
      const project = data.projects.find((pr) => pr.id === id);
      if (!project) throw new Error('SOCIAL_NOT_FOUND');
      if (project.ownerId !== me) throw new Error('SOCIAL_FORBIDDEN');
      const prev = project.cover;
      project.cover = null;
      project.updatedAt = new Date().toISOString();
      await this._save(data);
      if (prev) await this._deleteMediaFile(prev);
      return this._projectView(data, project);
    });
  }

  /**
   * Links a local dataset folder to a project owned by `me` and computes its stats.
   * @param {string} id
   * @param {string} folderPath
   * @returns {Promise<ProjectView>}
   */
  linkFolder(id, folderPath) {
    return this._enqueue(async () => {
      if (typeof id !== 'string' || !id) throw invalid('id');
      if (typeof folderPath !== 'string' || !folderPath.trim()) throw invalid('folder');
      const data = await this._load();
      const me = this._requireMe(data);
      const project = data.projects.find((pr) => pr.id === id);
      if (!project) throw new Error('SOCIAL_NOT_FOUND');
      if (project.ownerId !== me) throw new Error('SOCIAL_FORBIDDEN');
      if (project.modality === 'other') throw invalid('modality');
      const abs = path.resolve(folderPath);
      const stats = await scanFolderStats(abs, project.modality);
      const name = path.basename(abs) || abs;
      project.folder = { path: abs, name, stats };
      project.updatedAt = new Date().toISOString();
      await this._save(data);
      return this._projectView(data, project);
    });
  }

  /**
   * Re-scans the linked folder of a project owned by `me`.
   * @param {string} id
   * @returns {Promise<ProjectView>}
   */
  refreshStats(id) {
    return this._enqueue(async () => {
      if (typeof id !== 'string' || !id) throw invalid('id');
      const data = await this._load();
      const me = this._requireMe(data);
      const project = data.projects.find((pr) => pr.id === id);
      if (!project) throw new Error('SOCIAL_NOT_FOUND');
      if (project.ownerId !== me) throw new Error('SOCIAL_FORBIDDEN');
      if (!project.folder) throw new Error('SOCIAL_NOT_FOUND');
      if (project.modality === 'other') throw invalid('modality');
      project.folder.stats = await scanFolderStats(project.folder.path, project.modality);
      project.updatedAt = new Date().toISOString();
      await this._save(data);
      return this._projectView(data, project);
    });
  }

  /**
   * Unlinks the folder from a project owned by `me`.
   * @param {string} id
   * @returns {Promise<ProjectView>}
   */
  unlinkFolder(id) {
    return this._enqueue(async () => {
      if (typeof id !== 'string' || !id) throw invalid('id');
      const data = await this._load();
      const me = this._requireMe(data);
      const project = data.projects.find((pr) => pr.id === id);
      if (!project) throw new Error('SOCIAL_NOT_FOUND');
      if (project.ownerId !== me) throw new Error('SOCIAL_FORBIDDEN');
      project.folder = null;
      project.updatedAt = new Date().toISOString();
      await this._save(data);
      return this._projectView(data, project);
    });
  }

  /**
   * Toggles `me`'s like on `projectId`.
   * @param {string} projectId
   * @returns {Promise<{ liked: boolean, likeCount: number }>}
   */
  toggleLike(projectId) {
    return this._enqueue(async () => {
      if (typeof projectId !== 'string' || !projectId) throw invalid('projectId');
      const data = await this._load();
      const me = this._requireMe(data);
      if (!data.projects.some((pr) => pr.id === projectId)) throw new Error('SOCIAL_NOT_FOUND');
      const idx = data.likes.findIndex((l) => l.projectId === projectId && l.profileId === me);
      let liked;
      if (idx === -1) {
        data.likes.push({ projectId, profileId: me, createdAt: new Date().toISOString() });
        liked = true;
      } else {
        data.likes.splice(idx, 1);
        liked = false;
      }
      await this._save(data);
      let likeCount = 0;
      for (const l of data.likes) if (l.projectId === projectId) likeCount++;
      return { liked, likeCount };
    });
  }

  /**
   * Adds a comment from `me` onto `projectId`.
   * @param {string} projectId
   * @param {string} text
   * @returns {Promise<CommentView>}
   */
  addComment(projectId, text) {
    return this._enqueue(async () => {
      if (typeof projectId !== 'string' || !projectId) throw invalid('projectId');
      const data = await this._load();
      const me = this._requireMe(data);
      const project = data.projects.find((pr) => pr.id === projectId);
      if (!project) throw new Error('SOCIAL_NOT_FOUND');
      const cleanText = checkString(text, LIMITS.COMMENT_MIN, LIMITS.COMMENT_MAX, 'comment');
      /** @type {CommentRecord} */
      const comment = {
        id: randomUUID(),
        projectId,
        profileId: me,
        text: cleanText,
        createdAt: new Date().toISOString(),
      };
      data.comments.push(comment);
      await this._save(data);
      return this._commentView(data, comment, project);
    });
  }

  /**
   * Deletes a comment if `me` is the comment author or the project owner.
   * @param {string} commentId
   * @returns {Promise<void>}
   */
  deleteComment(commentId) {
    return this._enqueue(async () => {
      if (typeof commentId !== 'string' || !commentId) throw invalid('commentId');
      const data = await this._load();
      const me = this._requireMe(data);
      const idx = data.comments.findIndex((c) => c.id === commentId);
      if (idx === -1) throw new Error('SOCIAL_NOT_FOUND');
      const comment = data.comments[idx];
      const project = data.projects.find((pr) => pr.id === comment.projectId);
      const allowed = comment.profileId === me || (project !== undefined && project.ownerId === me);
      if (!allowed) throw new Error('SOCIAL_FORBIDDEN');
      data.comments.splice(idx, 1);
      await this._save(data);
    });
  }
}
