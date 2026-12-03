// Video label exporters for all formats in design report section 5.2 (Electron-free, Node-tested).
// Uses the video's pts table for exact CFR/VFR timestamps, excludes review === 'pending' items, and writes into a
// freshly created unique folder (`video-labels`, `video-labels-2`, ...) inside the chosen parent directory.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createUniqueDir } from './frames.js';
import { boxAt, trackStateAt, visibleRange } from './video-labels.js';

export const VIDEO_EXPORT_FORMATS = /** @type {const} */ ([
  'activitynet',
  'segments-csv',
  'per-frame',
  'mot',
  'cvat',
  'ava',
  'jsonl',
]);

/** @typedef {(typeof VIDEO_EXPORT_FORMATS)[number]} VideoExportFormat */
/** @typedef {{
 *   rel: string,
 *   video: import('./video-labels.js').VideoMeta,
 *   pts: Float64Array | readonly number[],
 *   videoLabels: string[],
 *   segments: import('./video-labels.js').VideoSegment[],
 *   events: import('./video-labels.js').VideoEvent[],
 *   tracks: import('./video-labels.js').VideoTrack[],
 * }} VideoExportItem */

const csvCell = (/** @type {string} */ s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const xmlEsc = (/** @type {string} */ s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const pbtxtEsc = (/** @type {string} */ s) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ');
const clamp01 = (/** @type {number} */ x) => Math.max(0, Math.min(1, x));
const round2 = (/** @type {number} */ x) => Math.round(x * 100) / 100;
const round6 = (/** @type {number} */ x) => Math.round(x * 1e6) / 1e6;

/**
 * Computes the median positive frame duration from a sorted pts table, falling back to `1 / fallbackFps`.
 * @param {Float64Array | readonly number[]} pts
 * @param {number} fallbackFps
 */
export function medianFrameDuration(pts, fallbackFps) {
  /** @type {number[]} */
  const deltas = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const dt = pts[i + 1] - pts[i];
    if (dt > 0) deltas.push(dt);
  }
  if (deltas.length > 0) {
    deltas.sort((a, b) => a - b);
    const mid = deltas.length >> 1;
    return deltas.length % 2 === 1 ? deltas[mid] : (deltas[mid - 1] + deltas[mid]) / 2;
  }
  return fallbackFps > 0 ? 1 / fallbackFps : 0;
}

/**
 * Duration of frame `index` from the pts table (`pts[index + 1] - pts[index]`, or `medianDt` for the last frame).
 * @param {Float64Array | readonly number[]} pts
 * @param {number} index
 * @param {number} medianDt
 */
export function frameDurationAt(pts, index, medianDt) {
  if (index + 1 < pts.length) {
    const dt = pts[index + 1] - pts[index];
    if (dt > 0) return dt;
  }
  return medianDt;
}

/**
 * Largest frame index `i` such that `pts[i] <= sec` (with 1 ns float tolerance), or -1 if none.
 * @param {Float64Array | readonly number[]} pts
 * @param {number} sec
 */
export function frameAtOrBefore(pts, sec) {
  const n = pts.length;
  if (n === 0 || pts[0] > sec + 1e-9) return -1;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pts[mid] <= sec + 1e-9) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Builds unique safe disk stems (case-insensitive for Windows NTFS) and unique logical video IDs.
 * @param {VideoExportItem[]} items
 */
function assignNames(items) {
  const usedStems = new Set();
  const usedIds = new Set();
  return items.map((item) => {
    const normRel = item.rel.replace(/\\/g, '/');
    const ext = path.extname(normRel);
    const noExt = ext ? normRel.slice(0, -ext.length) : normRel;

    let videoId = noExt || 'video';
    if (usedIds.has(videoId)) {
      let k = 2;
      while (usedIds.has(`${videoId}_${k}`)) k++;
      videoId = `${videoId}_${k}`;
    }
    usedIds.add(videoId);

    const baseSafe = noExt
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/\.+$/g, '')
      .trim() || 'video';
    let stem = baseSafe;
    if (usedStems.has(stem.toLowerCase())) {
      let k = 2;
      while (usedStems.has(`${baseSafe}_${k}`.toLowerCase())) k++;
      stem = `${baseSafe}_${k}`;
    }
    usedStems.add(stem.toLowerCase());

    return { item, videoId, stem };
  });
}

/**
 * Filters out `review === 'pending'` items and out-of-frame items, counting pending and open-ended tracks.
 * @param {VideoExportItem} item
 */
