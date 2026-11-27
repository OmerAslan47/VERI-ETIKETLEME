// Desktop window (Electron main process).
// `npm run dev` loads the Vite server from VITE_DEV_SERVER_URL; `npm start` loads the built dist/index.html.
import { app, BrowserWindow } from 'electron';
import path from 'node:path';

const devUrl = process.env.VITE_DEV_SERVER_URL;

function createWindow() {
  // Electron defaults stay on: contextIsolation, sandbox, no nodeIntegration. No preload until the shell needs IPC.
  const win = new BrowserWindow({ width: 1280, height: 800, minWidth: 800, minHeight: 560, show: false });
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

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
