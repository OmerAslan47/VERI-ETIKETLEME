import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import react from '@vitejs/plugin-react';
import electron from 'electron';
import { defineConfig, type Plugin } from 'vite';

// In Node, the 'electron' package exports the path of its binary, not the Electron API.
const electronBin = electron as unknown as string;

// `npm run dev`: once Vite listens, open the desktop window on it. Closing the window stops Vite.
// When Vite exits, Node on Windows ends its child processes (libuv job object), so the window closes too.
const electronDev: Plugin = {
  name: 'electron-dev',
  apply: 'serve',
  configureServer(server) {
    server.httpServer?.once('listening', () => {
      // A config restart runs this hook again in the same process: keep the window that is already open.
      if (process.env.VITE_DEV_SERVER_URL) return;
      const { port } = server.httpServer!.address() as AddressInfo;
      process.env.VITE_DEV_SERVER_URL = `http://localhost:${port}/`;
      spawn(electronBin, ['.'], { stdio: 'inherit' }).on('exit', (code) => process.exit(code ?? 0));
    });
  },
};

// Build only: in dev, React Refresh injects an inline script that this policy would block.
const csp: Plugin = {
  name: 'csp',
  apply: 'build',
  transformIndexHtml: (html) =>
    html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; media-src 'self' veri-media:; img-src 'self' veri-media:" />`),
};

export default defineConfig({ base: './', plugins: [react(), electronDev, csp] });
