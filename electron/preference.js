// Preference / RLHF data core (module `text-multimodal`, slot `preference`; Electron-free, tests: preference.test.js).
// Reads JSONL/JSON prompt-response datasets (generic, TRL DPO standard & conversational, OpenAI preference JSONL,
// Anthropic HH-RLHF) using a streaming byte-offset index (max 200,000 records). Sidecar labels live next to the source
// file as `<file name>.pref.json` with deterministic seeded side shuffling, conflict/foreign-JSON protection, unknown
// field preservation, atomic temp+rename writes, model hook validation, and 7 RLHF/SFT export formats.
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const FORMAT = 'veri-etiketleme-preference';
export const PREF_TASKS = ['pairwise', 'ranking', 'rating', 'critique'];
export const DEFAULT_ASPECTS = ['helpfulness', 'correctness', 'coherence', 'complexity', 'verbosity'];
export const DEFAULT_SCALE = { min: 0, max: 4 };
export const MAX_RECORDS = 200_000;
export const MAX_RUBRIC_BYTES = 512 * 1024;
export const MAX_CANDIDATES = 8;
export const MAX_TEXT = 2_000_000;
export const MAX_RATIONALE = 50_000;
export const MAX_TAGS = 32;
export const MAX_TAG_LEN = 64;
export const MAX_ASPECTS = 20;
export const MAX_ASPECT_LEN = 64;
export const EXPORT_FORMATS = [
  'trl-dpo',
  'trl-dpo-chat',
  'trl-kto',
  'trl-reward',
  'openai-dpo',
  'helpsteer2',
  'sft',
];

/** @typedef {'generic' | 'trl-dpo' | 'trl-dpo-chat' | 'openai-dpo' | 'hh-rlhf'} DatasetFormat */
/** @typedef {{ role: string, content: string }} ChatMessage */
/** @typedef {{ id: string, text: string, model: string | null }} Candidate */
/** @typedef {{ itemId: string, format: DatasetFormat, prompt: string | ChatMessage[], candidates: Candidate[], meta?: Record<string, unknown> }} ParsedRecord */
/** @typedef {{ itemId: string, offset: number, length: number, candidateCount: number, preview: string }} IndexEntry */
/** @typedef {{ id: string, rank: number, bad: boolean }} RankEntry */
/** @typedef {{ modelId: string, modelVersion: string, winnerId?: string | null, strength?: number | null, ranking?: RankEntry[] | null, ratings?: Record<string, Record<string, number>> | null, rationale?: string | null, score?: number | null }} PrefSuggestion */
/** @typedef {{
 *   displayOrder: string[],
 *   blindRevealed: boolean,
 *   decision: string | null,
 *   winnerId: string | null,
 *   strength: number | null,
 *   ranking: RankEntry[],
 *   ratings: Record<string, Record<string, number>>,
 *   tags: string[],
 *   rationale: string,
 *   editedResponse: string | null,
 *   source: 'manual' | 'auto',
 *   review: 'accepted' | 'pending',
 *   updatedAt: string,
 *   suggestion?: PrefSuggestion | null,
 * }} PrefItemLabel */

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} v @returns {v is string} */
const nonEmptyStr = (v) => typeof v === 'string' && v.trim() !== '';
/** @param {unknown} v @returns {v is number} */
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** Sidecar path: `<file name>.pref.json` next to the dataset file (avoids .json vs .jsonl collision). @param {string} datasetPath */
export const sidecarPath = (datasetPath) => `${datasetPath}.pref.json`;

/** Default rubric path next to the dataset file. @param {string} datasetPath */
export const defaultRubricPath = (datasetPath) => `${datasetPath}.rubric.md`;

/** Generates a random 8-hex-character shuffle seed. */
export const makeShuffleSeed = () => randomBytes(4).toString('hex');

/**
 * Deterministic shuffle of candidate IDs for a given `(seed, itemId)`.
 * Uses SHA-256 derived 32-bit unsigned integers in Fisher-Yates so 2-candidate splits are unbiased (45-55%)
 * and 100% reproducible across sessions and platforms.
 * @param {string[]} ids
 * @param {string} seed
 * @param {string} itemId
 * @returns {string[]}
 */
