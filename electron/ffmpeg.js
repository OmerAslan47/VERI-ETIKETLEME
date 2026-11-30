// Starting the local ffmpeg/ffprobe, shared by frames.js and audio.js (no Electron imports).
// Binaries come from PATH, or from the folder in FFMPEG_DIR when it is set.
import { spawn } from 'node:child_process';
import path from 'node:path';

/** @param {string} name */
const bin = (name) =>
  process.env.FFMPEG_DIR ? path.join(process.env.FFMPEG_DIR, process.platform === 'win32' ? `${name}.exe` : name) : name;

/**
 * Starts a binary. A missing binary rejects with Error('FFMPEG_NOT_FOUND'). `binary`: stdout gives Buffers, not text.
 * @param {string} name
 * @param {string[]} args
 */
export function start(name, args, { binary = false } = {}) {
  const child = spawn(bin(name), args, { windowsHide: true });
  if (!binary) child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  // A late 'q' after ffmpeg closed its stdin must not crash the main process (EPIPE).
  child.stdin.on('error', () => {});
  /** @type {Promise<{ code: number | null, stderr: string }>} */
  const done = new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (err) => reject(/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT' ? new Error('FFMPEG_NOT_FOUND') : err));
    child.on('close', (code) => resolve({ code, stderr }));
  });
  return { child, done };
}
