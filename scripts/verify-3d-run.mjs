// Helper for verify-3d.py: runs the app's point cloud converter. Usage: node verify-3d-run.mjs <jobs.json> <out.json>
//   jobs.json: [{ file, binColumns, target, outDir }]; out.json: { jobs: [{ summary, ms } | { error }], maxRssKb }
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const { convertPointClouds } = await import(new URL('../electron/pointcloud.js', import.meta.url).href);
const [jobsFile, outFile] = process.argv.slice(2);
const jobs = [];
for (const { file, binColumns, target, outDir } of JSON.parse(readFileSync(jobsFile, 'utf8'))) {
  mkdirSync(outDir, { recursive: true });
  const start = performance.now();
  try {
    jobs.push({ summary: await convertPointClouds([file], outDir, { target, binColumns }), ms: Math.round(performance.now() - start) });
  } catch (err) {
    jobs.push({ error: err instanceof Error ? err.message : String(err) });
  }
}
writeFileSync(outFile, JSON.stringify({ jobs, maxRssKb: process.resourceUsage().maxRSS }));