export function deterministicOrder(ids, seed, itemId) {
  const out = [...ids];
  if (out.length <= 1) return out;
  const digest = createHash('sha256').update(`${seed}\0${itemId}`).digest();
  for (let i = out.length - 1; i > 0; i--) {
    const off = ((out.length - 1 - i) * 4) % (digest.length - 4);
    const r = digest.readUInt32BE(off);
    const j = r % (i + 1);
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

// ---------- Rubric loading & front matter parsing ----------

/**
 * Parses optional `aspects: a, b, c` from Markdown front matter (`--- ... ---`) or top header lines.
 * Returns null if no valid aspects line is present.
 * @param {string} text
 * @returns {string[] | null}
 */
export function parseRubricAspects(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const clean = text.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/);
  /** @type {string[]} */
  let headerLines = [];
  if (lines[0]?.trim() === '---') {
    const endIdx = lines.findIndex((ln, i) => i > 0 && (ln.trim() === '---' || ln.trim() === '...'));
    if (endIdx > 0) headerLines = lines.slice(1, endIdx);
  } else {
    for (const ln of lines) {
      if (ln.trim() === '') break;
      headerLines.push(ln);
      if (headerLines.length >= 20) break;
    }
  }
  for (const ln of headerLines) {
    const m = /^aspects\s*:\s*(.+)$/i.exec(ln.trim());
    if (!m) continue;
    let raw = m[1].trim();
    if (raw.startsWith('[') && raw.endsWith(']')) raw = raw.slice(1, -1);
    const parts = raw
      .split(',')
      .map((s) => s.trim().replace(/^['"]|['"]$/g, '').trim())
      .filter((s) => s.length > 0 && s.length <= MAX_ASPECT_LEN);
    const uniq = [...new Set(parts)].slice(0, MAX_ASPECTS);
    if (uniq.length > 0) return uniq;
  }
  return null;
}

/**
 * Reads a rubric `.md` or `.txt` file (max 512 KB UTF-8).
 * Throws `RUBRIC_TOO_LARGE` or `RUBRIC_UNREADABLE`.
 * @param {string} filePath
 */
export async function readRubricFile(filePath) {
  let info;
  try {
    info = await stat(filePath);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return null;
    throw new Error('RUBRIC_UNREADABLE');
  }
  if (!info.isFile()) throw new Error('RUBRIC_UNREADABLE');
  if (info.size > MAX_RUBRIC_BYTES) throw new Error('RUBRIC_TOO_LARGE');
  try {
    const buf = await readFile(filePath);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, '');
    const aspects = parseRubricAspects(text);
    return { name: path.basename(filePath), text, aspects };
  } catch {
    throw new Error('RUBRIC_UNREADABLE');
  }
}

// ---------- Dataset format detection & record parsing ----------

/** @param {unknown} v @returns {ChatMessage[] | null} */
function normalizeMessages(v) {
  if (!Array.isArray(v) || v.length === 0) return null;
  /** @type {ChatMessage[]} */
  const out = [];
  for (const item of v) {
    if (!isRecord(item) || typeof item.role !== 'string' || typeof item.content !== 'string') return null;
    const role = item.role.trim();
    if (!role || role.length > 64) return null;
    out.push({ role, content: item.content });
  }
  return out;
}

/**
 * Splits an HH-RLHF `(chosen, rejected)` transcript pair into a shared prompt (chat messages if Human/Assistant
 * markers exist, else plain prefix string) and the two divergent response strings.
 * Snaps back to the last `\n\nAssistant:` marker inside the common prefix so responses never start mid-word.
 * @param {string} chosen
 * @param {string} rejected
 * @returns {{ prompt: string | ChatMessage[], c1: string, c2: string } | null}
 */
function splitHhRlhf(chosen, rejected) {
  let i = 0;
  const maxLen = Math.min(chosen.length, rejected.length);
  while (i < maxLen && chosen.charCodeAt(i) === rejected.charCodeAt(i)) i++;
  const common = chosen.slice(0, i);

  // Look for the last Assistant turn marker inside the shared prefix.
  const assistantRe = /(?:^|\n\n)Assistant:[ \t]*/g;
  /** @type {RegExpExecArray | null} */
  let lastAssistant = null;
  let m;
  while ((m = assistantRe.exec(common)) !== null) lastAssistant = m;

  if (lastAssistant) {
    const splitAt = lastAssistant.index + lastAssistant[0].length;
    const prefixBeforeAssistant = chosen.slice(0, lastAssistant.index);
    const c1 = chosen.slice(splitAt).trim();
    const c2 = rejected.slice(splitAt).trim();
    // Parse Human:/Assistant: turns from prefixBeforeAssistant into chat messages.
    const turnRe = /(?:^|\n\n)(Human|Assistant):[ \t]*/g;
    /** @type {{ role: string, start: number, contentStart: number }[]} */
    const markers = [];
    let tm;
    while ((tm = turnRe.exec(prefixBeforeAssistant)) !== null) {
      markers.push({
        role: tm[1] === 'Human' ? 'user' : 'assistant',
        start: tm.index,
        contentStart: tm.index + tm[0].length,
      });
    }
    if (markers.length > 0) {
      /** @type {ChatMessage[]} */
      const messages = [];
      for (let k = 0; k < markers.length; k++) {
        const end = k + 1 < markers.length ? markers[k + 1].start : prefixBeforeAssistant.length;
        messages.push({ role: markers[k].role, content: prefixBeforeAssistant.slice(markers[k].contentStart, end).trim() });
      }
      return { prompt: messages, c1, c2 };
    }
    return { prompt: prefixBeforeAssistant.trim(), c1, c2 };
  }

  // No Assistant: marker — snap common prefix to a whitespace/newline boundary if splitting mid-word.
  let splitAt = i;
  if (splitAt > 0 && splitAt < chosen.length && splitAt < rejected.length) {
    const prevCh = chosen[splitAt - 1];
    if (!/\s/.test(prevCh)) {
      const lastWs = Math.max(common.lastIndexOf('\n'), common.lastIndexOf(' '));
      if (lastWs >= 0) splitAt = lastWs + 1;
    }
  }
  const prompt = chosen.slice(0, splitAt).trim();
  const c1 = chosen.slice(splitAt).trim();
  const c2 = rejected.slice(splitAt).trim();
  if (!c1 && !c2) return null;
  return { prompt, c1, c2 };
}

/**
 * Extracts a single assistant text string from a chat message array (OpenAI preferred_output / TRL DPO chat).
 * @param {unknown} v
 * @returns {string | null}
 */
function messageListToText(v) {
  if (typeof v === 'string') return v;
  const msgs = normalizeMessages(v);
  if (!msgs) return null;
  return msgs.map((m) => m.content).join('\n\n');
}

/**
 * Parses one raw JSON object into a normalized `ParsedRecord`, or returns null if invalid.
 * Original `chosen`/`rejected` or `preferred_output` info is stored ONLY in `meta` (never exposed as a UI hint).
 * @param {unknown} raw
 * @param {number} fallbackIndex 0-based index
 * @returns {ParsedRecord | null}
 */
export function parseRecord(raw, fallbackIndex) {
  if (!isRecord(raw)) return null;
  const rawId =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim().slice(0, 128)
      : typeof raw.id === 'number' && Number.isFinite(raw.id)
        ? String(raw.id)
        : `item_${fallbackIndex + 1}`;

  // 1. OpenAI preference JSONL: { input: { messages }, preferred_output, non_preferred_output }
  if (isRecord(raw.input) && 'preferred_output' in raw && 'non_preferred_output' in raw) {
    const promptMsgs = normalizeMessages(raw.input.messages);
    const prefText = messageListToText(raw.preferred_output);
    const nonPrefText = messageListToText(raw.non_preferred_output);
    if (!promptMsgs || prefText === null || nonPrefText === null) return null;
    return {
      itemId: rawId,
      format: 'openai-dpo',
      prompt: promptMsgs,
      candidates: [
        { id: 'c1', text: prefText, model: null },
        { id: 'c2', text: nonPrefText, model: null },
      ],
      meta: { originalChosenId: 'c1' },
    };
  }

  // 2. Generic: { id?, prompt (string or chat messages), responses (or candidates): [string | { id?, text, model? }] }
  const respArr = Array.isArray(raw.responses) ? raw.responses : Array.isArray(raw.candidates) ? raw.candidates : null;
  if (respArr && ('prompt' in raw || 'instruction' in raw)) {
    const rawPrompt = 'prompt' in raw ? raw.prompt : raw.instruction;
    const prompt = typeof rawPrompt === 'string' ? rawPrompt : normalizeMessages(rawPrompt);
    if (prompt === null) return null;
    if (respArr.length < 2 || respArr.length > MAX_CANDIDATES) return null;
    /** @type {Candidate[]} */
    const candidates = [];
    const usedIds = new Set();
    for (let i = 0; i < respArr.length; i++) {
      const entry = respArr[i];
      let text = '';
      /** @type {string | null} */
      let model = null;
      let cid = `c${i + 1}`;
      if (typeof entry === 'string') {
        text = entry;
      } else if (isRecord(entry) && typeof entry.text === 'string') {
        text = entry.text;
        if (typeof entry.model === 'string' && entry.model.trim()) model = entry.model.trim().slice(0, 128);
        if (typeof entry.id === 'string' && entry.id.trim() && entry.id.length <= 64 && !usedIds.has(entry.id.trim())) {
          cid = entry.id.trim();
        }
      } else {
        return null;
      }
      while (usedIds.has(cid)) cid = `${cid}_`;
      usedIds.add(cid);
      candidates.push({ id: cid, text, model });
    }
    return { itemId: rawId, format: 'generic', prompt, candidates };
  }

  // 3. TRL DPO (standard and conversational) & HH-RLHF
  if ('chosen' in raw && 'rejected' in raw) {
    // 3a. Conversational TRL DPO with explicit prompt messages
    if ('prompt' in raw && Array.isArray(raw.prompt)) {
      const promptMsgs = normalizeMessages(raw.prompt);
      const chosenText = messageListToText(raw.chosen);
      const rejectedText = messageListToText(raw.rejected);
      if (!promptMsgs || chosenText === null || rejectedText === null) return null;
      return {
        itemId: rawId,
        format: 'trl-dpo-chat',
        prompt: promptMsgs,
        candidates: [
          { id: 'c1', text: chosenText, model: null },
          { id: 'c2', text: rejectedText, model: null },
        ],
        meta: { originalChosenId: 'c1' },
      };
    }
    // 3b. Conversational TRL DPO / Reward with implicit prompt (chosen/rejected are message arrays)
    if (!('prompt' in raw) && Array.isArray(raw.chosen) && Array.isArray(raw.rejected)) {
      const cMsgs = normalizeMessages(raw.chosen);
      const rMsgs = normalizeMessages(raw.rejected);
      if (!cMsgs || !rMsgs || cMsgs.length < 2 || rMsgs.length < 2) return null;
      let prefixLen = 0;
      const minLen = Math.min(cMsgs.length - 1, rMsgs.length - 1);
      while (
        prefixLen < minLen &&
        cMsgs[prefixLen].role === rMsgs[prefixLen].role &&
        cMsgs[prefixLen].content === rMsgs[prefixLen].content
      ) {
        prefixLen++;
      }
      if (prefixLen === 0) return null;
      const promptMsgs = cMsgs.slice(0, prefixLen);
      const chosenText = cMsgs.slice(prefixLen).map((m) => m.content).join('\n\n');
      const rejectedText = rMsgs.slice(prefixLen).map((m) => m.content).join('\n\n');
      return {
        itemId: rawId,
        format: 'trl-dpo-chat',
        prompt: promptMsgs,
        candidates: [
          { id: 'c1', text: chosenText, model: null },
          { id: 'c2', text: rejectedText, model: null },
        ],
        meta: { originalChosenId: 'c1' },
      };
    }
    // 3c. Standard TRL DPO: prompt (string) + chosen (string) + rejected (string)
    if (typeof raw.prompt === 'string' && typeof raw.chosen === 'string' && typeof raw.rejected === 'string') {
      return {
        itemId: rawId,
        format: 'trl-dpo',
        prompt: raw.prompt,
        candidates: [
          { id: 'c1', text: raw.chosen, model: null },
          { id: 'c2', text: raw.rejected, model: null },
        ],
        meta: { originalChosenId: 'c1' },
      };
    }
    // 3d. HH-RLHF: chosen (string) + rejected (string), no prompt -> shared prefix becomes prompt
    if (!('prompt' in raw) && typeof raw.chosen === 'string' && typeof raw.rejected === 'string') {
      const split = splitHhRlhf(raw.chosen, raw.rejected);
      if (!split) return null;
      return {
        itemId: rawId,
        format: 'hh-rlhf',
        prompt: split.prompt,
        candidates: [
          { id: 'c1', text: split.c1, model: null },
          { id: 'c2', text: split.c2, model: null },
        ],
        meta: { originalChosenId: 'c1' },
      };
    }
  }

  return null;
}

/** Short single-line preview of a prompt for the sidebar item list. @param {string | ChatMessage[]} prompt */
export function promptPreview(prompt) {
  const s =
    typeof prompt === 'string'
      ? prompt
      : prompt
          .slice()
          .reverse()
          .find((m) => m.role === 'user')?.content ?? prompt[prompt.length - 1]?.content ?? '';
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > 90 ? `${flat.slice(0, 89)}…` : flat;
}

/** Converts a prompt (string or chat messages) into a single string for standard text exports. @param {string | ChatMessage[]} prompt */
export function promptToString(prompt) {
  if (typeof prompt === 'string') return prompt;
  if (prompt.length === 1 && prompt[0].role === 'user') return prompt[0].content;
  return prompt.map((m) => `${m.role}: ${m.content}`).join('\n\n');
}

/** Converts a prompt (string or chat messages) into a chat messages array for conversational exports. @param {string | ChatMessage[]} prompt @returns {ChatMessage[]} */
export function promptToMessages(prompt) {
  if (Array.isArray(prompt)) return prompt.map((m) => ({ role: m.role, content: m.content }));
  return [{ role: 'user', content: prompt }];
}

/**
 * Indexes a `.jsonl` or `.json` dataset file.
 * For JSONL (and non-array `.json`), streams bytes to record exact `(offset, length)` byte offsets without holding
 * full record bodies in memory. For JSON arrays (`[...]`), parses the array once and caches records.
 * Limits to `limit` (default `MAX_RECORDS` = 200,000); extra valid records set `truncated: true`.
 * Invalid/unparseable lines are counted in `badLines` and skipped.
 * Throws `PREF_UNREADABLE` or `PREF_NO_RECORDS`.
 * @param {string} filePath
 * @param {{ limit?: number }} [options]
 */
export async function indexDataset(filePath, { limit = MAX_RECORDS } = {}) {
  let fileStat;
  try {
    fileStat = await stat(filePath);
  } catch {
    throw new Error('PREF_UNREADABLE');
  }
  if (!fileStat.isFile()) throw new Error('PREF_UNREADABLE');

  // Peek first non-whitespace byte (skipping optional UTF-8 BOM) to distinguish JSON array vs JSONL.
  let isJsonArray = false;
  if (fileStat.size > 0) {
    let fh;
    try {
      fh = await open(filePath, 'r');
      const head = Buffer.alloc(Math.min(4096, fileStat.size));
      const { bytesRead } = await fh.read(head, 0, head.length, 0);
      let pos = 0;
      if (bytesRead >= 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) pos = 3;
      while (pos < bytesRead && (head[pos] === 0x20 || head[pos] === 0x09 || head[pos] === 0x0a || head[pos] === 0x0d)) pos++;
      isJsonArray = pos < bytesRead && head[pos] === 0x5b; // '['
    } catch {
      throw new Error('PREF_UNREADABLE');
    } finally {
      await fh?.close().catch(() => {});
    }
  }

  /** @type {IndexEntry[]} */
  const entries = [];
  /** @type {DatasetFormat | null} */
  let formatDetected = null;
  let badLines = 0;
  let truncated = false;
  const seenIds = new Set();

  /** @param {string} id */
  const uniqueId = (id) => {
    let out = id;
    let n = 2;
    while (seenIds.has(out)) out = `${id}#${n++}`;
    seenIds.add(out);
    return out;
  };

  if (isJsonArray) {
    let parsed;
    try {
      const rawText = (await readFile(filePath, 'utf8')).replace(/^\uFEFF/, '');
      parsed = JSON.parse(rawText);
    } catch {
      throw new Error('PREF_INVALID');
    }
    if (!Array.isArray(parsed)) throw new Error('PREF_INVALID');
    /** @type {ParsedRecord[]} */
    const arrayRecords = [];
    for (let i = 0; i < parsed.length; i++) {
      const rec = parseRecord(parsed[i], entries.length);
      if (!rec) {
        badLines++;
        continue;
      }
      if (entries.length >= limit) {
        truncated = true;
        break;
      }
      rec.itemId = uniqueId(rec.itemId);
      if (!formatDetected) formatDetected = rec.format;
      entries.push({
        itemId: rec.itemId,
        offset: -1,
        length: 0,
        candidateCount: rec.candidates.length,
        preview: promptPreview(rec.prompt),
      });
      arrayRecords.push(rec);
    }
    if (entries.length === 0) throw new Error('PREF_NO_RECORDS');
    return {
      kind: /** @type {'json-array'} */ ('json-array'),
      filePath,
      entries,
      arrayRecords,
      formatDetected: /** @type {DatasetFormat} */ (formatDetected),
      badLines,
      truncated,
    };
  }

  // Streaming byte-offset scanner for JSONL
  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath, { highWaterMark: 256 * 1024 });
    let filePos = 0;
    /** @type {Buffer<ArrayBufferLike>} */
    let carry = Buffer.alloc(0);
    let carryStart = 0;
    let lineNum = 0;
    let stopped = false;

    /** @param {Buffer<ArrayBufferLike>} lineBuf @param {number} byteOffset */
    const processLine = (lineBuf, byteOffset) => {
      if (stopped) return;
      let start = 0;
      let end = lineBuf.length;
      if (lineNum === 0 && end >= 3 && lineBuf[0] === 0xef && lineBuf[1] === 0xbb && lineBuf[2] === 0xbf) {
        start = 3;
      }
      if (end > start && lineBuf[end - 1] === 0x0d) end--; // strip \r
      lineNum++;
      // Skip blank/whitespace-only lines without counting them as bad lines.
      let allWs = true;
      for (let k = start; k < end; k++) {
        const b = lineBuf[k];
        if (b !== 0x20 && b !== 0x09 && b !== 0x0d) {
          allWs = false;
          break;
        }
      }
      if (allWs) return;

      let obj;
      try {
        obj = JSON.parse(lineBuf.subarray(start, end).toString('utf8'));
      } catch {
        badLines++;
        return;
      }
      const rec = parseRecord(obj, entries.length);
      if (!rec) {
        badLines++;
        return;
      }
      if (entries.length >= limit) {
        truncated = true;
        stopped = true;
        stream.destroy();
        return;
      }
      rec.itemId = uniqueId(rec.itemId);
      if (!formatDetected) formatDetected = rec.format;
      entries.push({
        itemId: rec.itemId,
        offset: byteOffset + start,
        length: end - start,
        candidateCount: rec.candidates.length,
        preview: promptPreview(rec.prompt),
      });
    };

    stream.on('data', (chunk) => {
      const buf = /** @type {Buffer} */ (chunk);
      let scan = 0;
      let nl = buf.indexOf(0x0a, scan);
      while (nl !== -1 && !stopped) {
        const slice = buf.subarray(scan, nl);
        if (carry.length > 0) {
          processLine(Buffer.concat([carry, slice]), carryStart);
          carry = Buffer.alloc(0);
        } else {
          processLine(slice, filePos + scan);
        }
        scan = nl + 1;
        nl = buf.indexOf(0x0a, scan);
      }
      if (!stopped && scan < buf.length) {
        const rem = buf.subarray(scan);
        if (carry.length === 0) carryStart = filePos + scan;
        carry = carry.length > 0 ? Buffer.concat([carry, rem]) : Buffer.from(rem);
      }
      filePos += buf.length;
    });
    stream.on('end', () => {
      if (!stopped && carry.length > 0) processLine(carry, carryStart);
      resolve(undefined);
    });
    stream.on('close', () => {
      if (stopped) resolve(undefined);
    });
    stream.on('error', () => reject(new Error('PREF_UNREADABLE')));
  });

  if (entries.length === 0) throw new Error('PREF_NO_RECORDS');
  return {
    kind: /** @type {'jsonl'} */ ('jsonl'),
    filePath,
    entries,
    arrayRecords: /** @type {ParsedRecord[] | null} */ (null),
    formatDetected: /** @type {DatasetFormat} */ (/** @type {DatasetFormat | null} */ (formatDetected)),
    badLines,
    truncated,
  };
}

