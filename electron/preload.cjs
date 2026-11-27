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
});
