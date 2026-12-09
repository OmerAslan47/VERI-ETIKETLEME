// Interruption-safe local file writes (Electron-free; tests: durable.test.js).
// Implements the write-file-atomic sequence (temp file in same directory -> wx open -> write all -> fsync -> close ->
// rename) with per-path serialization, plus fsynced append and create-only exclusive write helpers.
import { randomBytes } from 'node:crypto';
import { open, rename, rm } from 'node:fs/promises';
import path from 'node:path';

/** @type {Map<string, Promise<void>>} */
const queues = new Map();

/**
 * Serializes operations targeting the same resolved path (case-insensitive on Windows).
 * @template T
 * @param {string} file
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
function enqueue(file, fn) {
  const resolved = path.resolve(file);
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const prev = queues.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const settled = run.then(
    () => {
      if (queues.get(key) === settled) queues.delete(key);
    },
    () => {
      if (queues.get(key) === settled) queues.delete(key);
    },
  );
  queues.set(key, settled);
  return run;
}

/**
 * Writes every byte of `data` to an open file handle.
 * @param {import('node:fs/promises').FileHandle} fh
 * @param {string | Uint8Array} data
 */
async function writeAll(fh, data) {
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  let offset = 0;
  while (offset < buf.byteLength) {
    const { bytesWritten } = await fh.write(buf, offset, buf.byteLength - offset);
    if (bytesWritten <= 0) throw new Error('SHORT_WRITE');
    offset += bytesWritten;
  }
}

/**
 * Atomically and durably replaces `file` with `data`:
 * temp file in same folder -> open('wx') -> write all -> fsync -> close -> rename.
 * On any error, removes the temp file (best effort) and rethrows. Concurrent calls for the same path run in order.
 * @param {string} file
 * @param {string | Uint8Array} data
 * @returns {Promise<void>}
 */
export async function writeFileDurable(file, data) {
  return enqueue(file, async () => {
    /** @type {import('node:fs/promises').FileHandle | undefined} */
    let fh;
    let tmp = '';
    let created = false;
    try {
      for (let attempt = 0; ; attempt++) {
        const rand = randomBytes(6).toString('hex');
        tmp = `${file}.${process.pid}.${Date.now()}.${rand}.tmp`;
        try {
          fh = await open(tmp, 'wx');
          created = true;
          break;
        } catch (err) {
          if (attempt < 3 && /** @type {NodeJS.ErrnoException} */ (err).code === 'EEXIST') continue;
          throw err;
        }
      }
      await writeAll(fh, data);
      await fh.sync();
      await fh.close();
      fh = undefined;
      await rename(tmp, file);
    } catch (err) {
      if (fh) await fh.close().catch(() => {});
      if (created && tmp) await rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  });
}

/**
 * Durably creates `file` exclusively (`wx`): fails with EEXIST if `file` already exists without touching it;
 * otherwise writes all bytes, fsyncs, and closes. Removes the partial file on write/sync failure.
 * @param {string} file
 * @param {string | Uint8Array} data
 * @returns {Promise<void>}
 */
export async function writeExclusiveDurable(file, data) {
  /** @type {import('node:fs/promises').FileHandle | undefined} */
  let fh;
  let created = false;
  try {
    fh = await open(file, 'wx');
    created = true;
    await writeAll(fh, data);
    await fh.sync();
    await fh.close();
    fh = undefined;
  } catch (err) {
    if (fh) await fh.close().catch(() => {});
    if (created) await rm(file, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Durably appends UTF-8 text (or bytes) to `file`: open('a') -> write all -> fsync -> close.
 * Serialized on the same per-path queue as `writeFileDurable`.
 * @param {string} file
 * @param {string | Uint8Array} text
 * @returns {Promise<void>}
 */
export async function appendDurable(file, text) {
  return enqueue(file, async () => {
    /** @type {import('node:fs/promises').FileHandle | undefined} */
    let fh;
    try {
      fh = await open(file, 'a');
      await writeAll(fh, text);
      await fh.sync();
      await fh.close();
      fh = undefined;
    } catch (err) {
      if (fh) await fh.close().catch(() => {});
      throw err;
    }
  });
}