/**
 * Reads a single parsed record by index from an indexed dataset.
 * For JSONL datasets, seeks directly to `(offset, length)` so memory stays O(1).
 * @param {Awaited<ReturnType<typeof indexDataset>>} indexed
 * @param {number} index
 * @returns {Promise<ParsedRecord>}
 */
export async function readIndexedRecord(indexed, index) {
  if (!Number.isInteger(index) || index < 0 || index >= indexed.entries.length) {
    throw new Error('PREF_BAD_REQUEST');
  }
  if (indexed.kind === 'json-array' && indexed.arrayRecords) {
    return indexed.arrayRecords[index];
  }
  const entry = indexed.entries[index];
  let fh;
  try {
    fh = await open(indexed.filePath, 'r');
    const buf = Buffer.alloc(entry.length);
    const { bytesRead } = await fh.read(buf, 0, entry.length, entry.offset);
    if (bytesRead !== entry.length) throw new Error('PREF_UNREADABLE');
    const obj = JSON.parse(buf.toString('utf8'));
    const rec = parseRecord(obj, index);
    if (!rec) throw new Error('PREF_UNREADABLE');
    rec.itemId = entry.itemId;
    return rec;
  } catch (err) {
    if (err instanceof Error && err.message === 'PREF_BAD_REQUEST') throw err;
    throw new Error('PREF_UNREADABLE');
  } finally {
    await fh?.close().catch(() => {});
  }
}

