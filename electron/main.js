// Desktop window (Electron main process).
// `npm run dev` loads the Vite server from VITE_DEV_SERVER_URL; `npm start` and the packaged app load the built
// dist/index.html. A packaged app ignores that variable, so it never shows (and bridges) another page.
import { app, BrowserWindow } from 'electron';
import path from 'node:path';
import { registerAudioHandlers } from './audio-ipc.js';
import { registerAudioLabelHandlers } from './audio-labels-ipc.js';
import { registerClassMapHandlers } from './class-map-ipc.js';
import { registerConvertHandlers } from './convert-ipc.js';
import { registerFrameHandlers } from './frames-ipc.js';
import { registerImage2dHandlers } from './image2d-ipc.js';
import { registerMediaScheme } from './media-protocol.js';
import { registerPc3dHandlers } from './pc3d-ipc.js';
import { registerPointCloudHandlers } from './pointcloud-ipc.js';
import { registerPreferenceHandlers } from './preference-ipc.js';
import { registerPrelabelHandlers } from './prelabel-ipc.js';
import { registerQualityHandlers } from './quality-ipc.js';
import { registerSemanticHandlers } from './semantic-ipc.js';
import { registerSocialHandlers } from './social-ipc.js';
import { registerTextLabelHandlers } from './text-labels-ipc.js';
import { registerTimeSeriesHandlers } from './timeseries-ipc.js';
import { registerVersioningHandlers } from './versioning-ipc.js';
import { registerVideoHandlers } from './video-ipc.js';
import { registerVlmAgentHandlers } from './vlm-agent-ipc.js';

const devUrl = app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL;
registerMediaScheme(); // before ready: audio and video editors stream local media through veri-media:

function createWindow() {
  // Electron defaults stay on: contextIsolation, sandbox, no nodeIntegration. The preload exposes only window.bridge.
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 560,
    show: false,
    webPreferences: { preload: path.join(import.meta.dirname, 'preload.cjs') },
  });
  // The native menu is English-only, so its bar stays hidden (Alt cannot reveal it); its shortcuts such as zoom keep working.
  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => {
    if (!devUrl || !event.url.startsWith(devUrl)) event.preventDefault();
  });
  if (devUrl) win.loadURL(devUrl);
  else win.loadFile(path.join(import.meta.dirname, '../dist/index.html'));
}

app.whenReady().then(() => {
  registerFrameHandlers();
  registerAudioHandlers();
  registerConvertHandlers();
  registerPointCloudHandlers();
  registerClassMapHandlers();
  registerPrelabelHandlers();
  registerImage2dHandlers();
  registerSemanticHandlers();
  registerAudioLabelHandlers();
  registerVideoHandlers();
  registerTextLabelHandlers();
  registerTimeSeriesHandlers();
  registerVlmAgentHandlers();
  registerPreferenceHandlers();
  registerPc3dHandlers();
  registerSocialHandlers();
  registerQualityHandlers();
  registerVersioningHandlers();
  createWindow();
});
app.on('window-all-closed', () => app.quit());