function filterAccepted(item) {
  const n = item.pts.length;
  let pending = 0;

  /** @type {import('./video-labels.js').VideoSegment[]} */
  const segments = [];
  for (const s of item.segments) {
    if (s.review === 'pending') {
      pending++;
      continue;
    }
    if (s.start >= 0 && s.start <= s.end && s.end < n) segments.push(s);
  }

  /** @type {import('./video-labels.js').VideoEvent[]} */
  const events = [];
  for (const e of item.events) {
    if (e.review === 'pending') {
      pending++;
      continue;
    }
    if (e.frame >= 0 && e.frame < n) events.push(e);
  }

  /** @type {import('./video-labels.js').VideoTrack[]} */
  const tracks = [];
  let openEndedTracks = 0;
  for (const t of item.tracks) {
    if (t.review === 'pending') {
      pending++;
      continue;
    }
    const kfs = t.keyframes.filter((kf) => kf.frame >= 0 && kf.frame < n);
    if (kfs.length === 0) continue;
    /** @type {import('./video-labels.js').TrackAction[]} */
    const actions = [];
    for (const a of t.actions ?? []) {
      if (a.review === 'pending') {
        pending++;
        continue;
      }
      if (a.start >= 0 && a.start <= a.end && a.end < n) actions.push(a);
    }
    const acceptedTrack = { ...t, keyframes: kfs, actions };
    const vis = visibleRange(acceptedTrack, n);
    if (vis?.openEnded) openEndedTracks++;
    tracks.push(acceptedTrack);
  }

  tracks.sort((a, b) => a.id - b.id);
  return { segments, events, tracks, pending, openEndedTracks };
}

/**
 * Exports all requested video formats into a freshly created `video-labels` (`-2`, `-3`, ...) folder under `parentDir`.
 * @param {VideoExportItem[]} items
 * @param {string} parentDir
 * @param {{ formats?: readonly VideoExportFormat[], signal?: AbortSignal, onProgress?: (done: number, total: number) => void }} [options]
 */