// ---------- Sidecar read / validate / write (LABEL_INVALID, LABEL_CONFLICT, unknown fields) ----------

/** @param {string} text */
function parseSidecarText(text) {
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('LABEL_INVALID');
  }
  if (!isRecord(data) || data.format !== FORMAT || !isRecord(data.items)) {
    throw new Error('LABEL_INVALID');
  }
  return /** @type {Record<string, unknown> & { items: Record<string, unknown> }} */ (data);
}

/** @param {string} file */
async function readCurrentSidecar(file) {
  try {
    // stat before read: a change in between makes stamp older than content, so conflict triggers rather than overwriting.
    const info = await stat(file);
    const stamp = `${info.mtimeMs}:${info.size}`;
    return { stamp, data: parseSidecarText(await readFile(file, 'utf8')) };
  } catch (err) {
    if (err instanceof Error && err.message === 'LABEL_INVALID') throw err;
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return { stamp: null, data: null };
    throw new Error('LABEL_UNREADABLE');
  }
}

/**
 * Normalizes a stored item label record, or returns null if malformed.
 * @param {unknown} raw
 * @returns {PrefItemLabel | null}
 */
function normalizeItemLabel(raw) {
  if (!isRecord(raw)) return null;
  const displayOrder = Array.isArray(raw.displayOrder) && raw.displayOrder.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 64)
    ? [...new Set(/** @type {string[]} */ (raw.displayOrder))]
    : [];
  const blindRevealed = raw.blindRevealed === true;

  /** @type {string | null} */
  let decision = null;
  if (raw.decision !== undefined && raw.decision !== null) {
    if (typeof raw.decision !== 'string' || !raw.decision.trim() || raw.decision.length > 64) return null;
    if (raw.decision === 'left' || raw.decision === 'right') return null; // never left/right as stored meaning
    decision = raw.decision;
  }

  /** @type {string | null} */
  let winnerId = null;
  if (raw.winnerId !== undefined && raw.winnerId !== null) {
    if (typeof raw.winnerId !== 'string' || !raw.winnerId.trim() || raw.winnerId.length > 64) return null;
    winnerId = raw.winnerId;
  }

  /** @type {number | null} */
  let strength = null;
  if (raw.strength !== undefined && raw.strength !== null) {
    if (!Number.isInteger(raw.strength) || Number(raw.strength) < -3 || Number(raw.strength) > 3) return null;
    strength = Number(raw.strength);
  }

  /** @type {RankEntry[]} */
  const ranking = [];
  if (raw.ranking !== undefined && raw.ranking !== null) {
    if (!Array.isArray(raw.ranking) || raw.ranking.length > MAX_CANDIDATES) return null;
    const seenRankIds = new Set();
    for (const r of raw.ranking) {
      if (!isRecord(r) || typeof r.id !== 'string' || !r.id || r.id.length > 64 || seenRankIds.has(r.id)) return null;
      if (!Number.isInteger(r.rank) || Number(r.rank) < 1 || Number(r.rank) > MAX_CANDIDATES) return null;
      seenRankIds.add(r.id);
      ranking.push({ id: r.id, rank: Number(r.rank), bad: r.bad === true });
    }
  }

  /** @type {Record<string, Record<string, number>>} */
  const ratings = {};
  if (raw.ratings !== undefined && raw.ratings !== null) {
    if (!isRecord(raw.ratings)) return null;
    for (const [cid, scores] of Object.entries(raw.ratings)) {
      if (!cid || cid.length > 64 || !isRecord(scores)) return null;
      /** @type {Record<string, number>} */
      const cleanScores = {};
      for (const [aspect, val] of Object.entries(scores)) {
        if (!aspect || aspect.length > MAX_ASPECT_LEN) return null;
        if (!Number.isInteger(val) || Number(val) < 0 || Number(val) > 4) return null;
        cleanScores[aspect] = Number(val);
      }
      if (Object.keys(cleanScores).length > 0) ratings[cid] = cleanScores;
    }
  }

  /** @type {string[]} */
  const tags = [];
  if (raw.tags !== undefined && raw.tags !== null) {
    if (!Array.isArray(raw.tags) || raw.tags.length > MAX_TAGS) return null;
    const seenTags = new Set();
    for (const t of raw.tags) {
      if (typeof t !== 'string') return null;
      const clean = t.trim();
      if (!clean || clean.length > MAX_TAG_LEN) return null;
      if (!seenTags.has(clean)) {
        seenTags.add(clean);
        tags.push(clean);
      }
    }
  }

  const rationale = raw.rationale === undefined || raw.rationale === null ? '' : raw.rationale;
  if (typeof rationale !== 'string' || rationale.length > MAX_RATIONALE) return null;

  /** @type {string | null} */
  let editedResponse = null;
  if (raw.editedResponse !== undefined && raw.editedResponse !== null) {
    if (typeof raw.editedResponse !== 'string' || raw.editedResponse.length > MAX_TEXT) return null;
    editedResponse = raw.editedResponse;
  }

  const source = raw.source === undefined ? 'manual' : raw.source;
  const review = raw.review === undefined ? 'accepted' : raw.review;
  if ((source !== 'manual' && source !== 'auto') || (review !== 'accepted' && review !== 'pending')) return null;

  const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString();

  /** @type {PrefSuggestion | null | undefined} */
  let suggestion = undefined;
  if (raw.suggestion !== undefined && raw.suggestion !== null && isRecord(raw.suggestion)) {
    suggestion = /** @type {PrefSuggestion} */ (raw.suggestion);
  }

  return {
    displayOrder,
    blindRevealed,
    decision,
    winnerId,
    strength,
    ranking,
    ratings,
    tags,
    rationale,
    editedResponse,
    source,
    review,
    updatedAt,
    ...(suggestion !== undefined ? { suggestion } : {}),
  };
}

