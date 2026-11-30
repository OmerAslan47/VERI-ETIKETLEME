// Helper for verify-audio-ls.py: runs the app's audio exporter on the items that script wrote.
// Usage: node verify-audio-run.mjs <dir>   reads <dir>/items.json, writes the export into <dir>/out
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const { exportAudioLabels } = await import(new URL('../electron/audio-labels.js', import.meta.url).href);
const dir = process.argv[2];
mkdirSync(path.join(dir, 'out'));
const result = await exportAudioLabels(JSON.parse(readFileSync(path.join(dir, 'items.json'), 'utf8')), path.join(dir, 'out'));
console.log(JSON.stringify(result));