export async function exportVideoLabels(items, parentDir, { formats, signal, onProgress } = {}) {
  if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
  const wanted = new Set(formats && formats.length > 0 ? formats : VIDEO_EXPORT_FORMATS);

  const dir = await createUniqueDir(path.join(parentDir, 'video-labels'));
  /** @type {string[]} */
  const written = [];
  let totalSegments = 0;
  let totalEvents = 0;
  let totalTracks = 0;
  let totalPending = 0;
  let totalOpenEndedTracks = 0;

  const checkAbort = () => {
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
  };

  /** @param {string} relPath @param {string} content */
  const emitFile = async (relPath, content) => {
    const full = path.join(dir, relPath);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content, 'utf8');
    written.push(relPath.replace(/\\/g, '/'));
  };

  try {
    const named = assignNames(items).map((entry) => {
      const accepted = filterAccepted(entry.item);
      totalSegments += accepted.segments.length;
      totalEvents += accepted.events.length;
      totalTracks += accepted.tracks.length;
      totalPending += accepted.pending;
      totalOpenEndedTracks += accepted.openEndedTracks;
      const medianDt = medianFrameDuration(entry.item.pts, entry.item.video.fps);
      return { ...entry, ...accepted, medianDt };
    });

    const totalSteps = Math.max(1, named.length + 1);
    let step = 0;

    // 1. ActivityNet JSON
    if (wanted.has('activitynet')) {
      checkAbort();
      /** @type {Record<string, { duration: number, subset: string, annotations: { segment: [number, number], label: string }[] }>} */
      const database = {};
      for (const { item, videoId, segments, medianDt } of named) {
        const { pts, video } = item;
        const duration =
          pts.length > 0
            ? round6(Math.max(video.durationSec, pts[pts.length - 1] + frameDurationAt(pts, pts.length - 1, medianDt) - pts[0]))
            : round6(video.durationSec);
        database[videoId] = {
          duration,
          subset: 'training',
          annotations: segments.map((s) => ({
            segment: [round6(pts[s.start]), round6(pts[s.end] + frameDurationAt(pts, s.end, medianDt))],
            label: s.label,
          })),
        };
      }
      await emitFile('activitynet.json', `${JSON.stringify({ version: 'VERSION 1.3', database }, null, 2)}\n`);
    }

    // 2. Segment CSV + Events CSV
    if (wanted.has('segments-csv')) {
      checkAbort();
      const segRows = ['video,label,start_frame,end_frame,start_sec,end_sec'];
      const evtRows = ['video,label,frame,sec'];
      for (const { item, videoId, segments, events, medianDt } of named) {
        const { pts } = item;
        for (const s of segments) {
          const startSec = pts[s.start].toFixed(6);
          const endSec = (pts[s.end] + frameDurationAt(pts, s.end, medianDt)).toFixed(6);
          segRows.push(`${csvCell(videoId)},${csvCell(s.label)},${s.start},${s.end},${startSec},${endSec}`);
        }
        for (const e of events) {
          evtRows.push(`${csvCell(videoId)},${csvCell(e.label)},${e.frame},${pts[e.frame].toFixed(6)}`);
        }
      }
      await emitFile('segments.csv', `${segRows.join('\n')}\n`);
      await emitFile('events.csv', `${evtRows.join('\n')}\n`);
    }

    // 3. Per-video exports: per-frame txt, MOTChallenge, CVAT 1.1 XML, per-frame JSONL
    for (const { item, stem, segments, events, tracks } of named) {
      checkAbort();
      const { pts, video } = item;
      const n = pts.length;

      if (wanted.has('per-frame')) {
        /** @type {string[]} */
        const lines = new Array(n);
        for (let f = 0; f < n; f++) {
          /** @type {string[]} */
          const active = [];
          const seen = new Set();
          for (const s of segments) {
            if (s.start <= f && f <= s.end && !seen.has(s.label)) {
              seen.add(s.label);
              active.push(s.label);
            }
          }
          lines[f] = active.length > 0 ? active.join('+') : 'background';
        }
        await emitFile(path.join('per-frame', `${stem}.txt`), lines.length > 0 ? `${lines.join('\n')}\n` : '');
      }

      if (wanted.has('mot')) {
        const classNames = [...new Set(tracks.map((t) => t.label))].sort((a, b) => a.localeCompare(b));
        const classIdByName = new Map(classNames.map((name, i) => [name, i + 1]));
        /** @type {string[]} */
        const gtLines = [];
        for (let f = 0; f < n; f++) {
          const frame1 = f + 1;
          for (const t of tracks) {
            const state = trackStateAt(t, f);
            if (!state) continue;
            const [x1, y1, x2, y2] = state.box;
            const x = round2(x1).toFixed(2);
            const y = round2(y1).toFixed(2);
            const w = round2(x2 - x1).toFixed(2);
            const h = round2(y2 - y1).toFixed(2);
            const cls = classIdByName.get(t.label) ?? 1;
            const vis = state.occluded ? '0.5' : '1';
            gtLines.push(`${frame1},${t.id},${x},${y},${w},${h},1,${cls},${vis}`);
          }
        }
        const seqInfo = [
          '[Sequence]',
          `name=${stem}`,
          'imDir=img1',
          `frameRate=${video.fps > 0 ? Number(video.fps.toFixed(3)) : 0}`,
          `seqLength=${n}`,
          `imWidth=${video.width}`,
          `imHeight=${video.height}`,
          'imExt=.jpg',
          '',
        ].join('\n');
        await emitFile(path.join('mot', stem, 'gt', 'gt.txt'), gtLines.length > 0 ? `${gtLines.join('\n')}\n` : '');
        await emitFile(path.join('mot', stem, 'gt', 'labels.txt'), classNames.length > 0 ? `${classNames.join('\n')}\n` : '');
        await emitFile(path.join('mot', stem, 'seqinfo.ini'), seqInfo);
      }

      if (wanted.has('cvat')) {
        const labelNames = [...new Set(tracks.map((t) => t.label))].sort((a, b) => a.localeCompare(b));
        const lines = [
          '<?xml version="1.0" encoding="utf-8"?>',
          '<annotations>',
          '  <version>1.1</version>',
          '  <meta>',
          '    <task>',
          `      <name>${xmlEsc(video.name)}</name>`,
          `      <size>${n}</size>`,
          '      <mode>interpolation</mode>',
          '      <original_size>',
          `        <width>${video.width}</width>`,
          `        <height>${video.height}</height>`,
          '      </original_size>',
          '      <labels>',
          ...labelNames.map((l) => `        <label><name>${xmlEsc(l)}</name></label>`),
          '      </labels>',
          '    </task>',
          '  </meta>',
        ];
        for (const t of tracks) {
          lines.push(`  <track id="${t.id}" label="${xmlEsc(t.label)}">`);
          for (const kf of t.keyframes) {
            const [x1, y1, x2, y2] = kf.box;
            lines.push(
              `    <box frame="${kf.frame}" outside="${kf.outside ? 1 : 0}" occluded="${kf.occluded ? 1 : 0}" keyframe="1" ` +
                `xtl="${round2(x1).toFixed(2)}" ytl="${round2(y1).toFixed(2)}" xbr="${round2(x2).toFixed(2)}" ybr="${round2(y2).toFixed(2)}" z_order="0"/>`,
            );
          }
          lines.push('  </track>');
        }
        lines.push('</annotations>');
        await emitFile(path.join('cvat', `${stem}.xml`), `${lines.join('\n')}\n`);
      }

      if (wanted.has('jsonl')) {
        /** @type {string[]} */
        const jsonlLines = new Array(n);
        for (let f = 0; f < n; f++) {
          const segLabels = [...new Set(segments.filter((s) => s.start <= f && f <= s.end).map((s) => s.label))];
          const evtLabels = [...new Set(events.filter((e) => e.frame === f).map((e) => e.label))];
          const objects = [];
          for (const t of tracks) {
            const state = trackStateAt(t, f);
            if (!state) continue;
            const actions = [...new Set(t.actions.filter((a) => a.start <= f && f <= a.end).map((a) => a.label))];
            objects.push({
              id: t.id,
              label: t.label,
              box: state.box.map(round2),
              occluded: state.occluded,
              actions,
            });
          }
          jsonlLines[f] = JSON.stringify({
            frame: f,
            sec: round6(pts[f]),
            segments: segLabels,
            events: evtLabels,
            objects,
          });
        }
        await emitFile(path.join('per-frame-jsonl', `${stem}.jsonl`), jsonlLines.length > 0 ? `${jsonlLines.join('\n')}\n` : '');
      }

      step++;
      onProgress?.(step, totalSteps);
    }

    // 4. AVA CSV + label_map.pbtxt (shared action label map across all videos)
    if (wanted.has('ava')) {
      checkAbort();
      const actionLabels = [
        ...new Set(named.flatMap(({ tracks }) => tracks.flatMap((t) => t.actions.map((a) => a.label)))),
      ].sort((a, b) => a.localeCompare(b));
      const actionIdByName = new Map(actionLabels.map((name, i) => [name, i + 1]));

      const pbtxt = actionLabels
        .map((name, i) => `item {\n  name: "${pbtxtEsc(name)}"\n  id: ${i + 1}\n}`)
        .join('\n');
      await emitFile(path.join('ava', 'label_map.pbtxt'), pbtxt ? `${pbtxt}\n` : '');

      /** @type {string[]} */
      const avaRows = [];
      for (const { item, videoId, tracks } of named) {
        const { pts, video } = item;
        if (pts.length === 0 || video.width <= 0 || video.height <= 0) continue;
        const firstSec = Math.max(0, Math.ceil(pts[0] - 1e-9));
        const lastSec = Math.floor(pts[pts.length - 1] + 1e-9);
        for (let t = firstSec; t <= lastSec; t++) {
          const f = frameAtOrBefore(pts, t);
          if (f < 0) continue;
          for (const tr of tracks) {
            const box = boxAt(tr, f);
            if (!box) continue;
            const nx1 = clamp01(box[0] / video.width).toFixed(3);
            const ny1 = clamp01(box[1] / video.height).toFixed(3);
            const nx2 = clamp01(box[2] / video.width).toFixed(3);
            const ny2 = clamp01(box[3] / video.height).toFixed(3);
            const emittedActions = new Set();
            for (const a of tr.actions) {
              if (a.start <= f && f <= a.end) {
                const aid = actionIdByName.get(a.label);
                if (aid === undefined || emittedActions.has(aid)) continue;
                emittedActions.add(aid);
                avaRows.push(`${csvCell(videoId)},${t},${nx1},${ny1},${nx2},${ny2},${aid},${tr.id}`);
              }
            }
          }
        }
      }
      await emitFile(path.join('ava', 'ava.csv'), avaRows.length > 0 ? `${avaRows.join('\n')}\n` : '');
    }

    onProgress?.(totalSteps, totalSteps);
    return {
      dir,
      written,
      files: named.length,
      segments: totalSegments,
      events: totalEvents,
      tracks: totalTracks,
      pending: totalPending,
      openEndedTracks: totalOpenEndedTracks,
    };
  } catch (err) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}