/**
 * True when an item label contains any substantive annotation worth persisting.
 * @param {PrefItemLabel} label
 */
export function isLabelNonEmpty(label) {
  return (
    label.decision !== null ||
    label.winnerId !== null ||
    label.ranking.length > 0 ||
    Object.keys(label.ratings).length > 0 ||
    label.tags.length > 0 ||
    label.rationale.trim() !== '' ||
    (label.editedResponse !== null && label.editedResponse.trim() !== '') ||
    Boolean(label.suggestion)
  );
}

/**
 * Reads the sidecar file `<datasetPath>.pref.json`.
 * Returns default empty session state (`stamp: null`) if the sidecar does not exist yet.
 * Throws `LABEL_INVALID` for foreign/malformed JSON or `LABEL_UNREADABLE` for I/O errors.
 * @param {string} datasetPath
 */
export async function readSidecar(datasetPath) {
  const file = sidecarPath(datasetPath);
  const { stamp, data } = await readCurrentSidecar(file);
  if (!data) {
    return {
      stamp: null,
      shuffleSeed: makeShuffleSeed(),
      annotatorId: 'local-default',
      rubricFile: /** @type {string | null} */ (null),
      aspects: [...DEFAULT_ASPECTS],
      scale: { ...DEFAULT_SCALE },
      items: /** @type {Record<string, PrefItemLabel>} */ ({}),
      keptItems: 0,
    };
  }
  const shuffleSeed = nonEmptyStr(data.shuffleSeed) && data.shuffleSeed.length <= 64 ? data.shuffleSeed.trim() : makeShuffleSeed();
  const annotatorId = nonEmptyStr(data.annotatorId) && data.annotatorId.length <= 64 ? data.annotatorId.trim() : 'local-default';
  const rubricFile = nonEmptyStr(data.rubricFile) ? data.rubricFile.trim() : null;
  const aspects =
    Array.isArray(data.aspects) && data.aspects.length > 0 && data.aspects.length <= MAX_ASPECTS && data.aspects.every((a) => nonEmptyStr(a) && a.length <= MAX_ASPECT_LEN)
      ? [...new Set(/** @type {string[]} */ (data.aspects).map((a) => a.trim()))]
      : [...DEFAULT_ASPECTS];

  /** @type {Record<string, PrefItemLabel>} */
  const items = {};
  let keptItems = 0;
  for (const [id, rawItem] of Object.entries(data.items)) {
    const norm = normalizeItemLabel(rawItem);
    if (norm) items[id] = norm;
    else keptItems++;
  }
  return {
    stamp,
    shuffleSeed,
    annotatorId,
    rubricFile,
    aspects,
    scale: { ...DEFAULT_SCALE },
    items,
    keptItems,
  };
}

/**
 * Validates a save patch from the renderer against the actual item's candidate IDs.
 * Throws `PREF_BAD_REQUEST` on any invalid value.
 * @param {unknown} patch
 * @param {string[]} validCandidateIds
 * @returns {PrefItemLabel | null} returns null if patch clears the item completely
 */
