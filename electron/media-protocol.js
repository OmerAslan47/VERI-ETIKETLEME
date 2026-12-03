// Shared veri-media: protocol handler for streaming local audio and video files with HTTP byte ranges.
// Electron allows only one protocol.handle per scheme, so audio and video register per-host resolvers here.
import { protocol } from 'electron';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { byteRange } from './audio-labels.js';

export const MEDIA_SCHEME = 'veri-media';

/** @type {Record<string, string>} */
export const VIDEO_MIME = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
};

/** @param {string} file */
export function videoMime(file) {
  return VIDEO_MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

/** @typedef {{ file: string, mime?: string }} ResolvedMedia */
/** @typedef {(url: URL) => Promise<ResolvedMedia | null> | ResolvedMedia | null} MediaHostResolver */

/** @type {Map<string, MediaHostResolver>} */
const hosts = new Map();
let installed = false;

/** Must run before app.whenReady(): lets <audio> and <video> stream from veri-media: with seeking. */
export function registerMediaScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
  ]);
}

/** @param {Request} request */
async function handleMediaRequest(request) {
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return new Response(null, { status: 404 });
  }
  const resolver = hosts.get(url.host);
  if (!resolver) return new Response(null, { status: 404 });

  /** @type {ResolvedMedia | null} */
  let resolved;
  let size;
  try {
    resolved = await resolver(url);
    if (!resolved?.file) return new Response(null, { status: 404 });
    size = (await stat(resolved.file)).size;
  } catch {
    return new Response(null, { status: 404 });
  }

  const range = byteRange(request.headers.get('range'), size);
  if (range === 'unsatisfiable') {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  }
  const { start, end } = range ?? { start: 0, end: size - 1 };
  const headers = {
    'Content-Type': resolved.mime ?? 'application/octet-stream',
    'Content-Length': String(Math.max(0, end - start + 1)),
    'Accept-Ranges': 'bytes',
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
  };
  const body =
    request.method !== 'HEAD' && size > 0
      ? /** @type {ReadableStream} */ (Readable.toWeb(createReadStream(resolved.file, { start, end })))
      : null;
  return new Response(body, { status: range ? 206 : 200, headers });
}

/**
 * Registers a host resolver under veri-media://<host>/... and installs the shared protocol handler once.
 * @param {string} host
 * @param {MediaHostResolver} resolver
 */
export function registerMediaHost(host, resolver) {
  hosts.set(host, resolver);
  if (!installed) {
    installed = true;
    protocol.handle(MEDIA_SCHEME, handleMediaRequest);
  }
}
