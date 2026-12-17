import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));

// Extension popup + options page ship as bundled local assets (MV3 CSP 'self').
// build.ps1 stages dist-ui/* next to the vanilla runtime files.
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist-ui',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        popup: resolve(root, 'popup.html'),
        options: resolve(root, 'options.html'),
      },
    },
  },
});