export function checkPreferenceEdit(patch, validCandidateIds) {
  const bad = () => new Error('PREF_BAD_REQUEST');
  if (!isRecord(patch)) throw bad();
  const candSet = new Set(validCandidateIds);
  const norm = normalizeItemLabel({ ...patch, updatedAt: new Date().toISOString() });
  if (!norm) throw bad();

  if (norm.displayOrder.length > 0) {
    if (norm.displayOrder.length !== validCandidateIds.length || !norm.displayOrder.every((id) => candSet.has(id))) {
      throw bad();
    }
  }
  if (norm.decision !== null) {
    const special = norm.decision === 'tie' || norm.decision === 'both_bad' || norm.decision === 'skip';
    if (!special && !candSet.has(norm.decision)) throw bad();
  }
  if (norm.winnerId !== null && !candSet.has(norm.winnerId)) throw bad();
  if (norm.decision && norm.decision !== 'tie' && norm.decision !== 'both_bad' && norm.decision !== 'skip') {
    // Keep decision and winnerId consistent
    norm.winnerId = norm.decision;
  } else if (norm.decision === 'tie' || norm.decision === 'both_bad' || norm.decision === 'skip') {
    norm.winnerId = null;
  }
  for (const r of norm.ranking) {
    if (!candSet.has(r.id)) throw bad();
  }
  for (const cid of Object.keys(norm.ratings)) {
    if (!candSet.has(cid)) throw bad();
  }

  return isLabelNonEmpty(norm) ? norm : null;
}

/**
 * Atomically writes one item's label update into `<datasetPath>.pref.json`.
 * Re-reads the file before writing: if `stamp` changed (or file appeared/disappeared), throws `LABEL_CONFLICT`.
 * Preserves unknown top-level fields and unknown fields on existing items (including unreadable items).
 * Never creates a file if there are no labeled items.
 * @param {string} datasetPath
 * @param {{
 *   stamp: string | null,
 *   itemId: string,
 *   patch: PrefItemLabel | null,
 *   shuffleSeed: string,
 *   rubricFile?: string | null,
 *   aspects?: string[],
 *   annotatorId?: string,
 * }} edit
 */
export async function writeSidecarItem(datasetPath, edit) {
  const file = sidecarPath(datasetPath);
  const { stamp, data } = await readCurrentSidecar(file).catch((err) => {
    throw err.message === 'LABEL_INVALID' ? err : new Error('LABEL_SAVE_FAILED');
  });
  if (stamp !== edit.stamp) throw new Error('LABEL_CONFLICT');

  /** @type {Record<string, unknown>} */
  const nextItems = data ? { ...data.items } : {};
  if (edit.patch === null) {
    delete nextItems[edit.itemId];
  } else {
    const prevRaw = isRecord(nextItems[edit.itemId]) ? /** @type {Record<string, unknown>} */ (nextItems[edit.itemId]) : {};
    const merged = { ...prevRaw, ...edit.patch };
    if (edit.patch.suggestion === undefined) delete merged.suggestion;
    nextItems[edit.itemId] = merged;
  }

  // Never create an empty sidecar file before the first decision.
  if (!data && Object.keys(nextItems).length === 0) {
    return { stamp: null };
  }

  const out = {
    ...(data ?? {}),
    format: FORMAT,
    version: 1,
    sourceFile: path.basename(datasetPath),
    annotatorId: edit.annotatorId ?? (data && nonEmptyStr(data.annotatorId) ? data.annotatorId : 'local-default'),
    shuffleSeed: data && nonEmptyStr(data.shuffleSeed) ? data.shuffleSeed : edit.shuffleSeed,
    rubricFile: edit.rubricFile !== undefined ? edit.rubricFile : (data?.rubricFile ?? null),
    aspects: edit.aspects && edit.aspects.length > 0 ? edit.aspects : (data?.aspects ?? [...DEFAULT_ASPECTS]),
    scale: data?.scale ?? { ...DEFAULT_SCALE },
    items: nextItems,
  };

  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmp, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
    await rename(tmp, file);
    const info = await stat(file);
    return { stamp: `${info.mtimeMs}:${info.size}` };
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
    throw new Error('LABEL_SAVE_FAILED');
  }
}

// ---------- Model hook contract (report 6.4) ----------

/**
 * Validates preference hook `info` reply:
 * `{ schemaVersion: 1, modelId, modelVersion, runtime?, tasks ⊆ PREF_TASKS (non-empty) }`.
 * @param {unknown} value
 */
export function validatePrefInfo(value) {
  if (isRecord(value) && value.schemaVersion === 1 && typeof value.error === 'string') {
    throw new Error(`HOOK_ERROR:${value.error.replace(/[\r\n]+/g, ' ').trim().slice(0, 300)}`);
  }
  const invalid = () => new Error('HOOK_INVALID_RESPONSE');
  if (!isRecord(value) || value.schemaVersion !== 1) throw invalid();
  if (!nonEmptyStr(value.modelId) || value.modelId.trim().length > 200) throw invalid();
  if (!nonEmptyStr(value.modelVersion) || value.modelVersion.trim().length > 200) throw invalid();
  const { tasks, runtime } = value;
  if (!Array.isArray(tasks) || tasks.length === 0 || !tasks.every((t) => PREF_TASKS.includes(t)) || new Set(tasks).size !== tasks.length) {
    throw invalid();
  }
  if (runtime !== undefined && runtime !== null && (!nonEmptyStr(runtime) || String(runtime).trim().length > 200)) {
    throw invalid();
  }
  return {
    schemaVersion: 1,
    modelId: value.modelId.trim(),
    modelVersion: value.modelVersion.trim(),
    ...(runtime ? { runtime: String(runtime).trim() } : {}),
    tasks: /** @type {('pairwise' | 'ranking' | 'rating' | 'critique')[]} */ (tasks),
  };
}

/**
 * Builds the sanitized predict request per report 6.4:
 * candidates in `displayOrder`, with NO model names (to mitigate self-preference bias).
 * @param {{
 *   itemId: string,
 *   prompt: string | ChatMessage[],
 *   candidates: Candidate[],
 *   displayOrder: string[],
 *   aspects?: string[],
 *   rubricText?: string | null,
 *   tasks: string[],
 * }} params
 */
export function buildHookPredictRequest(params) {
  const byId = new Map(params.candidates.map((c) => [c.id, c]));
  const ordered = params.displayOrder
    .map((id) => byId.get(id))
    .filter((c) => c !== undefined)
    .map((c) => ({ id: c.id, text: c.text }));
  return {
    schemaVersion: 1,
    kind: 'preference',
    itemId: params.itemId,
    prompt: params.prompt,
    candidates: ordered,
    ...(params.aspects && params.aspects.length > 0 ? { aspects: params.aspects } : {}),
    ...(params.rubricText ? { rubricText: params.rubricText } : {}),
    tasks: params.tasks,
  };
}

/**
 * Validates a hook `predict` reply and returns a sanitized `PrefSuggestion`.
 * @param {unknown} reply
 * @param {{ modelId: string, modelVersion: string }} info
 * @param {string[]} validCandidateIds
 * @param {string[]} [validAspects]
 * @returns {PrefSuggestion}
 */
