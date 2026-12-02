// Bridge from the sandboxed page to the main process (window.bridge; types in src/bridge.ts).
// The page never sends a file path: files and folders are picked in native dialogs and stay in the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bridge', {
  /** @param {string} filterName */
  pickVideo: (filterName) => ipcRenderer.invoke('frames:pick-video', filterName),
  pickOutputFolder: () => ipcRenderer.invoke('frames:pick-output'),
  /** @param {{ count: number, format: 'jpg' | 'png' }} options */
  extractFrames: (options) => ipcRenderer.invoke('frames:extract', options),
  cancelExtraction: () => ipcRenderer.invoke('frames:cancel'),
  openOutputFolder: () => ipcRenderer.invoke('frames:open-output'),
  /** @param {(written: number) => void} callback */
  onExtractionProgress: (callback) => {
    /** @param {unknown} _event @param {number} written */
    const listener = (_event, written) => callback(written);
    ipcRenderer.on('frames:progress', listener);
    return () => ipcRenderer.removeListener('frames:progress', listener);
  },

  /** @param {string} filterName */
  pickAudio: (filterName) => ipcRenderer.invoke('audio:pick', filterName),
  pickAudioOutputFolder: () => ipcRenderer.invoke('audio:pick-output'),
  /** @param {{ mode: 'fixed' | 'silence', lengthSec: number, noiseDb: number, minSilenceSec: number }} options */
  planAudio: (options) => ipcRenderer.invoke('audio:plan', options),
  /** @param {{ sampleRate: number, mono: boolean }} options */
  exportAudio: (options) => ipcRenderer.invoke('audio:export', options),
  cancelAudioExport: () => ipcRenderer.invoke('audio:cancel'),
  openAudioOutputFolder: () => ipcRenderer.invoke('audio:open-output'),
  /** @param {(written: number) => void} callback */
  onAudioProgress: (callback) => {
    /** @param {unknown} _event @param {number} written */
    const listener = (_event, written) => callback(written);
    ipcRenderer.on('audio:progress', listener);
    return () => ipcRenderer.removeListener('audio:progress', listener);
  },

  /** @param {{ from: 'coco' | 'yolo' | 'labelme', filterName: string }} options */
  pickConvertSource: (options) => ipcRenderer.invoke('convert:pick', options),
  pickConvertOutputFolder: () => ipcRenderer.invoke('convert:pick-output'),
  /** @param {{ polygons: boolean, target: 'yolo' | 'yolo-obb' | 'coco' }} options */
  runConvert: (options) => ipcRenderer.invoke('convert:run', options),
  cancelConvert: () => ipcRenderer.invoke('convert:cancel'),
  openConvertOutputFolder: () => ipcRenderer.invoke('convert:open-output'),
  /** @param {(progress: { done: number, total: number }) => void} callback */
  onConvertProgress: (callback) => {
    /** @param {unknown} _event @param {{ done: number, total: number }} progress */
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('convert:progress', listener);
    return () => ipcRenderer.removeListener('convert:progress', listener);
  },

  /** @param {{ folder: boolean, filterName: string }} options */
  pickPointSource: (options) => ipcRenderer.invoke('pointcloud:pick', options),
  pickPointOutputFolder: () => ipcRenderer.invoke('pointcloud:pick-output'),
  /** @param {{ target: 'bin' | 'npy' | 'pcd' | 'ply', binColumns: 4 | 5 }} options */
  runPointConvert: (options) => ipcRenderer.invoke('pointcloud:run', options),
  cancelPointConvert: () => ipcRenderer.invoke('pointcloud:cancel'),
  openPointOutputFolder: () => ipcRenderer.invoke('pointcloud:open-output'),
  /** @param {(progress: { done: number, total: number }) => void} callback */
  onPointProgress: (callback) => {
    /** @param {unknown} _event @param {{ done: number, total: number }} progress */
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('pointcloud:progress', listener);
    return () => ipcRenderer.removeListener('pointcloud:progress', listener);
  },

  /** @param {{ from: 'coco' | 'yolo', filterName: string }} options */
  pickMapSource: (options) => ipcRenderer.invoke('classmap:pick', options),
  pickMapOutputFolder: () => ipcRenderer.invoke('classmap:pick-output'),
  /** @param {{ spec: object }} options */
  previewClassMap: (options) => ipcRenderer.invoke('classmap:preview', options),
  /** @param {{ filterName: string }} options */
  loadClassMap: (options) => ipcRenderer.invoke('classmap:load-map', options),
  /** @param {{ spec: object, filterName: string }} options */
  saveClassMap: (options) => ipcRenderer.invoke('classmap:save-map', options),
  /** @param {{ target: 'yolo' | 'coco', polygons: boolean, spec: object }} options */
  runClassMap: (options) => ipcRenderer.invoke('classmap:run', options),
  cancelClassMap: () => ipcRenderer.invoke('classmap:cancel'),
  openMapOutputFolder: () => ipcRenderer.invoke('classmap:open-output'),
  /** @param {(progress: { done: number, total: number }) => void} callback */
  onMapProgress: (callback) => {
    /** @param {unknown} _event @param {{ done: number, total: number }} progress */
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('classmap:progress', listener);
    return () => ipcRenderer.removeListener('classmap:progress', listener);
  },

  /** @param {string} [filterName] */
  pickHookScript: (filterName) => ipcRenderer.invoke('prelabel:pick-script', { filterName }),
  /** @param {string} [filterName] */
  pickHookPython: (filterName) => ipcRenderer.invoke('prelabel:pick-python', { filterName }),
  /** @param {{ transport: 'http', url: string } | { transport: 'stdio' }} options */
  connectHook: (options) => ipcRenderer.invoke('prelabel:connect', options),
  disconnectHook: () => ipcRenderer.invoke('prelabel:disconnect'),
  pickPrelabelSource: () => ipcRenderer.invoke('prelabel:pick-source'),
  pickPrelabelOutput: () => ipcRenderer.invoke('prelabel:pick-output'),
  /** @param {{ threshold: number, resume: boolean }} options */
  runPrelabel: (options) => ipcRenderer.invoke('prelabel:run', options),
  cancelPrelabel: () => ipcRenderer.invoke('prelabel:cancel'),
  openPrelabelOutput: () => ipcRenderer.invoke('prelabel:open-output'),
  /** @param {(progress: { done: number, total: number }) => void} callback */
  onPrelabelProgress: (callback) => {
    /** @param {unknown} _event @param {{ done: number, total: number }} progress */
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('prelabel:progress', listener);
    return () => ipcRenderer.removeListener('prelabel:progress', listener);
  },

  pickImageFolder: () => ipcRenderer.invoke('image2d:pick-folder'),
  /** @param {number} folderId @param {number} index */
  openImage: (folderId, index) => ipcRenderer.invoke('image2d:open', { folderId, index }),
  /** @param {number} folderId @param {number} index @param {object} edit */
  saveLabels: (folderId, index, edit) => ipcRenderer.invoke('image2d:save', { folderId, index, edit }),
  /** @param {number} folderId */
  createKeypointSchema: (folderId) => ipcRenderer.invoke('image2d:create-keypoint-schema', folderId),

  // Audio editor (module audio): the page sends a folder id and a file index, never a path.
  pickAudioFolder: () => ipcRenderer.invoke('audiolab:pick-folder'),
  /** @param {number} folderId @param {number} index */
  openAudio: (folderId, index) => ipcRenderer.invoke('audiolab:open', { folderId, index }),
  /** @param {number} folderId @param {number} index */
  audioPeaks: (folderId, index) => ipcRenderer.invoke('audiolab:peaks', { folderId, index }),
  /** @param {number} folderId @param {number} index @param {{ start: number, end: number, width: number, height: number, maxHz: number }} view */
  audioSpectrogram: (folderId, index, view) => ipcRenderer.invoke('audiolab:spectrogram', { folderId, index, ...view }),
  /** @param {number} folderId @param {number} index @param {unknown} edit */
  saveAudioLabels: (folderId, index, edit) => ipcRenderer.invoke('audiolab:save', { folderId, index, edit }),
  /** @param {number} folderId @param {number} index @param {{ noiseDb: number, minSilenceSec: number }} options */
  segmentAudio: (folderId, index, options) => ipcRenderer.invoke('audiolab:segment', { folderId, index, ...options }),
  /** @param {string} filterName */
  pickAudioHookScript: (filterName) => ipcRenderer.invoke('audiolab:pick-script', filterName),
  /** @param {string} filterName */
  pickAudioHookPython: (filterName) => ipcRenderer.invoke('audiolab:pick-python', filterName),
  /** @param {{ transport: 'http' | 'stdio', url?: string }} options */
  connectAudioHook: (options) => ipcRenderer.invoke('audiolab:connect', options),
  disconnectAudioHook: () => ipcRenderer.invoke('audiolab:disconnect'),
  /** @param {number} folderId @param {number} index */
  predictAudio: (folderId, index) => ipcRenderer.invoke('audiolab:predict', { folderId, index }),
  exportAudioLabels: () => ipcRenderer.invoke('audiolab:export'),
  openAudioExport: () => ipcRenderer.invoke('audiolab:open-output'),
});
