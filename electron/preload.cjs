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

  // Semantic masks in the 2D image editor: shares the open folder; never sends file paths.
  semantic: {
    /** @param {number} folderId */
    readSchema: (folderId) => ipcRenderer.invoke('semantic:read-schema', folderId),
    /** @param {number} folderId @param {unknown} schema */
    saveSchema: (folderId, schema) => ipcRenderer.invoke('semantic:save-schema', { folderId, schema }),
    /** @param {number} folderId @param {number} index @param {number} width @param {number} height */
    open: (folderId, index, width, height) => ipcRenderer.invoke('semantic:open', { folderId, index, width, height }),
    /** @param {number} folderId @param {number} index @param {unknown} edit */
    save: (folderId, index, edit) => ipcRenderer.invoke('semantic:save', { folderId, index, edit }),
    /** @param {number} folderId */
    export: (folderId) => ipcRenderer.invoke('semantic:export', folderId),
    openOutput: () => ipcRenderer.invoke('semantic:open-output'),
  },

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

  // Text NER & relation editor (module text-multimodal, slot nlp): never passes file paths.
  textlab: {
    pickFolder: () => ipcRenderer.invoke('textlab:pick-folder'),
    /** @param {number} folderId @param {number} index */
    open: (folderId, index) => ipcRenderer.invoke('textlab:open', { folderId, index }),
    /** @param {number} folderId @param {number} index @param {unknown} edit */
    save: (folderId, index, edit) => ipcRenderer.invoke('textlab:save', { folderId, index, edit }),
    /** @param {string} filterName */
    pickScript: (filterName) => ipcRenderer.invoke('textlab:pick-script', filterName),
    /** @param {string} filterName */
    pickPython: (filterName) => ipcRenderer.invoke('textlab:pick-python', filterName),
    /** @param {{ transport: 'http' | 'stdio', url?: string }} options */
    connect: (options) => ipcRenderer.invoke('textlab:connect', options),
    disconnect: () => ipcRenderer.invoke('textlab:disconnect'),
    /** @param {number} folderId @param {number} index @param {{ labels?: string[], relationLabels?: string[] }} [options] */
    predict: (folderId, index, options) => ipcRenderer.invoke('textlab:predict', { folderId, index, ...options }),
    /** @param {number} folderId @param {string[]} [formats] */
    export: (folderId, formats) => ipcRenderer.invoke('textlab:export', { folderId, formats }),
    openOutput: () => ipcRenderer.invoke('textlab:open-output'),
  },

  // Time-series & sensor editor (module text-multimodal, slot time-series): never passes file paths.
  tslab: {
    pickFolder: () => ipcRenderer.invoke('tslab:pick-folder'),
    /** @param {number} folderId @param {number} index @param {{ timeColumn?: string }} [options] */
    open: (folderId, index, options) => ipcRenderer.invoke('tslab:open', { folderId, index, options }),
    /** @param {number} folderId @param {number} index @param {{ start: number, end: number, widthPx: number, channels: string[] }} query */
    window: (folderId, index, query) => ipcRenderer.invoke('tslab:window', { folderId, index, ...query }),
    /** @param {number} folderId @param {number} index @param {unknown} edit */
    save: (folderId, index, edit) => ipcRenderer.invoke('tslab:save', { folderId, index, edit }),
    /** @param {number} folderId */
    export: (folderId) => ipcRenderer.invoke('tslab:export', { folderId }),
    openOutput: () => ipcRenderer.invoke('tslab:open-output'),
    /** @param {string} filterName */
    pickScript: (filterName) => ipcRenderer.invoke('tslab:hook-pick-script', filterName),
    /** @param {string} filterName */
    pickPython: (filterName) => ipcRenderer.invoke('tslab:hook-pick-python', filterName),
    /** @param {{ transport: 'http' | 'stdio', url?: string }} options */
    connect: (options) => ipcRenderer.invoke('tslab:hook-connect', options),
    disconnect: () => ipcRenderer.invoke('tslab:hook-disconnect'),
    /** @param {number} folderId @param {number} index */
    predict: (folderId, index) => ipcRenderer.invoke('tslab:hook-predict', { folderId, index }),
    cancel: () => ipcRenderer.invoke('tslab:cancel'),
    /** @param {(progress: { kind: 'open' | 'export', done: number, total: number }) => void} callback */
    onProgress: (callback) => {
      /** @param {unknown} _event @param {{ kind: 'open' | 'export', done: number, total: number }} progress */
      const listener = (_event, progress) => callback(progress);
      ipcRenderer.on('tslab:progress', listener);
      return () => ipcRenderer.removeListener('tslab:progress', listener);
    },
  },

  // VLM & agent data editor (module text-multimodal, slot vlm-agent): never passes file paths.
  vlm: {
    /** @param {{ mode: 'image-chat' | 'trajectory' }} options */
    pickFolder: (options) => ipcRenderer.invoke('vlm:pick-folder', options),
    /** @param {number} folderId @param {number} index */
    openImage: (folderId, index) => ipcRenderer.invoke('vlm:open-image', { folderId, index }),
    /** @param {number} folderId @param {number} index @param {unknown} edit */
    saveImage: (folderId, index, edit) => ipcRenderer.invoke('vlm:save-image', { folderId, index, edit }),
    /** @param {number} folderId @param {number} index */
    openTrajectory: (folderId, index) => ipcRenderer.invoke('vlm:open-trajectory', { folderId, index }),
    /** @param {number} folderId @param {number} index @param {number} stepIndex */
    openStepImage: (folderId, index, stepIndex) => ipcRenderer.invoke('vlm:open-step-image', { folderId, index, stepIndex }),
    /** @param {number} folderId @param {number} index @param {unknown} edit */
    saveTrajectory: (folderId, index, edit) => ipcRenderer.invoke('vlm:save-trajectory', { folderId, index, edit }),
    /** @param {string} filterName */
    pickScript: (filterName) => ipcRenderer.invoke('vlm:pick-script', filterName),
    /** @param {string} filterName */
    pickPython: (filterName) => ipcRenderer.invoke('vlm:pick-python', filterName),
    /** @param {{ transport: 'http' | 'stdio', url?: string }} options */
    connect: (options) => ipcRenderer.invoke('vlm:connect', options),
    disconnect: () => ipcRenderer.invoke('vlm:disconnect'),
    /** @param {number} folderId @param {number} index @param {{ stepIndex?: number, task?: string, prompt?: string, width?: number, height?: number }} [options] */
    predict: (folderId, index, options) => ipcRenderer.invoke('vlm:predict', { folderId, index, ...options }),
    /** @param {number} folderId @param {{ formats?: string[], options?: { embedImages?: boolean } }} [params] */
    export: (folderId, params) => ipcRenderer.invoke('vlm:export', { folderId, ...params }),
    openOutput: () => ipcRenderer.invoke('vlm:open-output'),
  },

  // Preference / RLHF data editor (module text-multimodal, slot preference): never passes file paths.
  pref: {
    /** @param {{ filterName?: string }} [options] */
    pickDataset: (options) => ipcRenderer.invoke('pref:pick-dataset', options),
    /** @param {number} sessionId @param {string} [filterName] */
    pickRubric: (sessionId, filterName) => ipcRenderer.invoke('pref:pick-rubric', { sessionId, filterName }),
    /** @param {number} sessionId @param {number} index */
    openItem: (sessionId, index) => ipcRenderer.invoke('pref:open-item', { sessionId, index }),
    /** @param {number} sessionId @param {number} index @param {string} itemId @param {string | null} stamp @param {unknown} patch */
    save: (sessionId, index, itemId, stamp, patch) =>
      ipcRenderer.invoke('pref:save', { sessionId, index, itemId, stamp, patch }),
    /** @param {number} sessionId */
    reload: (sessionId) => ipcRenderer.invoke('pref:reload', { sessionId }),
    /** @param {number} sessionId @param {string[]} [formats] */
    export: (sessionId, formats) => ipcRenderer.invoke('pref:export', { sessionId, formats }),
    openOutput: () => ipcRenderer.invoke('pref:open-output'),
    /** @param {string} url */
    openExternal: (url) => ipcRenderer.invoke('pref:open-external', { url }),
    /** @param {string} [filterName] */
    pickScript: (filterName) => ipcRenderer.invoke('pref:hook-pick-script', filterName),
    /** @param {string} [filterName] */
    pickPython: (filterName) => ipcRenderer.invoke('pref:hook-pick-python', filterName),
    /** @param {{ transport: 'http' | 'stdio', url?: string }} options */
    connect: (options) => ipcRenderer.invoke('pref:hook-connect', options),
    disconnect: () => ipcRenderer.invoke('pref:hook-disconnect'),
    /** @param {number} sessionId @param {number} index */
    predict: (sessionId, index) => ipcRenderer.invoke('pref:hook-predict', { sessionId, index }),
  },

  // Video editor (module video: temporal action, tracking, spatiotemporal): never passes file paths.
  video: {
    pickFolder: () => ipcRenderer.invoke('video:pick-folder'),
    /** @param {number} folderId @param {number} index */
    open: (folderId, index) => ipcRenderer.invoke('video:open', { folderId, index }),
    /** @param {number} folderId @param {number} index @param {unknown} edit */
    save: (folderId, index, edit) => ipcRenderer.invoke('video:save', { folderId, index, edit }),
    /** @param {number} folderId @param {number} index */
    makeProxy: (folderId, index) => ipcRenderer.invoke('video:make-proxy', { folderId, index }),
    cancel: () => ipcRenderer.invoke('video:cancel'),
    /** @param {number} folderId @param {string[]} [formats] */
    export: (folderId, formats) => ipcRenderer.invoke('video:export', { folderId, formats }),
    openOutput: () => ipcRenderer.invoke('video:open-output'),
    /** @param {string} [filterName] */
    pickScript: (filterName) => ipcRenderer.invoke('video:hook-pick-script', filterName),
    /** @param {string} [filterName] */
    pickPython: (filterName) => ipcRenderer.invoke('video:hook-pick-python', filterName),
    /** @param {{ transport: 'http' | 'stdio', url?: string }} options */
    connect: (options) => ipcRenderer.invoke('video:hook-connect', options),
    disconnect: () => ipcRenderer.invoke('video:hook-disconnect'),
    /** @param {number} folderId @param {number} index */
    predict: (folderId, index) => ipcRenderer.invoke('video:hook-predict', { folderId, index }),
    /** @param {(progress: { kind: 'open' | 'proxy' | 'export', done: number, total: number }) => void} callback */
    onProgress: (callback) => {
      /** @param {unknown} _event @param {{ kind: 'open' | 'proxy' | 'export', done: number, total: number }} progress */
      const listener = (_event, progress) => callback(progress);
      ipcRenderer.on('video:progress', listener);
      return () => ipcRenderer.removeListener('video:progress', listener);
    },
  },

  // 3D labeling editor (module pointcloud-3d: bbox-3d, segmentation-3d, mesh): never passes file paths.
  pc3d: {
    /** @param {'cloud' | 'mesh'} kind */
    pickFolder: (kind) => ipcRenderer.invoke('pc3d:pick-folder', kind),
    /** @param {number} folderId */
    createClasses: (folderId) => ipcRenderer.invoke('pc3d:create-classes', { folderId }),
    /** @param {number} folderId @param {unknown} classes */
    saveClasses: (folderId, classes) => ipcRenderer.invoke('pc3d:save-classes', { folderId, classes }),
    /** @param {number} folderId @param {number} index @param {4 | 5} [binColumns] */
    openCloud: (folderId, index, binColumns) => ipcRenderer.invoke('pc3d:open-cloud', { folderId, index, binColumns }),
    /** @param {number} folderId @param {number} index @param {unknown} edit @param {string | null} baseStamp */
    saveCloud: (folderId, index, edit, baseStamp) =>
      ipcRenderer.invoke('pc3d:save-cloud', { folderId, index, edit, baseStamp }),
    /** @param {number} folderId @param {number} index */
    readCuboids: (folderId, index) => ipcRenderer.invoke('pc3d:read-cuboids', { folderId, index }),
    /** @param {number} folderId @param {number} index */
    openMesh: (folderId, index) => ipcRenderer.invoke('pc3d:open-mesh', { folderId, index }),
    /** @param {number} folderId @param {number} index @param {unknown} edit @param {string | null} baseStamp */
    saveMesh: (folderId, index, edit, baseStamp) =>
      ipcRenderer.invoke('pc3d:save-mesh', { folderId, index, edit, baseStamp }),
    /** @param {number} folderId @param {string[]} formats */
    export: (folderId, formats) => ipcRenderer.invoke('pc3d:export', { folderId, formats }),
    openOutput: () => ipcRenderer.invoke('pc3d:open-output'),
    cancel: () => ipcRenderer.invoke('pc3d:cancel'),
    /** @param {(progress: { phase: 'open' | 'export', done: number, total: number }) => void} callback */
    onProgress: (callback) => {
      /** @param {unknown} _event @param {{ phase: 'open' | 'export', done: number, total: number }} progress */
      const listener = (_event, progress) => callback(progress);
      ipcRenderer.on('pc3d:progress', listener);
      return () => ipcRenderer.removeListener('pc3d:progress', listener);
    },
  },

  // Local social profile & project showcase (module marketplace: feed, profile, my-datasets): never passes file paths.
  social: {
    getState: () => ipcRenderer.invoke('social:get-state'),
    /** @param {unknown} input */
    createProfile: (input) => ipcRenderer.invoke('social:create-profile', input),
    /** @param {unknown} input */
    updateProfile: (input) => ipcRenderer.invoke('social:update-profile', input),
    /** @param {string} id */
    switchProfile: (id) => ipcRenderer.invoke('social:switch-profile', { id }),
    /** @param {string} id */
    deleteProfile: (id) => ipcRenderer.invoke('social:delete-profile', { id }),
    pickAvatar: () => ipcRenderer.invoke('social:pick-avatar'),
    removeAvatar: () => ipcRenderer.invoke('social:remove-avatar'),
    /** @param {{ ownerId?: string, sort?: 'new' | 'top' }} [options] */
    listProjects: (options) => ipcRenderer.invoke('social:list-projects', options),
    /** @param {string} projectId */
    getComments: (projectId) => ipcRenderer.invoke('social:get-comments', { projectId }),
    /** @param {unknown} input */
    createProject: (input) => ipcRenderer.invoke('social:create-project', input),
    /** @param {string} id @param {unknown} input */
    updateProject: (id, input) => ipcRenderer.invoke('social:update-project', { id, input }),
    /** @param {string} id */
    deleteProject: (id) => ipcRenderer.invoke('social:delete-project', { id }),
    /** @param {string} id */
    pickCover: (id) => ipcRenderer.invoke('social:pick-cover', { id }),
    /** @param {string} id */
    removeCover: (id) => ipcRenderer.invoke('social:remove-cover', { id }),
    /** @param {string} id */
    linkFolder: (id) => ipcRenderer.invoke('social:link-folder', { id }),
    /** @param {string} id */
    refreshStats: (id) => ipcRenderer.invoke('social:refresh-stats', { id }),
    /** @param {string} id */
    unlinkFolder: (id) => ipcRenderer.invoke('social:unlink-folder', { id }),
    /** @param {string} id */
    toggleLike: (id) => ipcRenderer.invoke('social:toggle-like', { id }),
    /** @param {string} id @param {string} text */
    addComment: (id, text) => ipcRenderer.invoke('social:add-comment', { id, text }),
    /** @param {string} commentId */
    deleteComment: (commentId) => ipcRenderer.invoke('social:delete-comment', { commentId }),
    /** @param {string} profileId @param {'github' | 'linkedin' | 'website'} key */
    openLink: (profileId, key) => ipcRenderer.invoke('social:open-link', { profileId, key }),
  },

  // Dataset cleaning and quality checks (module quality): never passes file paths.
  quality: {
    pick: () => ipcRenderer.invoke('quality:pick'),
    /** @param {{ format: 'yolo' | 'coco' | 'labelme', nearThreshold: number }} options */
    run: (options) => ipcRenderer.invoke('quality:run', options),
    cancel: () => ipcRenderer.invoke('quality:cancel'),
    /** @param {(progress: { phase: 'read' | 'hash' | 'compare' | 'labels' | 'clean', done: number, total: number }) => void} callback */
    onProgress: (callback) => {
      /** @param {unknown} _event @param {{ phase: 'read' | 'hash' | 'compare' | 'labels' | 'clean', done: number, total: number }} progress */
      const listener = (_event, progress) => callback(progress);
      ipcRenderer.on('quality:progress', listener);
      return () => ipcRenderer.removeListener('quality:progress', listener);
    },
    /** @param {{ exact: boolean, near: boolean, leaks: boolean, labelErrors: boolean }} choices */
    clean: (choices) => ipcRenderer.invoke('quality:clean', choices),
    /** @param {{ limits: object, gates: unknown[], pass: boolean }} payload */
    saveReport: (payload) => ipcRenderer.invoke('quality:save-report', payload),
    openOutput: () => ipcRenderer.invoke('quality:open-output'),
  },

  // Review status, version history and local save safety (module versioning): never passes file paths.
  versioning: {
    list: () => ipcRenderer.invoke('versioning:list'),
    add: () => ipcRenderer.invoke('versioning:add'),
    /** @param {string} key @param {boolean} deleteHistory */
    remove: (key, deleteHistory) => ipcRenderer.invoke('versioning:remove', { key, deleteHistory }),
    /** @param {string} key @param {{ enabled: boolean, minutes: 5 | 10 | 30 | 60 }} options */
    setAuto: (key, options) => ipcRenderer.invoke('versioning:set-auto', { key, ...options }),
    /** @param {string} key */
    open: (key) => ipcRenderer.invoke('versioning:open', key),
    /** @param {{ key: string, rels: string[], status: 'draft' | 'reviewed' | 'approved', returned?: boolean }} payload */
    setStatus: (payload) => ipcRenderer.invoke('versioning:set-status', payload),
    /** @param {string} key */
    versions: (key) => ipcRenderer.invoke('versioning:versions', key),
    /** @param {{ key: string, note?: string }} payload */
    snapshot: (payload) => ipcRenderer.invoke('versioning:snapshot', payload),
    /** @param {{ key: string, id: string }} payload */
    diff: (payload) => ipcRenderer.invoke('versioning:diff', payload),
    /** @param {{ key: string, id: string, rels?: string[] }} payload */
    restore: (payload) => ipcRenderer.invoke('versioning:restore', payload),
    /** @param {string} key */
    health: (key) => ipcRenderer.invoke('versioning:health', key),
    /** @param {{ key: string, temps: string[], broken: string[] }} payload */
    repair: (payload) => ipcRenderer.invoke('versioning:repair', payload),
    /** @param {string} key */
    log: (key) => ipcRenderer.invoke('versioning:log', key),
    /** @param {(event: { key: string }) => void} callback */
    onChanged: (callback) => {
      /** @param {unknown} _event @param {{ key: string }} payload */
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('versioning:changed', listener);
      return () => ipcRenderer.removeListener('versioning:changed', listener);
    },
  },
});