export function checkPrefPrediction(reply, info, validCandidateIds, validAspects = DEFAULT_ASPECTS) {
  if (isRecord(reply) && reply.schemaVersion === 1 && typeof reply.error === 'string') {
    throw new Error(`HOOK_ERROR:${reply.error.replace(/[\r\n]+/g, ' ').trim().slice(0, 300)}`);
  }
  const invalid = () => new Error('HOOK_INVALID_RESPONSE');
  if (!isRecord(reply) || reply.schemaVersion !== 1) throw invalid();
  if (reply.modelId !== info.modelId || reply.modelVersion !== info.modelVersion) throw invalid();
  if (!isRecord(reply.suggestion)) throw invalid();

  const raw = reply.suggestion;
  const candSet = new Set(validCandidateIds);
  const aspectSet = new Set(validAspects);

  /** @type {PrefSuggestion} */
  const out = {
    modelId: info.modelId,
    modelVersion: info.modelVersion,
  };

  if (raw.winnerId !== undefined && raw.winnerId !== null) {
    if (typeof raw.winnerId !== 'string') throw invalid();
    if (raw.winnerId === 'tie' || raw.winnerId === 'both_bad' || candSet.has(raw.winnerId)) {
      out.winnerId = raw.winnerId;
    } else {
      throw invalid();
    }
  }

  if (raw.strength !== undefined && raw.strength !== null) {
    if (!Number.isInteger(raw.strength) || Number(raw.strength) < -3 || Number(raw.strength) > 3) throw invalid();
    out.strength = Number(raw.strength);
  }

  if (raw.ranking !== undefined && raw.ranking !== null) {
    if (!Array.isArray(raw.ranking) || raw.ranking.length === 0) throw invalid();
    /** @type {RankEntry[]} */
    const ranking = [];
    const seen = new Set();
    for (const r of raw.ranking) {
      if (!isRecord(r) || typeof r.id !== 'string' || !candSet.has(r.id) || seen.has(r.id)) throw invalid();
      if (!Number.isInteger(r.rank) || Number(r.rank) < 1 || Number(r.rank) > validCandidateIds.length) throw invalid();
      seen.add(r.id);
      ranking.push({ id: r.id, rank: Number(r.rank), bad: r.bad === true });
    }
    out.ranking = ranking;
  }

  if (raw.ratings !== undefined && raw.ratings !== null) {
    if (!isRecord(raw.ratings)) throw invalid();
    /** @type {Record<string, Record<string, number>>} */
    const ratings = {};
    for (const [cid, scores] of Object.entries(raw.ratings)) {
      if (!candSet.has(cid) || !isRecord(scores)) continue;
      /** @type {Record<string, number>} */
      const clean = {};
      for (const [aspect, val] of Object.entries(scores)) {
        if (!aspectSet.has(aspect)) continue;
        if (Number.isInteger(val) && Number(val) >= 0 && Number(val) <= 4) clean[aspect] = Number(val);
      }
      if (Object.keys(clean).length > 0) ratings[cid] = clean;
    }
    if (Object.keys(ratings).length > 0) out.ratings = ratings;
  }

  if (raw.rationale !== undefined && raw.rationale !== null) {
    if (typeof raw.rationale !== 'string') throw invalid();
    out.rationale = raw.rationale.slice(0, MAX_RATIONALE);
  }

  if (raw.score !== undefined && raw.score !== null) {
    if (!finite(raw.score) || raw.score < 0 || raw.score > 1) throw invalid();
    out.score = raw.score;
  }

  return out;
}

// ---------- Export engine (7 formats, accepted decisions only, original candidates for pairs, SFT for editedResponse) ----------

/**
 * Extracts ordered `(chosenText, rejectedText)` preference pairs from an accepted item label.
 * Uses ORIGINAL candidates only (Decision 4: `editedResponse` goes to `sft.jsonl`, not DPO pairs).
 * For 3+ candidates with `ranking`, expands to all ordered pairs `(a, b)` where `a.rank < b.rank && !a.bad` (ties skipped).
 * @param {ParsedRecord} rec
 * @param {PrefItemLabel} label
 * @returns {{ pairs: { chosen: string, rejected: string }[], skipReason: 'tie' | 'both_bad' | 'skip' | 'unlabeled' | null }}
 */
function extractPairs(rec, label) {
  const byId = new Map(rec.candidates.map((c) => [c.id, c]));

  if (label.decision === 'skip') return { pairs: [], skipReason: 'skip' };
  if (label.decision === 'both_bad') return { pairs: [], skipReason: 'both_bad' };
  if (label.decision === 'tie' && label.ranking.length === 0) return { pairs: [], skipReason: 'tie' };

  // Multi-candidate ranking expansion (3+ candidates, or any explicit ranking with >=2 entries)
  if (label.ranking.length >= 2 && (rec.candidates.length >= 3 || label.decision === null)) {
    const valid = label.ranking.filter((r) => byId.has(r.id));
    if (valid.length < 2) return { pairs: [], skipReason: 'unlabeled' };
    if (valid.every((r) => r.bad)) return { pairs: [], skipReason: 'both_bad' };
    /** @type {{ chosen: string, rejected: string }[]} */
    const pairs = [];
    for (let i = 0; i < valid.length; i++) {
      for (let j = 0; j < valid.length; j++) {
        if (i === j) continue;
        const a = valid[i];
        const b = valid[j];
        if (a.rank < b.rank && !a.bad) {
          const ca = byId.get(a.id);
          const cb = byId.get(b.id);
          if (ca && cb) pairs.push({ chosen: ca.text, rejected: cb.text });
        }
      }
    }
    if (pairs.length === 0) return { pairs: [], skipReason: 'tie' };
    return { pairs, skipReason: null };
  }

  // Pairwise winner
  const winId = label.winnerId ?? (label.decision && byId.has(label.decision) ? label.decision : null);
  if (winId && byId.has(winId)) {
    const winner = byId.get(winId);
    const losers = rec.candidates.filter((c) => c.id !== winId);
    if (winner && losers.length > 0) {
      return {
        pairs: losers.map((l) => ({ chosen: winner.text, rejected: l.text })),
        skipReason: null,
      };
    }
  }

  return { pairs: [], skipReason: 'unlabeled' };
}

/**
 * Extracts TRL KTO `(completion, label)` entries for an accepted item.
 * Winner -> true, loser -> false; both_bad -> every candidate gets false; tie/skip -> skipped.
 * @param {ParsedRecord} rec
 * @param {PrefItemLabel} label
 * @returns {{ entries: { completion: string, label: boolean }[], skipReason: 'tie' | 'skip' | 'unlabeled' | null }}
 */
function extractKto(rec, label) {
  const byId = new Map(rec.candidates.map((c) => [c.id, c]));
  if (label.decision === 'skip') return { entries: [], skipReason: 'skip' };
  if (label.decision === 'both_bad') {
    return {
      entries: rec.candidates.map((c) => ({ completion: c.text, label: false })),
      skipReason: null,
    };
  }
  if (label.decision === 'tie' && label.ranking.length === 0) return { entries: [], skipReason: 'tie' };

  if (label.ranking.length >= 2 && (rec.candidates.length >= 3 || label.decision === null)) {
    const valid = label.ranking.filter((r) => byId.has(r.id));
    if (valid.length < 2) return { entries: [], skipReason: 'unlabeled' };
    if (valid.every((r) => r.bad)) {
      return {
        entries: valid.map((r) => ({ completion: /** @type {Candidate} */ (byId.get(r.id)).text, label: false })),
        skipReason: null,
      };
    }
    const ranks = valid.map((r) => r.rank);
    const minRank = Math.min(...ranks);
    const maxRank = Math.max(...ranks);
    if (minRank === maxRank && valid.every((r) => !r.bad)) {
      return { entries: [], skipReason: 'tie' };
    }
    return {
      entries: valid.map((r) => ({
        completion: /** @type {Candidate} */ (byId.get(r.id)).text,
        label: !r.bad && r.rank === minRank,
      })),
      skipReason: null,
    };
  }

  const winId = label.winnerId ?? (label.decision && byId.has(label.decision) ? label.decision : null);
  if (winId && byId.has(winId)) {
    return {
      entries: rec.candidates.map((c) => ({ completion: c.text, label: c.id === winId })),
      skipReason: null,
    };
  }

  return { entries: [], skipReason: 'unlabeled' };
}

/**
 * Exports accepted preference labels from an indexed dataset + sidecar into `outDir`.
 * Creates `outDir` if needed and writes only formats that have at least one record (and are requested).
 * Pending suggestions (`review !== 'accepted'`) are never exported and are counted in `warnings.skippedPending`.
 * @param {Awaited<ReturnType<typeof indexDataset>>} indexed
 * @param {Awaited<ReturnType<typeof readSidecar>>} sidecar
 * @param {string} outDir
 * @param {{ formats?: string[] }} [options]
 */
export async function exportPreferenceDataset(indexed, sidecar, outDir, options = {}) {
  const wanted = new Set(
    Array.isArray(options.formats) && options.formats.length > 0
      ? options.formats.filter((f) => EXPORT_FORMATS.includes(f))
      : EXPORT_FORMATS,
  );

  /** @type {string[]} */
  const dpoLines = [];
  /** @type {string[]} */
  const dpoChatLines = [];
  /** @type {string[]} */
  const ktoLines = [];
  /** @type {string[]} */
  const rewardLines = [];
  /** @type {string[]} */
  const openaiLines = [];
  /** @type {string[]} */
  const helpsteerLines = [];
  /** @type {string[]} */
  const sftLines = [];

  const warnings = {
    skippedTie: 0,
    skippedBothBad: 0,
    skippedSkip: 0,
    skippedPending: 0,
    skippedUnlabeled: 0,
  };

  let acceptedItems = 0;

  for (let i = 0; i < indexed.entries.length; i++) {
    const entry = indexed.entries[i];
    const label = sidecar.items[entry.itemId];
    if (!label || !isLabelNonEmpty(label)) {
      warnings.skippedUnlabeled++;
      continue;
    }
    if (label.review !== 'accepted') {
      warnings.skippedPending++;
      continue;
    }
    acceptedItems++;
    const rec = await readIndexedRecord(indexed, i);
    const pStr = promptToString(rec.prompt);
    const pMsgs = promptToMessages(rec.prompt);

    // Pairwise / ranking pairs
    const { pairs, skipReason } = extractPairs(rec, label);
    if (skipReason === 'tie') warnings.skippedTie++;
    else if (skipReason === 'both_bad') warnings.skippedBothBad++;
    else if (skipReason === 'skip') warnings.skippedSkip++;

    for (const pair of pairs) {
      if (wanted.has('trl-dpo')) {
        dpoLines.push(JSON.stringify({ prompt: pStr, chosen: pair.chosen, rejected: pair.rejected }));
      }
      if (wanted.has('trl-dpo-chat')) {
        dpoChatLines.push(
          JSON.stringify({
            prompt: pMsgs,
            chosen: [{ role: 'assistant', content: pair.chosen }],
            rejected: [{ role: 'assistant', content: pair.rejected }],
          }),
        );
      }
      if (wanted.has('trl-reward')) {
        rewardLines.push(
          JSON.stringify({
            chosen: [...pMsgs, { role: 'assistant', content: pair.chosen }],
            rejected: [...pMsgs, { role: 'assistant', content: pair.rejected }],
          }),
        );
      }
      if (wanted.has('openai-dpo')) {
        openaiLines.push(
          JSON.stringify({
            input: { messages: pMsgs },
            preferred_output: [{ role: 'assistant', content: pair.chosen }],
            non_preferred_output: [{ role: 'assistant', content: pair.rejected }],
          }),
        );
      }
    }

    // TRL KTO
    if (wanted.has('trl-kto')) {
      const kto = extractKto(rec, label);
      for (const e of kto.entries) {
        ktoLines.push(JSON.stringify({ prompt: pStr, completion: e.completion, label: e.label }));
      }
    }

    // HelpSteer2 (when ratings exist)
    if (wanted.has('helpsteer2') && Object.keys(label.ratings).length > 0) {
      const byId = new Map(rec.candidates.map((c) => [c.id, c]));
      for (const [cid, scores] of Object.entries(label.ratings)) {
        const cand = byId.get(cid);
        if (!cand) continue;
        // Prefer exact 5 HelpSteer2 aspects when all 5 are present; otherwise export whatever rated aspects exist.
        const hasAll5 = DEFAULT_ASPECTS.every((a) => Number.isInteger(scores[a]));
        if (hasAll5) {
          helpsteerLines.push(
            JSON.stringify({
              prompt: pStr,
              response: cand.text,
              helpfulness: scores.helpfulness,
              correctness: scores.correctness,
              coherence: scores.coherence,
              complexity: scores.complexity,
              verbosity: scores.verbosity,
            }),
          );
        } else if (Object.keys(scores).length > 0) {
          /** @type {Record<string, unknown>} */
          const row = { prompt: pStr, response: cand.text };
          for (const [k, v] of Object.entries(scores)) {
            if (Number.isInteger(v)) row[k] = v;
          }
          helpsteerLines.push(JSON.stringify(row));
        }
      }
    }

    // SFT (editedResponse exported separately; DPO pairs keep original candidates only)
    if (wanted.has('sft') && label.editedResponse !== null && label.editedResponse.trim() !== '') {
      sftLines.push(JSON.stringify({ prompt: pStr, response: label.editedResponse }));
    }
  }

  await mkdir(outDir, { recursive: true });
  /** @type {string[]} */
  const written = [];
  /** @type {Record<string, number>} */
  const counts = {};

  /** @param {string} fileName @param {string[]} lines */
  const emit = async (fileName, lines) => {
    if (lines.length === 0) return;
    await writeFile(path.join(outDir, fileName), `${lines.join('\n')}\n`, 'utf8');
    written.push(fileName);
    counts[fileName] = lines.length;
  };

  await emit('trl_dpo.jsonl', dpoLines);
  await emit('trl_dpo_chat.jsonl', dpoChatLines);
  await emit('trl_kto.jsonl', ktoLines);
  await emit('trl_reward.jsonl', rewardLines);
  await emit('openai_dpo.jsonl', openaiLines);
  await emit('helpsteer2.jsonl', helpsteerLines);
  await emit('sft.jsonl', sftLines);

  return {
    written,
    counts,
    acceptedItems,
    warnings,
  };
}
